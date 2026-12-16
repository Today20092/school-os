// Uploaded files (ADR 0004): local disk for development, an S3-compatible bucket (R2, S3, MinIO) on
// servers. Every key lives under its school's ID, so one school can never read another's files.
// Files stream through: a 10 MB upload never sits in memory whole (issue 216).
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { config, type Config } from "./config.ts";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

type FileBody = { type: string; body: ReadableStream<Uint8Array> };
type StoredFile = FileBody & { size: number };

export interface FileStorage {
  /**
   * Checks the content really is an allowed type (not just the declared `type`), stores it, and
   * returns the key to fetch it with. Throws FileRejected for content the school doesn't accept.
   */
  put(schoolId: string, file: FileBody): Promise<{ key: string }>;
  /** The file, or undefined if this school has no file with this key (or the key is invalid). */
  get(schoolId: string, key: string): Promise<StoredFile | undefined>;
  /** Every key this school has, for backup manifests; with `olderThan`, only files stored before it. */
  list(schoolId: string, olderThan?: Date): Promise<string[]>;
  /** Puts a backed-up file back under its own key (backups and restores only). */
  restore(schoolId: string, key: string, file: StoredFile): Promise<void>;
  /** Deletes a file; no error if it's already gone (backups and prune-files). */
  remove(schoolId: string, key: string): Promise<void>;
}

/** An upload the school doesn't accept: too large, or not really an allowed type. */
export class FileRejected extends Error {}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Types a browser won't run as a page or script, and the only extensions a stored key gets. */
const EXTENSIONS = new Map([
  ["application/pdf", ".pdf"],
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/webp", ".webp"],
  ["text/csv", ".csv"],
  ["text/plain", ".txt"],
]);
export const ALLOWED_TYPES: ReadonlySet<string> = new Set(EXTENSIONS.keys());

const bytes = (ascii: string) => Array.from(new TextEncoder().encode(ascii));
const startsWith = (head: Uint8Array, signature: number[], at = 0) =>
  signature.every((b, i) => head[at + i] === b);
// HTML, SVG and XML a browser would render, even when declared as text.
const MARKUP = /^﻿?\s*<|<(?:!doctype|html|svg|script|\?xml)\b/i;

/** The type the first bytes show, or undefined if they aren't one we accept as `declared`. */
export function sniff(head: Uint8Array, declared: string): string | undefined {
  if (startsWith(head, bytes("%PDF-"))) return "application/pdf";
  if (startsWith(head, [0x89, ...bytes("PNG\r\n\x1a\n")])) return "image/png";
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(head, bytes("RIFF")) && startsWith(head, bytes("WEBP"), 8)) return "image/webp";
  // Text has no signature: take it as declared unless it holds binary (NUL) or markup.
  const text = declared === "text/csv" || declared === "text/plain";
  if (text && !head.includes(0) && !MARKUP.test(new TextDecoder().decode(head))) return declared;
  return undefined;
}

const HEAD_BYTES = 512;

/** Reads the first bytes to find the real type, then streams the rest, refusing it past the limit. */
async function verify(file: FileBody): Promise<FileBody> {
  if (!ALLOWED_TYPES.has(file.type))
    throw new FileRejected(`File type ${file.type} is not allowed`);
  const reader = file.body.getReader();
  const first: Uint8Array[] = [];
  let read = 0;
  for (let r = await reader.read(); ; r = await reader.read()) {
    if (r.done) break;
    first.push(r.value);
    read += r.value.byteLength;
    if (read >= HEAD_BYTES) break;
  }
  const head = Buffer.concat(first);
  const type = sniff(head.subarray(0, HEAD_BYTES), file.type);
  const refuse = (message: string) => {
    void reader.cancel();
    return new FileRejected(message);
  };
  if (!type) throw refuse(`File content is not a ${file.type} file`);
  let size = head.byteLength;
  if (size > MAX_FILE_BYTES) throw refuse("File is too large");
  const text = type.startsWith("text/");
  return {
    type,
    body: new ReadableStream<Uint8Array>({
      start: (c) => {
        if (head.byteLength) c.enqueue(head);
      },
      pull: async (c) => {
        const r = await reader.read();
        if (r.done) return c.close();
        size += r.value.byteLength;
        if (size > MAX_FILE_BYTES) throw refuse("File is too large");
        if (text && r.value.includes(0)) throw refuse(`File content is not a ${file.type} file`);
        c.enqueue(r.value);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
}

const newKey = (type: string) => `${randomUUID()}${EXTENSIONS.get(type) ?? ""}`;

const SAFE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const isKey = (schoolId: string, key: string) =>
  SAFE.test(schoolId) && SAFE.test(key) && !key.includes("..");
function path(schoolId: string, key: string) {
  if (!isKey(schoolId, key)) throw new Error("Invalid file key");
  return `${schoolId}/${key}`;
}

/** A file read in chunks, as a web stream. */
function fileStream(target: string): ReadableStream<Uint8Array> {
  const chunks = createReadStream(target)[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    pull: async (c) => {
      const r = await chunks.next();
      if (r.done) return c.close();
      if (r.value instanceof Uint8Array) c.enqueue(r.value);
    },
    cancel: async () => {
      await chunks.return?.();
    },
  });
}

/** A web stream's chunks, for Node APIs that take an async iterable. */
async function* chunksOf(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) yield r.value;
}

const missing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

// Meta sidecar keeps the type with the file on disk; S3 stores it as ContentType. Writes go to a
// temporary file first and are renamed into place, so a crash never leaves half a file under a key.
function diskStorage(root: string): FileStorage {
  // A school ID can't start with a dot, so this folder never clashes with a school's.
  const temp = join(root, ".tmp");
  async function writeAtomically(target: string, data: string | ReadableStream<Uint8Array>) {
    await mkdir(temp, { recursive: true });
    await mkdir(dirname(target), { recursive: true });
    const partial = join(temp, randomUUID());
    try {
      await writeFile(partial, data);
      await rename(partial, target);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }
  const write = async (schoolId: string, key: string, file: FileBody) => {
    const target = join(root, path(schoolId, key));
    // The type first: a file under its key always has one.
    await writeAtomically(`${target}.type`, file.type);
    await writeAtomically(target, file.body);
  };
  return {
    restore: write,
    async remove(schoolId, key) {
      const target = join(root, path(schoolId, key));
      await rm(target, { force: true });
      await rm(`${target}.type`, { force: true });
    },
    async put(schoolId, file) {
      const checked = await verify(file);
      const key = newKey(checked.type);
      await write(schoolId, key, checked);
      return { key };
    },
    async get(schoolId, key) {
      if (!isKey(schoolId, key)) return undefined;
      const target = join(root, path(schoolId, key));
      try {
        const [info, type] = await Promise.all([stat(target), readFile(`${target}.type`, "utf8")]);
        return { type, size: info.size, body: fileStream(target) };
      } catch (error) {
        if (missing(error)) return undefined;
        throw error;
      }
    },
    async list(schoolId, olderThan) {
      const dir = dirname(join(root, path(schoolId, "x")));
      try {
        const keys = (await readdir(dir)).filter((n) => !n.endsWith(".type"));
        if (!olderThan) return keys.toSorted();
        const old = [];
        for (const key of keys) if ((await stat(join(dir, key))).mtime < olderThan) old.push(key);
        return old.toSorted();
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
  };
}

function s3Storage(bucket: string, client: S3Client): FileStorage {
  const restore: FileStorage["restore"] = async (schoolId, key, file) => {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: path(schoolId, key),
        Body: Readable.from(chunksOf(file.body)),
        ContentLength: file.size,
        ContentType: file.type,
      }),
    );
  };
  return {
    restore,
    async remove(schoolId, key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: path(schoolId, key) }));
    },
    async put(schoolId, file) {
      const checked = await verify(file);
      const key = newKey(checked.type);
      // S3 needs the length up front, so the upload goes to a temporary file first, not to memory.
      const dir = await mkdtemp(join(tmpdir(), "school-os-upload-"));
      try {
        const spooled = join(dir, "file");
        await writeFile(spooled, checked.body);
        const { size } = await stat(spooled);
        await restore(schoolId, key, { type: checked.type, size, body: fileStream(spooled) });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      return { key };
    },
    async get(schoolId, key) {
      if (!isKey(schoolId, key)) return undefined;
      try {
        const out = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: path(schoolId, key) }),
        );
        return {
          type: out.ContentType ?? "application/octet-stream",
          size: out.ContentLength ?? 0,
          body: out.Body ? out.Body.transformToWebStream() : new ReadableStream(),
        };
      } catch (error) {
        if (error instanceof NoSuchKey) return undefined;
        throw error;
      }
    },
    async list(schoolId, olderThan) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const out = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: `${dirname(path(schoolId, "x"))}/`,
            ContinuationToken: token,
          }),
        );
        for (const o of out.Contents ?? []) {
          if (!o.Key) continue;
          if (olderThan && !(o.LastModified && o.LastModified < olderThan)) continue;
          keys.push(o.Key.slice(schoolId.length + 1));
        }
        token = out.NextContinuationToken;
      } while (token);
      return keys.toSorted();
    },
  };
}

/** S3 when S3_BUCKET is set (credentials from the usual AWS_* variables), otherwise local disk. */
export function createStorage(
  env: Partial<
    Pick<Config, "S3_BUCKET" | "S3_REGION" | "S3_ENDPOINT" | "FILE_STORAGE_DIR">
  > = config,
): FileStorage {
  if (env.S3_BUCKET) {
    return s3Storage(
      env.S3_BUCKET,
      new S3Client({
        region: env.S3_REGION ?? "auto",
        // A store that stops answering fails the call instead of holding the request open.
        requestHandler: { connectionTimeout: 10_000, requestTimeout: 60_000 },
        ...(env.S3_ENDPOINT && { endpoint: env.S3_ENDPOINT, forcePathStyle: true }),
      }),
    );
  }
  return diskStorage(env.FILE_STORAGE_DIR ?? "files");
}

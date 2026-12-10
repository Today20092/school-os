// Uploaded files (ADR 0004): local disk for development, an S3-compatible bucket (R2, S3, MinIO) on
// servers. Every key lives under its school's ID, so one school can never read another's files.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { config, type Config } from "./config.ts";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export type StoredFile = { type: string; body: Uint8Array };
export type Upload = StoredFile & { name: string };

export interface FileStorage {
  /** Validates and stores a file, and returns the key to fetch it with. */
  put(schoolId: string, file: Upload): Promise<{ key: string }>;
  /** The file, or undefined if this school has no file with this key (or the key is invalid). */
  get(schoolId: string, key: string): Promise<StoredFile | undefined>;
  /** Every key this school has, for backup manifests. */
  list(schoolId: string): Promise<string[]>;
  /** Puts a backed-up file back under its own key (backups and restores only). */
  restore(schoolId: string, key: string, file: StoredFile): Promise<void>;
  /** Deletes a file; no error if it's already gone (backups only, for now). */
  remove(schoolId: string, key: string): Promise<void>;
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Types a browser won't run as a page or script. */
export const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "text/csv",
  "text/plain",
]);

const SAFE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const isKey = (schoolId: string, key: string) =>
  SAFE.test(schoolId) && SAFE.test(key) && !key.includes("..");
function path(schoolId: string, key: string) {
  if (!isKey(schoolId, key)) throw new Error("Invalid file key");
  return `${schoolId}/${key}`;
}

function validate(file: Upload) {
  if (file.body.byteLength > MAX_FILE_BYTES) throw new Error("File is too large");
  if (!ALLOWED_TYPES.has(file.type)) throw new Error(`File type ${file.type} is not allowed`);
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(file.name)?.[0].toLowerCase() ?? "";
  return `${randomUUID()}${ext}`;
}

// Meta sidecar keeps the type with the file on disk; S3 stores it as ContentType.
function diskStorage(root: string): FileStorage {
  const restore: FileStorage["restore"] = async (schoolId, key, file) => {
    const target = join(root, path(schoolId, key));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.body);
    await writeFile(`${target}.type`, file.type);
  };
  return {
    restore,
    async remove(schoolId, key) {
      const target = join(root, path(schoolId, key));
      await Promise.all([rm(target, { force: true }), rm(`${target}.type`, { force: true })]);
    },
    async put(schoolId, file) {
      const key = validate(file);
      await restore(schoolId, key, file);
      return { key };
    },
    async get(schoolId, key) {
      if (!isKey(schoolId, key)) return undefined;
      const target = join(root, path(schoolId, key));
      try {
        const [body, type] = await Promise.all([
          readFile(target),
          readFile(`${target}.type`, "utf8"),
        ]);
        return { type, body: new Uint8Array(body) };
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async list(schoolId) {
      try {
        const names = await readdir(dirname(join(root, path(schoolId, "x"))));
        return names.filter((n) => !n.endsWith(".type")).toSorted();
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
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
        Body: file.body,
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
      const key = validate(file);
      await restore(schoolId, key, file);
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
          body: out.Body ? await out.Body.transformToByteArray() : new Uint8Array(),
        };
      } catch (error) {
        if (error instanceof NoSuchKey) return undefined;
        throw error;
      }
    },
    async list(schoolId) {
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
        for (const o of out.Contents ?? []) if (o.Key) keys.push(o.Key.slice(schoolId.length + 1));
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
        ...(env.S3_ENDPOINT && { endpoint: env.S3_ENDPOINT, forcePathStyle: true }),
      }),
    );
  }
  return diskStorage(env.FILE_STORAGE_DIR ?? "files");
}

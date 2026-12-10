// Local disk always runs. The S3 case needs an S3-compatible bucket: set S3_BUCKET (and S3_ENDPOINT,
// AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY for MinIO or R2).
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createStorage, type FileStorage } from "./storage.ts";

const pdf = new TextEncoder().encode("%PDF-1.7 fake report card");

function behavesLikeStorage(make: () => Promise<FileStorage>) {
  it("downloads what was uploaded, scoped to the school", async () => {
    const storage = await make();
    const { key } = await storage.put("school-a", {
      name: "report.pdf",
      type: "application/pdf",
      body: pdf,
    });
    const file = await storage.get("school-a", key);
    expect(file?.type).toBe("application/pdf");
    expect(new TextDecoder().decode(file?.body)).toBe("%PDF-1.7 fake report card");
    expect(await storage.get("school-b", key)).toBeUndefined();
  });

  it("refuses files that are too large or of an unsafe type", async () => {
    const storage = await make();
    const big = new Uint8Array(11 * 1024 * 1024);
    await expect(
      storage.put("school-a", { name: "a.pdf", type: "application/pdf", body: big }),
    ).rejects.toThrow(/too large/);
    await expect(
      storage.put("school-a", { name: "a.html", type: "text/html", body: pdf }),
    ).rejects.toThrow(/not allowed/);
  });

  it("finds no file for keys that try to leave the school's folder", async () => {
    const storage = await make();
    expect(await storage.get("school-a", "../school-b/x")).toBeUndefined();
  });
}

describe("local disk storage", () => {
  const dirs: string[] = [];
  afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
  behavesLikeStorage(async () => {
    const dir = await mkdtemp(join(tmpdir(), "school-os-files-"));
    dirs.push(dir);
    return createStorage({ FILE_STORAGE_DIR: dir });
  });

  it("reports a disk failure instead of a missing file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "school-os-files-"));
    dirs.push(dir);
    const storage = createStorage({ FILE_STORAGE_DIR: dir });
    await storage.put("school-a", { name: "a.pdf", type: "application/pdf", body: pdf });
    // A folder where the file should be: reading it fails, which must not look like "no such file".
    const [schoolDir = ""] = await readdir(dir);
    await mkdir(join(dir, schoolDir, "broken.pdf"));
    await writeFile(join(dir, schoolDir, "broken.pdf.type"), "application/pdf");
    await expect(storage.get("school-a", "broken.pdf")).rejects.toMatchObject({ code: "EISDIR" });
  });
});

// oxlint-disable-next-line no-restricted-properties -- S3 is optional; CI has no bucket, so skipping is correct here.
describe.skipIf(!process.env["S3_BUCKET"])("S3-compatible storage", () => {
  behavesLikeStorage(async () => createStorage(process.env));
});

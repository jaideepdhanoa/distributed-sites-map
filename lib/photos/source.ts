import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { driveToken } from "../pnl/driveFiles";
import { primeSnapshot, readGeneratedOptional } from "../snapshot/read";
import { MAX_PHOTO_BYTES, isPhotoName, resolvePhoto } from "./bytes";

async function readLocal(name: string): Promise<Buffer | null> {
  try {
    return await readFile(path.join(process.cwd(), "data", "generated", "photos", name));
  } catch {
    return null;
  }
}

export function indexedPhotoId(name: string, index: unknown): string | null {
  if (!isPhotoName(name) || !index || typeof index !== "object" || !Object.hasOwn(index, name)) return null;
  const fileId = (index as Record<string, unknown>)[name];
  if (typeof fileId !== "string" || !/^[\w-]{10,180}$/.test(fileId)) return null;
  const key = createHash("sha256").update(fileId).digest("hex").slice(0, 20);
  return name.split(".")[0] === key ? fileId : null;
}

async function readDrive(name: string): Promise<Buffer | null> {
  const account = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!account) return null;
  await primeSnapshot();
  const fileId = indexedPhotoId(name, readGeneratedOptional("photo-sources.json"));
  if (!fileId) return null;
  const response = await fetch("https://www.googleapis.com/drive/v3/files/" + fileId + "?alt=media&supportsAllDrives=true", {
    headers: { Authorization: "Bearer " + await driveToken(account) },
    signal: AbortSignal.timeout(12000),
    cache: "no-store",
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_PHOTO_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, length);
    length += value.byteLength;
    if (length > MAX_PHOTO_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

export async function sourcePhoto(name: string, privateOnly = false) {
  const hosted = process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview";
  const direct = await resolvePhoto(name, [readDrive]);
  if (direct) return { ...direct, source: "drive" };
  if (privateOnly) return null;
  const file = await resolvePhoto(name, [readLocal]);
  return file ? { ...file, source: hosted ? "deployment" : "local" } : null;
}

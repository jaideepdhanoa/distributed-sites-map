import { actionsEnabled, withSql } from "../actions/db";
import { storedPhotoStream } from "./store";
import { indexedPhotoId, readDrivePhoto } from "./drive";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { driveToken } from "../pnl/driveFiles";
import { currentSnapshotMeta, primeSnapshot, readGeneratedOptional } from "../snapshot/read";
import { isPhotoName, photoContentType, resolvePhoto } from "./bytes";

async function readLocal(name: string): Promise<Buffer | null> {
  try {
    return await readFile(path.join(process.cwd(), "data", "generated", "photos", name));
  } catch {
    return null;
  }
}

export { indexedPhotoId } from "./drive";

async function readDrive(name: string): Promise<Buffer | null> {
  const account = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!account) return null;
  await primeSnapshot();
  const fileId = indexedPhotoId(name, readGeneratedOptional("photo-sources.json"));
  return fileId ? readDrivePhoto(fileId, await driveToken(account)) : null;
}

async function readDatabase(name: string): Promise<ReadableStream<Uint8Array> | null> {
  if (!actionsEnabled()) return null;
  await primeSnapshot();
  const revision = currentSnapshotMeta();
  return revision ? storedPhotoStream(withSql, revision.id, name) : null;
}

function bufferedPhotoStream(body: Buffer): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      const chunk = body.subarray(offset, offset + 256 * 1024);
      offset += chunk.length;
      controller.enqueue(chunk);
      if (offset === body.length) controller.close();
    },
  }, { highWaterMark: 0 });
}

export async function sourcePhotoStream(name: string, privateOnly = false) {
  if (!isPhotoName(name)) return null;
  const hosted = process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview";
  const stored = await readDatabase(name).catch(() => null);
  if (stored) return { stream: stored, contentType: photoContentType(name), source: "database" };
  const direct = await resolvePhoto(name, [readDrive]);
  if (direct) return { stream: bufferedPhotoStream(direct.body), contentType: direct.contentType, source: "drive" };
  if (privateOnly) return null;
  const file = await resolvePhoto(name, [readLocal]);
  return file ? { stream: bufferedPhotoStream(file.body), contentType: file.contentType, source: hosted ? "deployment" : "local" } : null;
}

/** The layout editor needs an entire image for its existing decoder. */
export async function sourcePhoto(name: string, privateOnly = false) {
  const result = await sourcePhotoStream(name, privateOnly);
  if (!result) return null;
  const body = Buffer.from(await new Response(result.stream).arrayBuffer());
  return { body, contentType: result.contentType, source: result.source };
}

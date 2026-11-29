import { actionsEnabled, withSql } from "../actions/db";
import { photoValidators, readStoredPhoto } from "./store";
import { createHash } from "node:crypto";
import { indexedPhotoId, readDrivePhoto } from "./drive";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { driveToken } from "../pnl/driveFiles";
import { currentSnapshotMeta, hostedSnapshotRequired, primeSnapshot, readGeneratedOptional } from "../snapshot/read";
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

async function readDatabase(name: string, validators: string[]) {
  if (!actionsEnabled()) return null;
  await primeSnapshot();
  const revision = currentSnapshotMeta();
  return revision ? readStoredPhoto(withSql, revision.id, name, validators) : null;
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

export async function sourcePhotoStream(name: string, privateOnly = false, ifNoneMatch: string | null = null) {
  if (!isPhotoName(name)) return null;
  const validators = photoValidators(privateOnly ? null : ifNoneMatch);
  const stored = await readDatabase(name, validators).catch(() => null);
  if (stored) return { ...stored, contentType: photoContentType(name), source: "database" };
  if (hostedSnapshotRequired() || privateOnly) return null;
  const direct = await resolvePhoto(name, [readDrive]);
  const fallback = direct ?? await resolvePhoto(name, [readLocal]);
  if (!fallback) return null;
  const sha256 = createHash("sha256").update(fallback.body).digest("hex");
  const matched = validators.includes("*") || validators.includes(sha256);
  return { sha256, stream: matched ? null : bufferedPhotoStream(fallback.body), contentType: fallback.contentType, source: direct ? "drive" : "local" };
}

/** The layout editor needs an entire image for its existing decoder. */
export async function sourcePhoto(name: string, privateOnly = false) {
  const result = await sourcePhotoStream(name, privateOnly);
  if (!result?.stream) return null;
  const body = Buffer.from(await new Response(result.stream).arrayBuffer());
  return { body, contentType: result.contentType, source: result.source };
}

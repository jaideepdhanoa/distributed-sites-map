import { createHash } from "node:crypto";
import { MAX_PHOTO_BYTES, isPhotoName } from "./bytes";

export function indexedPhotoId(name: string, index: unknown): string | null {
  if (!isPhotoName(name) || !index || typeof index !== "object" || !Object.hasOwn(index, name)) return null;
  const fileId = (index as Record<string, unknown>)[name];
  if (typeof fileId !== "string" || !/^[\w-]{10,180}$/.test(fileId)) return null;
  const key = createHash("sha256").update(fileId).digest("hex").slice(0, 20);
  return name.split(".")[0] === key ? fileId : null;
}

export async function readDrivePhoto(fileId: string, token: string): Promise<Buffer | null> {
  const response = await fetch("https://www.googleapis.com/drive/v3/files/" + fileId + "?alt=media&supportsAllDrives=true", {
    headers: { Authorization: "Bearer " + token },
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

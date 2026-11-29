import { createHash } from "node:crypto";
import type { Sql } from "../lib/actions/db";
import { MAX_PHOTO_BYTES, photoContentType, referencedPhotoNames } from "../lib/photos/bytes";
import { indexedPhotoId, readDrivePhoto } from "../lib/photos/drive";
import { storePhoto, type PhotoRef } from "../lib/photos/store";
import { driveToken } from "../lib/pnl/driveFiles";
import type { SnapshotFileInput } from "../lib/snapshot/store";

export type PhotoMetadata = { name: string; fileId: string; bytes: number; md5: string; sha256?: string };

export function referencedSources(files: SnapshotFileInput[]): { name: string; fileId: string }[] {
  const index = files.find(f => f.name === "photo-sources.json");
  if (!index) throw new Error("Private photo index is not published.");
  const ids: unknown = JSON.parse(index.body);
  const names = referencedPhotoNames(files.filter(f => f.name !== "workbook-build-state.json"));
  if (!names.length) throw new Error("Private photo references are missing.");
  return names.map(name => {
    const fileId = indexedPhotoId(name, ids);
    if (!fileId) throw new Error("Private photo index does not cover all referenced images.");
    return { name, fileId };
  });
}

export async function photoPlan(files: SnapshotFileInput[], account: string): Promise<PhotoMetadata[]> {
  const sources = referencedSources(files);
  await driveToken(account);
  const result: PhotoMetadata[] = [];
  let unavailable = 0;
  for (let i = 0; i < sources.length; i += 5) {
    const group = await Promise.allSettled(sources.slice(i, i + 5).map(async ({ name, fileId }) => {
      const token = await driveToken(account);
      const query = "?supportsAllDrives=true&fields=size,mimeType,md5Checksum,sha256Checksum,trashed";
      const url = "https://www.googleapis.com/drive/v3/files/" + fileId + query;
      const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(25000) });
      if (!response.ok) throw new Error("Metadata unavailable.");
      const meta = await response.json();
      const bytes = Number(meta.size);
      if (meta.trashed || !Number.isSafeInteger(bytes) || bytes < 12 || bytes > MAX_PHOTO_BYTES || meta.mimeType !== photoContentType(name) || !/^[a-f0-9]{32}$/.test(meta.md5Checksum)) {
        throw new Error("Invalid item metadata.");
      }
      const sha256 = /^[a-f0-9]{64}$/.test(meta.sha256Checksum) ? String(meta.sha256Checksum) : undefined;
      return { name, fileId, bytes, md5: String(meta.md5Checksum), sha256 };
    }));
    for (const row of group) {
      if (row.status === "fulfilled") result.push(row.value);
      else unavailable++;
    }
  }
  if (unavailable) throw new Error("Private photo metadata unavailable for " + unavailable + " of " + sources.length + " references.");
  return result;
}

export function summarizePlan(plan: PhotoMetadata[]) {
  const digest = createHash("sha256").update("snapshot-photo-plan-v1\0");
  const unique = new Map<string, number>();
  let sourceBytes = 0;
  for (const p of plan) {
    digest.update(JSON.stringify([p.name, p.md5, p.sha256 ?? "", p.bytes])).update("\0");
    unique.set(p.sha256 ?? p.name, p.bytes);
    sourceBytes += p.bytes;
  }
  return { references: plan.length, sourceBytes, maximumUniqueBytes: [...unique.values()].reduce((sum, n) => sum + n, 0), planDigest: digest.digest("hex") };
}

export async function stagePhotos(sql: Sql, plan: PhotoMetadata[], account: string): Promise<PhotoRef[]> {
  const refs: PhotoRef[] = [];
  for (const p of plan) {
    const known = p.sha256 && (await sql.query("SELECT 1 FROM snapshot_photo_blobs WHERE sha256=$1 AND bytes=$2", [p.sha256, p.bytes])).rows.length > 0;
    if (known && p.sha256) {
      refs.push({ name: p.name, sha256: p.sha256 });
      continue;
    }
    const body = await readDrivePhoto(p.fileId, await driveToken(account));
    if (!body) throw new Error("Private image transfer is incomplete.");
    refs.push({ name: p.name, sha256: await storePhoto(sql, body, p) });
  }
  return refs;
}

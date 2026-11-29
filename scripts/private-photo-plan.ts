import { readLivePhotoEvidence, type LivePhotoEvidence } from "./live-photo-evidence";
import { createHash } from "node:crypto";
import type { Sql } from "../lib/actions/db";
import { MAX_PHOTO_BYTES, photoContentType, referencedPhotoNames } from "../lib/photos/bytes";
import { indexedPhotoId, readDrivePhoto } from "../lib/photos/drive";
import { storePhoto, type PhotoRef } from "../lib/photos/store";
import { driveToken } from "../lib/pnl/driveFiles";
import type { SnapshotFileInput } from "../lib/snapshot/store";

export type PhotoMetadata = { name: string; fileId: string; bytes: number; md5: string; sha256?: string };

export function referencedSources(files: SnapshotFileInput[], live: LivePhotoEvidence = { names: [], sourceIds: {} }): { name: string; fileId: string }[] {
  const index = files.find(f => f.name === "photo-sources.json");
  if (!index) throw new Error("Private photo index is not published.");
  const ids: unknown = JSON.parse(index.body);
  const snapshot = referencedPhotoNames(files.filter(f => f.name !== "workbook-build-state.json"));
  const names = [...new Set([...snapshot, ...live.names])].sort();
  if (!names.length) throw new Error("Private photo references are missing.");
  const result: { name: string; fileId: string }[] = [];
  for (const name of names) {
    const fileId = indexedPhotoId(name, ids) ?? indexedPhotoId(name, live.sourceIds);
    if (fileId) result.push({ name, fileId });
  }
  if (result.length !== names.length) throw new Error("Private photo index does not cover all referenced images. Missing: " + (names.length - result.length) + ".");
  return result;
}

export async function photoPlan(files: SnapshotFileInput[], account: string): Promise<PhotoMetadata[]> {
  const sources = referencedSources(files, await readLivePhotoEvidence());
  await driveToken(account);
  const result: PhotoMetadata[] = [];
  const failures: Record<string, number> = {};
  for (let i = 0; i < sources.length; i += 5) {
    const group = await Promise.allSettled(sources.slice(i, i + 5).map(async ({ name, fileId }) => {
      const token = await driveToken(account);
      const query = "?supportsAllDrives=true&fields=size,mimeType,md5Checksum,sha256Checksum,trashed";
      const url = "https://www.googleapis.com/drive/v3/files/" + fileId + query;
      const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(25000) });
      if (response.status === 401 || response.status === 403) throw new Error("access_denied");
      // Drive can return the same 404 for a nonexistent file and a hidden one.
      if (response.status === 404) throw new Error("missing_or_unshared");
      if (!response.ok) throw new Error("provider_unavailable");
      const meta = await response.json();
      const bytes = Number(meta.size);
      if (meta.trashed) throw new Error("trashed");
      if (!Number.isSafeInteger(bytes) || bytes < 12 || bytes > MAX_PHOTO_BYTES || meta.mimeType !== photoContentType(name) || !/^[a-f0-9]{32}$/.test(meta.md5Checksum)) {
        throw new Error("invalid_metadata");
      }
      const sha256 = /^[a-f0-9]{64}$/.test(meta.sha256Checksum) ? String(meta.sha256Checksum) : undefined;
      return { name, fileId, bytes, md5: String(meta.md5Checksum), sha256 };
    }));
    for (const row of group) {
      if (row.status === "fulfilled") result.push(row.value);
      else {
        const reason = row.reason instanceof Error ? row.reason.message : "";
        const code = ["access_denied", "missing_or_unshared", "trashed", "invalid_metadata"].includes(reason) ? reason : "provider_unavailable";
        failures[code] = (failures[code] || 0) + 1;
      }
    }
  }
  if (Object.keys(failures).length) {
    console.error("Private photo metadata issue counts " + JSON.stringify(failures));
    throw new Error("Private photo metadata verification is incomplete.");
  }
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

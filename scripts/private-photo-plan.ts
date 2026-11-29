import { readLivePhotoEvidence, type LivePhotoEvidence } from "./live-photo-evidence";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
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

/** Metadata requests use a short bounded retry for transient provider failures. */
export async function driveMetadataResponse(
  request: () => Promise<Response>,
  wait: (ms: number) => Promise<void> = ms => sleep(ms),
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let retryAfter = 0;
    try {
      const result = await request();
      const retryable = result.status === 408 || result.status === 429 || result.status >= 500;
      if (!retryable || attempt === 2) return result;
      const header = result.headers.get("retry-after") || "";
      retryAfter = /^\d+$/.test(header) ? Number(header) * 1000 : (Date.parse(header) - Date.now()) || 0;
      await result.body?.cancel();
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await wait(Math.min(5000, Math.max(250 * 2 ** attempt, retryAfter)));
  }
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
      const response = await driveMetadataResponse(() => fetch(url, {
        headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(25000),
      }));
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
  // Source checksums are enough to reuse verified blobs, including those staged by
  // an interrupted run. If MD5 is the only provider checksum, require a unique
  // stored SHA-256 for that size and MD5; resolve any ambiguity from the source.
  const stored = await sql.query<{ sha256: string; md5: string; bytes: number }>(
    "SELECT sha256,md5,bytes FROM snapshot_photo_blobs WHERE sha256=ANY($1::text[]) OR md5=ANY($2::text[])",
    [plan.flatMap(photo => photo.sha256 ? [photo.sha256] : []), plan.filter(photo => !photo.sha256).map(photo => photo.md5)],
  );
  const bySha = new Map<string, { sha256: string; md5: string; bytes: number }>();
  const weak = new Map<string, string | null>();
  const remember = (sha: string, md5: string, bytes: number) => {
    bySha.set(sha, { sha256: sha, md5, bytes });
    const key = md5 + ":" + bytes;
    weak.set(key, !weak.has(key) || weak.get(key) === sha ? sha : null);
  };
  for (const row of stored.rows) remember(row.sha256, row.md5, row.bytes);
  for (const p of plan) {
    const sha = p.sha256 ?? weak.get(p.md5 + ":" + p.bytes);
    const known = sha && bySha.get(sha);
    if (known && known.bytes === p.bytes && known.md5 === p.md5) {
      refs.push({ name: p.name, sha256: known.sha256 });
      continue;
    }
    const body = await readDrivePhoto(p.fileId, await driveToken(account));
    if (!body) throw new Error("Private image transfer is incomplete.");
    const digest = await storePhoto(sql, body, p);
    remember(digest, p.md5, p.bytes);
    refs.push({ name: p.name, sha256: digest });
  }
  return refs;
}

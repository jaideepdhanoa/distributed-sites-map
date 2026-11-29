import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Sql } from "../lib/actions/db";
import { photoStoreEnabled } from "../lib/photos/store";
import { liveContentHash, selectLive } from "../lib/snapshot/store";
import type { PhotoMetadata } from "./private-photo-plan";

export type PreparedRevision = { textHash: string; photos: PhotoMetadata[] | null };

export async function prepareRevision(sql: Sql, textHash: string, readPhotos: () => Promise<PhotoMetadata[]>): Promise<PreparedRevision> {
  const photos = await photoStoreEnabled(sql) ? await readPhotos() : null;
  if (photos && !photos.length) throw new Error("Private photo references are missing.");
  return { textHash, photos };
}

export function saveRevision(path: string, revision: PreparedRevision): void {
  const temporary = path + ".partial";
  writeFileSync(temporary, JSON.stringify(revision), { mode: 0o600 });
  renameSync(temporary, path);
}

export function readRevision(path: string, textHash: string): PreparedRevision {
  const revision: PreparedRevision = JSON.parse(readFileSync(path, "utf8"));
  if (revision.textHash !== textHash || (revision.photos !== null && (!Array.isArray(revision.photos) || !revision.photos.length))) {
    throw new Error("The protected build changed after the revision check.");
  }
  return revision;
}

type StoredPhotoMetadata = { name: string; sha256: string; md5: string; bytes: number };

async function photosMatch(sql: Sql, id: string, photos: PhotoMetadata[]): Promise<boolean> {
  const records = await sql.query<StoredPhotoMetadata>(
    `SELECT r.name,r.sha256,b.md5,b.bytes
     FROM snapshot_photo_refs r JOIN snapshot_photo_blobs b ON b.sha256=r.sha256
     WHERE r.snapshot_id=$1`, [id],
  );
  const byName = new Map(records.rows.map(row => [row.name, row]));
  if (byName.size !== photos.length) return false;
  return photos.every(photo => {
    const row = byName.get(photo.name);
    return row?.bytes === photo.bytes && row.md5 === photo.md5 && (!photo.sha256 || row.sha256 === photo.sha256);
  });
}

/** The text and photo manifest must belong to the same live revision, including after a rollback. */
export async function compareLiveRevision(sql: Sql, expected: PreparedRevision, expectedId?: string): Promise<{ unchanged: boolean; textMatches: boolean }> {
  await sql.exec("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const live = await selectLive(sql);
    const enabled = await photoStoreEnabled(sql);
    if (enabled !== (expected.photos !== null)) throw new Error("Private photo storage activation changed during comparison.");
    const textMatches = !!live && await liveContentHash(sql) === expected.textHash;
    const unchanged = !!live && (!expectedId || live.id === expectedId) && textMatches
      && (expected.photos === null || await photosMatch(sql, live.id, expected.photos));
    await sql.exec("COMMIT");
    return { unchanged, textMatches };
  } catch (error) {
    await sql.exec("ROLLBACK");
    throw error;
  }
}

import { createHash } from "node:crypto";
import type { Sql } from "../actions/db";
import { MAX_PHOTO_BYTES, isPhotoName, looksLikeImage } from "./bytes";

export type PhotoRef = { name: string; sha256: string };

export async function photoStoreEnabled(sql: Sql): Promise<boolean> {
  const { rows } = await sql.query<{ table_name: string | null }>("SELECT to_regclass('public.snapshot_photo_refs') AS table_name");
  if (!rows[0]?.table_name) return false;
  const flag = await sql.query<{ enabled: boolean }>("SELECT EXISTS (SELECT 1 FROM snapshot_photo_refs) AS enabled");
  return flag.rows[0]?.enabled === true;
}

export async function storePhoto(sql: Sql, body: Buffer, expected: { bytes: number; md5: string; sha256?: string }): Promise<string> {
  if (expected.bytes !== body.length || !looksLikeImage(body)) throw new Error("Private image size or format failed verification.");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const md5 = createHash("md5").update(body).digest("hex");
  if (md5 !== expected.md5 || (expected.sha256 && sha256 !== expected.sha256)) throw new Error("Private image checksum failed verification.");
  await sql.query(`INSERT INTO snapshot_photo_blobs (sha256,md5,bytes,content) VALUES ($1,$2,$3,$4)
    ON CONFLICT (sha256) DO NOTHING`, [sha256, md5, body.length, body]);
  return sha256;
}

export async function attachSnapshotPhotos(sql: Sql, id: string, refs: PhotoRef[]): Promise<void> {
  if (!refs.length || refs.some(r => !isPhotoName(r.name) || !/^[a-f0-9]{64}$/.test(r.sha256))) throw new Error("Invalid private photo manifest.");
  await sql.query(`INSERT INTO snapshot_photo_refs (snapshot_id,name,sha256)
    SELECT $1,v.name,v.sha256 FROM jsonb_to_recordset($2::jsonb) AS v(name text,sha256 text)
    ON CONFLICT (snapshot_id,name) DO UPDATE SET sha256=EXCLUDED.sha256`, [id, JSON.stringify(refs)]);
  await sql.query("DELETE FROM snapshot_photo_refs WHERE snapshot_id=$1 AND NOT (name=ANY($2::text[]))", [id, refs.map(r => r.name)]);
  // Keep the archived revision serving immediately before this one for rollback.
  // Staged bytes survive interruptions for a day and retry without a second transfer.
  await sql.query(`DELETE FROM snapshot_photo_refs WHERE snapshot_id<>$1 AND snapshot_id NOT IN (
    SELECT id FROM snapshots WHERE id<>$1 AND status IN ('live','archived') ORDER BY (status='live') DESC,created_at DESC,id DESC LIMIT 1
  )`, [id]);
  await sql.query(`DELETE FROM snapshot_photo_blobs b WHERE b.created_at < now() - interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM snapshot_photo_refs r WHERE r.sha256=b.sha256)`);
}

const PHOTO_CHUNK = 256 * 1024;
type RunRead = <T>(read: (sql: Sql) => Promise<T>) => Promise<T>;

/** Release each pooled client after its bounded slice, including when a browser disconnects. */
export async function storedPhotoStream(run: RunRead, snapshotId: string, name: string): Promise<ReadableStream<Uint8Array> | null> {
  if (!isPhotoName(name)) return null;
  const { rows } = await run(sql => sql.query<{ chunk: Buffer; bytes: number; sha256: string }>(
    `SELECT substring(b.content FROM 1 FOR $3) AS chunk,b.bytes,b.sha256 FROM snapshot_photo_refs r
     JOIN snapshot_photo_blobs b ON b.sha256=r.sha256 WHERE r.snapshot_id=$1 AND r.name=$2`, [snapshotId, name, PHOTO_CHUNK],
  ));
  const item = rows[0];
  if (!item || item.bytes > MAX_PHOTO_BYTES || !looksLikeImage(Buffer.from(item.chunk))) return null;
  const hash = createHash("sha256");
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const length = Math.min(PHOTO_CHUNK, item.bytes - offset);
      const raw = offset === 0 ? item.chunk : (await run(sql => sql.query<{ chunk: Buffer }>(
        "SELECT substring(content FROM $2 FOR $3) AS chunk FROM snapshot_photo_blobs WHERE sha256=$1",
        [item.sha256, offset + 1, length],
      ))).rows[0]?.chunk;
      if (!raw || raw.length !== length) throw new Error("Private image transfer is incomplete.");
      hash.update(raw);
      offset += raw.length;
      if (offset === item.bytes && hash.digest("hex") !== item.sha256) throw new Error("Private image checksum failed verification.");
      controller.enqueue(raw);
      if (offset === item.bytes) controller.close();
    },
  }, { highWaterMark: 0 });
}

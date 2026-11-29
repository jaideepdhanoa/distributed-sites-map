-- The sync runner writes image bytes. The signed-in site reads one named image.
CREATE TABLE IF NOT EXISTS snapshot_photo_blobs (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  md5 text NOT NULL CHECK (md5 ~ '^[a-f0-9]{32}$'),
  bytes integer NOT NULL CHECK (bytes BETWEEN 12 AND 8388608),
  content bytea NOT NULL CHECK (octet_length(content) = bytes),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Already-encoded images stay sliceable without decompressing an entire TOAST value.
ALTER TABLE snapshot_photo_blobs ALTER COLUMN content SET STORAGE EXTERNAL;
CREATE INDEX IF NOT EXISTS snapshot_photo_md5_idx ON snapshot_photo_blobs (md5, bytes);
CREATE TABLE IF NOT EXISTS snapshot_photo_refs (
  snapshot_id text NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (name ~ '^[a-f0-9]{20}\.(jpg|jpeg|png|gif|webp)$'),
  sha256 text NOT NULL REFERENCES snapshot_photo_blobs(sha256),
  PRIMARY KEY (snapshot_id, name)
);
CREATE INDEX IF NOT EXISTS snapshot_photo_ref_digest_idx ON snapshot_photo_refs (sha256);

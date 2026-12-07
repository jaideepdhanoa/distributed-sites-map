-- Custodian desk research is separate from reviewer findings. Reads recheck the
-- current referral binding, property version and any cited document permissions.
CREATE TABLE acq_depot_desk_assessments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  site_version integer NOT NULL,
  source_system text NOT NULL,
  source_key text NOT NULL,
  source_revision text NOT NULL,
  source_epoch bigint NOT NULL,
  record_hash text NOT NULL CHECK (record_hash ~ '^[0-9a-f]{64}$'),
  assessment jsonb,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(source_system, source_key, source_revision)
    REFERENCES acq_observations(source_system, source_key, revision)
);
CREATE INDEX acq_depot_desk_by_source ON acq_depot_desk_assessments
  (site_id, site_version, source_system, source_key, source_revision, source_epoch, id DESC);

-- Reader identity is established by the authenticated custodian after inspecting
-- the native workbook permission, independently of private acquisition membership.
CREATE TABLE acq_depot_desk_readers (
  resource_hash text NOT NULL, reader_hash text NOT NULL, permission_snapshot_hash text NOT NULL,
  checked_at timestamptz NOT NULL, allowed boolean NOT NULL,
  PRIMARY KEY(resource_hash, reader_hash)
);

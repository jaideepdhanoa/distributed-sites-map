-- The worker screens current observations locally before any external lookup.
CREATE TABLE acq_location_jobs (
  site_id uuid PRIMARY KEY REFERENCES acq_sites(id),
  due_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  approved_address_hash text CHECK(approved_address_hash ~ '^[a-f0-9]{64}$'),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0)
);
CREATE TABLE acq_location_lookups (
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  address_hash text NOT NULL,
  state text NOT NULL CHECK(state IN ('matched','ambiguous')),
  latitude double precision,
  longitude double precision,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(site_id,address_hash),
  CHECK((state='matched' AND latitude IS NOT NULL AND longitude IS NOT NULL
         AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
        OR (state='ambiguous' AND latitude IS NULL AND longitude IS NULL))
);
CREATE INDEX acq_location_jobs_due ON acq_location_jobs(due_at);
CREATE FUNCTION enqueue_acq_location() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO acq_location_jobs(site_id) VALUES(NEW.site_id)
  ON CONFLICT(site_id) DO UPDATE SET due_at=now(),lease_id=NULL,attempts=0,approved_address_hash=NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER acq_location_changed AFTER UPDATE OF current_revision ON acq_sources
FOR EACH ROW WHEN (OLD.current_revision IS DISTINCT FROM NEW.current_revision)
EXECUTE FUNCTION enqueue_acq_location();

-- Screen existing current sites through the same eligibility and provenance
-- rules as new intake, without touching observations or source revisions.
INSERT INTO acq_location_jobs(site_id)
SELECT DISTINCT site_id FROM acq_sources WHERE current_revision IS NOT NULL
ON CONFLICT(site_id) DO NOTHING;

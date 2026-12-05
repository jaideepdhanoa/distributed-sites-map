-- The physical anchor can be shared by several acquisition referrals. Native
-- source IDs, enrichment and commercial decisions stay with their original records.
CREATE TABLE acq_property_places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  native_acquisition_id uuid UNIQUE REFERENCES acq_sites(id),
  distributed_anchor text UNIQUE,
  CHECK (num_nonnulls(native_acquisition_id,distributed_anchor)=1),
  CHECK (native_acquisition_id IS NULL OR id=native_acquisition_id)
);

-- A referral retains this native place for its entire lifetime. Confirming a
-- cross-program link selects a shared place, and removing it restores this one.
CREATE FUNCTION register_acquisition_place() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO acq_property_places(id,native_acquisition_id) VALUES (NEW.id,NEW.id);
  RETURN NEW;
END
$$;
CREATE TRIGGER register_acquisition_place AFTER INSERT ON acq_sites
  FOR EACH ROW EXECUTE FUNCTION register_acquisition_place();
INSERT INTO acq_property_places(id,native_acquisition_id) SELECT id,id FROM acq_sites;

-- Append only. The largest revision per referral determines its current link.
CREATE TABLE acq_property_links (
  acquisition_site_id uuid NOT NULL REFERENCES acq_sites(id),
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('link', 'unlink')),
  place_id uuid NOT NULL REFERENCES acq_property_places(id),
  distributed_site_id text NOT NULL,
  distributed_version integer NOT NULL CHECK (distributed_version > 0),
  identity_digest text NOT NULL,
  referral_digest text NOT NULL,
  acquisition_version integer NOT NULL CHECK (acquisition_version > 0),
  actor text NOT NULL,
  reason text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (acquisition_site_id, revision)
);
CREATE INDEX acq_property_links_place_idx ON acq_property_links (place_id, acquisition_site_id, revision DESC);

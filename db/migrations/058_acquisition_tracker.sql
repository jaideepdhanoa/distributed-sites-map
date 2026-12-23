-- Signed-in users inherit their existing application roles. A named override
-- may restrict, deny or explicitly expand tracker access only.
-- One monotonically increasing revision orders committed writes and changes
-- to access. Pollers can never skip an older transaction committing later.
CREATE TABLE acq_tracker_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT true,
  read_only boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
INSERT INTO acq_tracker_settings(id) VALUES (1);

CREATE TABLE acq_tracker_grants (
  username text PRIMARY KEY CHECK (length(btrim(username)) > 0),
  role text NOT NULL CHECK (role IN ('viewer','editor','admin','denied'))
);

CREATE FUNCTION acq_tracker_access_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'acq_tracker_settings' THEN
    NEW.revision := OLD.revision + 1;
    RETURN NEW;
  END IF;
  UPDATE acq_tracker_settings SET revision = revision + 1 WHERE id = 1;
  RETURN NULL;
END;
$$;
CREATE TRIGGER acq_tracker_setting_changed
  BEFORE UPDATE OF enabled, read_only ON acq_tracker_settings
  FOR EACH ROW EXECUTE FUNCTION acq_tracker_access_changed();
CREATE TRIGGER acq_tracker_grant_changed
  AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON acq_tracker_grants
  FOR EACH STATEMENT EXECUTE FUNCTION acq_tracker_access_changed();

-- UUIDs for sites and groups; deterministic market/measure keys for demand.
-- Monthly values have their own keys and revisions, including deliberate nulls.
CREATE TABLE acq_tracker_rows (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('site','group','demand')),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
  versions jsonb NOT NULL CHECK (jsonb_typeof(versions) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE acq_tracker_imports (
  batch_hash text PRIMARY KEY,
  revision integer NOT NULL UNIQUE,
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE acq_tracker_events (
  row_id text NOT NULL REFERENCES acq_tracker_rows(id),
  revision integer NOT NULL CHECK (revision > 0),
  actor text NOT NULL,
  before_fields jsonb NOT NULL,
  after_fields jsonb NOT NULL,
  reason text,
  batch_hash text REFERENCES acq_tracker_imports(batch_hash),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(row_id,revision)
);
CREATE INDEX acq_tracker_events_revision ON acq_tracker_events(revision);

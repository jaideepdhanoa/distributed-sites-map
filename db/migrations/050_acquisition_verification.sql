CREATE TABLE IF NOT EXISTS acq_property_verifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  audience text NOT NULL,
  site_version integer NOT NULL CHECK (site_version > 0),
  intended_use text NOT NULL,
  criterion text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  payload jsonb NOT NULL,
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id,audience,intended_use,criterion,revision)
);
CREATE INDEX IF NOT EXISTS acq_property_verifications_history
  ON acq_property_verifications (site_id,intended_use,id DESC);

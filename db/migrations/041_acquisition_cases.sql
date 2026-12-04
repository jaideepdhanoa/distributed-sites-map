CREATE TABLE IF NOT EXISTS acq_cases (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  name text NOT NULL,
  proposed_use text NOT NULL,
  transaction_route text NOT NULL,
  created_by text NOT NULL,
  version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS acq_cases_site_idx ON acq_cases(site_id, created_at);
CREATE TABLE IF NOT EXISTS acq_case_events (
  case_id uuid NOT NULL REFERENCES acq_cases(id),
  revision integer NOT NULL,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, revision)
);

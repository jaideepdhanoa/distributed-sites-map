-- Historical rows stay outside the decision queue. A link records the basis
-- for considering two rows together and never establishes property ownership.
CREATE TABLE acq_sheet_history (
  evidence_id text PRIMARY KEY,
  source_key text NOT NULL,
  revision text NOT NULL,
  kind text NOT NULL,
  source_url text NOT NULL,
  observed_at timestamptz NOT NULL,
  fields jsonb NOT NULL
);

CREATE TABLE acq_sheet_history_links (
  evidence_id text NOT NULL REFERENCES acq_sheet_history(evidence_id),
  source_system text NOT NULL DEFAULT 'sheets' CHECK (source_system='sheets'),
  source_key text NOT NULL,
  match text NOT NULL CHECK (match IN ('unique-address-match','multiple-address-matches')),
  PRIMARY KEY (evidence_id,source_key),
  FOREIGN KEY (source_system,source_key) REFERENCES acq_sources(source_system,source_key)
);
CREATE INDEX acq_sheet_history_by_source ON acq_sheet_history_links(source_key);

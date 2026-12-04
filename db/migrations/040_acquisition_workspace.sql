-- The acquisition workspace has its own namespace. Its sources do not enter the
-- distributed-site snapshot, search index, financials or workbook mirror.
CREATE TABLE acq_sites (
  id uuid PRIMARY KEY,
  identity_key text NOT NULL UNIQUE,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  summary_version integer NOT NULL DEFAULT 0 CHECK (summary_version >= 0),
  summary_created_at timestamptz,
  summary_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE acq_sources (
  source_system text NOT NULL CHECK (source_system IN ('sheets', 'asana', 'gmail', 'manual')),
  source_key text NOT NULL,
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  current_revision text,
  current_source_at timestamptz,
  PRIMARY KEY (source_system, source_key)
);
CREATE INDEX acq_sources_by_site ON acq_sources(site_id);

-- Summary readers query only this projection. An edit to a private observation
-- must not move its public timestamp, version, source count or ordering.
CREATE TABLE acq_source_summaries (
  source_system text NOT NULL,
  source_key text NOT NULL,
  public_id uuid NOT NULL UNIQUE,
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  payload jsonb NOT NULL,
  summary_version integer NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_system, source_key),
  FOREIGN KEY(source_system,source_key) REFERENCES acq_sources(source_system,source_key)
);
CREATE INDEX acq_source_summaries_by_site ON acq_source_summaries(site_id);

CREATE TABLE acq_observations (
  source_system text NOT NULL,
  source_key text NOT NULL,
  revision text NOT NULL,
  site_version integer NOT NULL CHECK (site_version > 0),
  payload jsonb NOT NULL,
  content_hash text NOT NULL,
  actor text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_system, source_key, revision),
  FOREIGN KEY (source_system, source_key) REFERENCES acq_sources(source_system, source_key)
);
ALTER TABLE acq_sources ADD CONSTRAINT acq_sources_current_observation
  FOREIGN KEY (source_system, source_key, current_revision)
  REFERENCES acq_observations(source_system, source_key, revision);

CREATE TABLE acq_decisions (
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  version integer NOT NULL CHECK (version > 0),
  decision text NOT NULL CHECK (decision IN ('pursue', 'hold', 'pass')),
  reason text NOT NULL,
  owner text,
  next_step text,
  due_date date,
  actor text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(site_id, version)
);

CREATE TABLE acq_receipts (
  actor text NOT NULL,
  operation text NOT NULL,
  request_key text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor, operation, request_key)
);

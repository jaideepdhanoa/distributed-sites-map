-- A reviewer releases an exact set of dated readings to a single eligible project.
-- The current link, current evidence and project lineage are rechecked on each read.
CREATE TABLE acq_project_readings (
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  project_key text NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  link_revision integer NOT NULL,
  selections jsonb NOT NULL CHECK (jsonb_typeof(selections)='array'),
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (site_id,project_key,revision),
  FOREIGN KEY (site_id,link_revision) REFERENCES acq_property_links(acquisition_site_id,revision)
);

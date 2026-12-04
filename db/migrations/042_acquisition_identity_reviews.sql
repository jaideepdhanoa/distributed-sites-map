-- A relationship annotation preserves both opportunities and their independent acquisition histories.
CREATE TABLE IF NOT EXISTS acq_identity_reviews (
  left_site uuid NOT NULL REFERENCES acq_sites(id),
  right_site uuid NOT NULL REFERENCES acq_sites(id),
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('set','reverse')),
  previous_relation text CHECK (previous_relation IN ('possible','same_place','distinct')),
  relation text CHECK (relation IN ('possible','same_place','distinct')),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (left_site,right_site,revision),
  CHECK (left_site < right_site),
  CHECK (action = 'reverse' OR relation IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS acq_identity_reviews_right_idx ON acq_identity_reviews(right_site,left_site,revision);

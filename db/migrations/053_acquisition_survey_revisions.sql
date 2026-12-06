-- Full-source reviewers may group received versions of one specific offer.
-- Native observations, cases, grants, physical identities and photos stay on their original sites.
CREATE TABLE acq_survey_reviews (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  primary_id uuid NOT NULL REFERENCES acq_sites(id),
  incoming_id uuid NOT NULL REFERENCES acq_sites(id),
  predecessor_id uuid NOT NULL REFERENCES acq_sites(id),
  source_system text NOT NULL DEFAULT 'gmail' CHECK (source_system='gmail'),
  primary_key text NOT NULL, primary_revision text NOT NULL,
  incoming_key text NOT NULL, incoming_revision text NOT NULL,
  predecessor_key text NOT NULL, predecessor_revision text NOT NULL,
  incoming_version integer NOT NULL CHECK(incoming_version>0),
  kind text NOT NULL CHECK(kind IN ('repeat','correction')),
  changes jsonb NOT NULL CHECK(jsonb_typeof(changes)='array'),
  actor text NOT NULL, reason text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(primary_id<>incoming_id AND predecessor_id<>incoming_id),
  FOREIGN KEY(source_system,primary_key,primary_revision) REFERENCES acq_observations(source_system,source_key,revision),
  FOREIGN KEY(source_system,incoming_key,incoming_revision) REFERENCES acq_observations(source_system,source_key,revision),
  FOREIGN KEY(source_system,predecessor_key,predecessor_revision) REFERENCES acq_observations(source_system,source_key,revision)
);
CREATE INDEX acq_survey_by_primary ON acq_survey_reviews(primary_id,id DESC);
CREATE INDEX acq_survey_by_incoming ON acq_survey_reviews(incoming_id,id DESC);

CREATE TABLE acq_survey_withdrawals (
  review_id integer PRIMARY KEY REFERENCES acq_survey_reviews(id),
  actor text NOT NULL, reason text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE VIEW acq_survey_links AS
  SELECT r.* FROM acq_survey_reviews r WHERE NOT EXISTS
    (SELECT 1 FROM acq_survey_withdrawals w WHERE w.review_id=r.id);

-- An option with its own operational work must continue to appear independently.
-- Evaluate this on reads as well as writes, since cases and photos may arrive later.
CREATE VIEW acq_survey_independent_work AS
  SELECT site_id FROM acq_cases UNION ALL SELECT site_id FROM acq_decisions
  UNION ALL SELECT site_id FROM acq_source_summaries
  UNION ALL SELECT acquisition_site_id FROM acq_property_links
  UNION ALL SELECT site_id FROM acq_property_photos
  UNION ALL SELECT site_id FROM acq_property_verifications
  UNION ALL SELECT site_id FROM acq_project_readings
  UNION ALL SELECT site_id FROM acq_photo_reuse_events
  UNION ALL SELECT p.native_acquisition_id FROM acq_property_links l JOIN acq_property_places p ON p.id=l.place_id
    WHERE p.native_acquisition_id IS NOT NULL
  UNION ALL SELECT site_id FROM acq_location_jobs WHERE approved_address_hash IS NOT NULL
  -- Completed automatic lookups have the same shape as a requested lookup. Only a
  -- same-site receipt for this exact address fingerprint establishes a manual request.
  UNION ALL SELECT l.site_id FROM acq_location_lookups l WHERE EXISTS (
    SELECT 1 FROM acq_receipts r WHERE r.operation='location-request'
      AND r.request_hash=encode(sha256(convert_to('{"addressHash":"' || l.address_hash ||
        '","provider":"us-census","siteId":"' || l.site_id::text || '"}', 'UTF8')), 'hex'))
  UNION ALL SELECT left_site FROM acq_identity_reviews UNION ALL SELECT right_site FROM acq_identity_reviews;

CREATE VIEW acq_survey_safe_links AS
  WITH checked AS (
    SELECT l.*, bool_and(
      p.current_revision IS NOT DISTINCT FROM l.primary_revision AND i.current_revision IS NOT DISTINCT FROM l.incoming_revision
      AND v.version=l.incoming_version
      AND NOT EXISTS (SELECT 1 FROM acq_survey_independent_work w WHERE w.site_id=l.incoming_id)
    ) OVER (PARTITION BY l.primary_id) AS safe
    FROM acq_survey_links l JOIN acq_sites v ON v.id=l.incoming_id
    LEFT JOIN acq_sources p ON p.source_system='gmail' AND p.source_key=l.primary_key AND p.site_id=l.primary_id
    LEFT JOIN acq_sources i ON i.source_system='gmail' AND i.source_key=l.incoming_key AND i.site_id=l.incoming_id
  )
  SELECT * FROM checked WHERE safe;

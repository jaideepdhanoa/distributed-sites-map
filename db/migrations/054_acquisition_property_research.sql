-- Only a newly reviewed pair has a contemporaneous identity fingerprint.
ALTER TABLE acq_identity_reviews ADD COLUMN left_identity_digest text;
ALTER TABLE acq_identity_reviews ADD COLUMN right_identity_digest text;

-- Runs contain private source evidence. Public projections never read this payload.
CREATE TABLE acq_property_research_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  place_id uuid NOT NULL REFERENCES acq_property_places(id),
  member_ids uuid[] NOT NULL CHECK (cardinality(member_ids)>0),
  input_key text NOT NULL CHECK (length(input_key)=64),
  snapshot_key text NOT NULL,
  report jsonb NOT NULL CHECK (jsonb_typeof(report)='object'),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(place_id,input_key)
);

-- One dirty marker per referral. Multiple members can reference the same completed run.
CREATE TABLE acq_property_research_inputs (
  site_id uuid PRIMARY KEY REFERENCES acq_sites(id),
  version bigint NOT NULL DEFAULT 1,
  processed_version bigint NOT NULL DEFAULT 0 CHECK (processed_version>=0 AND processed_version<=version),
  run_id bigint REFERENCES acq_property_research_runs(id),
  project_run_id bigint REFERENCES acq_property_research_runs(id),
  project_input_key text,
  survey_key text NOT NULL DEFAULT '',
  target_digest text,
  due_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0)
);
CREATE INDEX acq_research_due ON acq_property_research_inputs(due_at,site_id) WHERE processed_version<version;
CREATE INDEX acq_research_previous_group ON acq_property_research_inputs(run_id);

-- The safety view can change when a reviewed option gains independent work or loses
-- its current binding. Capture that state at read and on every worker catch-up.
CREATE VIEW acq_research_eligible_referrals AS
  SELECT DISTINCT s.site_id FROM acq_sources s JOIN acq_observations o
    ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    WHERE o.payload->>'recordKind' IN ('lead','unresolved');
CREATE VIEW acq_research_survey_state AS
  SELECT site_id, string_agg(id::text,',' ORDER BY id) AS key
    FROM acq_survey_safe_links s CROSS JOIN LATERAL
      (SELECT DISTINCT unnest(ARRAY[s.primary_id,s.incoming_id]) AS site_id) member
    GROUP BY site_id;
CREATE VIEW acq_research_current_targets AS
  SELECT acquisition_site_id AS site_id,distributed_site_id FROM
    (SELECT DISTINCT ON(acquisition_site_id) acquisition_site_id,distributed_site_id,action
       FROM acq_property_links ORDER BY acquisition_site_id,revision DESC) current_link
    WHERE action='link';

CREATE FUNCTION dirty_acq_property_research(changed uuid[]) RETURNS void LANGUAGE sql AS $$
  -- A split or corrected identity also invalidates the members remaining in the old group.
  WITH sources(site_id) AS (
    SELECT unnest(changed) UNION SELECT primary_id FROM acq_survey_reviews WHERE incoming_id=ANY(changed)
  )
  INSERT INTO acq_property_research_inputs AS q(site_id)
  SELECT affected.site_id FROM (
    SELECT site_id FROM sources
    UNION
    SELECT peer.site_id FROM acq_property_research_inputs old
      JOIN acq_property_research_inputs peer ON peer.run_id=old.run_id
      WHERE old.site_id IN (SELECT site_id FROM sources)
  ) affected WHERE EXISTS(SELECT FROM acq_research_eligible_referrals e WHERE e.site_id=affected.site_id)
    OR EXISTS(SELECT FROM acq_property_research_inputs q WHERE q.site_id=affected.site_id)
    ORDER BY affected.site_id
  ON CONFLICT(site_id) DO UPDATE SET version=q.version+1,due_at=now(),attempts=0;
$$;

CREATE FUNCTION queue_acq_property_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    PERFORM dirty_acq_property_research(ARRAY[OLD.site_id,NEW.site_id]);
  ELSE
    PERFORM dirty_acq_property_research(ARRAY[NEW.site_id]);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER acq_research_current_source AFTER UPDATE OF current_revision,site_id ON acq_sources
  FOR EACH ROW WHEN ((OLD.current_revision,OLD.site_id) IS DISTINCT FROM (NEW.current_revision,NEW.site_id))
  EXECUTE FUNCTION queue_acq_property_source();
CREATE TRIGGER acq_research_initial_source AFTER INSERT ON acq_sources
  FOR EACH ROW WHEN (NEW.current_revision IS NOT NULL) EXECUTE FUNCTION queue_acq_property_source();
CREATE TRIGGER acq_research_verified AFTER INSERT ON acq_property_verifications FOR EACH ROW EXECUTE FUNCTION queue_acq_property_source();
CREATE TRIGGER acq_research_photo AFTER INSERT ON acq_property_photos FOR EACH ROW EXECUTE FUNCTION queue_acq_property_source();
CREATE TRIGGER acq_research_location AFTER INSERT OR UPDATE ON acq_location_lookups FOR EACH ROW EXECUTE FUNCTION queue_acq_property_source();

CREATE FUNCTION queue_acq_property_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='acq_property_links' THEN
    PERFORM dirty_acq_property_research(ARRAY[NEW.acquisition_site_id]);
  ELSE
    PERFORM dirty_acq_property_research(ARRAY[NEW.left_site,NEW.right_site]);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER acq_research_link AFTER INSERT ON acq_property_links FOR EACH ROW EXECUTE FUNCTION queue_acq_property_identity();
CREATE TRIGGER acq_research_pair AFTER INSERT ON acq_identity_reviews FOR EACH ROW EXECUTE FUNCTION queue_acq_property_identity();

CREATE FUNCTION queue_acq_property_survey() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE endpoints uuid[];
BEGIN
  IF TG_TABLE_NAME='acq_survey_withdrawals' THEN
    SELECT ARRAY[primary_id,incoming_id] INTO endpoints FROM acq_survey_reviews WHERE id=NEW.review_id;
  ELSE
    endpoints := ARRAY[NEW.primary_id,NEW.incoming_id];
  END IF;
  PERFORM dirty_acq_property_research(endpoints);
  RETURN NEW;
END $$;
CREATE TRIGGER acq_research_survey AFTER INSERT ON acq_survey_reviews FOR EACH ROW EXECUTE FUNCTION queue_acq_property_survey();
CREATE TRIGGER acq_research_survey_undo AFTER INSERT ON acq_survey_withdrawals FOR EACH ROW EXECUTE FUNCTION queue_acq_property_survey();

-- Screen existing records through the same worker as future source revisions.
INSERT INTO acq_property_research_inputs(site_id)
  SELECT site_id FROM acq_research_eligible_referrals;

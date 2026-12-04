-- Requirements exist even when a market has no pursuit. Each date states the
-- cumulative target at that horizon. Human corrections and withdrawals append.
CREATE TABLE acq_market_requirements (
  id uuid PRIMARY KEY,
  market text NOT NULL,
  market_key text NOT NULL,
  use_label text NOT NULL,
  unit text NOT NULL,
  need_by date NOT NULL,
  UNIQUE (market_key,use_label,unit,need_by)
);
CREATE TABLE acq_market_requirement_events (
  requirement_id uuid NOT NULL REFERENCES acq_market_requirements(id),
  version integer NOT NULL CHECK(version > 0),
  payload jsonb NOT NULL,
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(requirement_id,version)
);
-- Each pursuit has one current capacity claim per use/unit. Revisions never
-- add incremental capacity. A checked requirement supplies its market and unit.
CREATE TABLE acq_pursuit_capacity_events (
  case_id uuid NOT NULL REFERENCES acq_cases(id),
  use_label text NOT NULL,
  unit text NOT NULL,
  version integer NOT NULL CHECK(version > 0),
  requirement_id uuid NOT NULL REFERENCES acq_market_requirements(id),
  payload jsonb NOT NULL,
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(case_id,use_label,unit,version)
);

-- Capacity relies on the revision that was actually active at a reporting cutoff.
-- A source can legitimately return from A to B to A without a new observation.
-- Capture these transitions transactionally with imports, including reactivations.
CREATE TABLE acq_capacity_source_bindings (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_system text NOT NULL,
  source_key text NOT NULL,
  revision text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(source_system,source_key,revision) REFERENCES acq_observations(source_system,source_key,revision)
);
CREATE INDEX acq_capacity_binding_asof ON acq_capacity_source_bindings(source_system,source_key,recorded_at DESC,sequence DESC);
CREATE FUNCTION acq_record_capacity_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO acq_capacity_source_bindings(source_system,source_key,revision)
  VALUES(NEW.source_system,NEW.source_key,NEW.current_revision);
  RETURN NEW;
END
$$;
CREATE TRIGGER acq_capacity_source_binding AFTER UPDATE OF current_revision ON acq_sources
FOR EACH ROW WHEN (NEW.current_revision IS NOT NULL AND NEW.current_revision IS DISTINCT FROM OLD.current_revision)
EXECUTE FUNCTION acq_record_capacity_binding();
-- The first checkpoint certifies the existing live binding as of migration.
-- Its start time cannot be reconstructed for a previously recurring revision.
INSERT INTO acq_capacity_source_bindings(source_system,source_key,revision)
SELECT source_system,source_key,current_revision FROM acq_sources WHERE current_revision IS NOT NULL;

-- A published planning document is a separate snapshot. These figures never
-- populate case capacities, human demand targets, or the gap calculation.
CREATE TABLE acq_market_planning_references (
  id text PRIMARY KEY,
  market text NOT NULL,
  need_by date NOT NULL,
  payload jsonb NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now()
);

-- Grants and results belong to an exact current source revision, offer and source-binding epoch.
CREATE TABLE acq_depot_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  source_system text NOT NULL, source_key text NOT NULL, source_revision text NOT NULL, source_epoch bigint NOT NULL,
  source_cell text NOT NULL, archive_cell text, archive_evidence_id text REFERENCES acq_sheet_history(evidence_id),
  origin text NOT NULL DEFAULT 'source' CHECK(origin IN ('source','archive','publisher')),
  source_date date, match_basis text, source_value text,
  locator text NOT NULL, locator_hash text NOT NULL, title text NOT NULL, registered boolean NOT NULL DEFAULT false,
  access_mode text NOT NULL DEFAULT 'public-source' CHECK(access_mode IN ('public-source','registered')),
  rights_basis text, allow_page_images boolean NOT NULL DEFAULT false, allow_project boolean NOT NULL DEFAULT false,
  allow_shared_property boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'needs_review' CHECK(status IN ('needs_review','queued','processing','extracted','unavailable','unsupported','revoked')),
  reason text, attempts integer NOT NULL DEFAULT 0, due_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_until timestamptz, active_result uuid, last_complete_token uuid, last_complete_hash text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(source_system,source_key,source_revision) REFERENCES acq_observations(source_system,source_key,revision),
  UNIQUE(source_system,source_key,source_revision,source_epoch,source_cell,locator_hash)
);
CREATE INDEX acq_depot_documents_property ON acq_depot_documents(site_id);
CREATE INDEX acq_depot_documents_queue ON acq_depot_documents(due_at) WHERE rights_basis IS NOT NULL;

CREATE TABLE acq_depot_document_results (
  id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES acq_depot_documents(id),
  previous_id uuid REFERENCES acq_depot_document_results(id), result_hash text NOT NULL, input_hash text NOT NULL,
  sha256 text, mime_type text, page_count integer, pages jsonb NOT NULL, review jsonb,
  finished_at timestamptz NOT NULL DEFAULT now(), UNIQUE(document_id,id)
);
ALTER TABLE acq_depot_documents ADD FOREIGN KEY(id,active_result) REFERENCES acq_depot_document_results(document_id,id);
CREATE TABLE acq_depot_document_images (
  result_id uuid NOT NULL REFERENCES acq_depot_document_results(id), page integer NOT NULL CHECK(page>0),
  jpeg bytea NOT NULL, PRIMARY KEY(result_id,page)
);

CREATE VIEW acq_depot_archive_members AS
  WITH matches AS (
    SELECT l.*, NULLIF(lower(trim(h.fields->>'Index')),'')=lower(trim(COALESCE(o.payload->'facts'->>'Site ID',o.payload->'facts'->>'Index'))) AND
      NULLIF(lower(trim(h.fields->>'Source')),'')=lower(trim(o.payload->'facts'->>'Source')) AND
      NULLIF(lower(trim(COALESCE(h.fields->>'Flyer',h.fields->>'Flyer / Links'))),'')=
        lower(trim(COALESCE(o.payload->'facts'->>'Flyer / Links',o.payload->'facts'->>'Flyer'))) AS exact
    FROM acq_sheet_history_links l JOIN acq_sheet_history h USING(evidence_id)
      JOIN acq_sources s ON (s.source_system,s.source_key)=(l.source_system,l.source_key)
      JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
  ), counted AS (
    SELECT *, count(*) FILTER (WHERE exact) OVER (PARTITION BY evidence_id) AS exact_count FROM matches
  )
  SELECT evidence_id,source_system,source_key FROM counted WHERE match='unique-address-match' OR exact AND exact_count=1;

CREATE VIEW acq_current_depot_documents AS
  SELECT d.*,o.payload FROM acq_depot_documents d
    JOIN acq_sources s ON (s.source_system,s.source_key,s.current_revision,s.photo_binding_epoch,s.site_id)=
      (d.source_system,d.source_key,d.source_revision,d.source_epoch,d.site_id)
    JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(d.source_system,d.source_key,d.source_revision)
  WHERE o.payload->>'recordKind' IN ('lead','unresolved')
    AND (d.status='revoked' OR NOT EXISTS (SELECT 1 FROM acq_depot_documents revoked WHERE revoked.source_system=d.source_system
      AND revoked.source_key=d.source_key AND revoked.source_epoch=d.source_epoch AND revoked.locator_hash=d.locator_hash AND revoked.status='revoked'))
    AND (d.archive_evidence_id IS NULL OR EXISTS (SELECT FROM acq_depot_archive_members l WHERE l.evidence_id=d.archive_evidence_id
      AND l.source_system=d.source_system AND l.source_key=d.source_key));

CREATE FUNCTION stage_acq_depot_document_refs(system_name text,native_key text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO acq_depot_documents(site_id,source_system,source_key,source_revision,source_epoch,source_cell,locator,locator_hash,title,status,rights_basis,reason)
  SELECT s.site_id,s.source_system,s.source_key,s.current_revision,s.photo_binding_epoch,pair.key,
    trim(pair.value),encode(sha256(convert_to(trim(pair.value),'UTF8')),'hex'),left(trim(pair.value),320),
    CASE WHEN trim(pair.value) ~* '^https://[^[:space:]]+$' THEN 'queued' ELSE 'needs_review' END,
    CASE WHEN trim(pair.value) ~* '^https://[^[:space:]]+$' THEN 'Public source screening only' END,
    CASE WHEN trim(pair.value) !~* '^https://[^[:space:]]+$' THEN 'Resolve the source reference to an accessible document.' END
  FROM acq_sources s JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    CROSS JOIN LATERAL jsonb_each_text(COALESCE(o.payload->'facts','{}'::jsonb)) pair
  WHERE s.source_system=system_name AND s.source_key=native_key AND o.payload->>'recordKind' IN ('lead','unresolved')
    AND pair.key ~* '(^|[^[:alnum:]])(flyers?|brochures?|attachments?|floor[ -]?plans?|site[ -]?plans?|offering memorandum|property documents?)([^[:alnum:]]|$)'
    AND trim(pair.value)<>'' AND trim(pair.value) !~* '^(n/?a|null|none|tbd|[-–—]+)$'
  ON CONFLICT DO NOTHING;
$$;
CREATE FUNCTION stage_acq_changed_depot_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM stage_acq_depot_document_refs(NEW.source_system,NEW.source_key);
  RETURN NEW;
END $$;
CREATE TRIGGER acq_stage_depot_source_insert AFTER INSERT ON acq_sources FOR EACH ROW
  WHEN (NEW.current_revision IS NOT NULL) EXECUTE FUNCTION stage_acq_changed_depot_source();
CREATE TRIGGER acq_stage_depot_source_update AFTER UPDATE OF current_revision,site_id ON acq_sources FOR EACH ROW
  WHEN ((OLD.current_revision,OLD.site_id) IS DISTINCT FROM (NEW.current_revision,NEW.site_id)) EXECUTE FUNCTION stage_acq_changed_depot_source();
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT source_system,source_key FROM acq_sources WHERE current_revision IS NOT NULL LOOP
    PERFORM stage_acq_depot_document_refs(r.source_system,r.source_key);
  END LOOP;
END $$;

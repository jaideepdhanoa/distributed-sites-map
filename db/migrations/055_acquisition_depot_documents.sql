-- Grants and results belong to an exact current source revision, offer and source-binding epoch.
CREATE TABLE acq_depot_document_rights_holds (
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE acq_depot_worksheet_policies (
  worksheet text PRIMARY KEY, rights_basis text, active boolean NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE acq_depot_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  source_system text NOT NULL, source_key text NOT NULL, source_revision text NOT NULL, source_epoch bigint NOT NULL,
  source_cell text NOT NULL, archive_cell text, archive_evidence_id text REFERENCES acq_sheet_history(evidence_id),
  origin text NOT NULL DEFAULT 'source' CHECK(origin IN ('source','archive','publisher')),
  source_date date, match_basis text, source_value text,
  locator text NOT NULL, locator_hash text NOT NULL, title text NOT NULL, registered boolean NOT NULL DEFAULT false,
  access_mode text NOT NULL DEFAULT 'public-source' CHECK(access_mode IN ('public-source','registered','asana-task')),
  rights_basis text, allow_page_images boolean NOT NULL DEFAULT false, allow_project boolean NOT NULL DEFAULT false,
  allow_shared_property boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'needs_review' CHECK(status IN ('needs_review','queued','processing','extracted','unavailable','unsupported','revoked')),
  blocked_sha256 text REFERENCES acq_depot_document_rights_holds(sha256),
  written_consent_sha256 text REFERENCES acq_depot_document_rights_holds(sha256),
  native_policy boolean NOT NULL DEFAULT false, native_worksheet text REFERENCES acq_depot_worksheet_policies(worksheet),
  reason text, attempts integer NOT NULL DEFAULT 0, due_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_until timestamptz, active_result uuid, last_complete_token uuid, last_complete_hash text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(source_system,source_key,source_revision) REFERENCES acq_observations(source_system,source_key,revision),
  UNIQUE(source_system,source_key,source_revision,source_epoch,source_cell,locator_hash)
);
CREATE TABLE acq_depot_document_written_consent (
  document_id uuid NOT NULL REFERENCES acq_depot_documents(id),
  sha256 text NOT NULL REFERENCES acq_depot_document_rights_holds(sha256),
  basis text NOT NULL, reference text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(document_id,sha256)
);
CREATE INDEX acq_depot_documents_property ON acq_depot_documents(site_id);
CREATE INDEX acq_depot_documents_queue ON acq_depot_documents(due_at) WHERE rights_basis IS NOT NULL;

CREATE TABLE acq_depot_document_results (
  id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES acq_depot_documents(id),
  previous_id uuid REFERENCES acq_depot_document_results(id), result_hash text NOT NULL, input_hash text NOT NULL,
  sha256 text, mime_type text, page_count integer, pages jsonb NOT NULL, review jsonb,
  finished_at timestamptz NOT NULL DEFAULT now(), UNIQUE(document_id,id)
);
CREATE INDEX acq_depot_document_result_original ON acq_depot_document_results(sha256) WHERE sha256 IS NOT NULL;
ALTER TABLE acq_depot_documents ADD FOREIGN KEY(id,active_result) REFERENCES acq_depot_document_results(document_id,id);
CREATE TABLE acq_depot_document_images (
  result_id uuid NOT NULL REFERENCES acq_depot_document_results(id), page integer NOT NULL CHECK(page>0),
  jpeg bytea NOT NULL, PRIMARY KEY(result_id,page)
);

CREATE VIEW acq_depot_archive_members AS
  WITH matches AS (
    SELECT l.*,lower(trim(o.payload->>'market')) AS native_market,
      NULLIF(lower(trim(h.fields->>'Index')),'') IS NOT NULL
      AND h.fields->>'Index' ~* '^([a-z]{1,12}[-_ ]*)?[0-9]+$'
      AND COALESCE(o.payload->'facts'->>'Site ID',o.payload->'facts'->>'Index') ~* '^([a-z]{1,12}[-_ ]*)?[0-9]+$'
      AND ltrim(substring(h.fields->>'Index' FROM '[0-9]+$'),'0')=
        ltrim(substring(COALESCE(o.payload->'facts'->>'Site ID',o.payload->'facts'->>'Index') FROM '[0-9]+$'),'0')
      AND NULLIF(regexp_replace(lower(h.fields->>'Address'),'[^[:alnum:]]','','g'),'')=
        regexp_replace(lower(COALESCE(o.payload->'facts'->>'Address',o.payload->>'address')),'[^[:alnum:]]','','g')
      AND NULLIF(lower(trim(o.payload->>'market')),'') IS NOT NULL
      AND (NULLIF(trim(h.fields->>'Market'),'') IS NOT NULL AND lower(trim(h.fields->>'Market'))=lower(trim(o.payload->>'market'))
        OR NULLIF(trim(h.fields->>'Market'),'') IS NULL AND split_part(h.source_key,':',1)=split_part(l.source_key,':',1))
      AND NULLIF(lower(trim(h.fields->>'Source')),'')=lower(trim(o.payload->'facts'->>'Source'))
      AND NULLIF(lower(trim(COALESCE(h.fields->>'Flyer',h.fields->>'Flyer / Links'))),'')=
        lower(trim(COALESCE(o.payload->'facts'->>'Flyer / Links',o.payload->'facts'->>'Flyer'))) AS exact
    FROM acq_sheet_history_links l JOIN acq_sheet_history h USING(evidence_id)
      JOIN acq_sources s ON (s.source_system,s.source_key)=(l.source_system,l.source_key)
      JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
  ), counted AS (
    SELECT *, count(*) FILTER (WHERE exact) OVER (PARTITION BY evidence_id) AS exact_count,
      min(native_market) OVER(PARTITION BY evidence_id)=max(native_market) OVER(PARTITION BY evidence_id) AS same_market FROM matches
  )
  SELECT evidence_id,source_system,source_key FROM counted WHERE match='unique-address-match' OR exact AND exact_count=1 AND same_market;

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

-- Recover each URL from labeled source fields. An unresolved filename stays visible.
CREATE FUNCTION acq_depot_document_locators(raw text) RETURNS TABLE(locator text) LANGUAGE sql IMMUTABLE AS $$
  WITH urls AS (
    SELECT DISTINCT rtrim(part[1],'.:)]}') AS value FROM regexp_matches(raw,'https://[^[:space:]<>"|,;]+','gi') part
  )
  SELECT value FROM urls UNION ALL SELECT trim(raw) WHERE NOT EXISTS(SELECT FROM urls);
$$;
-- Historical cells enter privately under the offer selected by the same identity test used on reads.
CREATE FUNCTION stage_acq_depot_archive_refs(system_name text,native_key text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO acq_depot_documents(site_id,source_system,source_key,source_revision,source_epoch,source_cell,archive_cell,archive_evidence_id,
    origin,source_date,source_value,locator,locator_hash,title,status,rights_basis,reason)
  SELECT s.site_id,s.source_system,s.source_key,s.current_revision,s.photo_binding_epoch,
    concat('Archive ',h.evidence_id,' · ',field.key),field.key,h.evidence_id,'archive',(h.observed_at AT TIME ZONE 'UTC')::date,trim(field.value),
    link.locator,encode(sha256(convert_to(link.locator,'UTF8')),'hex'),left(trim(field.value),320),
    CASE WHEN link.locator ~* '^https://' THEN 'queued' ELSE 'needs_review' END,
    CASE WHEN link.locator ~* '^https://' THEN 'Public source screening only' END,
    CASE WHEN link.locator !~* '^https://' THEN 'Resolve the archived document reference.' END
  FROM acq_depot_archive_members m JOIN acq_sheet_history h USING(evidence_id)
    JOIN acq_sources s ON (s.source_system,s.source_key)=(m.source_system,m.source_key)
    JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    CROSS JOIN LATERAL jsonb_each_text(h.fields) field CROSS JOIN LATERAL acq_depot_document_locators(field.value) link
  WHERE m.source_system=system_name AND m.source_key=native_key AND o.payload->>'recordKind' IN ('lead','unresolved')
    AND field.key ~* '(^|[^[:alnum:]])(flyers?|brochures?|attachments?|floor[ -]?plans?|site[ -]?plans?|offering memorandum|property documents?)([^[:alnum:]]|$)'
    AND trim(field.value)<>'' AND trim(field.value) !~* '^(n/?a|null|none|tbd|[-–—]+)$'
    AND NOT EXISTS(SELECT FROM acq_depot_documents d WHERE d.site_id=s.site_id AND d.source_system=s.source_system AND d.source_key=s.source_key
      AND d.source_epoch=s.photo_binding_epoch AND d.origin='source' AND d.locator=link.locator)
  ON CONFLICT DO NOTHING;
$$;
CREATE FUNCTION stage_acq_depot_document_refs(system_name text,native_key text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO acq_depot_documents(site_id,source_system,source_key,source_revision,source_epoch,source_cell,source_value,
    locator,locator_hash,title,status,rights_basis,reason,access_mode,native_policy,native_worksheet)
  SELECT s.site_id,s.source_system,s.source_key,s.current_revision,s.photo_binding_epoch,pair.key,trim(pair.value),
    found.locator,encode(sha256(convert_to(found.locator,'UTF8')),'hex'),left(trim(pair.value),320),
    CASE WHEN found.locator ~* '^https://' THEN 'queued' ELSE 'needs_review' END,
    CASE WHEN worksheet.active THEN worksheet.rights_basis WHEN policy.asana THEN 'Asana task attachment screening only' WHEN found.locator ~* '^https://' THEN 'Public source screening only' END,
    CASE WHEN found.locator !~* '^https://' THEN 'Resolve the source reference to an accessible document.' END,
    CASE WHEN worksheet.active THEN 'registered' WHEN policy.asana THEN 'asana-task' ELSE 'public-source' END,COALESCE(worksheet.active,false),worksheet.worksheet
  FROM acq_sources s JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    CROSS JOIN LATERAL jsonb_each_text(COALESCE(o.payload->'facts','{}'::jsonb)) pair
    CROSS JOIN LATERAL acq_depot_document_locators(pair.value) found
    CROSS JOIN LATERAL (SELECT s.source_system='asana' AND pair.key ~* '^attachment [0-9]+$'
      AND found.locator ~ '^https://app[.]asana[.]com/app/asana/-/get_asset[?]asset_id=[0-9]+$' AS asana) policy
    LEFT JOIN acq_depot_worksheet_policies worksheet ON worksheet.active AND s.source_system='sheets'
      AND worksheet.worksheet=concat(split_part(s.source_key,':',1),':',split_part(s.source_key,':',2))
      AND split_part(o.payload->>'sourceUrl','&range=',1)=concat('https://docs.google.com/spreadsheets/d/',split_part(s.source_key,':',1),'/edit#gid=',split_part(s.source_key,':',2))
      AND found.locator ~ '^https://(drive|docs)[.]google[.]com/[^[:space:]]*(/d/[A-Za-z0-9_-]{8,200}|[?&]id=[A-Za-z0-9_-]{8,200})([/?&#]|$)'
  WHERE s.source_system=system_name AND s.source_key=native_key AND o.payload->>'recordKind' IN ('lead','unresolved')
    AND pair.key ~* '(^|[^[:alnum:]])(flyers?|brochures?|attachments?|floor[ -]?plans?|site[ -]?plans?|offering memorandum|property documents?)([^[:alnum:]]|$)'
    AND trim(pair.value)<>'' AND trim(pair.value) !~* '^(n/?a|null|none|tbd|[-–—]+)$'
  ON CONFLICT DO NOTHING;
$$;
CREATE FUNCTION stage_acq_changed_depot_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM stage_acq_depot_document_refs(NEW.source_system,NEW.source_key);
  PERFORM stage_acq_depot_archive_refs(NEW.source_system,NEW.source_key);
  RETURN NEW;
END $$;
CREATE TRIGGER acq_stage_depot_history_link AFTER INSERT ON acq_sheet_history_links FOR EACH ROW EXECUTE FUNCTION stage_acq_changed_depot_source();
CREATE TRIGGER acq_stage_depot_source_insert AFTER INSERT ON acq_sources FOR EACH ROW
  WHEN (NEW.current_revision IS NOT NULL) EXECUTE FUNCTION stage_acq_changed_depot_source();
CREATE TRIGGER acq_stage_depot_source_update AFTER UPDATE OF current_revision,site_id ON acq_sources FOR EACH ROW
  WHEN ((OLD.current_revision,OLD.site_id) IS DISTINCT FROM (NEW.current_revision,NEW.site_id)) EXECUTE FUNCTION stage_acq_changed_depot_source();
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT source_system,source_key FROM acq_sources WHERE current_revision IS NOT NULL LOOP
    PERFORM stage_acq_depot_document_refs(r.source_system,r.source_key);
    PERFORM stage_acq_depot_archive_refs(r.source_system,r.source_key);
  END LOOP;
END $$;

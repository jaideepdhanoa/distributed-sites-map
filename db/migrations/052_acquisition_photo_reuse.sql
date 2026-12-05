-- A source may switch back to a previously recorded revision. Record actual
-- pointer changes so restoring its old value cannot restore a photo release.
ALTER TABLE acq_sources ADD COLUMN photo_binding_epoch bigint NOT NULL DEFAULT 0;
CREATE FUNCTION advance_acq_photo_binding_epoch() RETURNS trigger LANGUAGE plpgsql AS $photo_epoch$
BEGIN
  NEW.photo_binding_epoch := OLD.photo_binding_epoch + 1;
  RETURN NEW;
END;
$photo_epoch$;
CREATE TRIGGER acq_photo_binding_change BEFORE UPDATE OF current_revision,site_id ON acq_sources
  FOR EACH ROW WHEN ((OLD.current_revision,OLD.site_id) IS DISTINCT FROM (NEW.current_revision,NEW.site_id))
  EXECUTE FUNCTION advance_acq_photo_binding_epoch();

CREATE TABLE acq_photo_reuse_events (
  photo_id uuid NOT NULL REFERENCES acq_property_photos(id),
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('publish','withdraw')),
  audience text NOT NULL DEFAULT 'distributed-site-reviewers' CHECK (audience='distributed-site-reviewers'),
  link_revision integer NOT NULL,
  source_epoch bigint NOT NULL CHECK (source_epoch >= 0),
  rights_basis text,
  display_caption text,
  display_credit text,
  actor text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (photo_id,revision),
  FOREIGN KEY (site_id,link_revision) REFERENCES acq_property_links(acquisition_site_id,revision),
  CHECK ((action='publish' AND rights_basis IS NOT NULL AND rights_basis IN ('owned','permitted')
          AND display_caption IS NOT NULL AND length(trim(display_caption)) BETWEEN 1 AND 480
          AND display_credit IS NOT NULL AND length(trim(display_credit)) BETWEEN 1 AND 220)
      OR (action='withdraw' AND rights_basis IS NULL AND display_caption IS NULL AND display_credit IS NULL))
);
CREATE INDEX acq_photo_reuse_link ON acq_photo_reuse_events(site_id,link_revision,photo_id);

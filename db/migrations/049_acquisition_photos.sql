-- Private acquisition photographs are bound to one observed source revision.
-- A project grant applies only to photos explicitly uploaded in that project scope.
CREATE TABLE acq_property_photos (
  id uuid PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES acq_sites(id),
  site_version integer NOT NULL CHECK (site_version > 0),
  source_system text NOT NULL,
  source_key text NOT NULL,
  source_revision text NOT NULL,
  scope_key text,
  category text NOT NULL CHECK (category IN ('Approach','Circulation','Power','Flood exposure','Layout','Building','Other')),
  caption text NOT NULL,
  attribution text NOT NULL,
  observed_on date,
  recorded_by text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 1800),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 1800),
  image_bytes bytea NOT NULL CHECK (octet_length(image_bytes) BETWEEN 1 AND 3145728),
  FOREIGN KEY (source_system,source_key,source_revision)
    REFERENCES acq_observations(source_system,source_key,revision)
);
CREATE INDEX acq_property_photos_site ON acq_property_photos(site_id,recorded_at DESC,id);

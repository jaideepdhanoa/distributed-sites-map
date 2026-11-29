-- Existing decisions keep their original provenance. The application verifies
-- the active reviewer against the private account list inside the write transaction.
CREATE OR REPLACE FUNCTION site_stages_dropped_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.stage = 'Dropped' THEN
    IF TG_OP = 'UPDATE' AND OLD.stage = 'Dropped'
       AND NEW.updated_by IS NOT DISTINCT FROM OLD.updated_by
       AND NEW.reason IS NOT DISTINCT FROM OLD.reason THEN
      RETURN NEW;
    END IF;
    IF length(btrim(COALESCE(NEW.reason, ''))) = 0 THEN
      RAISE EXCEPTION 'Dropped needs a reason';
    END IF;
    IF NULLIF(current_setting('moove.drop_decision', true), '')::jsonb
       IS DISTINCT FROM jsonb_build_array(NEW.site_id, NEW.updated_by) THEN
      RAISE EXCEPTION 'Dropped needs a human actor authenticated for this site';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

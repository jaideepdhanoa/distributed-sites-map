import { createHash } from "node:crypto";
import type { MapSpaceSite } from "./mapCatalog";

/** Keep the filed charging revision stable across the deals and map endpoints.
 * An edited outline changes this key even when the source assessment is unchanged. */
export function drawingRevision(site: Pick<MapSpaceSite, "revision" | "frame" | "zones">) {
  return createHash("sha256").update(JSON.stringify([site.revision, site.frame.id,
    site.frame, site.zones])).digest("hex").slice(0,12);
}

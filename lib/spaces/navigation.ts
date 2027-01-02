import { clearPreview } from "./mapView";
import { rememberSearch } from "../navSearch";
import type { Option } from "./options";

export function navigateSpaces(open: boolean, site?: string, area?: string, layout?: Option) {
  const url = new URL(window.location.href);
  const enteringFromMap = open && !url.searchParams.has("spaces");
  const sameSite = open && site && site === url.searchParams.get("spaceSite");
  const revision=url.searchParams.get("spaceRevision");
  clearPreview(url.searchParams);
  if (url.searchParams.get("mix")?.startsWith("study:")) url.searchParams.delete("mix");
  if (sameSite && revision && url.searchParams.has("mix")) url.searchParams.set("spaceRevision",revision);
  if (!sameSite) url.searchParams.delete("spaceMode");
  // Inspecting another area of this site keeps the selected drawing and its exclusions.
  if (!sameSite) {
    url.searchParams.delete("mix");
    url.searchParams.delete("omit");
    url.searchParams.delete("combine");
    url.searchParams.delete("part");
  }
  for (const key of ["spaces", "spaceSite", "spaceArea", "spaceLayout", "discussion", "note", "rowTrial"])
    url.searchParams.delete(key);
  if (!open) url.searchParams.delete("spaceScope");
  if (enteringFromMap) url.searchParams.set("spaceScope", "map");
  if (open) {
    url.searchParams.set("spaces", "1");
    url.searchParams.delete("view");
  }
  if (site) url.searchParams.set("spaceSite", site);
  if (area) url.searchParams.set("spaceArea", area);
  if (layout) url.searchParams.set("spaceLayout", layout);
  window.history.pushState(null, "", url);
  rememberSearch(url.pathname + url.search);
}

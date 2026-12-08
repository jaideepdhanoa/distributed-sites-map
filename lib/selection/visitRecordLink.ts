import type { SelectionRow } from "./screen";

export function visitRecordHref(row: Pick<SelectionRow, "id" | "city" | "mapped" | "hasRecord">, returnTo?: string) {
  const params = new URLSearchParams();
  let path = "/site-review/" + encodeURIComponent(row.id);
  if (row.hasRecord || row.mapped) {
    path = "/";
    params.set("funnel", "pipeline");
    params.set("site", row.id);
    params.set("city", row.city);
    params.set("sheet", "full");
    params.set("panel", "visit");
  }
  if (returnTo) params.set("returnTo", returnTo);
  return params.size ? path + "?" + params : path;
}

/** The canonical site deep link used in exported sheets. Always the production host, with no other parameters. */
export function siteDeepLink(id: string) {
  return "https://distributedsites.com/?site=" + encodeURIComponent(id);
}

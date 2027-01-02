/** Inspection links are read-only. A preview never becomes the acquisition mix. */
export const previewKeys = ["spacePreview", "spaceRevision", "spaceFrame", "spaceRoute"] as const;
export function clearPreview(params: URLSearchParams) {
  for (const key of previewKeys) params.delete(key);
}
type View = { key: string; frame: { id: string }; item?: {route?: {revision:string}}; trial?: unknown };
export function selectPreview(params: URLSearchParams, item: View, revision: string) {
  clearPreview(params);
  if (params.get("mix")?.startsWith("study:")) params.delete("mix");
  params.delete("omit");
  params.set("spacePreview", item.key);
  params.set("spaceRevision", revision);
  params.set("spaceFrame", item.frame.id);
  if (item.item?.route) params.set("spaceRoute", item.item.route.revision);
}
export function resolvePreview<T extends View>(params: Pick<URLSearchParams,"get">, choices: T[], revision: string) {
  // Earlier review links carried a field study in mix. Open only that exact
  // current item and never reinterpret the identifier as an editable drawing.
  const legacy = params.get("spacePreview") === null && params.get("mix")?.startsWith("study:");
  const key = params.get(legacy ? "mix" : "spacePreview");
  const match = choices.filter(c => c.key === key && (c.item || c.trial || c.key === "none"));
  const item = match.length === 1 ? match[0] : undefined;
  const frame = params.get("spaceFrame"), route = params.get("spaceRoute");
  const anchor = params.get("spaceRevision");
  if (!item || (!(legacy && anchor === null) && anchor !== revision) || (frame !== null && frame !== item.frame.id) ||
      (route !== null && route !== item.item?.route?.revision)) return;
  return item;
}

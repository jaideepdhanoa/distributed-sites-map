/** The address after one Exit review click. Restores the page that opened review. */
export function exitReviewSearch(live: string, entry: string | null): string {
  const source = entry && entry.trim() ? entry : live;
  const url = new URLSearchParams(source.replace(/^\?/, ""));
  url.delete("review");
  url.delete("i");
  url.delete("rsite");
  if (!entry || !entry.trim()) {
    url.delete("site");
    url.delete("sheet");
    url.delete("panel");
    url.delete("note");
    url.delete("msg");
  }
  return url.toString();
}

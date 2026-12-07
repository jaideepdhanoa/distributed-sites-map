import { rememberSearch } from "./navSearch";

export const acquisitionShortlist = "/selection-review?disposition=Shortlist";

const pipeline = "/?funnel=pipeline&view=list";
type ReviewPath = "/" | "/selection-review" | "/space-review" | "/site-review" | "/charging";

/** Accept only local screening screens and scoped site records. */
export function reviewReturn(value: string | null, allowed: ReviewPath[], fallback = pipeline) {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return fallback;
  try {
    const url = new URL(value,"https://local.invalid");
    const path = /^\/site-review\/PIPE-[A-Z]{3}-\d{4,}$/.test(url.pathname) ? "/site-review" : url.pathname;
    return url.origin === "https://local.invalid" && allowed.includes(path as ReviewPath)
      ? url.pathname + url.search + url.hash : fallback;
  } catch { return fallback; }
}

export function reviewLink(path: ReviewPath, values: Record<string,string>, origin: string) {
  return path + "?" + new URLSearchParams({...values,returnTo:origin});
}

export function reviewLabel(href: string) {
  if (href.startsWith("/site-review/")) return "Back to site review";
  if (href.startsWith("/selection-review")) return "Back to selection review";
  if (href.startsWith("/space-review")) return "Back to layout reviews";
  if (href.startsWith("/charging")) return "Back to charging economics";
  if (href.startsWith("/?") && new URLSearchParams(href.slice(2)).has("site")) return "Back to site record";
  return "Back to Pipeline list";
}

export function setReviewFilter(key:string,value:string) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(key,value);
  else url.searchParams.delete(key);
  url.hash = "";
  window.history.replaceState(null,"",url);
  if (url.pathname === "/") rememberSearch(url.pathname + url.search);
}

const positionKey = (href:string) => "review-position:" + href.split("#")[0];

export function rememberReviewPosition(element:HTMLElement | null, row = "", selected?:string[]) {
  if (!element) return;
  const {pathname,search} = window.location;
  try { sessionStorage.setItem(positionKey(pathname+search),JSON.stringify({top:element.scrollTop,left:element.scrollLeft,row,selected})); } catch {}
}

export function restoreReviewPosition(element:HTMLElement | null) {
  if (!element) return;
  const {pathname,search,hash} = window.location;
  let row = hash.slice(1);
  try {
    const key = positionKey(pathname+search);
    const saved = sessionStorage.getItem(key);
    if (saved) {
      const position = JSON.parse(saved);
      element.scrollTo(position.left,position.top);
      row ||= position.row;
      sessionStorage.removeItem(key);
      if (row) document.getElementById(row)?.focus({preventScroll:true});
      return Array.isArray(position.selected) ? position.selected.filter((id:unknown): id is string=>typeof id==="string") as string[] : undefined;
    }
  } catch {}
  const target = row && document.getElementById(row);
  if (target) {target.scrollIntoView({block:"nearest"});target.focus({preventScroll:true});}
}

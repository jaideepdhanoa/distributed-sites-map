export function isGooglePanoramaSource(value:string) {
  try {
    const url=new URL(value);
    if (url.protocol!=="https:" || url.username || url.password || url.port) return false;
    if (Array.from(url.searchParams.keys()).some(k=>/^(?:key|access_token|api_key|token|signature)$/i.test(k))) return false;
    if (url.hostname==="maps.app.goo.gl") return /^\/[a-zA-Z0-9_-]+$/.test(url.pathname);
    if (!["google.com","www.google.com","maps.google.com"].includes(url.hostname)) return false;
    const path=url.pathname, params=url.searchParams;
    const coordinate=/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/;
    if (/^\/maps\/(?:place\/[^/]+\/)?@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,/.test(path)) {
      if (/\/data=/.test(path) && /!1e1(?:!|$)/.test(path) && /!1s[^!/?]+/.test(path)) return true;
      return path.startsWith("/maps/@") && /,3a(?:,|\/|$)/i.test(path);
    }
    if (!["/maps","/maps/","/maps/@"].includes(path) && !(url.hostname==="maps.google.com" && path==="/")) return false;
    if (params.get("layer")==="c") return coordinate.test(params.get("cbll") ?? "");
    return params.get("map_action")==="pano" && (/^[\w-]+$/.test(params.get("pano") ?? "") || coordinate.test(params.get("viewpoint") ?? ""));
  } catch { return false; }
}

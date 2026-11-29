import type { ErrorEvent, Map as MapLibreMap, MapSourceDataEvent, StyleSpecification } from "maplibre-gl";

type Events = Pick<MapLibreMap, "on" | "off">;

/** MapLibre emits load after failed requests as well. Only an actual base tile proves the map is usable. */
export function watchFirstBasemapTile(map: Events, style: StyleSpecification, visible: () => boolean, onFailure: () => void) {
  const base = new Set(Object.entries(style.sources)
    .filter(([, source]) => source.type === "vector" || source.type === "raster").map(([id]) => id));
  if (!base.size) return () => {};
  let failures = 0;
  let deadline = setTimeout(check, 15000);
  function stop() {
    clearTimeout(deadline);
    map.off("sourcedata", loaded);
    map.off("error", errored);
  }
  function loaded(event: MapSourceDataEvent) {
    if (base.has(event.sourceId) && event.tile?.state === "loaded") stop();
  }
  function errored(event: ErrorEvent) {
    // MapLibre adds the source id to tile errors propagated through the parent style.
    const source = (event as ErrorEvent & {sourceId?: string}).sourceId;
    if (!source || !base.has(source)) return;
    if (++failures === 3) {
      clearTimeout(deadline);
      // Give concurrently requested tiles time to paint before presenting the list.
      deadline = setTimeout(check, 3000);
    }
  }
  function check() {
    if (!visible()) {
      deadline = setTimeout(check, 15000);
      return;
    }
    stop();
    onFailure();
  }
  map.on("sourcedata", loaded);
  map.on("error", errored);
  return stop;
}

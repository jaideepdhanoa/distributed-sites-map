import type { RasterSourceSpecification } from "maplibre-gl";

export const satelliteSources: Record<"imagery" | "labels", RasterSourceSpecification> = {
  imagery: {
    type: "raster",
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
    // Overzoom the last available imagery at parcel scale.
    maxzoom: 19,
    tileSize: 256,
    attribution: "Powered by Esri",
  },
  labels: {
    type: "raster",
    tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
    maxzoom: 19,
    tileSize: 256,
  },
};

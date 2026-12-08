import type { MapSpaceSite } from "./mapCatalog";
import type { Assessment } from "./options";

export type ExpansionSource = {
  id: string; name: string; market: string; mapped?: MapSpaceSite; assessment?: Assessment; current: boolean;
};

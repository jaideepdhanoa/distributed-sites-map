// Private, review-only data. Never include it in a tracker snapshot or export.
export type ConnectionOption = {
  id: string;
  name: string;
  market: string;
  address: string | null;
  sourceStatus: string | null;
  sourceUpdatedAt: string | null;
  decision: string | null;
  hint: string | null;
  linked: boolean;
  distributed: {siteId: string; market: string; name: string} | null;
};
export type ConnectionRow = {id: string; options: ConnectionOption[]};
export type ConnectionReview = {revision: number; rows: ConnectionRow[]};

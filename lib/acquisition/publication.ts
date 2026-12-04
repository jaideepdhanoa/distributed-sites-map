export const publicationUses = ["Pit stop","Service center","Off-hail parking","Defleet parking","Distributed charging","Employee parking","Combined use","Other"] as const;
export const publicationStatuses = ["active","sourced","pursuing","backup","pursue","pending clarification","shortlist pursuit","shortlist backup","shortlisted","contracted","loi pursuit","lease pursuit","dropped"] as const;
export type PublicationSourceSystem = "asana" | "sheets" | "gmail";
export type PublishedSummary = {
  name: string;
  address: string | null;
  market: string;
  uses: string[];
  sourceStatus: string | null;
};
export type PublicationState = {
  siteId: string;
  sourceSystem: PublicationSourceSystem;
  sourceKey: string;
  revision: string;
  summaryVersion: number;
  summary: PublishedSummary | null;
  suggested: PublishedSummary;
  canPublish: boolean;
};

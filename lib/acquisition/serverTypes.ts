export type AcquisitionSourceSystem = "sheets" | "asana" | "gmail" | "manual";
export type AcquisitionRecordKind = "lead" | "example" | "unresolved";
export type AcquisitionDisposition = "pursue" | "hold" | "pass";

export type AcquisitionSource = {
  surveySourceSiteId?:string;
  reviewProgram?: import("./referralProgram").ReferralProgram;
  sourceSystem: AcquisitionSourceSystem;
  sourceKey: string;
  revision: string;
  siteVersion: number;
  sourceUrl: string;
  observedAt: string;
  sourceUpdatedAt: string | null;
  market: string;
  siteName: string;
  address: string | null;
  sourceText: string;
  uses: string[];
  facts: Record<string, string>;
  recordKind: AcquisitionRecordKind;
  isCurrent: boolean;
  actor: string;
};

export type AcquisitionDecision = {
  decision: AcquisitionDisposition;
  reason: string;
  owner: string | null;
  nextStep: string | null;
  dueDate: string | null;
  actor: string;
  at: string;
  version: number;
};

export type AcquisitionSite = {
  surveyPrimary?:{latestSiteId:string;originalSourceKey:string;reviewedSources:number;needsReview:boolean};
  projectReview?: true;
  id: string;
  name: string;
  market: string;
  address: string | null;
  uses: string[];
  recordKind: AcquisitionRecordKind;
  sourceStatus: string | null;
  sourceLifecycle: "closed" | "advanced" | "active" | "unknown";
  version: number;
  decision: AcquisitionDisposition | null;
  reason: string | null;
  owner: string | null;
  nextStep: string | null;
  dueDate: string | null;
  sources: AcquisitionSource[];
  history: AcquisitionDecision[];
  sourceCount?: number;
  currentSourceCount?: number;
  decisionCount?: number;
  createdAt: string;
  updatedAt: string;
};

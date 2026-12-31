import type { Proposal } from "./proposal";

/** A revision records an internal draft. It never authorizes an offer. */
export type LoiRevision = {
  revision: number;
  actor: string;
  at: string;
  sourceRevision: string;
  selectedCase: string | null;
};

export type LoiWorkspace = {
  site: string;
  canEdit: boolean;
  /** The current source fingerprint and selected UUID:revision, even on a historical read. */
  sourceRevision: string;
  selectedCase: string | null;
  revision: number;
  data: Proposal | null;
  stale: boolean;
  history: LoiRevision[];
};

export type LoiSave = {
  site: string;
  expectedRevision: number;
  sourceRevision: string;
  data: Proposal;
};

import type { AcquisitionSource } from "./serverTypes";

type Scope = { asanaProjectId: string; usMarkets: string[] };
export type ReferralProgram = "us-internal-referral";

export function parseReferralScope(raw?: string): Scope | null {
  if (!raw) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value.asanaProjectId !== "string" || !/^\d+$/.test(value.asanaProjectId) ||
      !Array.isArray(value.usMarkets) || !value.usMarkets.length ||
      !value.usMarkets.every((m: unknown) => typeof m === "string" && m.trim().length > 0)) return null;
  return { asanaProjectId: value.asanaProjectId, usMarkets: value.usMarkets.map((m: string) => m.trim().toLowerCase()) };
}

function us(country: string) {
  return ["us", "usa", "united states", "united states of america"].includes(country.trim().toLowerCase());
}

/** Annotate a read projection only. The private scope and original source revisions stay separate. */
export function referralProgram(source: AcquisitionSource, scope: Scope | null): ReferralProgram | undefined {
  if (source.recordKind !== "lead") return;
  const countries = Object.entries(source.facts)
    .filter(([name]) => ["country", "referral country", "site country"].includes(name.trim().toLowerCase()))
    .map(([, country]) => country);
  if (countries.some(country => !us(country))) return;
  if (source.sourceSystem === "manual") {
    if (source.facts["Referral channel"] === "Internal referral" && us(source.facts["Referral country"] || "")) {
      return "us-internal-referral";
    }
    return;
  }
  if (source.sourceSystem !== "asana" || !scope || !scope.usMarkets.includes(source.market.trim().toLowerCase())) return;
  let url: URL;
  try { url = new URL(source.sourceUrl); } catch { return; }
  const match = /^\/1\/\d+\/project\/(\d+)\/task\/(\d+)\/?$/.exec(url.pathname);
  if (url.origin === "https://app.asana.com" && !url.username && !url.password && match &&
      match[1] === scope.asanaProjectId && match[2] === source.sourceKey) return "us-internal-referral";
}

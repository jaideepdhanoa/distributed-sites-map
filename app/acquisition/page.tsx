import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser, isSession } from "@/lib/guard";
import { canReadPrivateAcquisitionSources, canManageAcquisitionSources } from "@/lib/acquisition/serverMembership";
import { acquisitionProjectReview } from "@/lib/acquisition/serverProjectReview";
import DepotSourceQueue from "./DepotSourceQueue";
import AcquisitionWorkspace from "./AcquisitionWorkspace";
import "./acquisition.css";

export const metadata: Metadata = { title: "Site acquisition" };

export default async function AcquisitionPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const user = await requireUser();
  if (!isSession(user)) redirect("/login");
  const query = await searchParams;
  if (query.view === "source-review") {
    const full = canReadPrivateAcquisitionSources(user);
    const scope = full ? null : acquisitionProjectReview(user);
    if (!full && !scope) notFound();
    const enrolled = query.cohort === "enrolled";
    if (enrolled && !canManageAcquisitionSources(user)) notFound();
    return <DepotSourceQueue scope={scope} query={query} enrolled={enrolled}/>;
  }
  return <Suspense fallback={<main className="acq-page">Loading site acquisition…</main>}>
    <AcquisitionWorkspace />
  </Suspense>;
}

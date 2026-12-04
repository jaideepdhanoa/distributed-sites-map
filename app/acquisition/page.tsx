import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { acquisitionOnly } from "@/lib/acquisition/serverMembership";
import { requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import AcquisitionWorkspace from "./AcquisitionWorkspace";
import "./acquisition.css";

export const metadata: Metadata = { title: "Site acquisition" };

export default async function AcquisitionPage() {
  const user = await requireAcquisitionUser();
  if (user instanceof Response) {
    if (user.status === 401) redirect("/login");
    notFound();
  }
  return <Suspense fallback={<main className="acq-page">Loading site acquisition…</main>}>
    <AcquisitionWorkspace shared={!acquisitionOnly(user)} />
  </Suspense>;
}

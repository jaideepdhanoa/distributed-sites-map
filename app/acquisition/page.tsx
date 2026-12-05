import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser, isSession } from "@/lib/guard";
import AcquisitionWorkspace from "./AcquisitionWorkspace";
import "./acquisition.css";

export const metadata: Metadata = { title: "Site acquisition" };

export default async function AcquisitionPage() {
  const user = await requireUser();
  if (!isSession(user)) redirect("/login");
  return <Suspense fallback={<main className="acq-page">Loading site acquisition…</main>}>
    <AcquisitionWorkspace />
  </Suspense>;
}

import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isSession, requireUser } from "@/lib/guard";
import { canManageAcquisitionSources } from "@/lib/acquisition/serverMembership";
import DocumentEnrollment from "./DocumentEnrollment";
import "../acquisition.css";

export const metadata: Metadata = { title: "Document enrollment", robots: { index: false, follow: false } };

export default async function DocumentEnrollmentPage() {
  const session = await requireUser();
  if (!isSession(session)) redirect("/login");
  if (!canManageAcquisitionSources(session)) notFound();
  return <main className="acq-page"><div className="acq-wrap">
    <Link className="text-link" href="/acquisition">Back to depot candidates</Link>
    <h1>Document enrollment</h1>
    <DocumentEnrollment />
  </div></main>;
}

import { notFound } from "next/navigation";
import type { Metadata } from "next";
import SiteVisit from "@/components/SiteVisit";
import { nativeVisitSiteId } from "@/lib/selection/nativeVisit";
import { reviewReturn, reviewLabel } from "@/lib/reviewNavigation";
import "../../selection-review/shortlist.css";

export const metadata: Metadata = {title: "Site review"};

export default async function SiteReviewPage({params, searchParams}: {
  params: Promise<{id: string}>;
  searchParams: Promise<{returnTo?: string | string[]}>;
}) {
  const {id} = await params;
  if (!nativeVisitSiteId.safeParse(id).success) notFound();
  const {returnTo} = await searchParams;
  const back = reviewReturn(typeof returnTo === "string" ? returnTo : null,
    ["/", "/space-review", "/selection-review"], "/selection-review?view=visits");
  return <main className="space-review-page shortlist-page">
    <a className="text-link" href={back}>← {reviewLabel(back)}</a>
    <h1>Site review · {id}</h1>
    <SiteVisit key={id} siteId={id} recordActions={false}/>
  </main>;
}

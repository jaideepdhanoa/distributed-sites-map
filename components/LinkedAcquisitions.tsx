"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import DepotDocumentPanel from "@/app/acquisition/DepotDocumentPanel";

type AcquisitionLink = {siteId: string; name: string; market: string};

export default function LinkedAcquisitions({ distributedSiteId,shared }: {distributedSiteId: string;shared:boolean}) {
  const [referrals, setReferrals] = useState<AcquisitionLink[]>([]);
  useEffect(() => {
    if (!shared) return;
    const controller = new AbortController();
    async function load() {
      const params = new URLSearchParams({distributedSiteId});
      const response = await fetch("/api/acquisition/property-link?" + params, {signal: controller.signal, cache: "no-store"});
      if (!response.ok) return;
      const result = await response.json() as {acquisitions: AcquisitionLink[]};
      if (!controller.signal.aborted) setReferrals(result.acquisitions);
    }
    void load().catch(() => undefined);
    return () => controller.abort();
  }, [distributedSiteId,shared]);

  return <section className="related-records linked-site-programs" aria-label="Acquisition at this property">
    <h3>Property workspace</h3>
    <Link className="text-link" href={"/properties/"+encodeURIComponent(distributedSiteId)}>Open property evidence</Link>
    {shared && referrals.map(site => <Link key={site.siteId} className="text-link"
      href={"/properties/"+site.siteId}>{site.name}</Link>)}
    {shared && <DepotDocumentPanel key={distributedSiteId} distributedSiteId={distributedSiteId} compact/>}
  </section>;
}

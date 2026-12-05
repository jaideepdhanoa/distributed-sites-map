"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

type AcquisitionLink = {siteId: string; name: string; market: string};

export default function LinkedAcquisitions({ distributedSiteId }: {distributedSiteId: string}) {
  const [referrals, setReferrals] = useState<AcquisitionLink[]>([]);
  useEffect(() => {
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
  }, [distributedSiteId]);
  if (!referrals.length) return null;
  return <section className="related-records linked-site-programs" aria-label="Acquisition at this property">
    <h3>Site acquisition at this property</h3>
    {referrals.map(site => <Link key={site.siteId} className="text-link"
      href={"/acquisition?" + new URLSearchParams({site:site.siteId})}>{site.name}</Link>)}
  </section>;
}

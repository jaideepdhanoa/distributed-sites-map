import { useEffect, useState } from "react";

type Totals = { records:number; reviewed:number; noSource:number; waiting:number; unconfigured:number; unavailable:number; sampleReviewedId?:string };

export default function AutomaticScreeningCoverage() {
  const [totals,setTotals] = useState<Totals | null>();
  useEffect(() => {
    const request = new AbortController();
    fetch("/api/data/space-options?view=photo-screening",{cache:"no-store", signal:request.signal})
      .then(async response => {
        if (!response.ok) throw Error();
        const {automaticScreening} = await response.json();
        if (!request.signal.aborted) setTotals(automaticScreening ?? null);
      })
      .catch(() => { if (!request.signal.aborted) setTotals(null); });
    return () => request.abort();
  }, []);
  if (!totals) return <p role="status">{totals === null ? "Automatic review totals are unavailable." : "Loading automatic photo reviews…"}</p>;
  return <div>
    <p><strong>{totals.reviewed} of {totals.records} records have a completed ChatGPT photo review.</strong>
      {totals.sampleReviewedId && <> <a className="text-link" href={"/space-review?"+new URLSearchParams({site:totals.sampleReviewedId,panel:"space-options"})}>Open a completed review</a></>}
    </p>
    <p>{totals.waiting} queued · {totals.noSource} without an eligible view{totals.unconfigured > 0 && " · "+totals.unconfigured+" awaiting an OpenAI connection"}{totals.unavailable > 0 && " · "+totals.unavailable+" temporarily unavailable"}</p>
  </div>;
}

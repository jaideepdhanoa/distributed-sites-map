import Link from "next/link";
import { withSql } from "@/lib/actions/db";
import type { ProjectReview } from "@/lib/acquisition/serverProjectReview";
import { depotSourceQueue, nextSourceAction, sourceStates } from "@/lib/acquisition/depotSourceQueue";

type Query = Record<string,string | string[] | undefined>;
const pageSize = 24;

export default async function DepotSourceQueue({scope,query,enrolled}:{scope:ProjectReview|null;query:Query;enrolled:boolean}) {
  const all = await withSql(sql=>depotSourceQueue(sql,scope,enrolled));
  const market = typeof query.market==="string" ? query.market : "";
  const state = typeof query.sourceState==="string" ? query.sourceState : "";
  const activeState = state==="all" || Object.hasOwn(sourceStates,state) ? state : "unresolved";
  const markets = Array.from(new Set(all?.map(row=>row.market))).sort();
  const inMarket=(all??[]).filter(row=>!market || market===row.market);
  const openCount=new Set(inMarket.filter(row=>row.inOpenIntake).map(row=>row.referralId)).size;
  const additionalCount=new Set(inMarket.filter(row=>!row.inOpenIntake).map(row=>row.referralId)).size;
  const rows = inMarket.filter(row=>
    (activeState==="all" || (activeState==="unresolved" ? row.status!=="extracted" : row.status===activeState)));
  const pages=Math.max(1,Math.ceil(rows.length/pageSize));
  const requestedPage=Number(query.page);
  const page=Number.isSafeInteger(requestedPage) ? Math.max(1,Math.min(requestedPage,pages)) : 1;
  const pageHref=(target:number)=>"/acquisition?"+new URLSearchParams({view:"source-review",...(enrolled?{cohort:"enrolled"}:{}),market,sourceState:activeState,page:String(target)});
  return <main className="acq-page"><div className="acq-wrap">
    <Link className="text-link" href="/acquisition">Back to depot candidates</Link>
    <h1>Flyer review</h1>
    <p>{enrolled ? "Current references in the approved enrollment, including closed offers." : "Open offers, ordered by letter of intent, active pursuit, shortlist and other intake."}</p>
    {all===null ? <p>Document research is unavailable on this deployment.</p> : <>
      <form action="/acquisition" method="get" className="acq-filters">
        <input type="hidden" name="view" value="source-review"/>
        {enrolled && <input type="hidden" name="cohort" value="enrolled"/>}
        <label>Market<select aria-label="Market" className="secondary" name="market" defaultValue={market}>
          <option value="">All markets</option>{markets.map(value=><option key={value}>{value}</option>)}
        </select></label>
        <label>Source status<select aria-label="Source status" className="secondary" name="sourceState" defaultValue={activeState}>
          <option value="unresolved">All unresolved</option><option value="all">All source statuses</option>
          {Object.entries(sourceStates).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        <button type="submit" className="paper-btn">Apply filters</button>
      </form>
      {!enrolled && <p><Link className="text-link" href={"/acquisition?"+new URLSearchParams({view:"list",state:"active",market})}>{openCount} in open intake and pursuits</Link>
        {" · "}{additionalCount} additional {additionalCount===1?"offer":"offers"} in LOI or lease pursuit</p>}
      <p>{rows.length} source {rows.length===1?"item":"items"} across {new Set(rows.map(row=>row.referralId)).size} referrals</p>
      {rows.length===0 ? <p>No matching source items.</p> : <ul className="acq-rows">
        {rows.slice((page-1)*pageSize,page*pageSize).map((row,i)=>{
          const href="/properties/"+row.site_id+"?section=evidence"+(row.id?"&doc="+row.id:"")+"#depot-documents";
          const historical = enrolled && row.priority===4;
          const awaitingAccess = row.viewer_request_at && row.status==="unavailable";
          const nextAction = historical ? "Keep the original link and recorded result with this historical offer." :
            awaitingAccess ? "Check whether the original is now readable before sending another request." : nextSourceAction(row.status,row.reason);
          const stage=[row.stage,row.decision && "Team "+row.decision].filter(Boolean).join(" · ");
          return <li key={row.id??row.site_id+"-"+i}>
            <div className="acq-row-state"><Link className="acq-record-link" href={href}>{row.name}</Link>
              <p>{row.market} · {stage || "Stage unreported"}</p>
              {row.title && <p>{row.title}</p>}
              <div className="acq-tools">
                {row.locator && <a className="text-link" href={row.locator} rel="noreferrer" target="_blank">Open original reference</a>}
                {row.source_url && <a className="text-link" href={row.source_url} rel="noreferrer" target="_blank">Open source referral</a>}
              </div>
            </div>
            <div className="acq-row-state"><strong>{sourceStates[row.status]}</strong>
              {row.reason ? <p>{row.reason}</p> : row.status==="missing" ? <p>No current document reference is visible for this source.</p> :
                <p>No additional reason recorded.</p>}
              {row.viewer_request_at && <p>Drive confirmed a viewer request on {row.viewer_request_at.slice(0,10)}.</p>}</div>
            <div className="acq-row-next"><strong>Next source action</strong><p>{nextAction}</p>
              <p>Referral owner · {row.owner || "Unassigned"}</p><p>Review date · {row.due_date || "Unset"}</p>
              {row.next_step && <p>Recorded follow-up · {row.next_step}</p>}
              <Link className="text-link" href={"/properties/"+row.referralId+"?section=review"}>Open first review</Link></div>
          </li>;
        })}
      </ul>}
      {pages>1 && <nav className="acq-tools" aria-label="Source review pages">
        {page>1 && <Link className="text-link" href={pageHref(page-1)}>Previous</Link>}
        <span>Page {page} of {pages}</span>
        {page<pages && <Link className="text-link" href={pageHref(page+1)}>Next</Link>}
      </nav>}
    </>}
  </div></main>;
}

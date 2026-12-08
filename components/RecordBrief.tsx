import { SiteExpansionReview } from "./spaces/ExpansionReview";
import { showsExpansionReview } from "@/lib/selection/pipelineTrack";
import { WorkingAcquisitionLayout } from "./WorkingAcquisitionLayout";
import PhotoFitChecks from "./spaces/PhotoFitChecks";
import {BrowserReviewLink} from "./spaces/BrowserReviewLink";
import { GroundFitPrices } from "./GroundFitPrices";
import { reviewedSpaceHref } from "@/lib/spaces/reviewLink";
import { DiligenceLayout } from "./DiligenceLayout";
import type { ReactNode } from "react";
import type { PowerRecords } from "@/lib/powerLinkIndex";
import { PowerFollowUp } from "./PowerEvidence";
import { useRouter } from "next/navigation";
import { currentSearch, rememberSearch } from "@/lib/navSearch";
import { displayedFit, pipelineCost, screenBasis } from "@/lib/charging/pipelineCost";
import { chooseRecordTab } from "./PanelSections";
import { ChargingLink } from "./ChargingLink";
import { RecordRecommendation, RecommendationSources } from "./OpportunityReview";
import SiteCoverageReview from "./SiteCoverageReview";
import FinancialsEntry from "./FinancialsEntry";
import { screeningEvidence } from "@/lib/screeningEvidence";
import { financialsCard } from "@/lib/pnl/cue";

import { cashTile } from "@/lib/keyNumbers";
import type { PnlStatement } from "@/lib/pnl/statement";
import RecordFinding from "./actions/RecordFinding";
import DistributedOperatingReview from "./DistributedOperatingReview";
import { canAssessDistributedDeal, operatingReviewEnabled } from "@/lib/selection/operatingReview";

type Figure = ReturnType<typeof screeningEvidence>["figures"][number];
type BriefProps = Parameters<typeof screeningEvidence>[0] & {
  power?: PowerRecords;
  snapshot?: ReactNode;
  target?: { kind: "site" | "deal"; id: string };
  pnl?: { statement: PnlStatement | null; settled: boolean; sample: boolean };
};

function FigureRow({ fact }: { fact: Figure }) {
  const source = fact.source || "Source not recorded";
  const date = fact.date && source.includes(fact.date) ? "" : fact.date || "Date not recorded";
  return <div><dt>{fact.label}</dt><dd>{fact.value}<small>{[source, date].filter(Boolean).join(" · ")}</small></dd></div>;
}

export default function RecordBrief({ target, pnl, power, snapshot, ...input }: BriefProps) {
  const router = useRouter();
  const { status, reason, origin, review, evidence, check, missing, figures } = screeningEvidence(input);
  const opportunity = input.signedIn && input.deal?.opportunityReview;
  const cost = pipelineCost(input.deal?.charging);
  const financial = check === "financials" && input.signedIn;
  const coverage = financial && pnl?.statement ? financialsCard(pnl.statement, pnl.sample)?.coverage : "";
  const land = check === "space";
  const asking = figures.find(fact => fact.label === "Asking price");
  const first = financial || (land && missing) ? undefined
    : input.deal && input.deal.kind !== "land" && !land && check !== "county" ? asking || figures[0] : figures[0];
  const fit = figures.find(fact => fact.label === "Assessed layout") || figures.find(fact => fact.label === "Earlier workbook bays" || fact.label === "Open land");
  const economics = figures.find(fact => fact.label === (input.deal?.cash_flow_label || "Cash flow")) || figures.find(fact => fact.label === "Asking price");
  const featuredEconomics = economics !== first ? economics : undefined;
  const showFinancialAsk = financial && asking && asking !== featuredEconomics;
  const others = figures.filter(fact => fact !== first && fact !== featuredEconomics && !(showFinancialAsk && fact === asking));
  const cash = input.signedIn && input.deal ? cashTile(input.deal) : null;
  const cashGap = !economics && cash && !cash.hidden ? (cash.value === "—" ? "Cash flow not on file" : cash.value) : "";
  const source = evidence?.kind === "county" ? evidence.href : financial && coverage ? `Financial statement · ${coverage}` : land && first?.label === "Open land" ? first.source : "";
  const space = displayedFit(input.deal?.chargingSpace,input.deal?.charging);
  const metrics = input.signedIn && input.deal?.kind === "pipeline" && (input.deal.charging?.workingLayout
    ? <><WorkingAcquisitionLayout site={input.deal.deal_id} working={input.deal.charging.workingLayout} preview returnTo={"/"+currentSearch()}/>
      <BrowserReviewLink site={input.deal.deal_id} review={input.deal.chargingSpace?.browserReview}/></>
    : <section className="record-charging" aria-label="Charging feasibility">
    <h3>Charging feasibility</h3>
    <dl>
      <div><dt>Charging spaces</dt><dd><a className="text-link" href={reviewedSpaceHref(input.deal.deal_id, "/"+currentSearch())}>{space?.value ?? "No layout estimate"}</a>{space?.basis && space.basis !== cost.basis && <small>{space.basis}</small>}</dd></div>
      <div><dt>Cost per charge</dt><dd>{input.deal.charging
        ? <ChargingLink site={input.deal.deal_id} basis={screenBasis(input.deal.charging)} revision={input.deal.charging.selected}>{cost.value}</ChargingLink> : cost.value}
        {cost.basis && cost.basis !== space?.basis && <small>{cost.basis}</small>}</dd></div>
    </dl>
    <PhotoFitChecks checks={input.deal.chargingSpace?.photoChecks}/>
    <BrowserReviewLink site={input.deal.deal_id} review={input.deal.chargingSpace?.browserReview}/>
    <GroundFitPrices fit={space} charging={input.deal.charging}/>
    <DiligenceLayout site={input.deal.deal_id} charging={input.deal.charging}/>
    {space?.basis && space.basis === cost.basis && <small className="shared-basis">{space.basis}</small>}
  </section>);
  const siteCheck = (<div><dt>{opportunity ? "Recorded site check" : origin}</dt><dd>{evidence?.kind === "county"
          ? <a href={evidence.href} target="_blank" rel="noopener noreferrer">{review} <span aria-hidden="true">↗</span><span className="sr"> (opens in a new tab)</span></a>
          : evidence?.kind === "space" || evidence?.kind === "layout" ? <button type="button" className="text-link" onClick={() => {
            const query = new URLSearchParams(currentSearch());
            query.set("panel", evidence.kind === "layout" ? "space-options" : "open-land");
            const href = `/?${query}`;
            rememberSearch(href); router.replace(href, { scroll: false });
          }}>{review}</button> : review}{input.signedIn && /power|utility|electrical/i.test(review) && !evidence && <PowerFollowUp {...(power || {deal:input.deal,site:input.site})} />}{missing && !land && <small>{missing}</small>}</dd></div>);
  const highlight = financial ? <div><dt>Statement coverage</dt><dd>{coverage || (pnl?.settled ? "No statement coverage on file." : "Checking statement coverage…")}{coverage && evidence?.kind === "financials" && <FinancialsEntry dealId={evidence.id} loaded={pnl} compact="link" />}</dd></div>
          : land && missing ? <div><dt>Open land</dt><dd>{missing}</dd></div>
          : first ? <FigureRow fact={first} /> : <div><dt>Evidence</dt><dd>No screening figures on file.</dd></div>;
  const supporting = <>
      <dl>
        {opportunity && siteCheck}
        <div><dt>Site fit</dt><dd>{fit?.label === "Assessed layout" ? fit.value : input.site?.verdict || (fit ? fit.label + " · " + fit.value : "Fit requires verification")}</dd></div>
        {opportunity && highlight}
        {input.signedIn && !economics && !cashGap && <div><dt>Economics</dt><dd>{cash?.hidden || input.deal?.kind === "land" ? "Operating income not applicable" : "No asking price or operating income on file"}</dd></div>}
        {showFinancialAsk && <FigureRow fact={asking} />}
        {featuredEconomics && <FigureRow fact={featuredEconomics} />}
        {cashGap && <div><dt>Cash flow</dt><dd>{cashGap}</dd></div>}
      </dl>
      {others.length > 0 && <details className="disclosure brief-figures">
        <summary className="disclosure">More figures ({others.length})</summary>
        <dl>{others.map(fact => <FigureRow key={fact.label} fact={fact} />)}</dl>
      </details>}
  </>;
  const active = Boolean(input.deal?.stage) && !/dropped|off[ -]?market/i.test(input.deal?.stage || "") && input.deal?.stage_group !== "dropped";
  return (
    <section className="record-brief" aria-label="Screening decision">
      {input.signedIn && input.deal?.pendingDrop && <p><b>Drop proposal awaiting approval.</b> <button className="text-link" type="button" onClick={() => chooseRecordTab("discussion")}>Review in Diligence</button></p>}
      {opportunity ? <RecordRecommendation review={opportunity} active={active} siteId={input.deal?.deal_id} charging={input.deal?.charging} sizeCheck={active ? input.deal?.chargingSizeCheck : undefined}/> :
        <section className="screening-lead">
          <div className="brief-decision"><h3>Screening brief</h3>{!input.deal && <span>{status}</span>}</div>
          {reason && reason !== status && <p>{reason}</p>}
          <dl>{siteCheck}{highlight}</dl>
        </section>}
      {metrics}
      {input.signedIn && input.deal && showsExpansionReview(input.deal) && <SiteExpansionReview key={input.deal.deal_id} site={input.deal.deal_id}/>}
      {snapshot}
      <h3 className="record-sources-heading">Evidence and sources</h3>
      {input.signedIn && operatingReviewEnabled() && input.deal && !input.site?.land_only && !input.site?.quarantine && canAssessDistributedDeal(input.deal) &&
        <DistributedOperatingReview key={input.deal.deal_id} deal={input.deal} site={input.site}/>}
      {opportunity && <RecommendationSources review={opportunity} active={active} charging={input.deal?.charging}/>}
      {opportunity && opportunity.coverage && <SiteCoverageReview evidence={opportunity.coverage} fitReview={input.deal?.charging?.fitReview}/>}
      <details className="disclosure"><summary className="disclosure">Screening facts and follow-up</summary>{supporting}</details>
      {target && input.signedIn && <RecordFinding key={target.kind + target.id} kind={target.kind} id={target.id} source={source} review={review} />}
    </section>
  );
}

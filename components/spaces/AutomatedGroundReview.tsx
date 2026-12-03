import styles from "./GroundReview.module.css";

export type AutomatedReview = {
  status: "no-source" | "waiting" | "unconfigured" | "reviewed" | "unavailable";
  reviewedAt?: string;
  model?: string;
  findings: {
    area: string;
    observation: string;
    effect: "candidate" | "constraint" | "unseen";
    nextCheck: string;
    sourceUrl: string;
    date: string;
    attribution: string;
    licenseUrl?: string;
  }[];
};

const pending = {
  "no-source": "Awaiting a dated ground photo available for automated review.",
  waiting: "Automatic review is checking for usable photographs.",
  unconfigured: "Automatic photo review is waiting for an OpenAI connection.",
  unavailable: "The photo review is temporarily unavailable.",
};
const effects = {candidate: "Possible space", constraint: "Operating constraint", unseen: "Outside the view"};

export default function AutomatedGroundReview({ review }: { review: AutomatedReview }) {
  return <section className={styles.evidence} aria-label="ChatGPT photo review">
    <h4>ChatGPT photo review</h4>
    {review.status !== "reviewed" ? <p>{pending[review.status]}</p> : <>
      <small>{[review.reviewedAt ? "Reviewed " + review.reviewedAt.slice(0, 10) : "Review date unavailable", review.model].filter(Boolean).join(" · ")}</small>
      {review.findings.length ? <ul className={styles.list}>{review.findings.map((finding, index) =>
        <li key={finding.sourceUrl + index}>
          <strong>{finding.area}</strong> · {effects[finding.effect]}
          <p>{finding.observation}</p>
          {finding.nextCheck && <p><strong>To establish fit</strong> · {finding.nextCheck}</p>}
          <small>{finding.date && <time dateTime={finding.date}>{finding.date}</time>} {finding.attribution}
            {(/^(https:\/\/|\/api\/data\/photos\/)/.test(finding.sourceUrl)) && <> · <a className="text-link" href={finding.sourceUrl} target="_blank" rel="noopener noreferrer">Source photo ↗</a></>}
            {finding.licenseUrl === "https://creativecommons.org/licenses/by-sa/4.0/" && <> · <a className="text-link" href={finding.licenseUrl} target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></>}
          </small>
        </li>)}</ul> : <p>The reviewed photos yielded no site-specific findings. The photos leave the stall count unresolved.</p>}
    </>}
  </section>;
}

# Offer and LOI workspace

The site record owns one private versioned proposal with alternative structures. Opening, target, review threshold, economic ceiling and documented authority are separate values. A screening result can never grant authority. Use synthetic data only in this repository, tests, PR notes and CI output.

## Resume in order

Start from branch feature/loi-proposal-workspace. Read AGENTS.md and DESIGN.md and compare git diff origin/main...HEAD. Check off a step only after its verification passes. Preserve unrelated changes.

1. Clarify the shortlist price. Identify the active utility assumption, retain the discovery filter and prevent mixed-rights quotes from becoming a single price.
2. Add lib/loi economics and comparison tests. Check cash losses, ground rent counted once, lease escalation, post and volume stresses, inverse price and upgrade limits, impossible and missing inputs.
3. Link a site-scoped proposal revision to source and selected charging case. Enforce permissions, stale input detection, idempotent retries, revision conflicts and protected history. Draft storage must not change commercial stage, approve spending or send anything.
4. Mount the editor in the signed-in site panel. Exercise proposal creation, alternative comparison, a changed quote, repricing, evidence, conditions, revision history and recovery.
5. Render internal memo, slides and print output from the same revision. Keep seller material separate by allowlist. Verify outputs using two private reference deals outside this repository. Only publish synthetic examples.
6. Run the controls, surface tests, unit tests, build and browser checks. Confirm desktop and phone behavior, open a PR and verify the required checks in AGENTS.md. Record any incomplete gates before attempting a release.
7. After deploy, read back signed-in access, check for client errors and confirm history and source permissions. Do not write production records, alter secrets or send materials as part of verification.

## Rollback

Revert the application commit if a read, permission or calculation regression appears. Preserve private revisions and evidence. Never backfill decisions or delete audit events as part of rollback. Compare the prior case before using a changed source.

## Implementation handoff

Steps 1–5 are implemented. The reviewer opens an active charging pipeline record and selects Offer & LOI (or appends &panel=loi to a site link). The current charging revision and evidence fingerprint apply to the entire comparison. Use History and private draft files to inspect revisions or to recover unsaved work. A file import must match the current site and is not a save. Local photos are temporary for the current export. Preserve durable evidence as HTTPS links.

- lib/loi/economics.ts computes annual cash, rent, equivalent monthly cost, parity limits and remedies. Dollar inputs use percentage points for rates. The screening filter is unchanged.
- lib/loi/proposal.ts is the schema and decision check shared by server and client. No incoming financial result, actor or approval grant is accepted. The prior issue reference links to an earlier saved structure. Existing approval authority remains external.
- lib/loi/server.ts and lib/api/handlers/actions/loi.ts handle GET and POST through existing dispatch, with a private loi.draft record and a replay receipt containing the revision only. There is no new schema, environment setting or write during deployment.
- components/loi and lib/loi/packet.ts render working terms, combined downside, evidence and the internal packet. The public-facing outline is a separate allowlist and cannot send.
- Test on a clean checkout with npm ci, npm test, node scripts/check_controls.mjs and npm run test:actions in the disposable database environment. Use the protected reference pack separately. Never put production inputs in the checkout, CI or logs.

Resume step 6 by checking the latest commit on the PR, the desktop and phone actions scenarios and the deployment. Step 7 requires a signed-in readback on the merged release. Mark any missing access as unverified. Do not substitute a public login page for a successful readback.

## Internal slide export

The **Slide deck** preview, HTML download and print view use the selected offer
option. Start with the cover, then review the site and visit, photographs, cost
ledger, price or rent versus net power cost, utility evidence and offer limits.
The appendix keeps other options, the full price evidence, assumptions, stress
tests, conditions, decision history and sources. The decision memo and seller
draft retain their existing formats.

Use one selected layout and describe the visit date and observations in the
visit field. Caption one local drawing with “Layout”, “Aerial” or “Site plan”
at the start. If more than one matches, the drawings move to the appendix for
review. Include source and date in photo captions. With five site photos the
first becomes the cover image and four remain on the photo page. Links stay
links, never remote image requests. Record the utility request, scope and date
in the power source and follow-up in conditions. Power evidence alone does not
confirm available capacity. A stress test with a different stall count stays
separate from the opening case. No export authorizes an offer.

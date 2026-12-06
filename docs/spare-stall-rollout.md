# Spare-stall assessment rollout

## Outcome

Use each physical row and its shared approach as the unit of review. Show independently supported stalls, conditional alternatives and overlooked areas that need a drawing. Recalculate all dependent layouts and their economics when the evidence changes.

## Resumable checklist

| Step | Completion check |
|---|---|
| 1. Baseline | Record the base commit and the existing published assessments. Keep historical decisions and provenance. |
| 2. Evidence and geometry | Protect working areas and shared routes across layouts. Discover new areas using permitted evidence, preserve source and date, keep unmeasured space open, and distinguish a measured zero from missing evidence. |
| 3. Acquisition workflow | Capture what a reviewer checked from public frontage, the zone and its approach, the evidence supporting the operational conclusion, and the specific condition to test. Maintain field observations across recalculation. |
| 4. Portfolio refresh | Include existing, new and previously reviewed sites. Reassess changed inputs only, preserve manual decisions and reconcile early prospects with their Pipeline identity. |
| 5. Review experience | Put an aerial, live Street View inspection, dated evidence, operational status and next question together. Publish the same evidence summary to the list, site review and economics. |
| 6. Verification and release | Test overlooked, occupied, shared-aisle, occluded, changed-source, rights and promotion cases. Walk desktop and phone. Verify the protected sync and signed-in coverage, separating completed assessments from sites awaiting independent evidence. |

## Evidence for a site visit

Identify the side and row, entrance and exit, queue or turning conflict, which part was visible and which remains hidden. Ask for dated field photos, a dimension or a peak-use check when it would change the decision. Verify tenant and parking rights from a suitable document. A panorama can help plan this work. Derive stored observations from sources permitted for that purpose. A newly available panorama may trigger a review without changing stall counts. Keep checks on previously rejected sites so false negatives can be measured alongside overcounts.

## Implementation checkpoint

- The signed-in site panel combines a parcel diagram, a live frontage link, dated source findings and per-area review questions. A contributor can file a new area before it has a drawing, register a shared aisle and record operating hours or a superseding source.
- Eligible field photos and documented image rights feed the spatial draft. Unreviewed areas remain visible even when the site has no eligible ground media. Under the project’s browser review authorization, inspect the matched Google panorama interactively. Record the identified site, visible angle, original capture date, source link, sightline and remaining question. A metadata lookup or map opening records availability only. The private evidence contains observations and viewer links. A separate permission is needed to ingest image files into a model. Optional `GOOGLE_STREET_VIEW_METADATA_KEY` supplies live coverage and date from the metadata endpoint. Filed links and coordinate lookups work without it.
- Portfolio reads reconcile source observations and layouts. The protected `/api/cron/space-review` worker runs every fifteen minutes, processes changed eligible imagery in bounded batches and resumes from its cursor. The workbook stays a mirror. Confirmed one-to-one parcel links carry physical evidence forward to a promoted site.
- The area solver, displayed counts and per-layout economics share the same assessment. The signed-in portfolio readback reports how many records and areas have usable evidence, including those that still need an inspection.
- Regression coverage includes incompatible shared access, missed areas, dated evidence, scoped operating windows, cost sensitivity, Universe promotion and source revision. Desktop and phone tests open the selected area and restore a saved observation after reload.
- The pull request and deployment checks carry the current execution status. After release, open **Evidence coverage across all records** in the signed-in Space Review and record the baseline privately. The release check independently reconciles this summary and publishes its pass/fail outcome. For the accuracy pilot compare independent field checks on a held-out sample of high, low and unresolved estimates. Track confirmed overcounts, viable areas the initial screen missed, and decisions crossing the four-stall or depot-parity threshold.

## Automatic ground-photo review

The existing fifteen-minute space worker independently screens dated, permitted ground imagery through OpenAI vision. A parcel drawing is optional for this pass. The worker combines permitted filed images with KartaView and Mapillary ground imagery. For each known location it sends KartaView one point query and Esri's Mapillary feature service one small envelope around the same point. Provider requests contain coordinates and fixed catalog parameters. Withheld locations remain unresolved. Camera distance, direction, original capture date, named Mapillary contributor, license and image origin are checked before vision review. Each provider can supply an angle independently if the other is unavailable. Esri publishes this layer as beta. Missing or limited provider coverage leaves the property unresolved. A missing or malformed angle leaves other usable images available. It sends no prospect identifiers to the image catalog. Set `SPACE_PUBLIC_GROUND_DISCOVERY=0` to use filed images alone.

Signed-in site review shows the finding, its photo and date, its attribution, the visible opportunity or operating constraint, and what the view cannot establish. Missing coverage, unconfigured OpenAI access and temporarily unavailable inputs are separate states. These observations do not enter verified capacity. A measured drawing and operating evidence continue to support acquisition counts.

For a Mapillary capture with no separately filed permission, require an original canonical image link, matching image ID and capture date, the contributor named in both the filing and the credit, and the original CC BY-SA attribution. A historical source labeled `other` can qualify on the same evidence. Preserve the original image link, credit and license. 

Use an approved direct `OPENAI_API_KEY`, a Vercel AI Gateway key, or the deployment's Vercel OIDC credential. The gateway route is restricted to OpenAI. Preview deployments cannot make model calls. Model requests use the existing shared review allowance, a per-input lock, and a private evidence cache. Filed permission grants must cover the actual processing provider. A changed file, changed grant or revised assessment rule invalidates its previous source set.

## Resume

Base commit `99870e7ba27de43da4ed13d3e875e36a15f28922`. Branch `feature/spare-stall-ground-evidence`. Review the changes since base, run the space unit tests and relevant browser tests, then follow the release checks in `AGENTS.md`. Use only synthetic evidence in public artifacts. The production coverage and remaining source gaps belong in the private run record.

### How an automated photo changes a decision

An actionable ground-photo receipt now reaches the site record, portfolio, map layout and charging review through the same private assessment read. A named candidate without a parcel match retains its photograph, date, credit and next field check. It can reopen a historical site-wide zero for inspection. An unseen, occluded or historical view remains in the photo report.

For a calibrated, parcel-number-matched aerial with processing permission, the worker compares the actual ground photograph with the actual outlined image. An existing area needs two matching physical landmarks. A common aisle also needs a registered drawing linked to the same route. An unmatched candidate can receive one provisional outline after an independent whole-parcel comparison. Its footprint must fit the offered boundary and avoid existing areas and protected access. The ordinary row and aisle solver supplies its conditional upper estimate. A geometric revision, replacement image or change in processing permission invalidates the stored match.

A photographed constraint can make a particular layout or shared route conditional. Independent layouts retain their evidence. A later dated field measurement of the same footprint can settle the concern. Measurements, access, operating release and control are still required for a supported ground-evidence count. The readback compares the dated next checks and supported totals across the signed-in views.

### Connecting a browser inspection to the parcel assessment

Review each matched property's written observations against its current filed survey, parcel aerial and drawn approaches. Record a material candidate to measure or an operating constraint in the private receipt's `decisionFindings`. An empty array records a completed comparison with no material finding. A missing field on an older receipt means the comparison is outstanding. The browser queue exposes this distinction as `parcelFindingsReviewed`. Existing views can be assessed without scheduling another trip through Street View.

Use `browserViewKey(view)` to identify the exact attributed observation. Record the observed area, the finding and the next evidence needed. Bind a finding only when visible landmarks establish the same physical area or traced route on the current parcel drawing. Use the unique `photoFields(assessment)` footprint, current layout revision and specific shared landmark. If an observation establishes use somewhere on a property but its position relative to a proposed row is uncertain, leave the finding unbound. After comparing all views, store `browserDecisionViewSetKey(views)` as `decisionViewSetKey`. Appending or correcting a camera flags the comparison for another pass while its other attributed findings remain available. Merge into the existing private source without overwriting older evidence.

The native map, site assessment and charging case consume these findings together. A candidate without a measured footprint remains a question for the parcel reviewer. A current matched constraint can condition the affected case while independent cases retain their own fit and price. The effective site location, current drawn geometry, capture freshness and later field evidence are checked again when reading each finding. The browser workflow transfers attributed text and viewer links only.

The signed-in browser work queue is available at `/api/data/space-options?view=browser-queue&scope=due`. Use `scope=all` for every canonical site, including holds. Bounded pages expose the next cursor, input fingerprint, prior attempt, and required angles. Pass the same scope with each cursor. Use the row's `inputFingerprint` as `queueFingerprint` on the private browser review. Untried angles remain due for an expedited visit. After every angle has a recent observation or a documented search, missing views wait for changed inputs or a later revisit. An unavailable viewer is eligible for a retry after one day, an unmatched location or missing panorama after fourteen days, and an inspected site with missing views after ninety days. The queue rechecks whether older images still meet the 24-month coverage window. When a repeat visit opens the viewer but fails to render or find a panorama, append a `followUpAttempts` entry with `checkedAt`, `status` (`viewer-unavailable` or `no-panorama`), `note`, and the current `queueFingerprint` when available. Keep the previous successful `reviewedAt`, views and search records. An action declined before opening the viewer remains unattempted. The private export command `node scripts/export-browser-review-queue.mjs /private/path/queue.json` uses the existing signed-in release credentials. Keep that file in the private workspace.

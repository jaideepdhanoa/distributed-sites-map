# Site acquisition workspace

Every signed-in application account can open Distributed Sites and Site acquisition. Use the site program switch to move between them, or open `/acquisition` directly. The intake list distinguishes a new referral, a tracker status, an example and an unidentified submission. Source documents and a reviewer's decision have independent histories. A reviewer can record a reason, owner, next action and date. From a site, a reviewer can also record separate uses, transaction alternatives, dated tour evidence, costs, external review responses and the delivery team's response. Each change is attributable and can be read back.

## Access and release

| Setting | Effect |
| --- | --- |
| `ACQUISITION_REVIEWERS` | Grants named reviewers authority to make acquisition decisions when they also have the reviewer action role and private source access. |
| `ACQUISITION_PRIVATE_VIEWERS` | Grants named accounts access to the full acquisition source corpus, including commercial evidence. |
| `ACQUISITION_IMPORT_TOKEN` | Dedicated bearer credential for the private ingest runner. It does not authorize human decisions. |
| `NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW` | Build-time switch for operating evidence in Distributed Sites. Set to `1` for an authorized shadow review. |

The source detail and summary projections are separate. An import defaults to restricted visibility. Only intentionally summary-published site and task fields can appear for a summary reader. Original provider links still enforce the provider's permissions. The command search uses current published acquisition summaries. Raw source content stays in the authorized dossier. Project reviewers can work on eligible referrals in their designated project, and approved custodians can review the wider source corpus.

Use the existing database workflow for approved migrations. Check the pending filenames against the release before applying. Preview environments use synthetic records. Keep private runner configuration, manifests, content, cookies, exports and provider credentials outside the public repository and public build logs.

## Run a pilot

1. Capture a version of each authorized workbook and its tabs into a private directory. Preserve formulas, values, source locations and notes. Stage active, archive and alternate rows separately. Inspect the exception report before treating an address match as a shared property.
2. Configure the Asana reader with an explicit project and its example IDs. Use the existing forwarded-mail intake and individually accept the property excerpts eligible for delivery. Use the source-specific runner instructions below. Save import revisions and receipts before moving each cursor. Re-run a batch and reconcile both source counts and dispositions.
3. Open the site from intake. Check its current facts, source conflicts, original dates and use-specific questions. Review the evidence behind any historical disposition. Save a platform decision only for the appropriate pursuit and record who owns its next step.
4. Open Market overview to examine the current workload. A dated decision export records each platform decision and revision in the selected UTC period. The export describes historical decisions using the site's current display name and market. Treat historical tracker counts, physical properties and platform decision events as separate denominators.
5. Compare real cases with the incumbent team's reviews. Record minutes per lead, remaining rekeying, discrepancies, handoff failures and outcomes for two consecutive cycles. Each source owner identifies the fields that can transfer, their fallback and who can authorize a writeback. Keep incumbent intake open throughout the pilot.

A pursuit's costs are recorded in its stated currency and normalized per month and per stall. A tour with incomplete scores shows the assessed weight. A documented external decision records what the authority did. Delivery acceptance requires evidence of execution, submission and a written response. Partner, Finance, Legal, investment and delivery approval continue with their authorized owners. Formal reporting packs and controlled field cutovers require their own reconciliations.

Source runners and staging tools are in [scripts/acquisition](../scripts/acquisition). The [intake runner guide](../scripts/acquisition/intake.md) covers recurring scoped reads, cursor expiry, offline inputs and reviewed survey corrections.

## Review a property across site programs

The property workspace at `/properties/<place>` opens from a new referral, property search or the Distributed Sites dossier. A confirmed match brings both programs to the same addressable page. If several referrals cover one physical property, select the referral to review its use and decisions. A restricted reviewer opens the authorized referral under its native property identifier.

A referral records who supplied an address, pin, listing or survey. The property dossier holds its location, original evidence, photographs and use-specific verification. A pursuit records a proposed use and transaction. Multiple programs can assess the same physical place and reach different commercial decisions.

Use the site program switch in the main navigation. Create a referral with the information the submitter has. A listing whose property cannot yet be identified stays in intake. Add the address or a genuine map pin to that same record when supplied. Open **Property evidence** to inspect the pin, source and observation date, parcel identifiers, photographs, power and access observations. Coordinates from the source work independently of an address provider. The location queue accepts eligible current addresses from existing, new and changed submissions. For complete U.S. addresses, the dossier offers **Look up address with U.S. Census**. The account-free service receives just the civic address. The choice applies to the displayed address. Set `ACQUISITION_CENSUS_AUTOMATIC=1` in production to enable recurring address lookups for eligible existing, new and corrected observations. The migration queues existing current properties, and the worker screens up to 64 locally and attempts up to four address lookups per run. Reviewers can also request individual records. When a source supplies just a numbered street, an applicable metro can suggest a municipality. A reviewer must confirm that municipality before any lookup, even with the automatic option on. A matched address is an approximate point interpolated on a Census street range. A genuine source pin takes precedence. Listing and Maps URLs containing an explicit supported street address can be interpreted locally. Opaque listing links and shortened map links require a submitted address or pin. Conflicting locations, low-confidence matches and missing coverage require a reviewer. Nearby mapped grid equipment describes geographic proximity. Utility headroom, permitted load, route cost and a service date each require evidence specific to that claim.

For a reviewer with full source access, **Distributed Sites research** offers candidate records. Compare the address and parcel, select the right record, enter the identifying evidence and confirm the link. The dossier then reads the current physical evidence from the existing catalog. The distributed record also shows its linked acquisition referrals. Each link and reversal has a revision, actor and reason. Correcting the underlying property identity can require a new confirmation. Each referral retains its original source history. Acquisitions, shortlist, layout, economics and signed decisions retain their respective owners.

A project reviewer can inspect evidence from an eligible referral, upload a dated photo and record findings within the project's access scope. Confirm what the photographer observed, where, when and what remains unknown. Check the scope again when opening the underlying image. Review a pit stop, service center, parking or distributed charging opportunity against its own operating requirements. Keep a source's claim, independent verification, conditional rights and a human decision distinguishable on the timeline.

On a confirmed property linked to an eligible project referral, an authorized reviewer can choose **Share readings with project reviewers** in **Property evidence**. Preview each dated observation and select the electrical service, grid distance or flood zone readings the project needs. Project reviewers can open the same property URL for those observations. Opening their original referral also takes them there while published readings remain current. The service type, source date and conflicting readings remain visible. The original documents retain their access controls. A changed reading, citation, property identity or link removes the corresponding reading from the project view until another review. **Manage shared readings** allows a reviewer to withdraw a selection.

The scheduled location worker checks new and corrected observations. After migration, the operator can run **Acquisition location catch-up** from main to process the existing backlog against the deployed release. It returns aggregate counts. Source revisions and current decisions stay attributable to their existing owners.

### Screen a physical property for several uses

From **Depot candidates**, open a candidate and choose **Property evidence**. In **Physical property**, inspect parcel, imagery, access and power. Each finding identifies its source, the applicable premises and the available date. A pin intersecting a cached county polygon suggests a parcel to confirm. Shared lot lines and overlapping footprints require review. A mapped electrical line gives proximity. Available service requires evidence for the offered premises.

Within **Imagery**, **Flyers and source documents** preserves brochure links and filenames from the referral. Open the original to check which property and page it depicts. A photo with evidence for the current premises appears in the property gallery. Earlier attachments are available in **Source history**. In **Power**, current in amps and capacity in kW or MW have distinct units. Usable capacity needs a site-specific reading or utility confirmation.

Compare **Charging**, **Service depot** and **Parking** on the same property. Charging can show a permitted, linked layout and its modeled cost per charge. Service diligence checks bays, lifts and vehicle circulation. Parking diligence checks usable spaces, access hours and who controls them. Each opportunity retains its own terms, intended use, review and decision.

When two independent referrals may describe the same place, compare their offered premises, address, parcel and pin. A reviewer records the relationship and the reason. A changed identity, a conflicting relationship or a reversed review can withdraw previously shared evidence. Source and photo permissions remain effective when opening a saved property URL.

Existing intake sends new and corrected records to the research queue. The worker coalesces current inputs for the same reviewed physical property and keeps a dated result. Replaying an identical import leaves the completed result in place. The **Property research catch-up** workflow runs bounded batches on the deployed revision and reports aggregate work and retries. During the pilot, keep using the existing submission channels and compare two real team reviews before retiring a duplicate entry step.

### Reuse a site photo or open the research assistant

Once a custodian confirms that a referral and a Distributed Sites record identify the same property, **Manage photo sharing** appears on eligible photos. The custodian selects one image, confirms Moove owns it or has permission for internal reuse, and enters the caption and credit the receiving reviewers may see. The preview identifies the receiving property. Reviewers with Distributed Sites access can open the shared property link and see that image, its category, capture date, caption and credit. The original upload and private referral details retain their original audience.

**Withdraw shared photo** removes the published image from the property gallery. The platform checks the grant again when a saved image link opens. A replacement source or changed property association requires a new publication. Use **Ask about this site** in the confirmed property's evidence to open the existing research assistant with the Distributed Sites record selected. The reviewer can inspect the selection and enter a question.

## Review and transfer operational work

In **Market overview**, choose a market and period to compare source statuses, human decisions, capacity and the original dated planning references. Use the same reporting date, market, units and definition of supply as the issued management report. Record discrepancies with the owner of the source. An empty field, unknown amount and measured zero have distinct meanings.

Use the reviewed handoff adapter for a decision that has a corresponding native project field. Keep unsupported outcomes and next actions in the platform. For contractual work, record the source clause, obligation, due date or trigger, responsible owner and evidence of fulfilment. Delivery receives a revision-specific package. Rehearse receipt and rollback with the receiving system before changing which system owns a field.

## Shared tracker

Open **Site tracker** from the program selector or sign in at `/tracker`. Planning is a separate workflow from acquisition review. All signed-in accounts can open it after migration 058. App administrators manage imports and recovery. Existing viewers see a limited read-only projection. Contributors and reviewers edit the tracker. Private acquisition access remains independent. Only a tracker administrator who also has acquisition review permission may manage referral and pursuit references.

**Sites** shows one row per site and all planning fields visible to your account. Jump to a column group or scroll sideways. The address stays in view. Choose **Edit row** to change multiple fields and **Save row** to commit them together. Select the address to see the full form and history.

Tracker administrators with private acquisition review permission can select **Compare acquisitions** on **Sites**. The comparison reads current acquisition records on open, on focus, after a tracker revision and each minute while visible. The source update date can predate the latest import. A suggestion identifies a possible match only. Check the city, parcel, unit and offered rights in **Open referral**. When verified, copy its ID, open the tracker address and use **Acquisition link** in the full form. Check the pursuit separately. A Distributed Sites link points to the referral’s currently confirmed property. If evidence changes, revisit the association in the property record. The comparison never updates the tracker, the referral, the map or the forecast.

Use **Outlook** to add one schedule per capacity group. Each group has its own delivery stage, optional site link and monthly quantities. Only enabled schedules contribute to the charging forecast. Existing capacity marked Operating and Contracted counts at full weight in the plan. Pipeline groups use their own confidence or their linked site's default. Unweighted pipeline appears in gross supply. No date or site total fabricates a scheduled quantity. A blank demand cell is unknown. Zero is a recorded value.

Use **Save changes** to commit the edited monthly cells together. Active pages check for updates every three seconds. Review a collision against the shared value before saving again. **History** shows the latest 200 changes on a record. Use **Archive** to remove records from current planning. An administrator can restore archived rows or reverse a correction. History remains in the database.

### Operations

- Run the existing [production migrations workflow](../.github/workflows/production-migrate.yml) with the approved exact pending filename `058_acquisition_tracker.sql`. Leave deferred photo storage alone. Before migration the tracker API returns no records. The migration activates the tracker for existing accounts without provisioning new logins.
- Follow [offline capture and review](../scripts/tracker/README.md) in private storage. Import a reviewed JSON batch through **Import** as an administrator. The preview shows its counts before confirmation. Keep the manifest, approved row choices, readback and original files private. Never commit these files.
- **Backup** exports the current records and version metadata visible to the administrator. Restore a full backup to an empty tracker. History and access settings are database records and require database backup for full disaster recovery. A backup made by an administrator without acquisition review excludes restricted link IDs.
- For recovery, set the singleton `acq_tracker_settings.read_only` to true to stop edits, or `enabled` to false to suspend tracker access. A named `acq_tracker_grants` row overrides the account default, including an explicit denied role. Removing an override restores the default. Use the approved database procedure for production changes. Preserve the rows, history and receipts when reverting code.

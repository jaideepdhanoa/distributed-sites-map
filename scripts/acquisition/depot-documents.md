# Private document review worker

The [native offer desk research guide](depot-desk-research.md) covers source-linked assessments and next questions.

The worker leases a small batch of source-bound records from the production acquisition API. One job refers to one source record, revision and exact document locator. Review evidence belongs to the source-restricted dossier. Original files and page text stay out of logs, Git, workflow artifacts and Distributed Sites publications.

## Install and run

Install the packages in `scripts/acquisition/depot-document-requirements.txt` in a dedicated Python environment. Install the Tesseract binary and English language data on workers that process scans or photographs. The synthetic test command is `python -m unittest discover -s scripts/acquisition -p test_depot_document_worker.py -v`.

The scheduled workflow runs this command with its current production release SHA. It supplies the claim-and-complete bearer in `DEPOT_DOCUMENT_TOKEN`.

```sh
python scripts/acquisition/depot_document_worker.py run --release "$RELEASE_SHA" --max-jobs 4
```

`DEPOT_DOCUMENT_PUBLISHER_HOSTS` is a comma-delimited list of exact eligible publisher hosts. Each redirect requires a new host and path check. Connections use HTTPS, public DNS addresses pinned for the request, and a 20 MiB file ceiling. The two supported shared S3 endpoints restrict requests to their approved tenant path. Public-source jobs use anonymous requests. For an enrolled public listing on those hosts the reader inspects one HTML page (up to 1 MB) for an explicitly linked brochure or plan. One stable candidate may be downloaded anonymously under the same publisher and tenant checks as a direct file. The PDF still requires a matching premises page and passes the usual rights checks. The property panel preserves both the listing and the direct original. Multiple candidates, a login, an explicit reuse restriction, a link outside scope, or a query-bearing download require review. A registered file-specific grant cannot transfer to a new underlying document. Map and cloud share links retain their original context and describe which supporting original is needed. A folder link directs the team to choose a specific file without enumerating other contents.

Private Google Drive files require a registered extraction basis and a specific file ID. The worker checks `capabilities.canDownload` using the existing technical reader. Set `GOOGLE_SERVICE_ACCOUNT_JSON` or point `DEPOT_DOCUMENT_DRIVE_TOKEN_FILE` to an owner-only short-lived Drive token file. The service account uses the Drive read-only scope. An inaccessible file receives an unavailable receipt. Keep each source's existing permission settings.

For Asana referrals, an original `Attachment N` field with a canonical permanent asset link identifies the attachment. The scoped reader in `DEPOT_DOCUMENT_ASANA_TOKEN` needs task and attachment read access. The worker verifies the task, any project identified by the source permalink, and the file's parent through Asana's API. It reads a native attachment only from a fresh provider-issued download location. Each CDN redirect must resolve to an approved public Asana content origin or a signed object in one of its documented regional buckets. The service token stays on the Asana API origin. Neither the Asana token nor a signed download URL is retained in the evidence record. A Drive-backed attachment additionally requires a registered extraction grant and permission under the existing Drive reader. Filename-only references remain visible for manual resolution. [Asana attachment API](https://developers.asana.com/reference/getattachment) · [Asana content hostnames](https://help.asana.com/s/article/asana-ip-address-ranges-and-hostnames)

## Recover native source and archived links

Current literal HTTPS document fields enter the server queue when the source revision changes. Normal private source ingestion also observes native rich links, chips and archived cells after each capture generation. To recheck a capture or supply explicit extraction grants, an operator can run the same selector against its private root. That root contains `sheets/CURRENT`, the selected generation under `sheets/runs`, and its associated raw source sheets. Restrict the scratch directory to the operator (`0700`) and the token and policy files to `0600`.

```sh
python scripts/acquisition/depot_document_worker.py register \
  --release "$RELEASE_SHA" --private-root "$CAPTURE_ROOT"
python scripts/acquisition/depot_document_worker.py register \
  --release "$RELEASE_SHA" --private-root "$CAPTURE_ROOT" \
  --token-file "$OPERATOR_TOKEN_FILE" --rights-policy "$SOURCE_POLICY" --apply
```

A dry run reports reference and ambiguity counts. Apply registers each locator independently and checks the number registered or held. Archive recovery requires the exact source revision and a unique native referral match across the captured address, market, referral source and original flyer field. The archived row's native index disambiguates repeated addresses only when it uniquely identifies the current referral. Conflicts stay available for source review.

Normal acquisition `apply` reads an owner-only `production-ingest/depot-document-policy.json` under the private capture root. Supply `--document-policy /absolute/private/path.json` or `DEPOT_DOCUMENT_POLICY_FILE` when the capture is read-only. Each explicit worksheet grant is registered against a revision-matched native intake row, including trackers with no documents yet. Later normal captures use that standing scope for specific native Drive originals from the same workbook and tab. A withdrawn worksheet scope stays withdrawn. Approved publisher originals continue through anonymous screening. A folder link needs a file-specific source match before extraction.

The optional private policy accepts `extractionGrants`. A worksheet-level policy applies only to the indicated source worksheet and its approved full-source reader group. A file-specific policy additionally requires the exact source key, revision and SHA-256 of the literal locator string. Enter the rights basis already granted for the reader group in the private policy. Each new source-scoped extraction can then use that existing grant. A retained page preview requires a separate, exact file grant with `allowPageImages` set to true. See `rights_for` in `depot_document_register.py` for the field names. Changing a URL or revision invalidates the file-specific grant.

An explicit source prohibition on use, disclosure or copying without written consent places the entire document on hold. The hold contains no page excerpts, regions or images. The reader checks the final page as well as the offered-premises pages. Copyright notices by themselves do not trigger this hold. Only a source custodian's written-consent record bound to the recomputed original-file digest permits restricted internal facts. This override carries no image or broader publication rights.

## Read the result

PDFs use positioned native words. Sparse PDF pages, raster-dominant drawings with a native footer, and standalone PNG, JPEG or WebP images use local Tesseract OCR when available. Hybrid drawing pages merge native and OCR lines on that page and retain OCR provenance. The worker limits OCR to 15 pages and a 70-second start budget per document. An explicitly labeled broker contact block cannot supply the property address. UTF-8 plain text uses line and form-feed page positions. Physical dimensions, page order and relative boxes are preserved for source review. Automatic excerpts require a numbered street match plus a city or ZIP on the same page, along with the named offered suite or lot when applicable. Unmatched pages retain page metadata for an authorized reviewer to attest against the original's digest. Returned page metadata is capped at 24, prioritizing matching pages.

On a matched site or floor plan, the worker can mark candidate rows of repeated striping. These are visual cues for manual review. A reported count, electrical nameplate, loading door or route remains a source assertion until independently validated. Internal rendering for OCR and geometry does not authorize a stored thumbnail. Approved preview images appear only on the same restricted evidence record.

The scheduler receives aggregate counts. An unavailable original follows the server's capped retry policy. An unsupported file or failed premises match stays visible for review. Revalidation and revocation control continued availability of retained derivatives. A new source revision requires a new review.


A baseline custodian can POST `{"action":"progress","jobIds":[...]}` to the release-pinned jobs endpoint to reconcile up to 40 exact registration receipt IDs. Each known ID returns its stored status, attempt count, whether the source binding is current, whether a rights basis was recorded, and whether the original is subject to a rights hold. A superseded binding can retain its last status. Unknown IDs are omitted. Use `inspect` to retrieve still-authorized extraction evidence.

## Recover a known source

Normal scheduled runs rank the latest offer decision and source stage across all markets. Fresh work runs ahead of periodic checks at the same priority. A manual dispatch defaults to queued-only mode, which stops when newly queued sources have been processed.

A source custodian can request `sourceProgress` with up to 100 known bindings. Each requires its source system, key, current revision, original cell and locator SHA-256. A match returns its input index, document and property IDs, recorded result and reason, attempt count and rights state. Missing or superseded bindings are omitted. This command reads no original content. The scheduled worker credential cannot call it.

After the original becomes available, or an applicable reader changes, `retrySources` accepts up to 40 exact current registered documents with the status, attempt number, revision and locator hash just read. It only queues previously unsuccessful jobs with a current analysis grant and no rights hold. A stale or repeated request is skipped. It cannot grant access or reopen a revoked document. The worker's `--queued-only --job-ids <owner-only JSON file>` restricts local processing to those exact jobs without waiting for scheduled retries. Keep job IDs and all source and per-offer receipts private.

For a directly verified publisher PDF on a new host, the source custodian can call `permitPublisherOriginal` with that registered publisher job’s ID, source revision and exact URL hash. The original must have a recorded right to analyze the file, a premises match basis and a source date. Its anonymous HTTPS request accepts only that exact PDF path. A US government Agenda Center attachment may instead use its numeric item path and its single numeric fileID parameter. For a city using another domain, pass `municipalIssuer` with the separate same-origin official `publicationUrl` and the SHA-256 of the reviewed original as `originalSha256`. The worker verifies the downloaded bytes against that edition before extracting. Both formats require PDF bytes, prohibit redirects, and use the same public-IP pinning, tenant boundary and file limits as other publisher downloads. The permission follows only this document, revision and rights basis. It does not enable sibling paths, other tenants, or the whole host.

### A file shared with an individual Google Drive reader

Use `depot_drive_grant.py` after the named reader can download the **specific registered worksheet file**. Keep using the normal hosted worker for its own grants. Using the same authorized connected Drive account throughout, retrieve `about.user(emailAddress,permissionId)` or the connected Google profile (`email,id`), read the original file metadata with `files.get`, download the original binary from Drive in the same signed-in account, and repeat the metadata read. Both metadata snapshots must contain `id,version,mimeType,size,sha256Checksum,trashed,capabilities(canDownload)`. Native Google Workspace exports, shortcuts, folders, view-only links that forbid download, changed versions, and files over 20 MiB are ineligible. The custodian attests these native responses through the release-bound baseline import role. The import never needs the reader's OAuth token or browser session.

Store the binary and the raw proof locally with mode 0600. The proof JSON has fields `expectedReader` (the email on the access request), `user` (the Drive User or connected Google profile object), `source` (the original worksheet `sourceSystem,sourceKey,revision,sourceCell,locatorHash` tuple), `locator`, `before`, `after` (the two Drive File objects), and `beforeAt`, `afterAt` (UTC observation timestamps within ten minutes). The command checks the observed file version, content hash, byte count, media type, download capability, named reader, current source revision, exact registered locator and native access basis. It submits one job and accepts the existing review/rights holds.

An individual grant records a protected provider receipt and makes the verification status visible on the referral. The original, images and extracted facts stay out of shared storage. For factual use in the **existing private acquisition team** only, supply `internalFactsPermission` containing the original `sha256`, a `basis` describing independently documented permission for this audience, and a `reference` to the written record. Do not use the viewer grant or worksheet link as this permission. Broader sharing and page images are ineligible. Source withdrawal and expiration follow the normal worker lifecycle.

```sh
python scripts/acquisition/depot_drive_grant.py --proof "$grant_proof" --original "$grant_original" \
  --checkpoint "$grant_receipt" --release "$release" --token-file "$custodian_token_file"
```

A completed checkpoint can be rerun without submitting another job. An interrupted completion retries the identical payload and lease. When a stale proof or expired lease is rejected, keep the earlier receipt for audit, obtain fresh native metadata and use a new checkpoint.

## Confirmed Drive viewer requests

A source custodian can record an observed Google Drive “Request sent” confirmation for the exact enrolled worksheet reference and current source revision. POST `recordDriveViewerRequests` with `requests`. Each entry has `sourceKey`, `sourceCell`, `revision`, the SHA-256 `locatorHash`, `requesterAccount`, `observedAt`, `role: "Viewer"`, and `providerConfirmation: "Request sent"`. Include `submittedAt` only when a submission timestamp was observed. A confirmation records no document grant or outreach action. Replaying the same binding and requester preserves the first recorded acknowledgment.

Use `readDriveViewerRequests` with `bindings` containing the four exact binding fields. An optional `requesterAccount` lets the custodian recognize a previously requested provider file across locator aliases before requesting again. The response indicates whether a current extraction has retrieved the original since confirmation. Once the original is accessible to the document reader, replay the existing eligible job and inspect its result. Scope-specific viewers never receive a requester identity. Folder acknowledgments do not authorize discovery of their contents.

# Private acquisition intake

Run from the repository root with Python and `requirements.txt`. The runner reads upstream sources. It stores private snapshots and pending imports outside the checkout. The `publish` action sends normalized records to the signed-in platform's dedicated importer. Run it with the pilot endpoint before enabling a production destination.

## Recurring intake

Use a persistent private runner, a private directory on durable storage, and a recurring invocation of the following command. The directory must be dedicated to this job outside any public repository. The process serializes concurrent invocations on that directory. Back it up with its cursor, raw evidence, records and receipts together.

```sh
python3 scripts/acquisition/sync_intake.py --private-dir "$INTAKE_SPOOL" run --config "$INTAKE_CONFIG" --publish
```

Use this shape for the private config. Omit a channel that is not configured. Supply the exact example task IDs identified during the initial Asana inventory.

```json
{
  "asana": { "project": "<project ID>", "exampleIds": ["<example task ID>"] },
  "gmail": { "mailbox": "<authorized mailbox>", "labelId": "<user-created intake label ID>" }
}
```

- Asana uses `ACQUISITION_ASANA_READ_TOKEN` for GET requests to the configured project. Every run enumerates all active and completed tasks, their comments and attachment references. Form status, task completion, and what a participant said in a comment are distinct fields. Store example IDs privately and use the same list on every run. An optional private `commentEvents` map attaches verified handoff, first-review, availability, outstanding verification and transaction facts. Key by task ID and supply an array with `storyId`, `event`, `value` and `textSha256` (SHA-256 of the trimmed source comment). A changed or missing comment invalidates that claim. The derived fact retains the source date, author and comment.
- Gmail requires a designated mailbox and an existing intake label. Use `ACQUISITION_GMAIL_OAUTH_FILE` for a mode-0600 authorized-user credential with the Gmail readonly scope and refresh capability, or inject a fresh short-lived `ACQUISITION_GMAIL_READ_TOKEN` for each run. A profile or label mismatch stops that channel. The first pass lists all labelled messages. Later passes reconcile history; expiry triggers another scoped full read. Run the `gmail` command with `--full` for a periodic inventory. Original message and thread IDs, MIME parts and available attachments are retained privately. Oversized externally stored attachments retain their provider reference for manual retrieval.
- Publishing requires `ACQUISITION_IMPORT_URL`, including `/api/acquisition/import`, and a dedicated `ACQUISITION_IMPORT_TOKEN`. Leave off `--publish` to stage only. `state/last-run.json` records completion and failure counts per configured channel. A source failure leaves its last successful checkpoint in place; healthy sources can continue. Source disappearance never sets a commercial disposition.

## Broker options and review

The survey reader recognizes address columns in CSV, TSV and Excel workbooks and explicit address labels in text. The Excel reader inspects all tabs. With `pdftotext` on the runner's PATH or the native PDFKit reader on macOS, the PDF reader evaluates labelled addresses and tables page by page. Unrecognized columns, missing addresses, scanned pages and unreadable attachments go to review. A survey with five recognized property rows produces five evidence records. The covering email and any unstructured information can queue separately. A new email or revision of quoted terms retains its own source. Human checks establish whether different submissions refer to the same opportunity.

For a held Gmail item, store a private JSON review manifest. The `stagedRecord` value is the filename stem under `records/`. Assign stable option IDs, locate the options in the original attachment, and designate the reviewed option that replaces the original held item.

```json
{
  "stagedRecord": "<hash>",
  "reviewedAt": "2026-01-02T10:00:00+00:00",
  "reviewedBy": "<reviewer>",
  "primaryOptionId": "option-a",
  "options": [
    { "optionId": "option-a", "address": "<address>", "market": "<market>", "sourceText": "<page and evidence excerpt>" },
    { "optionId": "option-b", "address": "<address>", "market": "<market>", "facts": { "Source page": "3" } }
  ]
}
```

```sh
python3 scripts/acquisition/sync_intake.py --private-dir "$INTAKE_SPOOL" review-options --input "$REVIEW_MANIFEST"
python3 scripts/acquisition/sync_intake.py --private-dir "$INTAKE_SPOOL" publish
```

Revisions preserve previously reviewed option IDs and the primary option. A change to a commercial decision remains a separate human action. Retries reuse the same import key and store a receipt after the API acknowledges the record. Replaying a single-channel full inventory against the same spool does not duplicate unchanged records.

## Reviewing a repeated or corrected survey

The production [sealed Gmail relay](gmail-relay.md) delivers the individually admitted excerpt, location or parcel, market, original message time and source link. The local attachment parser and its reviewed-options command can also produce native option observations when an operator runs that separate intake workflow. Each received message keeps its own source identity in both paths.

A full-source reviewer opens an incoming Gmail option, chooses an original survey and compares the two packets. Check the exact suite, offer, proposed use and predecessor against the source before selecting each mapping. A verified repeat keeps the primary referral and its commercial facts. A verified correction displays the changed values on that same referral and retains the earlier evidence. The native entries, reviewer reason and source links are available in survey history. A different deal at the same property remains a separate referral.

Unmatched options, conflicting identifiers, duplicate candidates and incoming referrals with independent work stay in review. Acquiring independent work or receiving a new native revision resurfaces a previously grouped member. The primary continues to show the exact previously reviewed terms and flags the member for review. A change to the primary native source reopens its current native evidence. A full-source reviewer can withdraw the most recent link with a reason, then refresh and compare again. Withdrawing a link preserves both submitted sources and the audit record. The private worklist applies grouping before pagination. Project readers continue to receive only their authorized native sources and published summaries.

The workspace deploy can precede migration 053. Until the migration is applied, the private worklist uses its original query and the comparison endpoint reports that its database update is pending.

## Offline source replay

`asana-export --input <private-json> --example-id <id>` accepts a full `{project, tasks, capturedAt}` export. Each task includes its custom fields, user comments and attachment references. Repeat `--example-id` for each sample. `gmail-export --input <private-json> --mailbox <mailbox> --label-id <id>` accepts `{mailbox, labelId, capturedAt, messages}` with Gmail full-format messages from the designated label. Include attachment data when available. Offline replay never advances an online Gmail cursor.

Tests use synthetic mail and project tasks. They perform no external requests.

```sh
python3 -m unittest discover -s scripts/acquisition -p 'test_sync_intake.py'
```


## First-review target

The five-weekday target applies to US internal referrals. A native submitter can select **Internal referral for a confirmed US site**. For a configured internal Asana project, the server qualifies its current lead records only when the original task permalink matches the project and task ID and the source market is on the operator-verified US list. A conflicting country excludes the record. Configure the server-only `ACQUISITION_US_INTERNAL_REFERRALS` JSON with `asanaProjectId` and `usMarkets`. The local pilot reads the same JSON from its private `review-policy.json`. Keep the actual project and market list private.

Qualification annotates reads and preserves original source revision hashes. Broker mail, other projects, international or unknown markets, and unqualified manual receipts retain their received date with **No configured review target**. On a record with several sources, only the applicable internal referral starts the clock. Its documented review or a subsequent human platform decision closes the clock. The calendar counts Monday through Friday starting the day after submission.

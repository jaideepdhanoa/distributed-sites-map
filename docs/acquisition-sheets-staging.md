# Acquisition spreadsheet staging

The operator provides a private directory outside the checkout. Its `sheets/source-register.json` lists workbook IDs, market, allowed tabs and intended access. A private source owner supplies that register. Credentials are read from the environment. Existing locally captured snapshots can be staged without credentials.

## Capture and reconcile

Use a Google access token with read-only Sheets and Drive metadata scopes. The token must belong to an account that can already open the registered workbooks. Run these commands from the repository root.

```bash
python3 scripts/acquisition/sheets_capture.py --private-dir "$ACQ_PRIVATE_ROOT/sheets"
python3 scripts/acquisition/sheets_stage.py --private-dir "$ACQ_PRIVATE_ROOT/sheets"
python3 -B -m unittest discover -s scripts/acquisition -p 'test_sheets_stage.py'
```

The first command uses `GOOGLE_SHEETS_ACCESS_TOKEN`. It reads the complete grid of each enrolled workbook tab, including hidden tabs, formulas, errors, notes and links. It checks the workbook modification time on both sides of the read. A permission failure, a missing registered tab or a concurrent edit leaves the preceding successful raw snapshot selected. Newly discovered tabs are saved for classification. Removing a source requires a deliberate register change. Capture generations are kept in `captures/`. For the initial connector capture the equivalent source layout is `raw/<spreadsheetId>/<sheetId>.json`.

The second command writes a private staging generation and publishes its ID to `sheets/CURRENT` atomically. Its manifest records per-tab SHA-256, original location, timestamps and row counts. Candidate records carry source-entered fields, native IDs and stable sheet URLs. The row ledger supplies exact row links, complete text and cell-level evidence. A sheet sort can move a row link. The captured coordinates and snapshot checksum establish which version the link described.

`historical-import.jsonl` records older observations and a possible relationship to current source keys. A unique match requires the same workbook, market and normalized address. Multiple candidates stay in review. A renamed property can remain unmatched. These matches never authorize a deal decision. Generic workbook titles, tab names and row counts do not establish a property identity. Template and calculated cells are retained in original snapshots. `source-changes.jsonl` reports additions, revisions and missing records against the preceding complete generation. A missing row does not close a deal.

## Rehearse against local PostgreSQL

The runner uses PGlite and ignores external database URLs. With no database arguments it uses memory. Persistent mode accepts an owned private root with mode 0700 and a single new directory name. It refuses a symlink, an existing unrecognized database directory, a non-private storage tree, or a path in the repository. All feed paths for persistent mode must be under the private root. The folder contains acquisition migrations, private PostgreSQL storage and aggregate reports. Use an encrypted volume and the same local OS account to reopen it.

```bash
ACQ_RUN_DIR="$ACQ_PRIVATE_ROOT/sheets/runs/$(cat "$ACQ_PRIVATE_ROOT/sheets/CURRENT")"
node --import tsx scripts/acquisition/sheets_rehearse.ts \
  --private-root "$ACQ_PRIVATE_ROOT" --database staging-postgres \
  --history "$ACQ_RUN_DIR/historical-import.jsonl" \
  "$ACQ_RUN_DIR/import-records.jsonl" "$ACQ_PRIVATE_ROOT/intake/records"
```

Each feed argument accepts a JSONL file or a directory of individual acquisition input JSON records. The historical feed is optional. To apply revised Asana records, use the same database name and substitute the revised source-record directory. Replay the command to verify stable source bindings, revisions, stored receipts and prior property IDs. Aggregate outputs are written to `staging-postgres/last-rehearsal.json` and its dated `reports/` directory. Keep the complete directory private.

The first-pass queue excludes templates and previously tracked spreadsheet rows. The limited viewer sees only explicitly workspace-visible projections. Authorized private-source viewers can resolve historical rows using `GET /api/acquisition/history?siteId=<uuid>`. The response separates uniquely matched source rows from the number of ambiguous matches. Unmatched rows and source-access exceptions are available in the private reconciliation outputs. Capture time is the time the historic sheet was observed. Individual source fields may contain separate transaction or status dates.

The runner leaves existing decisions intact. Persisting this staging database does not enable scheduled capture, change source sharing, import production data, or publish a workspace.

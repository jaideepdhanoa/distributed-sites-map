# Move an existing local tracker to shared planning

This tool works offline. It never connects to the app or database. Use Node 22 or newer. Keep originals, downloads, the copy inventory and every output in a private location outside this checkout. The repository and its CI logs are public.

## Preserve each original

1. Make a private inventory with one ID per editor, device, browser profile, location and file version. Retain an untouched copy of the HTML file with each ID. Record unavailable copies and any known differences. Keep the original path, browser profile and tab intact.
2. For an **already open trusted tracker**, ask the owner to pause editing. Before refresh, import or opening Outlook, review and run the contents of `capture.js` once in that tab’s developer tools console. Inspect the downloaded JSON locally. The helper reads four application keys, the live tracker data and form controls, then creates one local download. It sends nothing over the network and does not update the page or storage. Do not run it on an unrelated page.
3. For a **closed tab**, preserve the profile before opening anything. The legacy app can overwrite records at startup. An authorized operator can recover storage from the original profile with page startup paused before initialization. Record missing memory and drafts. Avoid using a replacement HTML page to collect the data. A new path can point to different storage.
4. Check `storage`, `memory`, `warnings` and `drafts` in the download. An absent storage key that could be read is null. A key that could not be read is omitted and flagged. An empty array remains an empty array. The form inventory contains both displayed and potentially unsaved fields. It is evidence only. Never apply every displayed field as an edit.

## Compare and review

Create the private parent folder first. Each command uses a fresh, nonexisting output directory and fails if it would reuse an existing one. Supply each original HTML immediately before its corresponding capture files. Use a different original when the version changed. Preserve input order on repeat runs.

```sh
node scripts/tracker/reconcile.mjs ../private/comparison \
  ../private/original-a.html ../private/session-a.json \
  ../private/original-b.html ../private/session-b.json
```

- **review.json** identifies each input by sequence and SHA-256. Each row keeps its source options, comments, quantities, metadata, differences relative to its own original and a list of conflicting fields. Browser identities and timestamps are evidence only. Source totals are raw enabled quantities with no confidence weighting. Check warnings, generated zeros, possible automatic stage changes, missing rows, possible deletions, unapplied edits in forms and differences in the monthly series.
- **decisions.json** is a review template. Keep the original and edit a copy. Supply the reviewer, an ISO date and time with numeric offset in `reviewedAt`, and notes on drafts, unavailable inputs and the chosen baseline. For each row set `use` to an option in `sources` or `exclude`. Record a reason for exclusions, conflicts, missing values or overrides. A blank choice always stops preparation.
- A selected option supplies a complete row. Use `overrides` for reviewed changes to individual fields or month keys. A reviewed group can refer to an included site's generated UUID through `siteId`. Groups stay unlinked by default. Check counts and units before linking groups. Never total both group capacity and the site figure.
- IDs use the kind, market, exact label and same-label occurrence. Duplicates, renames and aliases require review. Retain the intended original ID by selecting that row, correcting the label in overrides and excluding the duplicate with a reason. Domain checks run again in the shared tracker. Do not use this initial import process for routine editing after launch.

```sh
node scripts/tracker/reconcile.mjs ../private/reviewed \
  --decisions ../private/approved-decisions.json \
  ../private/original-a.html ../private/session-a.json \
  ../private/original-b.html ../private/session-b.json
```

**preview.json** holds the create-only batch. Every field starts at expected version zero. The lower-case hexadecimal SHA-256 covers the UTF-8 JSON serialization of the patches. Preserve the original key order. Review the resulting **totals.json** against the originals by market, month and measure, and reconcile all exclusions. A changed source invalidates prior decisions. Preserve the reviewed batch and its decision file together. A new decision hash in the batch reason links to the review even when the final values did not change.

With just one HTML and no captures, the tool can produce a template-only rehearsal preview. It contains the embedded starting values and cannot include browser edits. Never mistake it for a verified copy. For the formal review, repeat with the completed decisions even when the HTML was the only available source.

Use the signed-in administrator import after the approved production change. Reuse the exact batch and check its receipt before retrying. Read the saved records back. Verify the inventory, status, comments, monthly values and access permissions before releasing editing. Preserve all subsequent changes if a rollback is necessary.

## Run synthetic checks

```sh
node --test scripts/tracker/*.test.mjs
```

The reader accepts the supported legacy constant names, JSON-style scalars, unquoted object keys and trailing commas. Dynamic JavaScript, unsupported syntax and ambiguous declarations are rejected without running the original file. Do not work around a parsing error by executing an untrusted export.

## Verify the first load

Before team edits start, use Backup in the signed-in administrator view. Check that both independent content hashes are valid and compare every saved field, ignoring row order and server revision metadata.

```sh
node scripts/tracker/verify.mjs ../private/reviewed/preview.json ../private/backup.json
```

The command prints counts without private values. Exit 0 indicates an exact match, 1 a discrepancy and 2 an invalid input. Investigate differences privately before retrying. A later backup may legitimately include new edits. Never overwrite these with the first-load file.

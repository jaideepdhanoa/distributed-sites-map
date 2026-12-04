# Connected acquisition capture

The private hourly job reads one Asana referral project and the current candidate tabs in the registered regional Google trackers. It writes changed evidence to a second, dedicated Google spreadsheet. The procedure uses the owner's connected accounts. It does not edit source tasks, tracker cells, sharing or email. The active installation keeps the actual source register, account selections, run IDs and receipt files outside the repository.

## Cloud run

The queue contains Configuration, State and Packets. Configuration holds the approved source list and reviewed worker. The scheduler pins their SHA-256 digests and checks them before executing the worker. The worker verifies that only the configured owner and the configured machine reader can access the queue before reading sources or writing packets. The service account has read-only access to the queue file. It needs no access to original source workbooks or the Asana project.

The baseline index uses the provider modification times for existing tasks, and per-row hashes in each registered live tab. Regionally archived rows, supporting reference workbooks, new unregistered tabs and unverified sources stay outside the active queue. Changed workbook reads retain notes, formulas and rich links. Hashes ignore formula recalculation and row reordering. Keys use the supplied site ID or index followed by a normalized address fallback. Multiple rows sharing a key are withheld for review. A task with 50 returned comments reaches the connector's bounded comment limit and stays pending for fuller review. An absent source unit never deletes an existing record.

The worker commits packet chunks and the corresponding checkpoint in a single Google Sheets batch. It re-reads the open workbook's provider timestamp after fetching cells and verifies the previous private checkpoint before the write. A later run can repeat a failed read or transaction. Overlapping producers can produce redundant observations if simultaneous conditional reads precede simultaneous writes. The consumer verifies packet integrity, normalizes by provider source key and revision, uses the restricted import credential, and deduplicates domain records through server receipts.

The consumer reads the private Packets tab. Its seven columns are packetId, part, parts, sourceSystem, sourceUpdatedAt, observedAt and jsonChunk. Parts start at one. Reassemble one complete packet in part order and compare SHA-256 of its UTF-8 JSON with packetId. The queue contains source observations; the API independently validates permitted sources and access scope. Real source values, source IDs, access tokens, workbook IDs and packet bodies must stay out of the repository and action logs.

## Private local fallback

Work Mode can run connected_poll.js with tools, repoDir and rootDir bindings when the registered operator is on the private staging host. Provide an absolute repository path and an external mode-0700 private path containing the baseline source register and the Asana staging controls. A manual run reads and stages the same source inventories locally, independently of the hosted Drive queue. The local mode does not publish queued records. The hosted worker has no dependency on local filesystem paths.

## Verification

Run the deterministic tests from the repository root.

```sh
node --test scripts/acquisition/test_cloud_queue.cjs
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/acquisition -p 'test_connected_asana.py'
```

For installation, cloud_queue_seed.cjs serializes the fingerprint-only index from an operator's verified private staging directory. Redirect its stdout to a mode-0600 private file. Read back the queue ACL, the live Configuration and State, and the accepted source registry before enabling a job. A probe should report expected source counts, zero failures, and no new records when the source versions match. Enabling production delivery is separate and requires the independently verified baseline receipt.

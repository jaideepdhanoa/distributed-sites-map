# Reviewed decision handoff to Asana

The operator reconciles one reviewed acquisition lead with one existing task. Planning is the default. The private manifest shows the original Asana values, the proposed values, both versions, and the approved mapping. A human disposition in the platform decision history is required. An imported comment, an intake submission or a screening flag cannot initiate a handoff.

Keep the mapping, original snapshots, manifests and receipts on durable private storage outside the checkout. Use one shared state directory for every operator working on the same task. The directory lock serializes invocations against that state. Back up the state and manifests together. The command prints a status and an approval digest. Review the private manifest for its actual field values.

## Prepare the mapping

Use actual project, task, site, custom-field and enum-option identifiers from an authorized inventory. The following values are synthetic. Include only intended disposition options. Omit the nextStep mapping for a disposition-only handoff. List the exact non-identifying action labels approved for that project under `approvedValues`. Free text outside this list is withheld and recorded in the manifest. A blank next action leaves the Asana field as it was.

```json
{
  "siteId": "synthetic-site",
  "taskId": "100",
  "projectId": "200",
  "projectName": "Synthetic project",
  "fields": {
    "disposition": {
      "id": "300",
      "name": "Review outcome",
      "options": {
        "pursue": {"id": "400", "name": "Pursue"},
        "hold": {"id": "401", "name": "Hold"},
        "pass": {"id": "402", "name": "Pass"}
      }
    },
    "nextStep": {"id": "301", "name": "Next action", "approvedValues": ["Inspect access"]}
  }
}
```

The lead must contain a current Asana source bound to this task. The open task must belong exclusively to the named project visible to the service identity. The field names, types, enabled options and option labels must match. The provider adapter addresses only that task and writes only changed custom fields. It does not assign people, change membership or completion, add followers, post comments, create tasks or send messages.

## Reconcile

For an offline rehearsal, provide a JSON object with `site` from the private acquisition workspace response and `task` from an Asana task GET, including memberships, the mapped custom fields, option metadata and the task modification timestamp.

```sh
python3 scripts/acquisition/asana_handoff.py --private-dir "$HANDOFF_STATE" --mapping "$HANDOFF_MAPPING" --offline "$HANDOFF_SNAPSHOT"
```

For a current reconciliation, omit `--offline`. Supply the approved platform origin under `ACQUISITION_REVIEW_ORIGIN`, an authenticated private-source reader's session in `ACQUISITION_REVIEW_COOKIE`, and `ACQUISITION_ASANA_READ_TOKEN` for the approved Asana identity. HTTPS reads use fixed endpoint paths and disable redirects. Live planning uses GET only. The reader follows the workspace cursor to the mapped lead and reads all of that lead’s evidence and decision pages against the same site version.

## Apply one reviewed manifest

The operator reviews the manifest, confirms the remote field and project audiences, and reserves exclusive editing of the mapped fields for the apply window. Verify the Asana field notification setting is disabled and project rules, webhooks and integrations cannot send notifications from the change. A missing or enabled dropdown notification setting blocks the write. Use a dedicated service identity with the relevant project visibility and read/write scopes. Keep live delivery disabled if these conditions cannot be established.

```sh
python3 scripts/acquisition/asana_handoff.py --private-dir "$HANDOFF_STATE" --mapping "$HANDOFF_MAPPING" --apply "$REVIEWED_DIGEST" --confirmed-quiet-window
```

Inject the scoped writer credential as `ACQUISITION_ASANA_HANDOFF_TOKEN` for this invocation only. The runner validates the approved digest, current platform review and source binding, task membership, field settings, original values and Asana modification time. It journals intent before issuing PUT and reads the task back independently. Asana's documented task update endpoint changes the specified fields and does not document a compare-and-set guarantee for the interval between GET and PUT. The single-writer window covers this interval. [Asana task update](https://developers.asana.com/reference/updatetask) · [Custom field settings](https://developers.asana.com/reference/custom-field-settings)

## Recover an interrupted delivery

Re-run the same approved digest first. If the desired values are already visible, the runner records the verified readback without a second write. A newer platform review, divergent task values, or inconsistent mapping stops delivery. Preserve the receipts.

If the previous request is known to have finished and the original task values and modification time still match, the operator may add `--retry-unapplied` to the same approved invocation. If the task changed after a pending attempt, generate and review a fresh live manifest. After verifying the original request is no longer in flight, retire the old intent with the replacement digest. Retirement re-reads both sides and changes only the local receipt. Applying the replacement is a separate action.

```sh
python3 scripts/acquisition/asana_handoff.py --private-dir "$HANDOFF_STATE" --mapping "$HANDOFF_MAPPING" --retire-pending "$OLD_DIGEST" "$NEW_DIGEST"
```

Run the offline tests with `python3 -m unittest discover -s scripts/acquisition -p test_asana_handoff.py`. They use synthetic tasks and a mock provider.

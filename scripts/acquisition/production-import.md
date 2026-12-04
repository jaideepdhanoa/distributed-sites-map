# Production import and readback

Use a private source directory containing the reviewed Sheets generation, original and revised Asana manifests and validated display-field grants. The input directory and credentials stay on the private runner. The operator selects an exact release deployed on the production alias. Store the high-entropy machine token at `production-ingest/runner.token` inside the private directory, owned by the operator with mode 0600. Configure its SHA-256 verifier in the application's `ACQUISITION_IMPORT_TOKEN_SHA256` setting.

Prepare the packet and check its cardinalities before applying it. Source, observation, archive and summary counts describe different objects. A project example and a historical drop both retain their evidence and source identities.

```sh
python3 scripts/acquisition/production_ingest.py prepare --private-root "$ACQ_PRIVATE_ROOT" --grants "$ACQ_SUMMARY_GRANTS"
python3 scripts/acquisition/production_ingest.py status --private-root "$ACQ_PRIVATE_ROOT" --release "$ACQ_RELEASE"
python3 scripts/acquisition/production_ingest.py apply --private-root "$ACQ_PRIVATE_ROOT" --release "$ACQ_RELEASE" --grants "$ACQ_SUMMARY_GRANTS"
python3 scripts/acquisition/production_ingest.py verify --private-root "$ACQ_PRIVATE_ROOT" --release "$ACQ_RELEASE" --grants "$ACQ_SUMMARY_GRANTS"
```

Apply the approved database migrations before loading data. Confirm the status response reports production, the expected release and the intended account counts. The loader sends source observations in order, followed by archive links and explicitly vetted summary fields. It verifies the old and current revisions, original archive fields and exact projected summaries. The private run receipts retain aggregate counts and packet hashes. Running the same packet again reuses request keys. After an interruption, keep the same inputs and resume the command. When a release changes, read its status and review the new release before retrying.

`--delta` selects the added and revised worksheet rows recorded for the current generation. A removed row remains visible as a source exception. Reviewed archive links and adjudicated summary grants require their own updated inputs. Keep recurring publication disabled until the initial baseline and access checks have a verified receipt.

## Continuous source delivery

A hosted source reader captures authorized regional workbook tabs and project tasks into the dedicated private observation queue. The queue consumer verifies the pinned Drive object and technical reader, checks each packet and source binding, and advances its signed cursor after confirmed delivery. Its credential can append restricted Sheets and Asana records. On an interrupted run it can replay a stable packet. A missing or damaged cursor triggers verification and replay from known inputs.

Accepted email uses a separate private relay. The source reader seals only approved property fields and the original source locator. The final worker verifies the recipient and reads a source-generated cryptographic challenge before delivering a record through its restricted Gmail credential. A zero-input run verifies endpoint access without inserting a test property. Credentials, cryptographic configuration, workbook IDs and source excerpts belong only in the approved private execution environment.

The baseline operator verifies the deployed release and source corpus before enabling either downstream delivery schedule. The production workspace exposes each permitted source through its intake list. A custodian can publish selected team display fields, verify the saved projection, or withdraw it from Source history. A restricted source revision preserves an already-reviewed display until a custodian changes it.

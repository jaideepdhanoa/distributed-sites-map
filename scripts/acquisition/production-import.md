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

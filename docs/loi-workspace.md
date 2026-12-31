# Offer and LOI workspace

The site record owns one private versioned proposal with alternative structures. Opening, target, review threshold, economic ceiling and documented authority are separate values. A screening result can never grant authority. Use synthetic data only in this repository, tests, PR notes and CI output.

## Resume in order

Start from branch feature/loi-proposal-workspace. Read AGENTS.md and DESIGN.md and compare git diff origin/main...HEAD. Check off a step only after its verification passes. Preserve unrelated changes.

1. Clarify the shortlist price. Identify the active utility assumption, retain the discovery filter and prevent mixed-rights quotes from becoming a single price.
2. Add lib/loi economics and comparison tests. Check cash losses, ground rent counted once, lease escalation, post and volume stresses, inverse price and upgrade limits, impossible and missing inputs.
3. Link a site-scoped proposal revision to source and selected charging case. Enforce permissions, stale input detection, idempotent retries, revision conflicts and protected history. Draft storage must not change commercial stage, approve spending or send anything.
4. Mount the editor in the signed-in site panel. Exercise proposal creation, alternative comparison, a changed quote, repricing, evidence, conditions, revision history and recovery.
5. Render internal memo, slides and print output from the same revision. Keep seller material separate by allowlist. Verify outputs using two private reference deals outside this repository. Only publish synthetic examples.
6. Run the controls, surface tests, unit tests, build and browser checks. Confirm desktop and phone behavior, open a PR and verify the required checks in AGENTS.md. Record any incomplete gates before attempting a release.
7. After deploy, read back signed-in access, check for client errors and confirm history and source permissions. Do not write production records, alter secrets or send materials as part of verification.

## Rollback

Revert the application commit if a read, permission or calculation regression appears. Preserve private revisions and evidence. Never backfill decisions or delete audit events as part of rollback. Compare the prior case before using a changed source.

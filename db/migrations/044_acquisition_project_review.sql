-- Only decisions explicitly taken under an intake project's authority may be
-- shown to its project reviewers. Existing global decisions remain private.
ALTER TABLE acq_decisions ADD COLUMN project_review_scope text;

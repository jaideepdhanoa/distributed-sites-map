-- Source rows from the historical change log have their own identity.
CREATE TABLE acq_rag_history (
  source_row integer PRIMARY KEY CHECK (source_row >= 2),
  source_url text UNIQUE NOT NULL,
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{64}$'),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object')
);

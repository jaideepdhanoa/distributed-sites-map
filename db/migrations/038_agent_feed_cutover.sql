-- Applying this migration starts prospective feed projection at this database's
-- transaction time. Reapplying leaves its original boundary intact.
CREATE TABLE IF NOT EXISTS agent_feed_cutover (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  starts_at timestamptz NOT NULL DEFAULT transaction_timestamp()
);
INSERT INTO agent_feed_cutover (singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS agent_inbox_projected_event_idx
  ON agent_inbox (split_part(idempotency_key, ':', 2))
  WHERE split_part(idempotency_key, ':', 1) = 'event';
CREATE INDEX IF NOT EXISTS events_feed_order_idx ON events (created_at, id);

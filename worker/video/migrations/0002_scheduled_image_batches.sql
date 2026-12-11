CREATE TABLE IF NOT EXISTS image_batches (
  id TEXT PRIMARY KEY,
  repository_key TEXT NOT NULL,
  owner TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  scheduled_day INTEGER NOT NULL,
  scheduled_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  data_json TEXT NOT NULL,
  UNIQUE(repository_key, owner, idempotency_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS image_batches_daily_slot ON image_batches(repository_key, scheduled_day) WHERE status != 'cancelled' AND scheduled_day >= 0;
CREATE INDEX IF NOT EXISTS image_batches_queue ON image_batches(repository_key, status, scheduled_at);
CREATE TABLE IF NOT EXISTS image_publication_days (
  repository_key TEXT NOT NULL,
  day INTEGER NOT NULL,
  batch_id TEXT NOT NULL REFERENCES image_batches(id),
  lease_token TEXT NOT NULL,
  PRIMARY KEY(repository_key, day)
);

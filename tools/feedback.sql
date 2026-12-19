-- Apply to the dedicated feedback D1 database. No link to an account or IP tag.
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() / 3600 * 3600),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  message TEXT NOT NULL CHECK (length(message) <= 500),
  locale TEXT NOT NULL CHECK (length(locale) BETWEEN 2 AND 12),
  tool TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 64)
) STRICT;
CREATE INDEX IF NOT EXISTS feedback_time ON feedback (created_at);

-- A quick rating can receive one private comment for up to 24 hours.
-- Keep only the receipt digest. Never store a raw receipt or an address tag here.
CREATE TABLE IF NOT EXISTS feedback_followups (
  digest TEXT PRIMARY KEY CHECK (length(digest) = 64),
  feedback_id INTEGER NOT NULL UNIQUE REFERENCES feedback(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS feedback_followup_expiry ON feedback_followups (expires_at);

-- Short-lived admission records. The reservation is never written to feedback.
CREATE TABLE IF NOT EXISTS feedback_limits (
  tag TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  reservation TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS feedback_expiry ON feedback_limits (expires_at);

CREATE TABLE IF NOT EXISTS feedback_keys (
  utc_day INTEGER PRIMARY KEY,
  secret TEXT NOT NULL CHECK (length(secret) = 64)
) STRICT;

-- Count submitted ratings equally. Older private feedback stays private.
-- One FellowEra total per UTC day, without tool, locale or user-level metadata.
-- Never populate this table from feedback.
CREATE TABLE IF NOT EXISTS app_rating_days (
  day INTEGER PRIMARY KEY CHECK (day >= 0),
  votes INTEGER NOT NULL CHECK (votes BETWEEN 1 AND 500),
  stars INTEGER NOT NULL CHECK (stars BETWEEN votes AND 5 * votes)
) STRICT;

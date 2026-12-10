ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '';
ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ;
ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS imported_by TEXT;
-- Imported consent is recorded separately: it is not mailbox verification.
ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS import_consent_at TIMESTAMPTZ;
ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS import_consent_actor TEXT;
ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS import_consent_text TEXT;

CREATE TABLE IF NOT EXISTS newsletter_import_previews (
  id UUID PRIMARY KEY,
  actor_email TEXT NOT NULL,
  payload_ciphertext TEXT,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  committed_at TIMESTAMPTZ,
  CHECK (expires_at > created_at),
  CHECK (committed_at IS NULL OR result IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_newsletter_import_expiry ON newsletter_import_previews(expires_at);

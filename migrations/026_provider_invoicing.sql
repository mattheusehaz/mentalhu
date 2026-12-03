-- Automation is opt-in and starts with an explicitly reviewed future-only cutoff.
-- Existing invoice rows and manual invoice metadata are deliberately untouched.
CREATE TABLE IF NOT EXISTS provider_invoice_rollouts (
 id UUID PRIMARY KEY,
 company_id TEXT NOT NULL,
 key_fingerprint CHAR(64) NOT NULL,
 connection_id TEXT,
 environment TEXT NOT NULL CHECK(environment='live'),
 connection_mode TEXT NOT NULL CHECK(connection_mode='final'),
 activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 cutover_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 disabled_at TIMESTAMPTZ,
 actor TEXT NOT NULL,
 CHECK(key_fingerprint ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS provider_invoice_one_active_rollout
 ON provider_invoice_rollouts((true)) WHERE disabled_at IS NULL;

CREATE TABLE IF NOT EXISTS provider_invoice_jobs (
 id UUID PRIMARY KEY,
 source TEXT NOT NULL CHECK(source IN ('subscription','publication')),
 invoice_id UUID NOT NULL,
 subscription_invoice_id UUID REFERENCES provider_subscription_invoices(id),
 publication_invoice_id UUID REFERENCES provider_publication_invoices(id),
 payment_id UUID NOT NULL,
 account_id BIGINT,
 rollout_id UUID NOT NULL REFERENCES provider_invoice_rollouts(id),
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','uncertain','draft','issued','manual_attention','blocked','manual')),
 external_id TEXT NOT NULL UNIQUE CHECK(length(external_id) BETWEEN 1 AND 100),
 company_id TEXT NOT NULL,
 key_fingerprint CHAR(64) NOT NULL CHECK(key_fingerprint ~ '^[0-9a-f]{64}$'),
 connection_id TEXT,
 environment TEXT NOT NULL CHECK(environment='live'),
 connection_mode TEXT NOT NULL CHECK(connection_mode='final'),
 billing_ciphertext TEXT NOT NULL,
 payment_snapshot_ciphertext TEXT NOT NULL,
 request_ciphertext TEXT,
 request_hash CHAR(64),
 intended_issue_date DATE,
 net INTEGER NOT NULL,
 vat INTEGER NOT NULL,
 gross INTEGER NOT NULL,
 currency TEXT NOT NULL CHECK(currency='HUF'),
 provider_invoice_id TEXT CHECK(provider_invoice_id IS NULL OR provider_invoice_id ~ '^[A-Za-z0-9_-]{32}$'),
 invoice_status TEXT CHECK(invoice_status IS NULL OR invoice_status IN ('draft','issued')),
 invoice_number TEXT,
 nav_status TEXT,
 response_ciphertext TEXT,
 review_required BOOLEAN NOT NULL DEFAULT false,
 review_accepted_at TIMESTAMPTZ,
 review_accepted_by TEXT,
 pdf_ciphertext BYTEA,
 pdf_sha256 CHAR(64),
 pdf_stored_at TIMESTAMPTZ,
 attempts INTEGER NOT NULL DEFAULT 0,
 creation_rejected BOOLEAN NOT NULL DEFAULT false,
 uncertain_at TIMESTAMPTZ,
 claim_id UUID,
 claim_until TIMESTAMPTZ,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 checked_at TIMESTAMPTZ,
 last_error_code TEXT,
 last_error_at TIMESTAMPTZ,
 manualized_at TIMESTAMPTZ,
 manual_actor TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(source,invoice_id),
 UNIQUE(source,payment_id),
 CHECK((source='subscription' AND subscription_invoice_id=invoice_id AND publication_invoice_id IS NULL)
    OR (source='publication' AND publication_invoice_id=invoice_id AND subscription_invoice_id IS NULL)),
 CHECK((source='subscription' AND net=5000 AND vat=1350 AND gross=6350)
    OR (source='publication' AND net=10000 AND vat=2700 AND gross=12700)),
 CHECK((request_ciphertext IS NULL AND request_hash IS NULL AND intended_issue_date IS NULL)
    OR (request_ciphertext IS NOT NULL AND request_hash IS NOT NULL AND intended_issue_date IS NOT NULL)),
 CHECK((pdf_ciphertext IS NULL AND pdf_sha256 IS NULL AND pdf_stored_at IS NULL)
    OR (pdf_ciphertext IS NOT NULL AND pdf_sha256 IS NOT NULL AND pdf_stored_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS provider_invoice_queue ON provider_invoice_jobs(status,next_attempt_at);
CREATE INDEX IF NOT EXISTS provider_invoice_owner ON provider_invoice_jobs(account_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS provider_invoice_remote_identity ON provider_invoice_jobs(company_id,key_fingerprint,provider_invoice_id) WHERE provider_invoice_id IS NOT NULL;

-- Retry-After applies to every request made by this configured issuer, including
-- manual refresh/PDF and other worker instances, not just the triggering job.
CREATE TABLE IF NOT EXISTS provider_invoice_gateway_limits (
 company_id TEXT PRIMARY KEY,
 cooldown_until TIMESTAMPTZ NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS provider_invoice_events (
 id BIGSERIAL PRIMARY KEY,
 job_id UUID REFERENCES provider_invoice_jobs(id),
 rollout_id UUID REFERENCES provider_invoice_rollouts(id),
 event_type TEXT NOT NULL,
 actor TEXT NOT NULL,
 details JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Executed once by the normal migration runner. The rollout marker additionally
-- makes replaying this SQL safe: later listings never receive grandfathering.
CREATE TABLE IF NOT EXISTS provider_billing_rollout (
 singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
 snapshot_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 free_until TIMESTAMPTZ NOT NULL DEFAULT '2028-12-31T23:00:00Z'
);
CREATE TABLE IF NOT EXISTS provider_listing_entitlements (
 listing_id BIGINT PRIMARY KEY REFERENCES directory_listings(id) ON DELETE CASCADE,
 free_until TIMESTAMPTZ NOT NULL,
 reason TEXT NOT NULL CHECK (reason='legacy_published'),
 granted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
WITH rollout AS (
 INSERT INTO provider_billing_rollout(singleton) VALUES(true)
 ON CONFLICT(singleton) DO NOTHING RETURNING snapshot_at,free_until
)
INSERT INTO provider_listing_entitlements(listing_id,free_until,reason,granted_at)
 SELECT l.id,r.free_until,'legacy_published',r.snapshot_at
 FROM directory_listings l CROSS JOIN rollout r WHERE l.status='published'
 ON CONFLICT(listing_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS provider_subscriptions (
 id UUID PRIMARY KEY,
 account_id BIGINT REFERENCES provider_accounts(id) ON DELETE SET NULL,
 listing_id BIGINT REFERENCES directory_listings(id) ON DELETE SET NULL,
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','past_due','cancelled','requires_action','expired')),
 auto_renew BOOLEAN NOT NULL DEFAULT false,
 consent_version TEXT,
 terms_snapshot TEXT,
 consent_at TIMESTAMPTZ,
 cancelled_at TIMESTAMPTZ,
 recurrence_ciphertext TEXT,
 trace_ciphertext TEXT,
 funding_source TEXT,
 mandate_expires_at TIMESTAMPTZ,
 billing_ciphertext TEXT,
 billing_anchor_day INTEGER CHECK(billing_anchor_day BETWEEN 1 AND 31),
 period_start TIMESTAMPTZ,
 period_end TIMESTAMPTZ,
 paid_until TIMESTAMPTZ,
 next_payment_at TIMESTAMPTZ,
 last_payment_at TIMESTAMPTZ,
 last_error_code TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(listing_id,environment)
);
CREATE INDEX IF NOT EXISTS provider_subscription_renewals ON provider_subscriptions(next_payment_at) WHERE auto_renew=true;
CREATE INDEX IF NOT EXISTS provider_subscription_account ON provider_subscriptions(account_id,environment);

CREATE TABLE IF NOT EXISTS provider_subscription_payments (
 id UUID PRIMARY KEY,
 subscription_id UUID NOT NULL REFERENCES provider_subscriptions(id),
 account_id BIGINT REFERENCES provider_accounts(id) ON DELETE SET NULL,
 listing_id BIGINT REFERENCES directory_listings(id) ON DELETE SET NULL,
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
 kind TEXT NOT NULL CHECK(kind IN ('initial','renewal')),
 status TEXT NOT NULL DEFAULT 'created' CHECK(status IN ('created','starting','pending','succeeded','failed','cancelled','expired','uncertain','manual_review','refunded')),
 payment_request_id UUID NOT NULL UNIQUE,
 idempotency_key UUID NOT NULL UNIQUE,
 merchant_fingerprint TEXT NOT NULL,
 barion_payment_id TEXT UNIQUE,
 barion_transaction_id TEXT,
 barion_status TEXT,
 request_ciphertext TEXT NOT NULL,
 gateway_url TEXT,
 net INTEGER NOT NULL DEFAULT 5000 CHECK(net=5000),
 vat INTEGER NOT NULL DEFAULT 1350 CHECK(vat=1350),
 gross INTEGER NOT NULL DEFAULT 6350 CHECK(gross=6350),
 currency TEXT NOT NULL DEFAULT 'HUF' CHECK(currency='HUF'),
 period_start TIMESTAMPTZ,
 period_end TIMESTAMPTZ,
 consent_version TEXT NOT NULL,
 terms_snapshot TEXT NOT NULL DEFAULT '',
 consent_at TIMESTAMPTZ NOT NULL,
 start_attempts INTEGER NOT NULL DEFAULT 0,
 start_claim_until TIMESTAMPTZ,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 check_claim_until TIMESTAMPTZ,
 checked_at TIMESTAMPTZ,
 completed_at TIMESTAMPTZ,
 applied_at TIMESTAMPTZ,
 refunded_at TIMESTAMPTZ,
 refund_amount INTEGER NOT NULL DEFAULT 0 CHECK(refund_amount BETWEEN 0 AND 6350),
 error_code TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- An unknown result blocks a new charge until it has been resolved.
CREATE UNIQUE INDEX IF NOT EXISTS provider_one_open_payment ON provider_subscription_payments(subscription_id)
 WHERE status IN ('created','starting','pending','uncertain','manual_review');
CREATE UNIQUE INDEX IF NOT EXISTS provider_one_successful_period ON provider_subscription_payments(subscription_id,period_start)
 WHERE status IN ('succeeded','refunded') AND period_start IS NOT NULL;
CREATE INDEX IF NOT EXISTS provider_payment_pending ON provider_subscription_payments(next_attempt_at)
 WHERE status IN ('created','starting','pending','uncertain');

-- The receipt is not a VAT invoice. Accounting tasks retain the immutable payment
-- and billing snapshots for the real invoicing workflow.
CREATE TABLE IF NOT EXISTS provider_subscription_invoices (
 id UUID PRIMARY KEY,
 payment_id UUID NOT NULL UNIQUE REFERENCES provider_subscription_payments(id),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','issued','credit_required','credited')),
 billing_ciphertext TEXT NOT NULL,
 net INTEGER NOT NULL CHECK(net=5000),
 vat INTEGER NOT NULL CHECK(vat=1350),
 gross INTEGER NOT NULL CHECK(gross=6350),
 currency TEXT NOT NULL CHECK(currency='HUF'),
 invoice_number TEXT,
 invoice_url TEXT,
 issued_at TIMESTAMPTZ,
 credit_note_number TEXT,
 credit_note_url TEXT,
 credited_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS provider_subscription_mail (
 id UUID PRIMARY KEY,
 dedupe_key TEXT NOT NULL UNIQUE,
 payment_id UUID REFERENCES provider_subscription_payments(id),
 subscription_id UUID REFERENCES provider_subscriptions(id),
 payload_ciphertext TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','uncertain')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 claim_until TIMESTAMPTZ,
 error_code TEXT,
 sent_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION mental_listing_entitled(wanted_id BIGINT) RETURNS BOOLEAN
 LANGUAGE SQL STABLE AS $function$
 SELECT COALESCE((SELECT
   NOT EXISTS(SELECT 1 FROM provider_listing_owners o JOIN provider_accounts a ON a.id=o.account_id
              WHERE o.listing_id=l.id AND a.disabled_at IS NOT NULL)
   AND (l.kind NOT IN ('provider','organization')
     OR EXISTS(SELECT 1 FROM provider_listing_entitlements e WHERE e.listing_id=l.id AND e.free_until>now())
     OR EXISTS(SELECT 1 FROM provider_subscriptions s
               WHERE s.listing_id=l.id AND s.environment='production' AND s.paid_until>now()
                 AND EXISTS(SELECT 1 FROM provider_listing_owners o WHERE o.listing_id=l.id AND o.account_id=s.account_id)))
 FROM directory_listings l WHERE l.id=wanted_id),false)
$function$;

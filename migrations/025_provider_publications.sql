-- Member-authored, paid editorial appearances. Manuscripts and image bytes remain
-- private here until an explicit, revision-bound administrator publication.
CREATE TABLE IF NOT EXISTS provider_publications (
 id UUID PRIMARY KEY,
 account_id BIGINT REFERENCES provider_accounts(id) ON DELETE SET NULL,
 listing_id BIGINT REFERENCES directory_listings(id) ON DELETE SET NULL,
 title TEXT NOT NULL DEFAULT '' CHECK(char_length(title)<=200),
 excerpt TEXT NOT NULL DEFAULT '' CHECK(char_length(excerpt)<=500),
 body TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL DEFAULT 'Szakértői tartalom' CHECK(char_length(category) BETWEEN 1 AND 80),
 char_count INTEGER GENERATED ALWAYS AS (char_length(title)+char_length(excerpt)+char_length(body)) STORED CHECK(char_count<=5000),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','changes_requested','rejected','approved','payment_pending','paid','published','unpublished','refunded')),
 revision UUID NOT NULL,
 rights_revision UUID,
 rights_at TIMESTAMPTZ,
 submitted_at TIMESTAMPTZ,
 reservation_month TEXT CHECK(reservation_month IS NULL OR reservation_month ~ '^\d{4}-\d{2}$'),
 approved_revision UUID,
 approved_snapshot JSONB,
 approved_at TIMESTAMPTZ,
 approved_by TEXT,
 paid_revision UUID,
 current_payment_id UUID,
 paid_at TIMESTAMPTZ,
 published_at TIMESTAMPTZ,
 article_id BIGINT REFERENCES articles(id) ON DELETE SET NULL,
 review_note TEXT NOT NULL DEFAULT '' CHECK(char_length(review_note)<=2000),
 deleted_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_publication_owner ON provider_publications(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS provider_publication_listing ON provider_publications(listing_id,status);
CREATE INDEX IF NOT EXISTS provider_publication_review ON provider_publications(status,submitted_at);
CREATE UNIQUE INDEX IF NOT EXISTS provider_publication_article ON provider_publications(article_id) WHERE article_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS provider_publication_images (
 id UUID PRIMARY KEY,
 publication_id UUID NOT NULL REFERENCES provider_publications(id) ON DELETE CASCADE,
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 2),
 filename TEXT NOT NULL,
 mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
 data BYTEA,
 bytes INTEGER NOT NULL CHECK(bytes>0 AND bytes<=5242880),
 width INTEGER NOT NULL CHECK(width>0),
 height INTEGER NOT NULL CHECK(height>0),
 sha256 TEXT NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 alt_text TEXT NOT NULL DEFAULT '' CHECK(char_length(alt_text)<=200),
 caption TEXT NOT NULL DEFAULT '' CHECK(char_length(caption)<=400),
 credit TEXT NOT NULL DEFAULT '' CHECK(char_length(credit)<=200),
 media_id BIGINT REFERENCES media(id) ON DELETE RESTRICT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(char_length(alt_text)+char_length(caption)+char_length(credit)<=600),
 CHECK(data IS NULL OR octet_length(data)=bytes),
 UNIQUE(publication_id,position) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS provider_publication_payments (
 id UUID PRIMARY KEY,
 publication_id UUID NOT NULL REFERENCES provider_publications(id),
 account_id BIGINT REFERENCES provider_accounts(id) ON DELETE SET NULL,
 listing_id BIGINT REFERENCES directory_listings(id) ON DELETE SET NULL,
 revision UUID NOT NULL,
 content_snapshot JSONB NOT NULL,
 environment TEXT NOT NULL CHECK(environment IN ('sandbox','production')),
 status TEXT NOT NULL DEFAULT 'created' CHECK(status IN ('created','starting','pending','succeeded','failed','cancelled','expired','uncertain','manual_review','refunded')),
 payment_request_id UUID NOT NULL UNIQUE,
 idempotency_key UUID NOT NULL UNIQUE,
 merchant_fingerprint TEXT NOT NULL,
 request_ciphertext TEXT NOT NULL,
 billing_ciphertext TEXT NOT NULL,
 terms_version TEXT NOT NULL,
 terms_snapshot TEXT NOT NULL,
 consents JSONB NOT NULL,
 consent_at TIMESTAMPTZ NOT NULL,
 net INTEGER NOT NULL DEFAULT 10000 CHECK(net=10000),
 vat INTEGER NOT NULL DEFAULT 2700 CHECK(vat=2700),
 gross INTEGER NOT NULL DEFAULT 12700 CHECK(gross=12700),
 currency TEXT NOT NULL DEFAULT 'HUF' CHECK(currency='HUF'),
 barion_payment_id TEXT UNIQUE,
 barion_transaction_id TEXT,
 barion_status TEXT,
 gateway_url TEXT,
 start_attempts INTEGER NOT NULL DEFAULT 0,
 start_claim_until TIMESTAMPTZ,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 check_claim_until TIMESTAMPTZ,
 checked_at TIMESTAMPTZ,
 completed_at TIMESTAMPTZ,
 applied_at TIMESTAMPTZ,
 refunded_at TIMESTAMPTZ,
 refund_amount INTEGER NOT NULL DEFAULT 0 CHECK(refund_amount BETWEEN 0 AND 12700),
 error_code TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS provider_publication_one_open_payment ON provider_publication_payments(publication_id)
 WHERE status IN ('created','starting','pending','uncertain','manual_review');
CREATE UNIQUE INDEX IF NOT EXISTS provider_publication_one_paid_revision ON provider_publication_payments(publication_id,revision,environment)
 WHERE status IN ('succeeded','refunded');
CREATE INDEX IF NOT EXISTS provider_publication_payment_queue ON provider_publication_payments(environment,status,next_attempt_at);

CREATE TABLE IF NOT EXISTS provider_publication_invoices (
 id UUID PRIMARY KEY,
 payment_id UUID NOT NULL UNIQUE REFERENCES provider_publication_payments(id),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','issued','credit_required','credited')),
 billing_ciphertext TEXT NOT NULL,
 net INTEGER NOT NULL CHECK(net=10000),
 vat INTEGER NOT NULL CHECK(vat=2700),
 gross INTEGER NOT NULL CHECK(gross=12700),
 currency TEXT NOT NULL CHECK(currency='HUF'),
 invoice_number TEXT,
 invoice_url TEXT,
 issued_at TIMESTAMPTZ,
 credit_note_number TEXT,
 credit_note_url TEXT,
 credited_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS provider_publication_events (
 id BIGSERIAL PRIMARY KEY,
 publication_id UUID NOT NULL REFERENCES provider_publications(id),
 account_id BIGINT REFERENCES provider_accounts(id) ON DELETE SET NULL,
 event_type TEXT NOT NULL,
 actor TEXT NOT NULL,
 revision UUID,
 details JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS provider_publication_mail (
 id UUID PRIMARY KEY,
 dedupe_key TEXT NOT NULL UNIQUE,
 publication_id UUID NOT NULL REFERENCES provider_publications(id),
 payment_id UUID REFERENCES provider_publication_payments(id),
 payload_ciphertext TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','uncertain')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 claim_until TIMESTAMPTZ,
 error_code TEXT,
 sent_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

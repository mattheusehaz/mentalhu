-- Provider-owned pictures stay separate from the public CMS media store. The
-- guarded image routes recheck listing visibility and entitlement on every read.
CREATE TABLE IF NOT EXISTS provider_profile_photos (
 id UUID PRIMARY KEY,
 listing_id BIGINT NOT NULL REFERENCES directory_listings(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK (kind IN ('cover','gallery')),
 position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0 AND position < 10),
 mime_type TEXT NOT NULL DEFAULT 'image/webp' CHECK (mime_type='image/webp'),
 data BYTEA NOT NULL,
 bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 5242880 AND bytes=octet_length(data)),
 width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 1920),
 height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 1920),
 thumbnail_data BYTEA NOT NULL,
 thumbnail_width INTEGER NOT NULL CHECK (thumbnail_width BETWEEN 1 AND 600),
 thumbnail_height INTEGER NOT NULL CHECK (thumbnail_height BETWEEN 1 AND 600),
 alt_text TEXT NOT NULL DEFAULT '' CHECK (length(alt_text) <= 200),
 caption TEXT NOT NULL DEFAULT '' CHECK (length(caption) <= 400),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK (kind <> 'cover' OR position=0),
 -- Deferred uniqueness permits swaps/reordering in one transaction while also
 -- enforcing the ten-picture gallery cap independently of the HTTP service.
 UNIQUE (listing_id,kind,position) DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX IF NOT EXISTS provider_profile_photos_one_cover
 ON provider_profile_photos(listing_id) WHERE kind='cover';
CREATE INDEX IF NOT EXISTS provider_profile_photos_listing_order
 ON provider_profile_photos(listing_id,kind,position,id);

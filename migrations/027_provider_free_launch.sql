-- The public launch is free through 2027-03-31 in Europe/Budapest. Its exclusive
-- UTC boundary includes the daylight-saving transition. Existing, longer legacy
-- grants stay untouched and retain their original listing identity.
CREATE TABLE IF NOT EXISTS provider_free_launch_rollout (
 singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK(singleton),
 applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 free_until TIMESTAMPTZ NOT NULL DEFAULT '2027-03-31T22:00:00Z'
);
WITH rollout AS (
 INSERT INTO provider_free_launch_rollout(singleton) VALUES(true)
 ON CONFLICT(singleton) DO NOTHING RETURNING singleton
)
UPDATE provider_subscriptions SET auto_renew=false,next_payment_at=NULL,
 status='requires_action',last_error_code='LAUNCH_FREE_RENEWAL_PAUSED',updated_at=now()
 WHERE auto_renew AND now()<'2027-03-31T22:00:00Z'::timestamptz
 AND EXISTS(SELECT 1 FROM rollout);

ALTER TABLE provider_publications ADD COLUMN IF NOT EXISTS free_grant_revision UUID;
ALTER TABLE provider_publications ADD COLUMN IF NOT EXISTS free_granted_at TIMESTAMPTZ;
ALTER TABLE provider_publications ADD COLUMN IF NOT EXISTS free_granted_by TEXT;
ALTER TABLE provider_publications ADD COLUMN IF NOT EXISTS free_grant_reason TEXT;
ALTER TABLE provider_publications ADD COLUMN IF NOT EXISTS free_grant_until TIMESTAMPTZ;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS publication_funding TEXT;
DO $migration$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='provider_publications'::regclass AND conname='provider_publication_free_grant_complete') THEN
  ALTER TABLE provider_publications ADD CONSTRAINT provider_publication_free_grant_complete CHECK(
   (free_grant_revision IS NULL AND free_granted_at IS NULL AND free_granted_by IS NULL AND free_grant_reason IS NULL AND free_grant_until IS NULL)
   OR (free_grant_revision IS NOT NULL AND approved_revision IS NOT NULL AND free_grant_revision=revision AND free_grant_revision=approved_revision
    AND free_granted_at IS NOT NULL AND free_granted_by IS NOT NULL AND length(free_granted_by)>0
    AND free_grant_reason IS NOT NULL AND free_grant_reason='launch_2027q1'
    AND free_grant_until IS NOT NULL AND free_grant_until='2027-03-31T22:00:00Z'::timestamptz
    AND free_granted_at<free_grant_until AND published_at IS NOT NULL
    AND paid_at IS NULL AND paid_revision IS NULL)
  );
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='articles'::regclass AND conname='articles_publication_funding_valid') THEN
  ALTER TABLE articles ADD CONSTRAINT articles_publication_funding_valid CHECK(publication_funding IS NULL OR publication_funding IN ('paid','free_launch'));
 END IF;
END
$migration$;

-- The explicit-time form lets entitlement boundaries be verified with the same
-- SQL that serves public requests. The production entry point still uses now().
CREATE OR REPLACE FUNCTION mental_listing_entitled_at(wanted_id BIGINT,checked_at TIMESTAMPTZ) RETURNS BOOLEAN
 LANGUAGE SQL STABLE AS $function$
 SELECT COALESCE((SELECT checked_at IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM provider_listing_owners o JOIN provider_accounts a ON a.id=o.account_id
                  WHERE o.listing_id=l.id AND a.disabled_at IS NOT NULL)
   AND (l.kind NOT IN ('provider','organization')
     OR checked_at<'2027-03-31T22:00:00Z'::timestamptz
     OR EXISTS(SELECT 1 FROM provider_listing_entitlements e WHERE e.listing_id=l.id AND e.free_until>checked_at)
     OR EXISTS(SELECT 1 FROM provider_subscriptions s
               WHERE s.listing_id=l.id AND s.environment='production' AND s.paid_until>checked_at
                 AND EXISTS(SELECT 1 FROM provider_listing_owners o WHERE o.listing_id=l.id AND o.account_id=s.account_id)))
 FROM directory_listings l WHERE l.id=wanted_id),false)
$function$;
CREATE OR REPLACE FUNCTION mental_listing_entitled(wanted_id BIGINT) RETURNS BOOLEAN
 LANGUAGE SQL STABLE AS $function$
 SELECT mental_listing_entitled_at(wanted_id,now())
$function$;

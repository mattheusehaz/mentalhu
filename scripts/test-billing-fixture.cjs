'use strict';

// Test fixtures only. Application code must always use migration 024's real
// entitlement function. These helpers refuse non-loopback/non-test databases.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

async function assertTestDatabase(db) {
  // Inspect the effective pg Client configuration, including a Pool's parsed
  // connectionString overrides. A loopback port can forward to Docker Postgres,
  // whose server-side inet_server_addr() is then a container bridge address.
  const client = db.connectionParameters ? db : await db.connect();
  try {
    const config = client.connectionParameters;
    assert(config && ['127.0.0.1','localhost','::1'].includes(config.host)
      && /test/i.test(config.database),
    'Billing fixtures require a disposable loopback test database');
    const {rows:[database]} = await client.query('SELECT current_database() AS name');
    assert(/test/i.test(database.name), 'Billing fixtures require a disposable loopback test database');
  } finally {
    if (client !== db) client.release();
  }
}

// The long fixture lifetime keeps unrelated account/catalog tests independent of
// the wall clock. The actual 2028 cutoff is covered by the billing migration tests.
async function grantLegacyListings(db, listingIds) {
  await assertTestDatabase(db);
  const ids = [...new Set([listingIds].flat().map(String))];
  assert(ids.every(id => /^[1-9][0-9]*$/.test(id)), 'Explicit positive fixture listing IDs required');
  if (!ids.length) return;
  await db.query(`INSERT INTO provider_listing_entitlements(listing_id,free_until,reason)
    SELECT id,now()+interval '10 years','legacy_published' FROM directory_listings WHERE id=ANY($1::bigint[])
    ON CONFLICT(listing_id) DO UPDATE SET free_until=EXCLUDED.free_until`, [ids]);
}

async function grantPublishedCatalogFixtures(db) {
  const {rows} = await db.query("SELECT id FROM directory_listings WHERE status='published'");
  await grantLegacyListings(db, rows.map(row => row.id));
}

// Used only inside BEGIN/ROLLBACK in recommendation tests which deliberately
// have tiny TEMP listing tables. A unique transactional schema prevents replacing
// any real application's function or leaking fixtures into another test process.
async function createRecommendationEntitlements(client) {
  await assertTestDatabase(client);
  const schema = 'recommendation_billing_fixture_' + crypto.randomBytes(8).toString('hex');
  await client.query(`CREATE SCHEMA ${schema};
    CREATE TABLE ${schema}.entitlements(listing_id BIGINT PRIMARY KEY);
    CREATE FUNCTION ${schema}.mental_listing_entitled(wanted_id BIGINT) RETURNS BOOLEAN
      LANGUAGE SQL STABLE AS $fixture$
      SELECT EXISTS(SELECT 1 FROM ${schema}.entitlements WHERE listing_id=wanted_id)
      $fixture$;
    SET LOCAL search_path TO ${schema},pg_temp,public;`);
  return {
    async grant(listingIds) {
      const ids = [...new Set([listingIds].flat().map(String))];
      assert(ids.every(id => /^[1-9][0-9]*$/.test(id)), 'Explicit positive fixture listing IDs required');
      if (ids.length) await client.query(`INSERT INTO ${schema}.entitlements SELECT unnest($1::bigint[]) ON CONFLICT DO NOTHING`, [ids]);
    },
    async clear() { await client.query(`TRUNCATE ${schema}.entitlements`); }
  };
}

module.exports = {grantLegacyListings, grantPublishedCatalogFixtures, createRecommendationEntitlements};

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {FREE_LAUNCH_UNTIL, freeLaunchActive, freeLaunchOffer} = require('../lib/provider-promotions.cjs');

test('all appearances are free through the last millisecond of March 31 in Budapest', () => {
  assert.equal(freeLaunchActive('2026-12-03T13:00:00Z'), true);
  assert.equal(freeLaunchActive('2027-03-31T21:59:59.999Z'), true);
  assert.equal(freeLaunchActive(FREE_LAUNCH_UNTIL), false);
  assert.equal(freeLaunchActive('2027-04-01T12:00:00Z'), false);
  const local = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Budapest',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(FREE_LAUNCH_UNTIL));
  assert.equal(local, '2027-04-01 00:00');
});

test('the offer identifies the same public deadline before and after expiry', () => {
  assert.deepEqual(freeLaunchOffer('2027-03-31T21:59:59Z'), {active:true,free_until:FREE_LAUNCH_UNTIL,ends_on:'2027-03-31',timezone:'Europe/Budapest'});
  assert.equal(freeLaunchOffer(FREE_LAUNCH_UNTIL).active, false);
  assert.throws(() => freeLaunchActive('invalid-date'), /INVALID_PROMOTION_DATE/);
});

test('the account page advertises free articles only while the server offer is active', () => {
  const {renderProviderPage} = require('../lib/provider-views.cjs');
  const active = renderProviderPage('account',new Date('2027-03-31T21:59:59.999Z'));
  assert.match(active,/data-free-launch-active="true"/);
  assert.match(active,/Cikkbeküldés · díjmentes 2027\. március 31-ig/);
  assert.match(active,/Szolgáltatói és cikkmegjelenés: díjmentes 2027\. március 31-ig/);
  assert.doesNotMatch(active,/Szolgáltatói megjelenés: 5 000 Ft/);
  const expired = renderProviderPage('account',new Date(FREE_LAUNCH_UNTIL));
  assert.match(expired,/data-free-launch-active="false"/);
  assert.doesNotMatch(expired,/Cikkbeküldés · díjmentes 2027\. március 31-ig/);
  assert.match(expired,/10 000 Ft \+ áfa/);
  assert.match(expired,/Szolgáltatói megjelenés: 5 000 Ft/);
  assert.match(expired,/2028 végéig díjmentesek/);
});

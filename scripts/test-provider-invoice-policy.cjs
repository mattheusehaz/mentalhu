'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {budapestDate, periodicDeliveryDate, invoiceDatePolicy} = require('../lib/provider-invoice-policy.cjs');

test('advance monthly listing uses the Budapest issue day, not the earlier payment day', () => {
  const result = invoiceDatePolicy({source: 'subscription', payment: {period_start: '2026-12-03T10:00:00Z', period_end: '2027-01-03T10:00:00Z', completed_at: '2026-12-03T10:00:00Z'}, now: '2026-12-03T23:10:00Z'});
  assert.equal(result.deliveryDate, '2026-12-04');
  assert.equal(result.intendedIssueDate, '2026-12-04');
  assert.equal(result.dueDate, '2026-12-03');
  assert.equal(result.periodEnd, '2027-01-03');
});
test('a late monthly invoice keeps the contractual period end', () => {
  const result = invoiceDatePolicy({source: 'subscription', payment: {period_start: '2026-11-03T23:00:00Z', period_end: '2026-12-03T23:00:00Z'}, now: '2026-12-06T12:00:00Z'});
  assert.equal(result.periodStart, '2026-11-04');
  assert.equal(result.periodEnd, '2026-12-03');
  assert.equal(result.deliveryDate, '2026-12-03');
  assert.equal(result.dueDate, '2026-11-04');
});
test('the 60-day limit uses calendar dates over month boundaries', () => {
  assert.equal(periodicDeliveryDate({dueDate: '2027-03-31', periodEnd: '2027-01-31', issueDate: '2027-02-01'}), '2027-03-31');
  assert.equal(periodicDeliveryDate({dueDate: '2027-04-03', periodEnd: '2027-01-31', issueDate: '2027-02-01'}), '2027-04-01');
});
test('Budapest day boundaries follow summer and winter offsets', () => {
  assert.equal(budapestDate('2026-07-01T22:30:00Z'), '2026-07-02');
  assert.equal(budapestDate('2026-12-01T22:30:00Z'), '2026-12-01');
});
test('pre-publication payments cannot masquerade as fulfilled ordinary invoices', () => {
  assert.throws(() => invoiceDatePolicy({source: 'publication', payment: {paid_at: '2026-12-03', published_at: '2026-12-04'}}), {code: 'PUBLICATION_ADVANCE_UNSUPPORTED'});
});
test('missing, reversed and impossible invoice dates are rejected', () => {
  for (const payment of [{}, {period_start: '2026-12-03', period_end: '2026-12-02'}]) assert.throws(() => invoiceDatePolicy({source: 'subscription', payment}), {code: 'INVOICE_DATES_INVALID'});
  assert.throws(() => periodicDeliveryDate({dueDate: '2026-02-30', periodEnd: '2026-03-03', issueDate: '2026-02-28'}), {code: 'INVOICE_DATES_INVALID'});
});

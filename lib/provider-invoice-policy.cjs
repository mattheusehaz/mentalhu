'use strict';

// The listing fee is billed for the contractual monthly period, in advance.
// The one-time article fee is paid before editorial publication: the eCÉG v1
// API explicitly excludes advance/final invoices, so that case needs a human.
// Sources and the operational date-boundary rule are recorded in docs/ECEG.md.
const formatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Budapest', year: 'numeric', month: '2-digit', day: '2-digit'
});
const fail = (code, message) => Object.assign(new Error(message), {code, httpStatus: 409});
function timestamp(value) {
  if (value === null || value === undefined || value === '') throw fail('INVOICE_DATES_INVALID', 'A számlázáshoz ellenőrzött időszak és dátum szükséges.');
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) throw fail('INVOICE_DATES_INVALID', 'A számlázási dátum nem értelmezhető.');
  return date;
}
function budapestDate(value) { return formatter.format(timestamp(value)); }
function calendar(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw fail('INVOICE_DATES_INVALID', 'Érvénytelen számlázási naptári nap.');
  const date = new Date(value + 'T12:00:00.000Z');
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) throw fail('INVOICE_DATES_INVALID', 'Érvénytelen számlázási naptári nap.');
  return date;
}
function periodicDeliveryDate({dueDate, periodEnd, issueDate}) {
  for (const value of [dueDate, periodEnd, issueDate]) calendar(value);
  if (dueDate < periodEnd && issueDate < periodEnd) return issueDate;
  if (dueDate > periodEnd) {
    const limit = calendar(periodEnd);
    limit.setUTCDate(limit.getUTCDate() + 60);
    return dueDate < limit.toISOString().slice(0, 10) ? dueDate : limit.toISOString().slice(0, 10);
  }
  return periodEnd;
}
function invoiceDatePolicy({source, payment, now = new Date()} = {}) {
  if (source === 'publication') throw fail('PUBLICATION_ADVANCE_UNSUPPORTED', 'A közzététel előtti cikkdíj előleg- és végszámlázását az eCÉG API nem támogatja; kézi számlázási rendezés szükséges.');
  if (source !== 'subscription' || !payment) throw fail('INVOICE_DATES_INVALID', 'A számlázás forrása nem azonosítható.');
  const start = timestamp(payment.period_start), end = timestamp(payment.period_end);
  if (end <= start) throw fail('INVOICE_DATES_INVALID', 'A fizetett szolgáltatási időszak nem érvényes.');
  const periodStart = budapestDate(start);
  // Access ends at period_end exclusively; the invoice describes the paid time.
  const periodEnd = budapestDate(new Date(end.valueOf() - 1));
  const intendedIssueDate = budapestDate(now);
  const dueDate = periodStart;
  const deliveryDate = periodicDeliveryDate({dueDate, periodEnd, issueDate: intendedIssueDate});
  return {
    deliveryDate, dueDate, intendedIssueDate, periodStart, periodEnd,
    note: 'Barion-fizetéssel kiegyenlítve. Elszámolási időszak: ' + periodStart + ' – ' + periodEnd + '.'
  };
}

module.exports = {budapestDate, periodicDeliveryDate, invoiceDatePolicy};

'use strict';

// Inclusive through 2027-03-31 in Hungary. April 1 is in daylight-saving time.
// This general offer never shortens a listing's existing end-2028 entitlement.
const FREE_LAUNCH_UNTIL = '2027-03-31T22:00:00.000Z';
const FREE_LAUNCH_LABEL = '2027. március 31.';
const FREE_LAUNCH_ENDS_ON = '2027-03-31';
const FREE_LAUNCH_TIMEZONE = 'Europe/Budapest';

function freeLaunchActive(now = new Date()) {
  const timestamp = new Date(now).getTime();
  if (!Number.isFinite(timestamp)) throw new RangeError('INVALID_PROMOTION_DATE');
  return timestamp < Date.parse(FREE_LAUNCH_UNTIL);
}

function freeLaunchOffer(now = new Date()) {
  return {
    active: freeLaunchActive(now),
    free_until: FREE_LAUNCH_UNTIL,
    ends_on: FREE_LAUNCH_ENDS_ON,
    timezone: FREE_LAUNCH_TIMEZONE
  };
}

module.exports = {FREE_LAUNCH_UNTIL, FREE_LAUNCH_LABEL, FREE_LAUNCH_ENDS_ON, FREE_LAUNCH_TIMEZONE, freeLaunchActive, freeLaunchOffer};

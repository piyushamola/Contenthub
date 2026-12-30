'use strict';

const maintenanceSeconds = require('../src/maintenance-window');
const HAPPY_BIRTHDAY_UID = 'api::happy-birthday.happy-birthday';

module.exports = {
  purgeRetainedCelebrations: {
    task: async ({ strapi }) => {
      if (maintenanceSeconds()) return;
      const result = await require('../src/privacy/celebration-erasure').purgeRetained(strapi);
      if (result.failed) throw new Error('Privacy cleanup has pending erasures; review server logs');
    },
    options: { rule: '0 35 * * * *', tz: 'UTC' },
  },
  expireCelebrations: {
    task: async ({ strapi }) => {
      if (maintenanceSeconds()) return;
      const result = await strapi
        .service(HAPPY_BIRTHDAY_UID)
        .unpublishExpired();

      if (result.failed > 0) {
        throw new Error(
          `Celebration expiry finished with ${result.failed} failed item(s)`
        );
      }
    },
    options: {
      // At second 0, minute 5 of every hour (UTC).
      rule: '0 5 * * * *',
      tz: 'UTC',
    },
  },
  sendHighIntentDraftReminders: {
    task: async ({ strapi }) => {
      if (maintenanceSeconds()) return;
      await require('../src/email/draft-reminders').sendHighIntentDraftReminders(strapi);
    },
    options: {
      // Every 15 minutes (UTC) so each country/timezone — including :30 (IN)
      // and :45 (NP) offsets — receives reminders at 11:00 PM local time.
      rule: '0 */15 * * * *',
      tz: 'UTC',
    },
  },
};

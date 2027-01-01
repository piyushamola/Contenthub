'use strict';
const { logUpload } = require('./upload/settings');
const bootstrap = require("./bootstrap");

const { registerEmail } = require('./email/provider');

module.exports = {
  register({ strapi }) {
    registerEmail({ strapi });
    logUpload(strapi);
  },
  async bootstrap(context) {
    await bootstrap(context);
    if (process.env.MIGRATION_EXPORT === 'enabled' && !process.env.RAILWAY_PROJECT_ID) {
      // Never hold up application health checks waiting for the export.
      setImmediate(async () => {
        const { exportCloud, failure } = require('./migration/snapshot');
        try { await exportCloud(context.strapi, process.env); }
        catch (error) { context.strapi.log.error('[snapshot] ' + failure(error)); }
      });
    }
  },
};

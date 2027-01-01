const { cloudFrozen } = require('../src/cloud-freeze');
const cronTasks = require('./cron-tasks');

process.env.STRAPI_TELEMETRY_DISABLED = 'true';

module.exports = ({ env }) => {
  const expiryCronEnabled = env.bool(
    'CELEBRATION_EXPIRY_CRON_ENABLED',
    env('NODE_ENV') === 'production'
  );

  return {
    // Railway terminates TLS before Koa sets the secure Google OAuth cookie.
    ...(env('NODE_ENV') === 'production' && env('RAILWAY_PROJECT_ID')
      ? { proxy: { koa: true, maxIpsCount: 1 } } : {}),
    host: env('HOST', '0.0.0.0'),
    port: env.int('PORT', 1337),
    // Used by Strapi to build Google OAuth and email-confirmation URLs.
    url: env('PUBLIC_URL', ''),
    app: {
      keys: env.array('APP_KEYS'),
    },
    cron: {
      enabled: !cloudFrozen() && expiryCronEnabled,
      tasks: cronTasks,
    },
    webhooks: {
      populateRelations: env.bool('WEBHOOKS_POPULATE_RELATIONS', false),
    },
  };
};

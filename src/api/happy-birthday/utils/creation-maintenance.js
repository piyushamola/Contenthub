'use strict';

const maintenanceSeconds = require('../../../maintenance-window');

// Only guard public creation requests. Leave imports and existing records alone.
module.exports = function blockCreation(ctx) {
  const seconds = maintenanceSeconds();
  if (!seconds) return false;

  ctx.status = 503;
  ctx.set('Retry-After', String(seconds));
  ctx.set('Cache-Control', 'no-store');
  ctx.body = {
    data: null,
    error: {
      status: 503,
      name: 'ServiceUnavailableError',
      message: 'We’re doing maintenance. Please try creating your celebration again in 2 hours.',
    },
  };
  return true;
};

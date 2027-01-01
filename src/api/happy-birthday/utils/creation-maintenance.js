'use strict';

const maintenanceActive = require('../../../maintenance-window');

// Only guard public creation requests. Leave imports and existing records alone.
module.exports = function blockCreation(ctx) {
  if (!maintenanceActive()) return false;

  ctx.status = 503;
  ctx.set('Cache-Control', 'no-store');
  ctx.body = {
    data: null,
    error: {
      status: 503,
      name: 'ServiceUnavailableError',
      message: 'We’re performing maintenance. Please try again later.',
    },
  };
  return true;
};

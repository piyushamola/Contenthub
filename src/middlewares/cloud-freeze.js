'use strict';

const { cloudFrozen, allowRead } = require('../cloud-freeze');

module.exports = () => async (ctx, next) => {
  if (!cloudFrozen()) return next();
  ctx.set('X-Contenthub-Freeze', 'read-only');
  if (allowRead(ctx.method, ctx.path)) return next();
  ctx.set('Cache-Control', 'no-store');
  ctx.status = 503;
  ctx.body = { data: null, error: {
    status: 503, name: 'ServiceUnavailableError',
    message: 'We’re performing maintenance. Please try again later.',
  } };
};

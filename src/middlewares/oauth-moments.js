'use strict';

const { MOMENTS_GOOGLE_FLOW, isActiveMomentsFlow, refuseCaching } = require('../api/oauth-bridge/utils/moments-google');

module.exports = (_, { strapi }) => async (ctx, next) => {
  if (ctx.method !== 'GET') return next();

  const google = `${strapi.config.get('api.rest.prefix', '/api')}/connect/google`;
  const providerCallback = `${google}/callback`;
  if ((ctx.path !== google && ctx.path !== providerCallback) || !ctx.session) return next();
  if (ctx.path === google) {
    const pending = ctx.session.momentsGoogle;
    delete ctx.session.momentsGoogle;
    const isMomentsStart = ctx.query.flow === MOMENTS_GOOGLE_FLOW && isActiveMomentsFlow(pending) && !pending.providerState;
    if (isMomentsStart && ctx.query.callback !== undefined) {
      refuseCaching(ctx);
      return ctx.badRequest('Invalid Google sign-in callback');
    }
    await next();

    // Strapi mints a separate provider state. Bind this attempt to that state
    // so a Birthday sign-in in another tab cannot complete a Moments attempt.
    const providerState = ctx.session.grant?.state;
    if (isMomentsStart && typeof providerState === 'string' && ctx.status >= 300 && ctx.status < 400) {
      ctx.session.momentsGoogle = { ...pending, providerState };
      refuseCaching(ctx);
    }
    return;
  }

  if (ctx.session.momentsGoogle) {
    const flow = ctx.session.momentsGoogle;
    delete ctx.session.momentsGoogle;
    if (isActiveMomentsFlow(flow) && !flow.verified && flow.providerState && ctx.query.state === flow.providerState) {
      refuseCaching(ctx);
      if (ctx.query.callback !== undefined) return ctx.badRequest('Invalid Google sign-in callback');
      // Strapi will replace its grant object when it exchanges the code. Save
      // the matched nonce separately until the configured bridge consumes it.
      ctx.session.momentsGoogle = { ...flow, verified: true };
    }
  }
  return next();
};

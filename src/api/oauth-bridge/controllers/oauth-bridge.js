'use strict';

const {
  MOMENTS_FRONTEND_ORIGIN,
  MOMENTS_GOOGLE_FLOW,
  GOOGLE_FLOW_MAX_AGE_MS,
  isActiveMomentsFlow,
  isValidState,
  refuseCaching,
} = require('../utils/moments-google');

function frontendUrl() {
  return process.env.FRONTEND_URL || 'http://localhost:3000';
}

module.exports = {
  start(ctx) {
    refuseCaching(ctx);
    const nonce = ctx.query.state;
    if (!isValidState(nonce) || !ctx.session) {
      return ctx.badRequest('Invalid Google sign-in state');
    }
    ctx.session.grant = {};
    ctx.session.momentsGoogle = { nonce, expiresAt: Date.now() + GOOGLE_FLOW_MAX_AGE_MS };
    const apiPrefix = strapi.config.get('api.rest.prefix', '/api');
    return ctx.redirect(`${apiPrefix}/connect/google?flow=${MOMENTS_GOOGLE_FLOW}`);
  },

  async callback(ctx) {
    const { provider } = ctx.params;
    const loginErrorUrl = `${frontendUrl()}/login?error=google`;

    // Set by the grant/oauth-connect middleware during /api/connect/:provider,
    // available here only because this route lives on the same Strapi
    // origin and therefore shares the koa.sess cookie with that step.
    const grantResponse = ctx.session?.grant?.response;
    const flow = ctx.session?.momentsGoogle;
    const moments = provider === 'google' && isActiveMomentsFlow(flow) && flow.verified;
    if (ctx.session) {
      delete ctx.session.momentsGoogle;
      ctx.session.grant = {};
    }
    refuseCaching(ctx);
    const sendMoments = (params) => {
      const url = new URL('/api/auth/google/callback', MOMENTS_FRONTEND_ORIGIN);
      url.search = new URLSearchParams({ ...params, state: flow.nonce }).toString();
      return ctx.redirect(url.toString());
    };
    if (!grantResponse) {
      strapi.log.warn(
        `OAuth bridge callback for "${provider}" had no session grant response (expired session or direct URL visit).`,
      );
      return moments ? sendMoments({ error: 'google' }) : ctx.redirect(loginErrorUrl);
    }

    try {
      const providersService = strapi.plugin('users-permissions').service('providers');
      let user;
      try {
        user = await providersService.connect(provider, grantResponse, { grantResponse });
      } catch (connectError) {
        if (
          provider === 'google' &&
          /email is already taken/i.test(String(connectError?.message || ''))
        ) {
          const accessToken =
            grantResponse.access_token || grantResponse.code || grantResponse.oauth_token;
          const providers = await strapi
            .store({ type: 'plugin', name: 'users-permissions', key: 'grant' })
            .get();
          const profile = await strapi
            .plugin('users-permissions')
            .service('providers-registry')
            .run({
              provider,
              query: grantResponse,
              accessToken,
              providers,
              grantResponse,
            });
          const email = typeof profile?.email === 'string' ? profile.email.trim().toLowerCase() : '';
          if (email) {
            user = await strapi.db
              .query('plugin::users-permissions.user')
              .findOne({ where: { email: { $eqi: email } } });
            if (user && !user.confirmed) {
              user = await strapi.db
                .query('plugin::users-permissions.user')
                .update({ where: { id: user.id }, data: { confirmed: true } });
            }
          }
        }
        if (!user) throw connectError;
      }

      if (user.blocked) {
        return moments ? sendMoments({ error: 'blocked' }) : ctx.redirect(`${frontendUrl()}/login?error=blocked`);
      }

      const jwtService = strapi.plugin('users-permissions').service('jwt');
      const jwt = jwtService.issue({ id: user.id });

      if (moments) return sendMoments({ jwt });

      return ctx.redirect(
        `${frontendUrl()}/api/auth/${encodeURIComponent(provider)}/callback?jwt=${encodeURIComponent(jwt)}`,
      );
    } catch (error) {
      strapi.log.error(`OAuth bridge callback for "${provider}" failed:`, error);
      return moments ? sendMoments({ error: 'google' }) : ctx.redirect(loginErrorUrl);
    }
  },
};

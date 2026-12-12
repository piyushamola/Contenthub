'use strict';

const { createCoreController } = require('@strapi/strapi').factories;

const UID = 'api::group-contribution.group-contribution';

function handle(run) {
  return async (ctx) => {
    try {
      ctx.body = await run(ctx, ctx.request.body || {});
    } catch (error) {
      const status = error?.status || 400;
      const message = error?.message || 'Group contribution request failed';
      if (status === 401) return ctx.unauthorized(message);
      if (status === 403) return ctx.forbidden(message);
      if (status === 404) return ctx.notFound(message);
      if (status === 409) return ctx.conflict(message);
      if (status === 410) return ctx.throw(410, message);
      return ctx.badRequest(message);
    }
  };
}

module.exports = createCoreController(UID, ({ strapi }) => {
  const svc = () => strapi.service(UID);
  return {
    enable: handle((ctx, body) =>
      svc().enable(ctx.params.documentId, body.ownerId, { rotate: body.rotate === true }),
    ),
    setLocked: handle((ctx, body) =>
      svc().setLocked(ctx.params.documentId, body.ownerId, body.locked),
    ),
    listForOwner: handle((ctx, body) =>
      svc().listForOwner(ctx.params.documentId, body.ownerId, body.admin === true),
    ),
    moderate: handle((ctx, body) =>
      svc().moderate(ctx.params.documentId, body.ownerId, body.contributionId, body.action),
    ),
    getInvite: handle((ctx) => svc().getInvite(ctx.params.token)),
    submitContribution: handle((ctx, body) =>
      svc().submitContribution(ctx.params.token, body),
    ),
    listPublic: handle((ctx) => svc().listPublicBySlug(ctx.params.slug)),
  };
});

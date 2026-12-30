'use strict';
const blockCreation = require('../utils/creation-maintenance');
const service = (strapi) =>
  strapi.service('api::happy-birthday.birthday-story');
function action(strapi, run, { creation = false } = {}) {
  return async function (ctx) {
    if (creation && blockCreation(ctx)) return;
    try {
      ctx.body = await run(strapi, ctx, ctx.request.body || {});
    } catch (error) {
      return ctx.badRequest(error.message || 'Story request failed');
    }
  };
}
module.exports = ({ strapi }) => ({
  fromStandard: action(strapi, (s, c, b) =>
    service(s).fromStandard(c.params.slug, b.ownerId, { country: b.country, browserTimeZone: b.browserTimeZone }),
  ),
  create: action(strapi,
    (s, c, b) => service(s).create(b.ownerId, b.country, b.creationId, b.storyPresentation, b.browserTimeZone),
    { creation: true },
  ),
  wish: action(strapi, (s, c, b) => service(s).addWish(c.params.slug, b)),
  read: action(strapi, (s, c, b) =>
    service(s).read(c.params.documentId, b.ownerId, b.admin === true),
  ),
  save: action(strapi, (s, c, b) =>
    service(s).save(c.params.documentId, b.ownerId, b.content, b.revision, {
      triggerLocal: b.triggerLocal,
      browserTimeZone: b.browserTimeZone,
      editorStep: b.editorStep,
      storyPresentation: b.storyPresentation,
    }),
  ),
  attach: action(strapi, (s, c, b) =>
    service(s).attach(c.params.documentId, b.ownerId, b.fileId, b.duration, b.kind),
  ),
  updatePublished: action(strapi, (s, c, b) =>
    service(s).updatePublished(c.params.documentId, b.ownerId, b.revision, b.storyPresentation),
  ),
});

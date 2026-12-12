'use strict';

const config = {
  auth: {
    scope: ['api::celebration-purchase.celebration-purchase.createOrder'],
  },
  policies: ['api::happy-birthday.story-server'],
};

module.exports = {
  routes: [
    {
      method: 'POST',
      path: '/group-contributions/:documentId/enable',
      handler: 'group-contribution.enable',
      config,
    },
    {
      method: 'POST',
      path: '/group-contributions/:documentId/lock',
      handler: 'group-contribution.setLocked',
      config,
    },
    {
      method: 'POST',
      path: '/group-contributions/:documentId/list',
      handler: 'group-contribution.listForOwner',
      config,
    },
    {
      method: 'POST',
      path: '/group-contributions/:documentId/moderate',
      handler: 'group-contribution.moderate',
      config,
    },
    {
      method: 'GET',
      path: '/group-contributions/invite/:token',
      handler: 'group-contribution.getInvite',
      config,
    },
    {
      method: 'POST',
      path: '/group-contributions/invite/:token',
      handler: 'group-contribution.submitContribution',
      config,
    },
    {
      method: 'GET',
      path: '/group-contributions/public/:slug',
      handler: 'group-contribution.listPublic',
      config,
    },
  ],
};

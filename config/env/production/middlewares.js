'use strict';

const mediaSecurity = require('../../../src/upload/security');

module.exports = [
  'strapi::logger',
  'strapi::errors',
  'global::api-failure-log',
  mediaSecurity(),
  'strapi::cors',
  'global::cloud-freeze',
  'strapi::poweredBy',
  'strapi::query',
  {
    name: 'strapi::body',
    config: {
      // Owner verification for erasure requests needs the DELETE body.
      parsedMethods: ['POST', 'PUT', 'PATCH', 'DELETE'],
      multipart: true,
      formLimit: '256mb',
      jsonLimit: '256mb',
      textLimit: '256mb',
      formidable: { maxFileSize: 50 * 1024 * 1024 },
    },
  },
  'strapi::session',
  'strapi::favicon',
  'strapi::public',
];

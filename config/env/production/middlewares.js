'use strict';

const mediaSources = [
  "'self'",
  'data:',
  'blob:',
  'market-assets.strapi.io',
  `${process.env.AWS_BUCKET}.s3.${process.env.AWS_REGION}.amazonaws.com`,
];

module.exports = [
  'strapi::logger',
  'strapi::errors',
  'global::api-failure-log',
  {
    name: 'strapi::security',
    config: {
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'connect-src': ["'self'", 'https:'],
          'img-src': [...mediaSources],
          'media-src': [...mediaSources],
          upgradeInsecureRequests: null,
        },
      },
    },
  },
  'strapi::cors',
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

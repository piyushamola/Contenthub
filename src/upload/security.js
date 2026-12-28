'use strict';

module.exports = function mediaSecurity() {
  const { AWS_BUCKET, AWS_REGION } = process.env;
  const sources = [
    "'self'", 'data:', 'blob:', 'market-assets.strapi.io',
    'https://effortless-belief-e4074a36c5.media.strapiapp.com',
  ];
  if (AWS_BUCKET && AWS_REGION) sources.push(AWS_BUCKET + '.s3.' + AWS_REGION + '.amazonaws.com');
  return {
    name: 'strapi::security',
    config: {
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'connect-src': ["'self'", 'https:'],
          'img-src': [...sources],
          'media-src': [...sources],
          upgradeInsecureRequests: null,
        },
      },
    },
  };
};

'use strict';

const { productionEmail } = require('../../../src/email/provider');

// Avoid writing or deleting bucket-root objects if a deployment omits its prefix.
function uploadRoot(env) {
  const prefix = env('AWS_ROOT_PATH')?.trim();
  if (!prefix && !env('AWS_BUCKET')) return undefined;
  if (!prefix || !/^[a-zA-Z0-9_-]+$/.test(prefix)) {
    throw new Error('AWS_ROOT_PATH must be a single S3 folder name without slashes');
  }
  return prefix;
}

module.exports = ({ env }) => ({
  ...productionEmail({ env }),
  upload: {
    config: {
      provider: 'aws-s3',
      providerOptions: {
        rootPath: uploadRoot(env),
        s3Options: {
          credentials: {
            accessKeyId: env('AWS_ACCESS_KEY_ID'),
            secretAccessKey: env('AWS_ACCESS_SECRET'),
          },
          region: env('AWS_REGION'),
          params: {
            ACL: 'public-read',
            Bucket: env('AWS_BUCKET'),
          },
        },
      },
      actionOptions: {
        upload: {},
        uploadStream: {},
        replace: {},
        replaceStream: {},
        delete: {},
      },
    },
  },
});

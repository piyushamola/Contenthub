'use strict';

// Avoid writing or deleting bucket-root objects if a deployment omits its prefix.
function uploadRoot(env) {
  const prefix = env('AWS_ROOT_PATH')?.trim();
  if (!prefix && !env('AWS_BUCKET')) return undefined;
  if (!prefix || !/^[a-zA-Z0-9_-]+$/.test(prefix)) {
    throw new Error('AWS_ROOT_PATH must be a single S3 folder name without slashes');
  }
  return prefix;
}

function productionUpload(env) {
  return {
    breakpoints: {},
    provider: 'aws-s3',
    providerOptions: {
      rootPath: uploadRoot(env),
      s3Options: {
        credentials: {
          accessKeyId: env('AWS_ACCESS_KEY_ID'),
          secretAccessKey: env('AWS_ACCESS_SECRET'),
        },
        region: env('AWS_REGION'),
        params: { ACL: 'public-read', Bucket: env('AWS_BUCKET') },
      },
    },
    actionOptions: {
      upload: {}, uploadStream: {}, replace: {}, replaceStream: {}, delete: {},
    },
  };
}

// Report the final selection after plugin registration, never the options object.
function logUpload(strapi) {
  if (process.env.NODE_ENV !== 'production') return;
  const { provider, providerOptions = {} } = strapi.config.get('plugin::upload') || {};
  const { s3Options = {}, rootPath, baseUrl } = providerOptions;
  strapi.log.info(
    '[upload] provider=' + (provider || 'unset') +
    ' bucket=' + (s3Options.params?.Bucket || 'unset') +
    ' region=' + (s3Options.region || 'unset') +
    ' prefix=' + (rootPath || 'unset') +
    ' customBaseUrl=' + Boolean(baseUrl)
  );
}

module.exports = { productionUpload, logUpload };

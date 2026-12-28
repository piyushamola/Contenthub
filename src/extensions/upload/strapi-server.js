'use strict';

const { productionUpload } = require('../../upload/settings');

// Strapi loads extensions after merging plugin config and before creating the
// provider. Replace storage options as a unit so inherited CDN URLs, endpoints
// and legacy bucket parameters cannot override our S3 settings.
module.exports = (plugin) => {
  if (process.env.NODE_ENV !== 'production' || !process.env.AWS_BUCKET) return plugin;
  const { provider, providerOptions, actionOptions } = productionUpload(key => process.env[key]);
  plugin.config = { ...plugin.config, provider, providerOptions, actionOptions };
  return plugin;
};

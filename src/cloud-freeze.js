'use strict';

// Source identity comes from deployment configuration, never the request Host.
function cloudFrozen(env = process.env) {
  return env.NODE_ENV === 'production' && !env.RAILWAY_PROJECT_ID &&
    env.AWS_BUCKET === 'my-moments-media' && env.AWS_ROOT_PATH?.trim() === 'strapi-cloud';
}

// Only permit known read routes. OAuth callbacks, email confirmation and
// payment status reconciliation can mutate state even on GET requests.
const reads = [
  /^\/(?:_health|robots\.txt|favicon\.ico)?$/,
  /^\/uploads\/[a-zA-Z0-9_.-]+$/,
  /^\/api\/(?:about|global|author-tps|blog-articles|blog-categories|collapsibles|currency-pricings|gift-categories|gift-products|happy-birthdays|news-items|newsletter-subscribers|products|product-widgets|sub-verticals|time-passes|verticals|users|upload\/files)(?:\/[a-zA-Z0-9_-]+)?\/?$/,
  /^\/api\/celebration-payments\/(?:pricing|access\/[a-zA-Z0-9_-]+)\/?$/,
  /^\/api\/group-contributions\/(?:invite|public)\/[a-zA-Z0-9_-]+\/?$/,
];

function allowRead(method, path) {
  return method === 'OPTIONS' ||
    (['GET', 'HEAD'].includes(method) && reads.some(pattern => pattern.test(path)));
}

module.exports = { cloudFrozen, allowRead };

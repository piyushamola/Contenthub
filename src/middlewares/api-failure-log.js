'use strict';

const { randomUUID } = require('node:crypto');
const { errors } = require('@strapi/utils');
const schema = require('../api/happy-birthday/content-types/happy-birthday/schema.json');

const PREFIX = '[api_request_failed] ';
const knownFields = new Set([
  ...Object.keys(schema.attributes), 'message', 'documentId', 'id',
  'filters', 'populate', 'fields', 'status', 'pagination', 'sort',
]);
const knownNames = new Set([
  'Error', 'ApplicationError', 'ValidationError', 'PaginationError',
  'UnauthorizedError', 'ForbiddenError', 'PolicyError', 'NotFoundError',
  'PayloadTooLargeError', 'RateLimitError', 'NotImplementedError',
  'BadRequestError', 'InternalServerError',
]);

function requestRoute(path) {
  if (/^\/api\/users\/me\/?$/.test(path)) return { endpoint: '/api/users/me', route: '/api/users/me' };
  const authMatch = /^\/api\/auth\/(local(?:\/register)?|forgot-password|reset-password|send-email-confirmation|email-confirmation)\/?$/.exec(path);
  if (authMatch) return { endpoint: '/api/auth', route: `/api/auth/${authMatch[1]}` };
  if (/^\/api\/celebration-schedule\/preview\/?$/.test(path)) {
    return { endpoint: '/api/celebration-schedule', route: '/api/celebration-schedule/preview' };
  }
  if (/^\/api\/upload\/?$/.test(path)) return { endpoint: '/api/upload', route: '/api/upload' };
  if (/^\/api\/upload\/files\/[^/]+\/?$/.test(path)) {
    return { endpoint: '/api/upload', route: '/api/upload/files/:fileId' };
  }
  if (/^\/api\/celebration-wishes\/[^/]+\/open\/?$/.test(path)) {
    return { endpoint: '/api/celebration-wishes', route: '/api/celebration-wishes/:slug/open' };
  }
  if (/^\/api\/celebration-wishes\/[^/]+\/?$/.test(path)) {
    return { endpoint: '/api/celebration-wishes', route: '/api/celebration-wishes/:slug' };
  }
  const standardEditMatch = /^\/api\/standard-celebrations\/[^/]+\/(read|attach|save|discard)\/?$/.exec(path);
  if (standardEditMatch) {
    return { endpoint: '/api/standard-celebrations', route: `/api/standard-celebrations/:documentId/${standardEditMatch[1]}` };
  }
  if (/^\/api\/birthday-stories\/?$/.test(path)) {
    return { endpoint: '/api/birthday-stories', route: '/api/birthday-stories' };
  }
  const storySlugMatch = /^\/api\/birthday-stories\/(from-standard|wishes)\/[^/]+\/?$/.exec(path);
  if (storySlugMatch) {
    return { endpoint: '/api/birthday-stories', route: `/api/birthday-stories/${storySlugMatch[1]}/:slug` };
  }
  const storyActionMatch = /^\/api\/birthday-stories\/[^/]+\/(read|save|attach|updatePublished)\/?$/.exec(path);
  if (storyActionMatch) {
    return { endpoint: '/api/birthday-stories', route: `/api/birthday-stories/:documentId/${storyActionMatch[1]}` };
  }
  const paymentSimpleMatch = /^\/api\/celebration-payments\/(pricing|orders|verify|webhook)\/?$/.exec(path);
  if (paymentSimpleMatch) {
    return { endpoint: '/api/celebration-payments', route: `/api/celebration-payments/${paymentSimpleMatch[1]}` };
  }
  if (/^\/api\/celebration-payments\/access\/[^/]+\/?$/.test(path)) {
    return { endpoint: '/api/celebration-payments', route: '/api/celebration-payments/access/:slug' };
  }
  if (/^\/api\/celebration-payments\/status\/[^/]+\/?$/.test(path)) {
    return { endpoint: '/api/celebration-payments', route: '/api/celebration-payments/status/:purchaseId' };
  }
  const playSimpleMatch = /^\/api\/play-games\/(create|hub)\/?$/.exec(path);
  if (playSimpleMatch) {
    return { endpoint: '/api/play-games', route: `/api/play-games/${playSimpleMatch[1]}` };
  }
  const playActionMatch = /^\/api\/play-games\/[^/]+\/(read|submit|remove)\/?$/.exec(path);
  if (playActionMatch) {
    return { endpoint: '/api/play-games', route: `/api/play-games/:slug/${playActionMatch[1]}` };
  }
  if (!/^\/api\/happy-birthdays(?:\/|$)/.test(path)) return null;
  const parts = path.slice('/api/happy-birthdays'.length).split('/').filter(Boolean);
  const suffix = !parts.length ? ''
    : parts.length === 1 && ['mine', 'all'].includes(parts[0]) ? `/${parts[0]}`
      : parts.length === 1 ? '/:documentId'
        : parts.length === 2 && ['pause', 'resume', 'delete', 'erase'].includes(parts[1]) ? `/:documentId/${parts[1]}`
          : '/:unmatched';
  return { endpoint: '/api/happy-birthdays', route: `/api/happy-birthdays${suffix}` };
}

// Match the status mapping used by Strapi's outer errors middleware. In
// particular, ApplicationError subclasses do not carry an HTTP status.
function thrownStatus(error) {
  if (error instanceof errors.ApplicationError) {
    for (const [type, status] of [
      [errors.UnauthorizedError, 401], [errors.ForbiddenError, 403],
      [errors.NotFoundError, 404], [errors.PayloadTooLargeError, 413],
      [errors.RateLimitError, 429], [errors.NotImplementedError, 501],
    ]) if (error instanceof type) return status;
    return 400;
  }
  const status = error?.status || error?.statusCode;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

const SAFE_KNOWN_MESSAGES = new Set([
  'Custom route is already taken',
  'That celebration link is already taken',
  'That link name is already taken',
  'Celebration not found',
  'Standard celebration not found',
  'Story not found',
  'Purchase not found',
  'Login required',
  'Log in to create a story',
  'Log in to preview an opening time.',
  'Use the celebration dashboard editor',
  'Use the celebration dashboard',
  'Use the Birthday Story creator',
  'Retention fields are managed by the server',
  'The Story presentation cannot be changed',
  'The trigger time is set in the form and cannot be changed after publishing',
  'You can only set the trigger time once. It cannot be changed after you publish.',
  'The published opening time cannot be changed.',
  'Deletion is in progress',
  'Draft changed',
  'Invalid draft request',
  'Invalid story step',
  'Choose a supported Story presentation',
  'Choose a supported story style',
  'Firefly Garden pricing is unavailable',
  'Standard Premium checkout has ended',
  'Razorpay is not configured',
  'A valid purchase id is required',
  'Only the logged-in creator can upgrade this celebration',
  'Demo celebrations do not require payment',
  'Celebration has expired',
  'This story has expired',
  'Purchase id belongs to another celebration',
  'This celebration has expired and the payment attempt cannot be reused',
  'Checkout is already being prepared. Please try again in a moment',
  'This payment attempt cannot be reused',
  'This story cannot be republished',
  'This checkout was replaced. Please try again',
  'Could not grant celebration access',
  'Payment does not belong to this order',
  'Payment does not match this purchase',
  'Payment signature is invalid',
  'Refund total is unavailable',
  'Invalid webhook event',
  'Webhook could not be processed',
  'Could not save your wish. Please try again.',
  'Could not record celebration open.',
  'Choose a valid opening time.',
  'Choose a valid opening-time option.',
  'Invalid browser time zone.',
  'Choose an opening time or a quick option, not both.',
  'customroute must be at least 3 characters',
]);

const DEFAULT_REASON_MESSAGES = {
  invalid_field: 'Request contained an unsupported or invalid field',
  validation_failed: 'Request validation failed',
  authentication_failed: 'Authentication failed (missing or invalid credentials)',
  access_denied: 'Access denied by policy or permissions',
  not_found: 'Requested resource was not found',
  conflict: 'Request conflicted with existing route or document state',
  payload_too_large: 'Request payload exceeded the size limit',
  rate_limited: 'Too many requests (rate limited)',
  internal_error: 'Internal server or upstream service error',
  request_rejected: 'Request was rejected',
};

function safeDiagnosticMessage(rawMessage, reason, invalidField, validationFields) {
  const trimmed = rawMessage.trim();
  if (SAFE_KNOWN_MESSAGES.has(trimmed)) return trimmed;
  if (/at least a minute/i.test(trimmed)) {
    return 'Trigger time must be at least a minute in the future';
  }
  if (/within the next year/i.test(trimmed)) {
    return 'Trigger time must be within the next year';
  }
  if (/customroute must be at least 3 characters/i.test(trimmed)) {
    return 'customroute must be at least 3 characters';
  }
  if (invalidField) {
    return `Invalid field: ${invalidField}`;
  }
  if (validationFields.length) {
    return `Validation failed on fields: ${validationFields.join(', ')}`;
  }
  return DEFAULT_REASON_MESSAGES[reason] || DEFAULT_REASON_MESSAGES.request_rejected;
}

// Only classify known responses from the route that owns them. Never include
// identifiers, submitted values, or unknown provider messages in diagnostics.
function knownRejection(route, message) {
  if (route === '/api/auth/local/register' && /^(Email or Username are already taken|Email is already taken)\.?$/i.test(message)) {
    return ['account_conflict', 'Email or username is already registered'];
  }
  if (route === '/api/auth/local') {
    switch (message) {
      case 'Invalid identifier or password':
      case 'Invalid credentials':
        return ['invalid_credentials', 'Incorrect email or password'];
      case 'Your account email is not confirmed':
        return ['email_unconfirmed', 'Email confirmation required'];
      case 'Your account has been blocked by an administrator':
        return ['account_blocked', 'Account is blocked'];
      case 'This provider is disabled':
        return ['provider_disabled', 'Login provider is disabled'];
    }
  }
  if (route === '/api/happy-birthdays' || route === '/api/birthday-stories/:documentId/save') {
    if (['Custom route is already taken', 'That celebration link is already taken', 'That link name is already taken'].includes(message)) {
      return ['link_taken', message];
    }
    if (message === 'Choose a time at least a minute from now.' || message === 'Trigger time must be at least a minute in the future') {
      return ['opening_time_too_soon', 'Trigger time must be at least a minute in the future'];
    }
  }
  return null;
}

function safeError(error, status, route) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const invalidKey = /Invalid key ([a-zA-Z_][a-zA-Z0-9_]*)\b/.exec(message)?.[1];
  let reason = status >= 500 ? 'internal_error' : 'request_rejected';
  if (status === 400) reason = invalidKey ? 'invalid_field' : 'validation_failed';
  if (status === 401) reason = 'authentication_failed';
  if (status === 403) reason = 'access_denied';
  if (status === 404) reason = 'not_found';
  if (status === 409) reason = 'conflict';
  if (status === 413) reason = 'payload_too_large';
  if (status === 429) reason = 'rate_limited';
  const rejection = [400, 409].includes(status) && knownRejection(route, message.trim());
  const code = error?.code || error?.cause?.code;
  const normalizedInvalidField = invalidKey ? (knownFields.has(invalidKey) ? invalidKey : 'unknown') : undefined;
  const validationFields = Array.isArray(error?.details?.errors)
    ? [...new Set(error.details.errors.slice(0, 8).map((item) => {
      const path = item?.path;
      return Array.isArray(path) ? path[0] : typeof path === 'string' ? path.split('.')[0] : null;
    }).filter((field) => knownFields.has(field)))] : [];
  return {
    errorName: knownNames.has(error?.name) ? error.name : 'Error',
    reason: rejection ? rejection[0] : reason,
    message: rejection ? rejection[1] : safeDiagnosticMessage(message, reason, normalizedInvalidField, validationFields),
    ...(normalizedInvalidField ? { invalidField: normalizedInvalidField } : {}),
    ...(validationFields.length ? { validationFields } : {}),
    ...(['23505', '23502', '23503', '53300', '57P01', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'SQLITE_BUSY', 'SQLITE_CONSTRAINT'].includes(code) ? { errorCode: code } : {}),
  };
}

module.exports = (_config, { strapi }) => async (ctx, next) => {
  const route = requestRoute(ctx.path);
  if (!route) return next();
  const started = performance.now();
  let failure;
  let didThrow = false;
  try {
    await next();
  } catch (error) {
    failure = error;
    didThrow = true;
    throw error;
  } finally {
    const status = didThrow ? thrownStatus(failure) : ctx.status;
    if (status >= 400) {
      // Diagnostics must never change the original response or exception.
      try {
        const requestId = randomUUID();
        ctx.set('X-Contenthub-Request-Id', requestId);
        const query = new URLSearchParams(ctx.querystring || '');
        const publicationStatus = query.get('status');
        const strategy = ctx.state.auth?.strategy?.name;
        const record = {
          event: 'api_request_failed', requestId, ...route,
          method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(ctx.method) ? ctx.method : 'OTHER',
          status, durationMs: Math.max(0, Math.round(performance.now() - started)),
          authStrategy: ['api-token', 'content-api-token', 'users-permissions'].includes(strategy) ? strategy : 'unknown',
          hasAuthorization: Boolean(ctx.get('authorization')),
          publicationStatus: publicationStatus === null ? 'default' : ['published', 'draft'].includes(publicationStatus) ? publicationStatus : 'other',
          lookupBy: query.has('filters[customroute][$eqi]') || query.has('filters[customroute][$eq]') ? 'customroute'
            : query.has('filters[documentId][$eq]') ? 'documentId' : 'other',
          ...safeError(failure || ctx.body?.error, status, route.route),
        };
        strapi.log[status >= 500 ? 'error' : 'warn'](PREFIX + JSON.stringify(record));
      } catch {
        // A logger/transport failure must not break a CMS request.
      }
    }
  }
};

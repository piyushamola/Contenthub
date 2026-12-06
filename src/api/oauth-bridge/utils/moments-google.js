'use strict';

const MOMENTS_FRONTEND_ORIGIN = 'https://www.celebratemomentswith.me';
const MOMENTS_GOOGLE_FLOW = 'celebrate-moments';
const GOOGLE_FLOW_MAX_AGE_MS = 10 * 60 * 1000;

function isValidState(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value);
}

function isActiveMomentsFlow(flow) {
  return flow && isValidState(flow.nonce) && Number.isSafeInteger(flow.expiresAt) && flow.expiresAt > Date.now();
}

function refuseCaching(ctx) {
  ctx.set('Cache-Control', 'no-store');
  ctx.set('Referrer-Policy', 'no-referrer');
}

module.exports = { MOMENTS_FRONTEND_ORIGIN, MOMENTS_GOOGLE_FLOW, GOOGLE_FLOW_MAX_AGE_MS, isValidState, isActiveMomentsFlow, refuseCaching };

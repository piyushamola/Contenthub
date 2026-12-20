'use strict';

// This entry point owns its temporary database. It never boots the application's
// configured development/production database or reads the project's .env file.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { paidCelebrationExpiresAt } = require('../src/api/happy-birthday/utils/celebration-expiry');

function argumentsFrom(argv) {
  const allowed = new Set(['port', 'frontend-origin', 'ready-file', 'payments', 'tls-key', 'tls-cert']);
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]?.replace(/^--/, '');
    if (!argv[index]?.startsWith('--') || !allowed.has(name) || !argv[index + 1]) {
      throw new Error('Use --port, --frontend-origin, --ready-file, --payments mock|razorpay-test and optional --tls-key/--tls-cert');
    }
    result[name] = argv[index + 1];
  }
  return result;
}

const UID = 'api::happy-birthday.happy-birthday';
const PURCHASE_UID = 'api::celebration-purchase.celebration-purchase';
const PRICING_UID = 'api::currency-pricing.currency-pricing';
const BLOG_UID = 'api::blog-article.blog-article';
let app;
let secureServer;
let temporary;
let readyPath;
let readyPublished = false;
let stopping;
let adminBuild;

async function prepareApplication(root, applicationRoot) {
  await fs.mkdir(applicationRoot);
  // Build the real admin/plugin UI without reading the checkout's .env or
  // replacing its build, generated runtime, source files or Vite cache.
  for (const name of ['src', 'config', 'data', 'package.json']) {
    await fs.cp(path.join(root, name), path.join(applicationRoot, name), { recursive: true });
  }
  const dependencies = path.join(applicationRoot, 'node_modules');
  await fs.mkdir(dependencies);
  for (const name of await fs.readdir(path.join(root, 'node_modules'))) {
    if (['.strapi', '.cache', '.vite'].includes(name)) continue;
    await fs.symlink(path.join(root, 'node_modules', name), path.join(dependencies, name));
  }
  const child = spawn(process.execPath, [
    '--require', path.join(root, 'tests/helpers/offline.cjs'),
    path.join(root, 'node_modules/@strapi/strapi/bin/strapi.js'), 'build',
  ], { cwd: applicationRoot, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit' });
  adminBuild = child;
  let timedOut = false;
  let forceTimer;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    forceTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
  }, 180_000);
  try {
    const [code, signal] = await once(child, 'exit');
    if (timedOut || signal || code !== 0) throw new Error('Disposable admin build failed' + (timedOut ? ' (startup timeout)' : ''));
    await fs.access(path.join(applicationRoot, 'build/index.html'));
  } finally {
    clearTimeout(timer);
    clearTimeout(forceTimer);
    adminBuild = null;
  }
}

async function stop() {
  if (stopping) return stopping;
  stopping = (async () => {
    try {
      if (adminBuild && adminBuild.exitCode === null && adminBuild.signalCode === null) {
        const exited = once(adminBuild, 'exit');
        adminBuild.kill('SIGTERM');
        const timer = setTimeout(() => adminBuild?.kill('SIGKILL'), 5_000);
        try { await exited; } finally { clearTimeout(timer); }
      }
      if (secureServer) {
        secureServer.closeAllConnections();
        await new Promise((resolve) => secureServer.close(resolve));
      }
      if (app) await app.destroy();
    } finally {
      if (readyPublished) await fs.rm(readyPath, { force: true });
      if (temporary) await fs.rm(temporary, { recursive: true, force: true });
    }
  })();
  return stopping;
}

async function main() {
  if (Number(process.versions.node.split('.')[0]) !== 22) throw new Error('Use Node 22 for the real Strapi regression server');
  const options = argumentsFrom(process.argv.slice(2));
  const port = Number(options.port || 4331);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid loopback server port');
  const mode = options.payments || 'mock';
  if (!['mock', 'razorpay-test'].includes(mode)) throw new Error('Payment mode must be mock or razorpay-test');
  const frontendOrigin = options['frontend-origin'] || 'https://localhost:4332';
  const frontendUrl = new URL(frontendOrigin);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(frontendUrl.hostname)) throw new Error('Frontend origin must use loopback');
  if (!options['ready-file'] || !path.isAbsolute(options['ready-file'])) throw new Error('An absolute --ready-file path is required');
  if (Boolean(options['tls-key']) !== Boolean(options['tls-cert'])) throw new Error('Provide both --tls-key and --tls-cert');
  const tls = options['tls-key'] ? {
    key: await fs.readFile(options['tls-key']), cert: await fs.readFile(options['tls-cert']),
  } : null;
  const providerKeyId = mode === 'mock' ? 'rzp_test_regression' : process.env.REGRESSION_RAZORPAY_KEY_ID;
  const providerSecret = mode === 'mock' ? 'regression-provider-secret' : process.env.REGRESSION_RAZORPAY_KEY_SECRET;
  if (!providerKeyId?.startsWith('rzp_test_') || !providerSecret ||
      (mode === 'razorpay-test' && providerKeyId === 'rzp_test_regression')) {
    throw new Error('Razorpay TEST mode requires explicit REGRESSION_RAZORPAY_KEY_ID beginning rzp_test_ and REGRESSION_RAZORPAY_KEY_SECRET; live credentials are rejected');
  }
  const root = path.resolve(__dirname, '..');
  process.chdir(root);
  temporary = await fs.mkdtemp('/tmp/contenthub-fullstack-');
  const applicationRoot = path.join(temporary, 'app');
  const publicDir = path.join(temporary, 'public');
  await fs.mkdir(path.join(publicDir, 'uploads'), { recursive: true });
  const keep = Object.fromEntries(['PATH', 'HOME', 'TZ', 'NODE_EXTRA_CA_CERTS'].filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
  for (const name of Object.keys(process.env)) delete process.env[name];
  const webhookSecret = 'regression-webhook-secret';
  Object.assign(process.env, keep, {
    NODE_ENV: 'test', ENV_PATH: '/dev/null', CI: 'true',
    DATABASE_CLIENT: 'sqlite', DATABASE_FILENAME: path.relative(applicationRoot, path.join(temporary, 'data.sqlite')),
    APP_KEYS: 'regression-key-one,regression-key-two',
    ADMIN_JWT_SECRET: 'regression-admin-secret-not-for-deployment',
    API_TOKEN_SALT: 'regression-api-token-salt', TRANSFER_TOKEN_SALT: 'regression-transfer-salt',
    JWT_SECRET: 'regression-user-jwt-secret-not-for-deployment',
    RAZORPAY_KEY_ID: providerKeyId, RAZORPAY_KEY_SECRET: providerSecret,
    RAZORPAY_WEBHOOK_SECRET: webhookSecret,
    HOST: '127.0.0.1', PORT: String(port),
    PUBLIC_URL: `${tls ? 'https' : 'http'}://127.0.0.1:${port}`,
    FRONTEND_URL: frontendOrigin, FRONTEND_RESET_PASSWORD_URL: `${frontendOrigin}/reset-password`,
    NEXT_PUBLIC_SITE_URL: frontendOrigin,
    CELEBRATION_EXPIRY_CRON_ENABLED: 'false', STRAPI_TELEMETRY_DISABLED: 'true',
    STRAPI_HIDE_STARTUP_MESSAGE: 'true', BROWSER: 'none', XDG_CONFIG_HOME: temporary,
  });

  // Block accidental provider/SMTP calls. Only explicit Razorpay TEST mode
  // permits the provider hostname; its credentials have already been checked.
  const allowedHost = (host) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) ||
    (mode === 'razorpay-test' && host === 'api.razorpay.com');
  const { Socket } = require('node:net');
  const originalConnect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const value = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (!value || typeof value !== 'object' || !allowedHost(value.host)) throw new Error('External network is disabled for this regression server');
    return originalConnect.apply(this, args);
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!allowedHost(url.hostname)) throw new Error('External fetch is disabled for this regression server');
    return originalFetch(input, init);
  };

  await prepareApplication(root, applicationRoot);
  process.chdir(applicationRoot);

  const signalListeners = new Map(['SIGINT', 'SIGTERM'].map((signal) => [signal, process.listeners(signal)]));
  app = require('@strapi/strapi').createStrapi({ appDir: applicationRoot, distDir: applicationRoot });
  // Strapi's CLI signal handler calls process.exit immediately after destroy.
  // This launcher must finish deleting its owned files before exiting instead.
  for (const [signal, previous] of signalListeners) {
    for (const listener of process.listeners(signal)) {
      if (!previous.includes(listener)) process.removeListener(signal, listener);
    }
  }
  app.config.set('dirs.static.public', publicDir);
  app.config.set('server.logger.updates.enabled', false);
  app.config.set('admin.secrets.encryptionKey', crypto.randomBytes(32).toString('hex'));
  await app.load();
  // All real Next auth calls reach Strapi from one loopback IP. Allow suite
  // throughput here while keeping rate limiting on and production untouched.
  app.config.set('plugin::users-permissions.ratelimit', {
    ...app.config.get('plugin::users-permissions.ratelimit'), enabled: true, max: 100,
  });
  const outbox = [];
  app.plugin('email').service('email').send = async (mail) => {
    outbox.push({ ...mail, capturedAt: new Date().toISOString() });
    return { accepted: [mail.to] };
  };

  const roles = await app.db.query('plugin::users-permissions.role').findMany({});
  const users = {};
  for (const [name, roleType] of [['creator', 'authenticated'], ['other', 'authenticated'], ['admin', 'admin']]) {
    const role = roles.find((item) => item.type === roleType);
    if (!role) throw new Error(`Missing ${roleType} role`);
    const email = `${name}@example.test`;
    const password = 'Regression-test-123!';
    const user = await app.plugin('users-permissions').service('user').add({
      username: `regression-${name}`, displayName: name === 'creator' ? 'Regression Creator' : `Regression ${name}`,
      email, password, provider: 'local', confirmed: true, blocked: false, role: role.id,
    });
    users[name] = { id: user.id, email, password, displayName: user.displayName, role: roleType };
  }
  await app.documents(PRICING_UID).create({ data: {
    currency: 'INR', standardPrice: 9, storyPrice: 36, fireflyPrice: 99,
  } });
  await app.documents(PRICING_UID).create({ data: {
    currency: 'USD', standardPrice: 1, storyPrice: 5, fireflyPrice: 5,
  } });
  // Positive blog journeys must read real published content. A healthy empty
  // CMS response intentionally no longer falls back to bundled articles.
  await app.documents(BLOG_UID).create({ status: 'published', data: {
    title: 'A birthday guide from the disposable CMS',
    slug: 'regression-published-birthday-guide',
    excerpt: 'A local published guide for the real CMS navigation journey.',
    content: '## Make their birthday personal\n\nChoose a favourite memory and write a thoughtful birthday message. This guide comes from the disposable CMS.',
    publishedDate: '2026-01-01T00:00:00.000Z', readingTime: 1, featured: true,
  } });
  await app.documents(BLOG_UID).create({ status: 'draft', data: {
    title: 'A private draft from the disposable CMS',
    slug: 'regression-draft-only-birthday-guide',
    excerpt: 'This draft must not appear on public blog or discovery pages.',
    content: '## Private draft\n\nThis unpublished guide stays outside the public article inventory.',
    readingTime: 1,
  } });
  const podEnvironment = await require('../tests/helpers/pod-stack-configuration.cjs')(app, frontendOrigin);
  const apiToken = await app.admin.services['api-token'].create({
    name: 'fullstack-regression-server', description: 'Disposable database only', type: 'full-access', lifespan: null,
  });
  const orders = new Map();
  const payments = new Map();
  const providerCalls = [];
  const paymentService = app.service(PURCHASE_UID);
  if (mode === 'mock') {
    paymentService.razorpay = async (endpoint, init = {}) => {
      providerCalls.push({ method: init.method || 'GET', endpoint });
      if (endpoint === '/orders' && init.method === 'POST') {
        const input = JSON.parse(init.body);
        if (!Number.isSafeInteger(input.amount) || input.amount <= 0 || !['INR', 'USD', 'GBP', 'EUR', 'PKR', 'PHP', 'IDR', 'MYR', 'SGD'].includes(input.currency)) throw new Error('Invalid mock provider order');
        const order = { ...input, id: `order_regression${crypto.randomBytes(8).toString('hex')}`, status: 'created' };
        orders.set(order.id, order);
        return order;
      }
      const match = endpoint.match(/^\/(orders|payments)\/([^/]+)(\/payments)?$/);
      if (match?.[1] === 'orders' && match[3]) return { items: [...payments.values()].filter((payment) => payment.order_id === match[2]) };
      const found = match && (match[1] === 'orders' ? orders : payments).get(match[2]);
      if (!found) throw new Error(`Unknown mock provider endpoint: ${endpoint}`);
      return found;
    };
  }
  const controlToken = crypto.randomBytes(32).toString('hex');
  let pricingUnavailable = false;
  function signedWebhook(event) {
    const rawBody = JSON.stringify(event);
    return { rawBody, signature: crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex') };
  }
  app.server.use(async (ctx, next) => {
    if (mode === 'mock' && pricingUnavailable && ctx.method === 'GET' && ctx.path === '/api/celebration-payments/pricing') {
      ctx.status = 503; ctx.body = { error: 'Synthetic pricing service outage' }; return;
    }
    if (!ctx.path.startsWith('/__regression/')) return next();
    if (ctx.get('authorization') !== `Bearer ${controlToken}`) {
      ctx.status = 401; ctx.body = { error: 'Regression control token required' }; return;
    }
    const body = ctx.request.body || {};
    const route = ctx.path.slice('/__regression'.length);
    if (ctx.method === 'GET' && route === '/state') {
      ctx.body = {
        paymentMode: mode, recordCount: await app.db.query(UID).count(),
        uploadCount: await app.db.query('plugin::upload.file').count(), outboxCount: outbox.length,
        provider: mode === 'mock' ? { orderCount: orders.size, paymentCount: payments.size, calls: providerCalls } : null,
      };
      return;
    }
    if (route === '/pricing' && ['GET', 'PATCH'].includes(ctx.method)) {
      if (mode !== 'mock') { ctx.status = 409; ctx.body = { error: 'Pricing controls are available only in mock mode' }; return; }
      const currencies = ['INR', 'USD', 'GBP', 'EUR', 'PKR', 'PHP', 'IDR', 'MYR', 'SGD'];
      const fields = [
        'standardPrice', 'standardOriginalPrice',
        'storyPrice', 'storyOriginalPrice',
        'fireflyPrice', 'fireflyOriginalPrice',
      ];
      const readAll = async () => {
        const rows = await app.db.query(PRICING_UID).findMany({});
        return Object.fromEntries(
          rows.map((row) => [row.currency, Object.fromEntries(fields.map((field) => [field, row[field] ?? null]))]),
        );
      };
      if (ctx.method === 'PATCH') {
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.keys(body).length ||
            Object.keys(body).some((currency) => !currencies.includes(currency))) {
          ctx.status = 400; ctx.body = { error: 'Choose only supported currency-pricing entries' }; return;
        }
        try {
          for (const [currency, patch] of Object.entries(body)) {
            if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length ||
                Object.keys(patch).some((field) => !fields.includes(field))) {
              ctx.status = 400; ctx.body = { error: 'Choose only supported pricing fields' }; return;
            }
            const existing = await app.db.query(PRICING_UID).findOne({ where: { currency } });
            if (existing) {
              await app.documents(PRICING_UID).update({ documentId: existing.documentId, data: patch });
            } else {
              await app.documents(PRICING_UID).create({ data: { currency, ...patch } });
            }
          }
        } catch {
          ctx.status = 400; ctx.body = { error: 'Invalid regression pricing' }; return;
        }
      }
      ctx.body = { data: await readAll() };
      return;
    }
    if (route === '/pricing/availability' && ctx.method === 'POST') {
      if (mode !== 'mock') { ctx.status = 409; ctx.body = { error: 'Mock pricing only' }; return; }
      if (typeof body.available !== 'boolean') { ctx.status = 400; ctx.body = { error: 'Choose a boolean availability' }; return; }
      pricingUnavailable = !body.available;
      ctx.body = { available: !pricingUnavailable };
      return;
    }
    if (ctx.method === 'GET' && route === '/outbox') {
      ctx.body = { messages: outbox.filter((mail) => !ctx.query.email || JSON.stringify(mail.to).includes(ctx.query.email)) };
      return;
    }
    if (ctx.method === 'GET' && route === '/users') {
      ctx.body = { users: await app.db.query('plugin::users-permissions.user').findMany({
        where: ctx.query.email ? { email: ctx.query.email } : {}, select: ['id', 'email', 'username', 'confirmed', 'blocked'], populate: ['role'],
      }) };
      return;
    }
    const podMatch = route.match(/^\/pod-orders\/([a-f0-9]{64})$/);
    if (ctx.method === 'GET' && podMatch) {
      const rows = await app.db.query('api::pod-order.pod-order').findMany({
        where: { orderKey: podMatch[1] }, select: ['id'], orderBy: { id: 'asc' },
      });
      ctx.body = { recordCount: rows.length, ids: rows.map(row => row.id) };
      return;
    }
    const celebrationMatch = route.match(/^\/celebrations\/([^/]+)(\/(?:expire|schedule|legacy-standard-video))?$/);
    if (celebrationMatch) {
      const slug = decodeURIComponent(celebrationMatch[1]);
      if (ctx.method === 'POST' && celebrationMatch[2] === '/legacy-standard-video') {
        if (mode !== 'mock') { ctx.status = 409; ctx.body = { error: 'Legacy fixtures require mock mode' }; return; }
        const celebration = await app.db.query(UID).findOne({
          where: { customroute: slug, journeyType: 'standard', publishedAt: { $notNull: true } },
        });
        if (!celebration) { ctx.status = 404; ctx.body = { error: 'Standard celebration not found' }; return; }
        const premiumPurchasedAt = new Date().toISOString();
        // Represent an entitlement granted before Standard checkout retired.
        await app.db.query(UID).updateMany({
          where: { documentId: celebration.documentId },
          data: {
            premiumUnlocked: true, premiumPurchasedAt,
            expiresAt: paidCelebrationExpiresAt(celebration, premiumPurchasedAt),
          },
        });
        ctx.body = { unlocked: true };
        return;
      }
      if (ctx.method === 'POST' && celebrationMatch[2] === '/schedule') {
        const triggerMs = typeof body.triggerAt === 'string' ? Date.parse(body.triggerAt) : NaN;
        if (!Number.isFinite(triggerMs)) {
          ctx.status = 400; ctx.body = { error: 'A valid triggerAt is required' }; return;
        }
        const existing = await app.db.query(UID).findOne({ where: { customroute: slug }, select: ['journeyType', 'premiumUnlocked'] });
        if (!existing) { ctx.status = 404; ctx.body = { error: 'Celebration not found' }; return; }
        const durationMs = existing.journeyType === 'story' || existing.premiumUnlocked ? 7 * 86_400_000 : 86_400_000;
        const triggerAt = new Date(triggerMs).toISOString();
        const expiresAt = new Date(triggerMs + durationMs).toISOString();
        await app.db.query(UID).updateMany({
          // This bulk fixture write bypasses the normal document timestamp.
          // Give the public reader a new version even during rapid rescheduling.
          where: { customroute: slug }, data: { triggerAt, expiresAt, updatedAt: new Date() },
        });
        ctx.body = { triggerAt, expiresAt };
        return;
      }
      if (ctx.method === 'POST' && celebrationMatch[2] === '/expire') {
        const expiryMs = Date.now() - 60_000;
        const existing = await app.db.query(UID).findOne({ where: { customroute: slug }, select: ['journeyType', 'premiumUnlocked'] });
        const durationMs = existing?.journeyType === 'story' || existing?.premiumUnlocked ? 7 * 86_400_000 : 86_400_000;
        await app.db.query(UID).updateMany({ where: { customroute: slug, triggerAt: { $notNull: true } }, data: {
          triggerAt: new Date(expiryMs - durationMs).toISOString(),
        } });
        await app.db.query(UID).updateMany({ where: { customroute: slug }, data: { expiresAt: new Date(expiryMs).toISOString() } });
        ctx.body = { expired: true, cleanup: await app.service(UID).unpublishExpired() };
        return;
      }
      if (ctx.method === 'GET' && !celebrationMatch[2]) {
        const rows = await app.db.query(UID).findMany({ where: { customroute: slug }, populate: { owner: true, images: true, storyAssets: true } });
        const ids = [...new Set(rows.flatMap((row) => [...(row.images || []), ...(row.storyAssets || [])]).map((file) => file.id))];
        // Return safe ownership evidence, never password hashes from the user relation.
        for (const row of rows) if (row.owner) row.owner = { id: row.owner.id, email: row.owner.email, username: row.owner.username };
        ctx.body = { rows, purchases: await app.db.query(PURCHASE_UID).findMany({ where: { celebrationSlug: slug } }),
          media: ids.length ? await app.db.query('plugin::upload.file').findMany({ where: { id: { $in: ids } } }) : [] };
        return;
      }
    }
    const paymentMatch = route.match(/^\/payments\/([^/]+)\/(capture|refund)$/);
    if (paymentMatch && ctx.method === 'POST') {
      if (mode !== 'mock') { ctx.status = 409; ctx.body = { error: 'Provider controls are available only in mock mode' }; return; }
      if (paymentMatch[2] === 'capture') {
        const order = orders.get(paymentMatch[1]);
        if (!order) { ctx.status = 404; ctx.body = { error: 'Order not found' }; return; }
        const payment = {
          id: body.paymentId || `pay_regression${crypto.randomBytes(8).toString('hex')}`,
          order_id: order.id, amount: body.amount ?? order.amount, currency: body.currency || order.currency,
          status: 'captured', amount_refunded: 0, created_at: Math.floor(Date.now() / 1000),
        };
        payments.set(payment.id, payment);
        order.status = 'paid';
        const event = { event: 'payment.captured', payload: { payment: { entity: payment } } };
        ctx.body = { orderId: order.id, paymentId: payment.id,
          signature: crypto.createHmac('sha256', providerSecret).update(`${order.id}|${payment.id}`).digest('hex'),
          eventId: `event_${crypto.randomUUID()}`, webhook: signedWebhook(event) };
      } else {
        const payment = payments.get(paymentMatch[1]);
        if (!payment) { ctx.status = 404; ctx.body = { error: 'Payment not found' }; return; }
        payment.amount_refunded = body.amount ?? payment.amount;
        payment.status = payment.amount_refunded >= payment.amount ? 'refunded' : 'captured';
        const event = { event: 'refund.processed', payload: { refund: { entity: {
          id: `rfnd_${crypto.randomUUID()}`, payment_id: payment.id, status: 'processed', amount: payment.amount_refunded,
        } } } };
        ctx.body = { paymentId: payment.id, eventId: `event_${crypto.randomUUID()}`, webhook: signedWebhook(event) };
      }
      return;
    }
    ctx.status = 404; ctx.body = { error: 'Unknown regression control' };
  });

  let server;
  if (tls) {
    app.server.mount();
    secureServer = https.createServer(tls, app.server.app.callback());
    server = secureServer;
    server.listen(port, '127.0.0.1');
  } else {
    server = app.server.httpServer;
    app.server.listen(port, '127.0.0.1');
  }
  await once(server, 'listening');
  const cmsUrl = `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`;
  app.config.set('server.url', cmsUrl);
  const ready = {
    version: 1, cmsUrl, paymentMode: mode, users,
    frontendEnv: {
      ...podEnvironment,
      CMS_URL: cmsUrl, STRAPI_URL: cmsUrl, AUTHORIZATION_TOKEN: apiToken.accessKey,
      PAYMENTS_AUTHORIZATION_TOKEN: apiToken.accessKey, RAZORPAY_KEY_ID: providerKeyId,
      NEXT_PUBLIC_RAZORPAY_KEY_ID: providerKeyId, RAZORPAY_WEBHOOK_SECRET: webhookSecret,
    },
    control: { baseUrl: `${cmsUrl}/__regression`, token: controlToken },
  };
  readyPath = options['ready-file'];
  await fs.mkdir(path.dirname(readyPath), { recursive: true });
  await fs.writeFile(`${readyPath}.tmp`, JSON.stringify(ready, null, 2), { mode: 0o600, flag: 'wx' });
  await fs.rename(`${readyPath}.tmp`, readyPath);
  readyPublished = true;
  console.log(`REGRESSION_READY ${cmsUrl} (${mode})`);
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1); }));
main().catch(async (error) => {
  console.error(`Regression server failed: ${error.message}`);
  await stop().catch((cleanupError) => console.error(cleanupError.message));
  process.exitCode = 1;
});

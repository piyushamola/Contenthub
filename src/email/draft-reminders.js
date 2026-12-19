'use strict';

const { REPLY_TO } = require('./settings');
const { UID: DELIVERY_UID } = require('./celebration-delivery');
// Public-domain IANA tzdb 2026f zone.tab, grouped by country (columns 1 and 3).
const zonesByCountry = require('./iana-zones.json');
const { TIME_ZONES, formatLocal } = require('../api/happy-birthday/utils/celebration-schedule');

const CELEBRATION_UID = 'api::happy-birthday.happy-birthday';
const FIREFLY_GARDEN = 'firefly-garden';
const DEFAULT_SEND_DELAY_MS = 200;
// Match historical browser aliases (e.g. US/Pacific) to IANA country zones.
// Cache the lookup, not the UTC offset, which can change with daylight saving.
const countryZones = new Map();
function canonicalZone(zone) {
  if (typeof zone !== 'string' || !zone.trim()) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function resolveDraftTimeZone(draft) {
  const country = String(draft?.country || '').trim().toUpperCase();
  const candidates = [draft?.reminderTimeZone, draft?.timezone];
  if (!Object.hasOwn(zonesByCountry, country)) {
    return candidates.find(zone => canonicalZone(zone)) ?? null;
  }

  if (!countryZones.has(country)) {
    const zones = new Map();
    for (const zone of zonesByCountry[country]) {
      const key = canonicalZone(zone);
      if (key) zones.set(key, zone);
    }
    countryZones.set(country, zones);
  }
  const zones = countryZones.get(country);
  if (zones.size === 1) return zones.values().next().value;
  for (const candidate of candidates) {
    const matching = zones.get(canonicalZone(candidate));
    if (matching) return matching;
  }

  // Older drafts may have only a country. Use the app's established default
  // when available, never the first arbitrary region in the IANA table.
  return zones.get(canonicalZone(TIME_ZONES[country]?.[0])) ?? null;
}

function isLocalReminderWindow(draft, nowMs) {
  const zone = resolveDraftTimeZone(draft);
  if (!zone || !Number.isFinite(nowMs)) return false;
  const local = formatLocal(new Date(nowMs).toISOString(), zone);
  if (!local?.endsWith('T23:00')) return false;

  // Use the original creation date, never the most recent save. Comparing
  // local calendar dates also handles 23/25-hour days and UTC date changes.
  const created = new Date(draft.createdAt ?? NaN);
  if (!Number.isFinite(created.getTime()) || created.getTime() > nowMs) return false;
  const createdLocal = formatLocal(created.toISOString(), zone);
  return createdLocal?.slice(0, 10) === local.slice(0, 10) && createdLocal < local;
}

function isRateLimitError(error) {
  const status = error?.response?.status ?? error?.status ?? error?.statusCode;
  if (status === 429) return true;
  const msg = String(error?.message || '');
  return /\b429\b|too many requests|rate limit/i.test(msg);
}

function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

const SITE_ORIGIN = (
  process.env.FRONTEND_URL ||
  (process.env.NODE_ENV === 'production'
    ? 'https://www.wishhappybdayto.me'
    : 'http://localhost:3000')
).replace(/\/$/, '');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BLOCKED_EMAIL_DOMAINS = new Set(['example.com', 'example.org', 'example.net', 'example.test', 'example.invalid', 'invalid', 'localhost']);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getEmailService(strapi) {
  return (
    strapi.plugin?.('email')?.service('email') ||
    strapi.plugins?.email?.services?.email
  );
}

function resolveRecipientEmail(draft) {
  const candidates = [draft?.owner?.email, draft?.hostemail];
  for (const raw of candidates) {
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!EMAIL_PATTERN.test(email)) continue;
    const domain = email.split('@')[1];
    if (!domain || BLOCKED_EMAIL_DOMAINS.has(domain) || domain.endsWith('.invalid') || domain.endsWith('.test')) {
      continue;
    }
    return email;
  }
  return null;
}

function cleanDisplayName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || /^(birthday star|draft|untitled|friend)$/i.test(name)) return '';
  return name.slice(0, 80);
}

function isEligibleDraft(draft) {
  if (!draft || !draft.documentId) return false;
  if (draft.journeyType !== 'story') return false;
  if (draft.publishedAt || draft.premiumUnlocked || draft.storyFirstPublishedAt || draft.storyExpiredAt || draft.erasureRequestedAt) {
    return false;
  }
  return true;
}

function buildReminderEmail(draft, siteOrigin = SITE_ORIGIN) {
  const isFirefly = draft.storyPresentation === FIREFLY_GARDEN;
  const productName = isFirefly ? '3D Firefly Garden' : 'Birthday Story';
  const personName = cleanDisplayName(draft.personname || draft.storyContent?.forName);
  const hostName = cleanDisplayName(draft.hostname || draft.storyContent?.hostName || draft.owner?.username) || 'there';

  const resumeUrl = isFirefly
    ? `${siteOrigin}/create/firefly-garden?draft=${encodeURIComponent(draft.documentId)}`
    : `${siteOrigin}/create?journey=story&draft=${encodeURIComponent(draft.documentId)}`;
  const demoUrl = isFirefly ? `${siteOrigin}/elena` : `${siteOrigin}/matt`;
  const dashboardUrl = `${siteOrigin}/dashboard`;

  const subject = personName
    ? isFirefly
      ? `Complete your 3D Firefly Garden for ${personName} ✨`
      : `Complete your Birthday Story for ${personName} 🎂`
    : isFirefly
      ? 'Your 3D Firefly Garden draft is waiting ✨'
      : 'Your Birthday Story draft is almost ready 🎂';

  const safeHost = escapeHtml(hostName);
  const safePerson = escapeHtml(personName);
  const introLine = personName
    ? `Your ${productName} draft for ${personName} is saved and waiting for you.`
    : `Your ${productName} draft is saved and waiting for you.`;
  const highlightLine = isFirefly
    ? 'Finish adding your memories and launch them onto a magical 3D birthday island with glowing sky lanterns, fireworks, and a hot-air balloon ride.'
    : 'Finish your interactive chapters, personal letter, and surprise reveal — and publish a 7-day birthday link complete with downloadable MP4 video and PDF memory book.';

  const text = [
    `Hi ${hostName},`,
    '',
    introLine,
    highlightLine,
    '',
    `Complete your ${productName}: ${resumeUrl}`,
    `See how a finished ${productName} looks (live demo): ${demoUrl}`,
    `Open your dashboard: ${dashboardUrl}`,
    '',
    'This is a one-time reminder for your saved draft—we will not send another email for this draft. Delete it anytime from your dashboard or reply to wishhappybday@gmail.com.',
    '',
    'With love,',
    'WishHappyBday',
  ].join('\n');

  const accent = isFirefly ? '#165b63' : '#7629bb';
  const html = `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f8f3ff;font-family:Arial,sans-serif;color:#302146">
<table role="presentation" style="width:100%;max-width:560px;margin:auto;border-collapse:collapse;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 8px 30px rgba(48,33,70,0.08)">
<tr><td style="padding:26px 36px;background:${accent};color:#fff;font-size:21px;font-weight:700">${isFirefly ? '✨' : '🎂'} WishHappyBday</td></tr>
<tr><td style="padding:34px 36px">
<p style="margin:0 0 14px;font-size:17px">Hi ${safeHost},</p>
<h1 style="margin:0 0 14px;font-size:26px;line-height:1.22">Your ${escapeHtml(productName)}${safePerson ? ` for ${safePerson}` : ''} is almost ready!</h1>
<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#4a3d5c">${escapeHtml(highlightLine)}</p>
<p style="margin:0 0 24px;font-size:14px;line-height:1.55;color:#62546d">Everything you already added is safely saved in your dashboard — pick up right where you left off in under 2 minutes.</p>
<p style="margin:0 0 18px"><a href="${resumeUrl}" style="display:inline-block;padding:14px 26px;background:${accent};color:#fff;text-decoration:none;border-radius:999px;font-weight:700;font-size:15px">Complete your ${escapeHtml(productName)} →</a></p>
<table role="presentation" style="width:100%;margin:22px 0;border-collapse:collapse;background:#faf6ff;border:1px solid #eadcf8;border-radius:14px">
<tr><td style="padding:16px 20px">
<p style="margin:0 0 6px;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:${accent}">Curious how the finished surprise looks?</p>
<p style="margin:0 0 10px;font-size:14px;line-height:1.5;color:#4a3d5c">Preview a live ${escapeHtml(productName)} demo to see what the birthday person experiences:</p>
<a href="${demoUrl}" style="color:${accent};font-weight:700;font-size:14px;text-decoration:underline">See live ${escapeHtml(productName)} demo (${escapeHtml(demoUrl.replace(/^https?:\/\//, ''))}) →</a>
</td></tr>
</table>
<p style="margin:18px 0 0;font-size:13px;line-height:1.6;color:#736682">You can also manage or delete your saved drafts anytime from your <a href="${dashboardUrl}" style="color:${accent}">dashboard</a>. This is a one-time reminder for your saved draft—you will not receive another email for it or any marketing newsletter.</p>
<p style="margin:24px 0 0;font-size:15px">With love,<br>WishHappyBday</p>
</td></tr></table></body></html>`;

  return { subject, text, html, resumeUrl, demoUrl };
}

async function claimReminder(strapi, deliveryKey) {
  const deliveries = strapi.db.query(DELIVERY_UID);
  if (await deliveries.findOne({ where: { celebrationDocumentId: deliveryKey } })) return null;
  try {
    return await deliveries.create({
      data: { celebrationDocumentId: deliveryKey, deliveryStatus: 'claimed' },
    });
  } catch (error) {
    if (await deliveries.findOne({ where: { celebrationDocumentId: deliveryKey } })) return null;
    throw error;
  }
}

async function sendHighIntentDraftReminders(strapi, options = {}) {
  if (process.env.DRAFT_REMINDERS_ENABLED === 'false') {
    return { scanned: 0, eligible: 0, sent: 0, skipped: 0, failed: 0 };
  }
  const nowMs = options.now ?? Date.now();
  const maxPerRun = options.maxPerRun ?? Infinity;
  const delayMs =
    options.delayMs ?? (process.env.NODE_ENV === 'test' ? 0 : DEFAULT_SEND_DELAY_MS);
  const emailService = getEmailService(strapi);
  if (!emailService) {
    strapi.log?.warn?.('Draft reminder job skipped: email plugin service is unavailable.');
    return { scanned: 0, eligible: 0, sent: 0, skipped: 0, failed: 0 };
  }

  const stats = { scanned: 0, eligible: 0, sent: 0, skipped: 0, failed: 0 };
  const celebrations = strapi.db.query(CELEBRATION_UID);
  const pending = {
    journeyType: 'story',
    publishedAt: { $null: true },
    premiumUnlocked: { $ne: true },
    storyFirstPublishedAt: { $null: true },
    storyExpiredAt: { $null: true },
    erasureRequestedAt: { $null: true },
    // Coarse scan bound only. Calendar-day eligibility is checked per row.
    createdAt: { $gte: new Date(nowMs - 26 * 3600_000).toISOString(), $lte: new Date(nowMs).toISOString() },
  };
  const currentTime = () => options.now ?? Date.now();
  const pageSize = 250;
  let cursor = 0;
  pages: for (;;) {
    const rows = await celebrations.findMany({
      where: { ...pending, id: { $gt: cursor } },
      select: ['id', 'documentId', 'createdAt', 'country', 'timezone', 'reminderTimeZone'],
      orderBy: { id: 'asc' },
      limit: pageSize,
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;
    stats.scanned += rows.length;
    const due = rows.filter(row => isLocalReminderWindow(row, nowMs));
    stats.skipped += rows.length - due.length;
    const previous = due.length ? await strapi.db.query(DELIVERY_UID).findMany({
      where: { celebrationDocumentId: { $in: due.map(row => `draft-reminder:${row.documentId}`) } },
      select: ['celebrationDocumentId'],
    }) : [];
    const claimed = new Set(previous.map(row => row.celebrationDocumentId));
    for (const row of due) {
      if (stats.sent >= maxPerRun) break pages;
      if (claimed.has(`draft-reminder:${row.documentId}`)) {
        stats.skipped++;
        continue;
      }
      if (stats.sent > 0 && delayMs > 0) await sleep(delayMs);
      // Read fresh after throttling in case the creator published or deleted it.
      const draft = await celebrations.findOne({
        where: { ...pending, id: row.id },
        select: ['documentId', 'createdAt', 'country', 'timezone', 'reminderTimeZone',
          'journeyType', 'storyPresentation', 'personname', 'hostname',
          'hostemail', 'publishedAt', 'premiumUnlocked', 'storyFirstPublishedAt',
          'storyExpiredAt', 'erasureRequestedAt'],
        populate: { owner: { select: ['id', 'email', 'username', 'blocked'] } },
      });
      const to = isEligibleDraft(draft) && !draft.owner?.blocked && resolveRecipientEmail(draft);
      if (!to) {
        stats.skipped++;
        continue;
      }

      // Also skip if a published row exists for the same documentId (Strapi v5 draft+published dual rows)
      const publishedPeer = await strapi.db.query(CELEBRATION_UID).findOne({
        where: { documentId: draft.documentId, publishedAt: { $notNull: true } },
        select: ['id'],
      });
      if (publishedPeer || !isLocalReminderWindow(draft, currentTime())) {
        stats.skipped++;
        continue;
      }

      stats.eligible++;
      const deliveryKey = `draft-reminder:${draft.documentId}`;
      const claim = await claimReminder(strapi, deliveryKey);
      if (!claim) {
        stats.skipped++;
        continue;
      }

      const message = buildReminderEmail(draft, options.siteOrigin || SITE_ORIGIN);
      try {
        await emailService.send({
          to,
          replyTo: REPLY_TO,
          subject: message.subject,
          text: message.text,
          html: message.html,
        });
        await strapi.db.query(DELIVERY_UID).update({
          where: { id: claim.id },
          data: { deliveryStatus: 'sent', sentAt: new Date(currentTime()).toISOString() },
        });
        stats.sent++;
      } catch (error) {
        await strapi.db.query(DELIVERY_UID).update({
          where: { id: claim.id },
          data: { deliveryStatus: 'failed' },
        });
        stats.failed++;
        strapi.log?.error?.(`Saved draft reminder email failed for "${draft.documentId}":`, error);
        if (isRateLimitError(error)) {
          strapi.log?.warn?.('Stopping draft reminder run early after email provider 429 rate limit.');
          break pages;
        }
      }
    }
    if (rows.length < pageSize) break;
  }

  strapi.log?.info?.(`Saved draft reminders complete: ${JSON.stringify(stats)}`);
  return stats;
}

module.exports = {
  sendHighIntentDraftReminders,
  buildReminderEmail,
  isEligibleDraft,
  isLocalReminderWindow,
  resolveDraftTimeZone,
  resolveRecipientEmail,
};

'use strict';

const MAX_ITEMS = 5;
const BIRTHDAY_STORY = 'birthday-story';
const FIREFLY_GARDEN = 'firefly-garden';
const INTERNAL_DRAFT_ROUTE = /^story-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESERVED = new Set([
  'about',
  'admin',
  'api',
  'birthday-message-generator',
  'blog',
  'contact',
  'create',
  'dashboard',
  'delivery-policy',
  'faq',
  'for',
  'forgot-password',
  'gallery',
  'gifts',
  'login',
  'music',
  'opengraph-image',
  'play',
  'preview',
  'pricing',
  'privacy',
  'refund-policy',
  'register',
  'reset-password',
  'templates',
  'terms',
  'twitter-image',
  'demo',
  'wish',
  'elena',
  'matt',
  'mike',
]);

function fail(message) {
  throw new Error(message);
}
function storyPresentation(value) {
  if (value === undefined || value === BIRTHDAY_STORY) return BIRTHDAY_STORY;
  if (value === FIREFLY_GARDEN) return FIREFLY_GARDEN;
  fail('Choose a supported Story presentation');
}
function storyOccasion(value, presentation = BIRTHDAY_STORY) {
  if (value === undefined || value === 'birthday') return 'birthday';
  if (presentation === BIRTHDAY_STORY && ['anniversary', 'love', 'sorry'].includes(value)) return value;
  fail('Choose a supported celebration occasion');
}
function validCalendarDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}
function isStoryTogetherSince(value, now = new Date()) {
  return validCalendarDate(value) && !value.startsWith('0000-') && value <= now.toISOString().slice(0, 10);
}
function storyFeatures(presentation) {
  return presentation === FIREFLY_GARDEN ? [] : ['video', 'pdf'];
}
function isInternalStoryDraftRoute(slug) {
  return INTERNAL_DRAFT_ROUTE.test(slug || '');
}
function isInternalStoryDraftLink(entry) {
  return entry?.journeyType === 'story' &&
    !entry.storyFirstPublishedAt &&
    isInternalStoryDraftRoute(entry.customroute) &&
    (!entry.storyContent?.slug || entry.storyContent.slug === entry.customroute);
}
function text(value, limit, label, required) {
  if (typeof value !== 'string') value = '';
  value = value.trim();
  if (value.length > limit)
    fail(`${label} must be ${limit} characters or fewer`);
  if (required && !value) fail(`Add ${label.toLowerCase()}`);
  return value;
}
function list(value, label, min, complete) {
  if (
    !Array.isArray(value) ||
    value.length > MAX_ITEMS ||
    (complete && value.length < min)
  ) {
    fail(`${label} must contain ${min}–${MAX_ITEMS} items`);
  }
  return value;
}

/** Accept partial drafts, but apply the full contract before payment/publication. */
function normalizeStory(
  input,
  { complete = false, assets = [], metadata = {}, presentation = BIRTHDAY_STORY, occasion } = {},
) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('Invalid story');
  if (input.theme !== undefined && !['classic', 'pastel'].includes(input.theme))
    fail('Choose a supported story style');
  const firefly = presentation === FIREFLY_GARDEN;
  const completeStory = complete && !firefly;
  const normalizedOccasion = storyOccasion(occasion, presentation);
  const togetherSince = input.togetherSince === '' ? undefined : input.togetherSince;
  if (togetherSince !== undefined && !['anniversary', 'love'].includes(normalizedOccasion))
    fail('Time Together is only available for anniversary and love stories');
  if (togetherSince !== undefined && !isStoryTogetherSince(togetherSince))
    fail('Choose a valid Time Together date on or before today');
  if (input.yesNoPrompt !== undefined && typeof input.yesNoPrompt !== 'string')
    fail('Enter a question for the recipient');
  const yesNoPrompt = text(input.yesNoPrompt, 160, 'Recipient question', false);
  if (yesNoPrompt && normalizedOccasion === 'birthday')
    fail('Recipient questions are only available for Moments stories');
  const fireflyAvatar = input.fireflyAvatar;
  if (firefly && (complete || fireflyAvatar !== undefined) && !['male', 'female'].includes(fireflyAvatar))
    fail('Choose a male or female avatar');
  const fireflyCompanionAvatar = input.fireflyCompanionAvatar;
  if (firefly && fireflyCompanionAvatar !== undefined && !['male', 'female'].includes(fireflyCompanionAvatar))
    fail('Choose a male or female companion avatar');
  const fireflyTheme = input.fireflyTheme;
  const fireflyGrill = input.fireflyGrill;
  if (firefly && fireflyTheme !== undefined && !['night', 'sunny'].includes(fireflyTheme))
    fail('Choose a night or sunny island');
  if (firefly && fireflyGrill !== undefined && !['fish', 'chicken', 'paneer'].includes(fireflyGrill))
    fail('Choose fish, chicken, or paneer for the grill');
  let fireflyWheel;
  if (firefly && input.fireflyWheel !== undefined) {
    if (!Array.isArray(input.fireflyWheel) || input.fireflyWheel.length < 2 || input.fireflyWheel.length > 6)
      fail('Add 2–6 birthday wheel options');
    fireflyWheel = input.fireflyWheel.map(option => text(option, 32, 'Birthday wheel option', true));
    if (new Set(fireflyWheel.map(value => value.toLowerCase())).size !== fireflyWheel.length)
      fail('Birthday wheel options must be different');
  }
  const owned = new Map(assets.map((asset) => [asset.id, asset]));
  const danceTrackId = firefly ? input.fireflyDanceTrackId : undefined;
  if (danceTrackId != null) {
    const danceTrack = owned.get(danceTrackId);
    const info = metadata[danceTrackId];
    if (danceTrack?.mime !== 'audio/mpeg' || info?.kind !== 'dance-track' ||
        !(info.duration > 0 && info.duration <= 120))
      fail('Choose a dance track uploaded to this garden');
  }
  const media = (id, kind, required) => {
    if (id == null && !required) return null;
    const asset = owned.get(id);
    if (!asset || !(kind === 'message' ? /^(audio|video)\//.test(asset.mime || '') : asset.mime?.startsWith(`${kind}/`)))
      fail(
        `Choose an uploaded ${kind === 'image' ? 'photo' : 'voice or video message'} from this story`,
      );
    if (
      kind === 'message' && asset.mime.startsWith('audio/') &&
      !(metadata[id]?.duration > 0 && metadata[id].duration <= 30)
    )
      fail('Voice message must be 30 seconds or shorter');
    if (kind === 'message' && asset.mime.startsWith('video/') &&
      !(metadata[id]?.duration > 0 && metadata[id].duration <= 10))
      fail('Video message must be 10 seconds or shorter');
    return id;
  };
  const slug = text(input.slug, 80, 'Link name', complete).toLowerCase();
  if (slug && (!/^[a-z0-9][a-z0-9-]{2,79}$/.test(slug) || RESERVED.has(slug)))
    fail(
      'Choose a different link name using at least 3 lowercase letters, numbers, or hyphens',
    );
  const quizEnabled = !firefly && input.quizEnabled === true;
  const quiz = list(firefly ? [] : input.quiz || [], 'Quiz', 2, complete && quizEnabled).map(
    (q) => {
      if (
        !q ||
        !Array.isArray(q.choices) ||
        q.choices.length < 2 ||
        q.choices.length > 4
      )
        fail('Each question needs 2–4 choices');
      const required = complete && quizEnabled;
      const choices = q.choices.map((choice) =>
        text(choice, 120, 'Answer choice', required),
      );
      if (
        !Number.isInteger(q.correctIndex) ||
        q.correctIndex < 0 ||
        q.correctIndex >= choices.length
      )
        fail('Mark one correct answer for each question');
      if (
        required &&
        new Set(choices.map((v) => v.toLowerCase())).size !== choices.length
      )
        fail('Answer choices must be different');
      return {
        question: text(q.question, 240, 'Quiz question', required),
        choices,
        correctIndex: q.correctIndex,
      };
    },
  );
  return {
    version: 1,
    theme: 'pastel',
    ...(firefly && fireflyAvatar ? { fireflyAvatar } : {}),
    ...(firefly && fireflyCompanionAvatar ? { fireflyCompanionAvatar } : {}),
    ...(firefly && fireflyTheme ? { fireflyTheme } : {}),
    ...(firefly && fireflyGrill ? { fireflyGrill } : {}),
    ...(fireflyWheel ? { fireflyWheel } : {}),
    ...(danceTrackId !== undefined ? { fireflyDanceTrackId: danceTrackId } : {}),
    ...(togetherSince !== undefined ? { togetherSince } : {}),
    ...(yesNoPrompt ? { yesNoPrompt } : {}),
    forName: text(input.forName, 80, 'Recipient name', complete),
    hostName: text(input.hostName, 80, 'Your name', complete),
    slug,
    musicId: text(input.musicId, 100, 'Music', false),
    intro: text(input.intro, 400, 'Opening message', completeStory),
    greeting: text(input.greeting, 240, 'Balloon greeting', completeStory),
    cakeMessage: text(input.cakeMessage, 500, normalizedOccasion === 'birthday' ? 'Cake message' : 'Celebration message', completeStory),
    letter: text(input.letter, 1800, 'Envelope letter', completeStory),
    reasons: list(input.reasons || [], 'Reasons', 3, completeStory).map((v) =>
      text(v, 240, 'Personal reason', completeStory),
    ),
    memories: list(input.memories || [], 'Memories', 3, complete).map((m) => {
      if (!m || typeof m !== 'object') fail('Invalid memory');
      const date = text(m.date, 10, 'Memory date', false);
      if (date && !validCalendarDate(date))
        fail('Choose a valid memory date');
      return {
        photoId: media(m.photoId, 'image', complete),
        caption: text(m.caption, 600, 'Memory caption', completeStory),
        date,
      };
    }),
    voiceId: media(input.voiceId, 'message', false),
    scratchMessage: text(
      input.scratchMessage,
      500,
      'Scratch-card message',
      completeStory,
    ),
    quizEnabled,
    quiz,
  };
}

function materializeStory(content, assets, metadata) {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const photo = (id) => {
    const a = byId.get(id);
    return a ? { id: a.id, url: a.url, name: a.name } : null;
  };
  return {
    ...content,
    memories: content.memories.map((m) => ({ ...m, photo: photo(m.photoId) })),
    voice: content.voiceId
      ? {
          ...photo(content.voiceId),
          mime: byId.get(content.voiceId)?.mime,
          duration: metadata[content.voiceId]?.duration,
        }
      : null,
    ...(content.fireflyDanceTrackId ? {
      fireflyDanceTrack: { ...photo(content.fireflyDanceTrackId), mime: 'audio/mpeg', duration: metadata[content.fireflyDanceTrackId]?.duration },
    } : {}),
    quiz: content.quizEnabled ? content.quiz : [],
  };
}

function storyExpired(entry, now = Date.now()) {
  return Boolean(
    entry.storyExpiredAt ||
      (entry.storyFirstPublishedAt && Date.parse(entry.expiresAt) <= now),
  );
}

module.exports = {
  BIRTHDAY_STORY, FIREFLY_GARDEN, storyPresentation, storyOccasion, storyFeatures, normalizeStory,
  materializeStory, storyExpired, isInternalStoryDraftLink, isInternalStoryDraftRoute,
};

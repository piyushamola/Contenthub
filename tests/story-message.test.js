'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeStory, materializeStory } = require('../src/api/happy-birthday/utils/birthday-story');

const audio = { id: 1, name: 'voice.mp3', url: '/voice.mp3', mime: 'audio/mpeg' };
const video = { id: 2, name: 'message.mp4', url: '/message.mp4', mime: 'video/mp4' };
const photo = { id: 3, name: 'photo.jpg', url: '/photo.jpg', mime: 'image/jpeg' };

test('Firefly faces use only attached images and never trust client-supplied portrait URLs', () => {
  const options = { presentation: 'firefly-garden', assets: [photo, audio, video] };
  const input = { fireflyFaceId: photo.id, fireflyFace: { url: '/other.jpg' }, fireflyCompanionFace: { url: '/other.jpg' } };
  const snapshot = materializeStory(normalizeStory(input, options), options.assets);
  assert.equal(snapshot.fireflyFace.url, photo.url);
  assert.equal(snapshot.fireflyCompanionFace, undefined);
  assert.deepEqual(snapshot.memories, []);
  for (const key of ['fireflyFaceId', 'fireflyCompanionFaceId']) {
    for (const id of [9999, audio.id, video.id, String(photo.id), { id: photo.id }]) {
      assert.throws(() => normalizeStory({ [key]: id }, options), /photo from this story/);
    }
    assert.equal(normalizeStory({}, options)[key], undefined);
    assert.equal(normalizeStory({ [key]: null }, options)[key], null);
    assert.equal(normalizeStory({ [key]: photo.id }, { assets: [photo] })[key], undefined);
  }
});

test('Story accepts an owned 10-second video or 30-second voice recording and preserves the media type', () => {
  for (const [asset, duration] of [[audio, 30], [video, 10]]) {
    const metadata = { [asset.id]: { duration } };
    const content = normalizeStory({ voiceId: asset.id }, { assets: [asset], metadata });
    const message = materializeStory(content, [asset], metadata).voice;
    assert.equal(content.voiceId, asset.id);
    assert.equal(message.mime, asset.mime);
    assert.equal(message.url, asset.url);
    assert.equal(message.duration, duration);
  }
});

test('Story rejects overlong, missing, invalid and unowned message metadata', () => {
  for (const [asset, limit] of [[audio, 30], [video, 10]]) {
    for (const duration of [undefined, null, 0, -1, NaN, Infinity, limit + .01]) {
      assert.throws(() => normalizeStory({ voiceId: asset.id }, {
        assets: [asset], metadata: { [asset.id]: { duration } },
      }), new RegExp(`${limit} seconds`));
    }
    assert.throws(() => normalizeStory({ voiceId: asset.id }, { assets: [], metadata: { [asset.id]: { duration: limit } } }), /from this story/);
  }
  assert.throws(() => normalizeStory({ voiceId: photo.id }, { assets: [photo] }), /voice or video message/);
  assert.throws(() => normalizeStory({ memories: [{ photoId: video.id, caption: 'Wrong kind', date: '' }] }, { assets: [video] }), /photo/);
  assert.equal(normalizeStory({ voiceId: null }).voiceId, null);
});

test('Story checkout requires three attached images and still accepts partially filled private drafts', () => {
  const assets = [3, 4, 5, 6, 7].map(id => ({ ...photo, id }));
  const story = { forName: 'Jay', hostName: 'Sam', slug: 'jay-birthday', memories: [] };
  for (let count = 0; count <= 5; count++) {
    story.memories = assets.map(({ id }, i) => ({ photoId: i < count ? id : null, caption: '', date: '' }));
    assert.equal(normalizeStory(story, { assets }).memories.length, 5);
    const finish = () => normalizeStory(story, { complete: true, assets });
    if (count < 3) assert.throws(finish, /at least 3 photo memories/);
    else assert.equal(finish().memories.length, count);
  }
  story.memories[2].photoId = 999;
  assert.throws(() => normalizeStory(story, { complete: true, assets }), /photo from this story/);
});

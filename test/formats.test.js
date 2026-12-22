import assert from 'node:assert/strict';
import { test } from 'node:test';
import { progressReader, selectionArgs } from '../src/download.js';
import { describeFormats } from '../src/formats.js';

const video = (id, height, vcodec, extra = {}) => ({ format_id: id, ext: 'mp4', vcodec, acodec: 'none', width: (height * 16) / 9, height, fps: 30, tbr: height, protocol: 'https', ...extra });
const AAC = { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129, tbr: 129 };
const OPUS = { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 143, tbr: 143 };
// Shaped like YouTube's answer: yt-dlp itself prefers AV1 with Opus.
const YOUTUBE = {
  requested_formats: [{ format_id: '401' }, { format_id: '251' }],
  formats: [
    { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none' },
    AAC, OPUS,
    { format_id: '18', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', width: 640, height: 360, tbr: 400 },
    video('137', 1080, 'avc1.640028'), video('399', 1080, 'av01.0.08M'),
    video('136', 720, 'avc1.4d401f'), video('401', 2160, 'av01.0.12M'),
    video('313', 2160, 'vp9', { ext: 'webm' }),
  ],
};
const row = (media, id) => media.rows.find((r) => r.id === id);

test('offers one choice per quality, preferring files that play anywhere', () => {
  const media = describeFormats(YOUTUBE, 1329);
  assert.deepEqual(media.choices.map((c) => [c.quality, c.id, c.plays]), [['2160p', '401', false], ['1080p', '137', true], ['720p', '136', true], ['360p', '18', true]]);
  assert.equal(media.recommendedId, '137');
  assert.equal(media.bestId, '401');
  assert.ok(!row(media, 'sb0'), 'storyboards are left out');
});

test('says which file you end up with', () => {
  const media = describeFormats(YOUTUBE, 1329);
  assert.deepEqual([row(media, '137').audioId, row(media, '137').saveExt], ['140', 'mp4']);
  assert.deepEqual([row(media, '313').audioId, row(media, '313').saveExt], ['251', 'mkv']);
  assert.deepEqual(selectionArgs({ kind: 'format', row: row(media, '137') }), ['-f', '137+140/137+ba/137', '--merge-output-format', 'mp4']);
  assert.deepEqual(selectionArgs({ kind: 'format', row: row(media, '18') }), ['-f', '18']);
});

test('suggests converting only when that is quick', () => {
  const reel = { formats: [video('a', 1080, 'vp9', { acodec: 'mp4a' }), video('b', 720, 'avc1', { acodec: 'mp4a' })] };
  const short = describeFormats(reel, 56);
  assert.deepEqual([short.recommendedId, short.choices[0].convert], ['a', true]);
  const long = describeFormats(reel, 3600);
  assert.deepEqual([long.recommendedId, long.choices[0].convert], ['b', false]);
});

test('names widescreen and vertical videos by their standard quality', () => {
  const quality = (width, height) => describeFormats({ formats: [{ ...video('a', 100, 'avc1'), width, height }] }, 10).rows[0].quality;
  assert.deepEqual([quality(1920, 804), quality(1080, 1920), quality(640, 480), quality(500, 500)], ['1080p', '1080p', '480p', '500p']);
});

test('copes with audio only', () => {
  const media = describeFormats({ formats: [AAC, OPUS] }, 60);
  assert.deepEqual([media.choices, media.recommendedId, media.bestId], [[], null, '251']);
  assert.match(media.explanation, /no video formats/);
});

test("reads yt-dlp's progress", () => {
  const read = progressReader('mp3');
  assert.equal(read('[info] x: Downloading 1 format(s): 137+140'), null);
  read('[download] Destination: a.f137.mp4');
  assert.deepEqual(read('@@P downloading|50|200|NA|1000|3|NA|NA|avc1|none'), { stage: 'Downloading video (1 of 2)', percent: 25, speed: 1000, eta: 3 });
  read('[download] Destination: a.f140.m4a');
  assert.equal(read('@@P downloading|NA|NA|NA|NA|NA|3|4|none|mp4a').percent, 75);
  assert.equal(read('@@P downloading|1|NA|NA|NA|NA|NA|NA|none|mp4a').percent, null);
  assert.equal(read('@@PP started|ExtractAudio').stage, 'Converting to MP3');
  assert.equal(read('@@PP finished|ExtractAudio'), null);
  assert.equal(read('anything else'), null);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { downloadRelease, isNewer, latestVersion } from '../src/ytdlp-release.js';
import { temporaryFolder } from './helpers.js';

const BINARY = 'pretend this is yt-dlp';
const CHECKSUM = crypto.createHash('sha256').update(BINARY).digest('hex');

// Answers instead of GitHub.
function github(t, sums) {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/releases/latest')) return Response.json({ tag_name: '2026.12.12' });
    if (url.endsWith('/2026.12.12/SHA2-256SUMS')) return new Response(sums);
    if (url.endsWith('/2026.12.12/yt-dlp_macos')) return new Response(BINARY);
    return new Response('', { status: 404 });
  });
}

test('saves a build that matches its checksum', async (t) => {
  github(t, `${'0'.repeat(64)}  yt-dlp_macos.zip\n${CHECKSUM}  yt-dlp_macos\n`);
  const target = path.join(temporaryFolder(t), 'bin', 'yt-dlp');
  await downloadRelease(await latestVersion(), target);
  assert.equal(fs.readFileSync(target, 'utf8'), BINARY);
  assert.ok(fs.statSync(target).mode & 0o100, 'it can be run');
});

for (const [name, sums] of Object.entries({ 'the wrong checksum': `${'0'.repeat(64)}  yt-dlp_macos\n`, 'no checksum': `${CHECKSUM}  yt-dlp_macos.zip\n` })) {
  test(`refuses a build with ${name}`, async (t) => {
    github(t, sums);
    const target = path.join(temporaryFolder(t), 'yt-dlp');
    await assert.rejects(downloadRelease('2026.12.12', target), /checksum/);
    assert.ok(!fs.existsSync(target));
  });
}

test('compares versions by number', () => {
  assert.ok(isNewer('2026.12.12', '2026.9.30'));
  assert.ok(isNewer('2026.12.12.1', '2026.12.12'));
  for (const [a, b] of [['2026.12.12', '2026.12.12'], ['2025.1.1', '2026.1.1'], [null, '2026.1.1'], ['2026.1.1', null], ['nightly', '2026.1.1']]) assert.ok(!isNewer(a, b), `${a} vs ${b}`);
});

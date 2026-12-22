import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { assetFor, downloadRelease, isNewer, latestVersion } from '../src/ytdlp-release.js';
import { temporaryFolder } from './helpers.js';

const BINARY = 'pretend this is yt-dlp';
const ASSET = assetFor(process.platform, process.arch);
const CHECKSUM = crypto.createHash('sha256').update(BINARY).digest('hex');

// Answers instead of GitHub.
function github(t, sums) {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/releases/latest')) return new Response(null, { status: 302, headers: { location: 'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12' } });
    if (url.endsWith('/2026.12.12/SHA2-256SUMS')) return new Response(sums);
    if (url.endsWith(`/2026.12.12/${ASSET}`)) return new Response(BINARY);
    return new Response('', { status: 404 });
  });
}

test('saves a build that matches its checksum', async (t) => {
  github(t, `${'0'.repeat(64)}  ${ASSET}.zip\n${CHECKSUM}  ${ASSET}\n`);
  const target = path.join(temporaryFolder(t), 'bin', 'yt-dlp');
  await downloadRelease(await latestVersion(), target);
  assert.equal(fs.readFileSync(target, 'utf8'), BINARY);
  assert.ok(fs.statSync(target).mode & 0o100, 'it can be run');
});

for (const [name, sums] of Object.entries({ 'the wrong checksum': `${'0'.repeat(64)}  ${ASSET}\n`, 'no checksum': `${CHECKSUM}  ${ASSET}.zip\n` })) {
  test(`refuses a build with ${name}`, async (t) => {
    github(t, sums);
    const target = path.join(temporaryFolder(t), 'yt-dlp');
    await assert.rejects(downloadRelease('2026.12.12', target), /checksum/);
    assert.ok(!fs.existsSync(target));
  });
}

test("says so when GitHub doesn't name a version", async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 429 }));
  await assert.rejects(latestVersion(), /answered 429/);
});

test('picks the build for the computer', () => {
  assert.equal(assetFor('darwin', 'arm64'), 'yt-dlp_macos');
  assert.equal(assetFor('linux', 'x64'), 'yt-dlp_musllinux');
  assert.equal(assetFor('linux', 'arm64'), 'yt-dlp_musllinux_aarch64');
  assert.equal(assetFor('win32', 'x64'), null);
});

test('compares versions by number', () => {
  assert.ok(isNewer('2026.12.12', '2026.9.30'));
  assert.ok(isNewer('2026.12.12.1', '2026.12.12'));
  for (const [a, b] of [['2026.12.12', '2026.12.12'], ['2025.1.1', '2026.1.1'], [null, '2026.1.1'], ['2026.1.1', null], ['nightly', '2026.1.1']]) assert.ok(!isNewer(a, b), `${a} vs ${b}`);
});

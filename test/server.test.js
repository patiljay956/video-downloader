import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, test } from 'node:test';
import { INFO, startServer, temporaryFolder, waitFor } from './helpers.js';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const download = (server, media, request) => server.call('POST', '/api/jobs', { token: media.token, ...request });
const runningWith = (text) => {
  try {
    return execFileSync('pgrep', ['-f', text]).toString().trim();
  } catch {
    return '';
  }
};

describe('server', { concurrency: 4 }, () => {
  test('downloads a video and lists it', async (t) => {
    const server = await startServer(t);
    const media = await server.getVideo();
    assert.deepEqual(media.choices.map((c) => [c.quality, c.plays]), [['720p', false], ['360p', true]]);
    for (const secret of ['info', 'streams', 'thumbnails', 'mediaId']) assert.ok(!(secret in media), `${secret} stays on the server`);

    const { status, body } = await download(server, media, { kind: 'format', formatId: '18' });
    assert.equal(status, 201);
    const job = await server.finished(body.id);
    assert.equal(job.status, 'done');
    assert.equal(job.label, '360p MP4');
    assert.equal(job.fileName, 'Someone - A title [640x360].mp4');
    assert.ok(fs.existsSync(path.join(server.downloads, job.fileName)));
    await waitFor(() => !fs.existsSync(path.join(server.downloads, '.partial')), 'the staging folder to go');
    assert.equal(JSON.parse(fs.readFileSync(path.join(server.dir, 'recent.json'), 'utf8')).length, 1);
  });

  test('never overwrites a file', async (t) => {
    const server = await startServer(t);
    const media = await server.getVideo();
    const started = await Promise.all([1, 2, 3].map(() => download(server, media, { kind: 'format', formatId: '18' })));
    for (const { body } of started) await server.finished(body.id);
    const files = fs.readdirSync(server.downloads).filter((name) => name.endsWith('.mp4')).sort();
    assert.deepEqual(files, ['Someone - A title [640x360] (2).mp4', 'Someone - A title [640x360] (3).mp4', 'Someone - A title [640x360].mp4']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(server.dir, 'recent.json'), 'utf8')).length, 3, 'finishing together keeps all three in the list');
  });

  test('reuses what "Get video" found instead of reading the page again', async (t) => {
    const server = await startServer(t);
    const { body } = await download(server, await server.getVideo(), { kind: 'format', formatId: '18' });
    await server.finished(body.id);
    const downloads = server.calls('yt-dlp').filter((line) => line.includes('-P '));
    assert.equal(downloads.length, 1);
    assert.match(downloads[0], /--load-info-json/);
  });

  test('reads the page again when the links have expired', async (t) => {
    const server = await startServer(t, { env: { FAKE_EXPIRED: '1' } });
    const { body } = await download(server, await server.getVideo(), { kind: 'format', formatId: '18' });
    assert.equal((await server.finished(body.id)).status, 'done');
    assert.match(server.calls('yt-dlp').at(-1), /--no-playlist -- https:\/\/example\.org\/v$/);
  });

  test('waits until a new link may be used before grabbing a frame', async (t) => {
    const server = await startServer(t);
    const availableAt = Math.ceil(Date.now() / 1000) + 1;
    const info = { ...INFO, formats: INFO.formats.map((format) => ({ ...format, available_at: availableAt })) };
    fs.writeFileSync(path.join(server.dir, 'info.json'), JSON.stringify(info));
    const { body } = await download(server, await server.getVideo(), { kind: 'frame', seconds: 3 });
    const job = await server.finished(body.id);
    assert.equal(job.fileName, 'Someone - A title [frame 3s].jpg');
    assert.ok(job.finishedAt >= availableAt * 1000);
  });

  test('canceling while a conversion is being prepared stops it for good', async (t) => {
    const server = await startServer(t);
    const { body } = await download(server, await server.getVideo(), { kind: 'h264', formatId: '22' });
    await waitFor(() => server.calls('ffprobe').some((line) => line.includes('.partial')), 'the check before converting');
    const canceled = await server.call('POST', `/api/jobs/${body.id}/cancel`);
    assert.equal(canceled.body.status, 'canceled');
    await pause(600);
    assert.equal(server.calls('ffmpeg').filter((line) => line.includes('libx264')).length, 0);
    assert.equal((await server.finished(body.id)).status, 'canceled');
    assert.deepEqual(fs.readdirSync(server.downloads), []);
  });

  test('stops yt-dlp and its second process when the page goes away', async (t) => {
    const server = await startServer(t);
    const marker = `slow-${server.port}`;
    const page = new AbortController();
    const request = server.call('POST', '/api/info', { url: `https://example.org/${marker}` }, { signal: page.signal }).catch((err) => err.name);
    await waitFor(() => runningWith(marker), 'yt-dlp to start');
    page.abort();
    assert.equal(await request, 'AbortError');
    await waitFor(() => !runningWith(marker), 'yt-dlp to stop');
  });

  test('stops downloads and removes partial files when it quits', async (t) => {
    const server = await startServer(t, { env: { FAKE_DELAY: '20' } });
    await download(server, await server.getVideo(), { kind: 'format', formatId: '18' });
    await waitFor(() => server.calls('yt-dlp').some((line) => line.includes('-P ')), 'the download to start');
    assert.equal((await server.call('POST', '/api/quit')).status, 204);
    assert.equal(await server.exited, 0);
    assert.equal(runningWith(server.downloads), '');
    assert.ok(!fs.existsSync(path.join(server.downloads, '.partial')));
  });

  test("a second copy leaves the first one's downloads alone", async (t) => {
    const server = await startServer(t, { env: { FAKE_DELAY: '20' } });
    await download(server, await server.getVideo(), { kind: 'format', formatId: '18' });
    const staging = path.join(server.downloads, '.partial');
    await waitFor(() => fs.existsSync(staging), 'the download to start');
    const second = await startServer(t, { dir: server.dir, port: server.port });
    assert.equal(await second.exited, 0);
    assert.match(second.output(), /Already running/);
    assert.ok(fs.existsSync(staging));
  });

  test('answers other requests while many downloads run', async (t) => {
    const server = await startServer(t, { env: { FAKE_DELAY: '20' } });
    const media = await server.getVideo();
    for (let i = 0; i < 8; i++) await download(server, media, { kind: 'format', formatId: '18' });
    const jobs = await server.jobs(); // all of them, over one connection
    assert.equal(jobs.filter((job) => job.status === 'running').length, 8);
  });

  test('starts with a broken settings file', async (t) => {
    const server = await startServer(t, { settings: '{"downloadDir": 5, "cookiesBrowser": "--exec"}' });
    assert.match(server.output(), /settings\.json can't be used/);
    const { body } = await server.call('GET', '/api/settings');
    assert.deepEqual(body, { downloadDir: path.join(server.dir, 'Downloads', 'media-downloader'), cookiesBrowser: '' });
  });

  test('checks settings before saving them', async (t) => {
    const server = await startServer(t);
    assert.equal((await server.call('PUT', '/api/settings', { cookiesBrowser: 'netscape' })).status, 400);
    assert.equal((await server.call('PUT', '/api/settings', { downloadDir: 'relative/folder' })).status, 400);
    const folder = path.join(server.dir, 'elsewhere');
    assert.equal((await server.call('PUT', '/api/settings', { downloadDir: folder })).body.downloadDir, folder);
    assert.ok(fs.existsSync(folder));
  });

  test('explains errors', async (t) => {
    const server = await startServer(t);
    const media = await server.getVideo();
    const code = async (...args) => (await server.call(...args)).body.error.code;
    assert.equal(await code('POST', '/api/info', { url: 'https://example.org/private' }), 'private');
    assert.equal(await code('POST', '/api/info', { url: 'hello' }), 'invalid_url');
    assert.equal(await code('POST', '/api/jobs', { token: 'old', kind: 'audio' }), 'expired');
    assert.equal(await code('POST', '/api/jobs', { token: media.token, kind: 'format', formatId: 'nope' }), 'format');
    assert.equal(await code('POST', '/api/jobs', { token: media.token, kind: 'mp3', kbps: 999 }), 'invalid');
    assert.equal(await code('POST', '/api/jobs', { token: media.token, kind: 'frame', seconds: 21 }), 'invalid');
    assert.equal(await code('POST', '/api/jobs', { token: media.token, kind: 'constructor' }), 'invalid');
    assert.equal(await code('GET', '/api/nothing'), 'not_found');
    assert.equal((await server.call('DELETE', '/api/jobs/unknown')).status, 204);
  });

  test('refuses other websites', async (t) => {
    const server = await startServer(t);
    const status = (method, headers) => new Promise((resolve) => {
      http.request({ host: '127.0.0.1', port: server.port, path: '/api/quit', method, headers }, (res) => resolve(res.resume().statusCode)).end('{}');
    });
    const host = `localhost:${server.port}`;
    assert.equal(await status('GET', { host: 'evil.example' }), 403);
    assert.equal(await status('POST', { host, origin: 'https://evil.example', 'content-type': 'application/json' }), 403);
    assert.equal(await status('POST', { host, 'content-type': 'text/plain' }), 415);
    const page = await fetch(server.url);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'.*frame-ancestors 'none'/);
  });

  test('lets the browser open files when it runs in Docker', async (t) => {
    const mac = await startServer(t);
    assert.equal(await (await fetch(`${mac.url}/js/environment.js`)).text(), 'export const inDocker = false;\n');

    const dir = temporaryFolder(t);
    const downloads = path.join(dir, 'downloads');
    const server = await startServer(t, { dir, settings: '{}', env: { IN_DOCKER: '1', DOWNLOAD_DIR: downloads } });
    assert.equal(await (await fetch(`${server.url}/js/environment.js`)).text(), 'export const inDocker = true;\n');
    const { body } = await download(server, await server.getVideo(), { kind: 'format', formatId: '18' });
    const job = await server.finished(body.id);
    assert.equal(path.dirname(job.file), downloads);
    const file = await fetch(`${server.url}/api/jobs/${body.id}/file`);
    assert.deepEqual([file.status, file.headers.get('content-type'), await file.text()], [200, 'video/mp4', 'video\n']);
    fs.rmSync(job.file);
    assert.equal((await server.call('GET', `/api/jobs/${body.id}/file`)).status, 404);
  });

  test('asks yt-dlp for its version only when the file changed', async (t) => {
    const dir = temporaryFolder(t);
    const start = async () => {
      const server = await startServer(t, { dir });
      assert.equal((await server.call('GET', '/api/tools')).body.ytdlp.version, '2026.12.12');
      server.child.kill();
      await server.exited;
      return server.calls('yt-dlp').filter((line) => line.includes('--version')).length;
    };
    assert.equal(await start(), 1);
    assert.equal(await start(), 1);
    fs.appendFileSync(path.join(dir, 'bin', 'yt-dlp'), '# updated');
    assert.equal(await start(), 2);
  });
});

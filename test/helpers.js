// Starts the real server with stand-ins for yt-dlp and ffmpeg, in its own temporary folder.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const INFO = {
  id: 'v1', title: 'A title', uploader: 'Someone', duration: 20, format_id: '18',
  formats: [
    { format_id: '18', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', width: 640, height: 360, tbr: 500, url: 'http://127.0.0.1:1/18' },
    { format_id: '22', ext: 'mp4', vcodec: 'vp9', acodec: 'mp4a', width: 1280, height: 720, tbr: 900, url: 'http://127.0.0.1:1/22' },
  ],
};

export function temporaryFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-downloader-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const freePort = () => new Promise((resolve) => {
  const server = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

export async function waitFor(check, what = 'the condition', timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function startServer(t, { env = {}, settings, dir = temporaryFolder(t), port } = {}) {
  port ??= await freePort();
  const downloads = path.join(dir, 'downloads');
  const log = path.join(dir, 'calls.log');
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  const ytdlp = path.join(dir, 'bin', 'yt-dlp');
  if (!fs.existsSync(ytdlp)) fs.copyFileSync(path.join(HERE, 'fakes', 'yt-dlp'), ytdlp);
  fs.writeFileSync(path.join(dir, 'info.json'), JSON.stringify(INFO));
  fs.writeFileSync(path.join(dir, 'settings.json'), settings ?? JSON.stringify({ downloadDir: downloads }));
  fs.appendFileSync(log, '');

  const child = spawn(process.execPath, [path.join(HERE, '..', 'server.js'), '--no-open'], {
    env: { ...process.env, PORT: port, DATA_DIR: dir, HOME: dir, FAKE_LOG: log, FAKE_INFO: path.join(dir, 'info.json'), PATH: `${path.join(HERE, 'fakes')}:${process.env.PATH}`, ...env },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (text) => (output += text));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(async () => {
    child.kill();
    await exited;
  });

  const url = `http://localhost:${port}`;
  const call = async (method, route, body = method === 'GET' ? undefined : {}, options = {}) => {
    const res = await fetch(url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), ...options });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const server = {
    dir, downloads, port, url, call, child, exited,
    output: () => output,
    calls: (tool) => fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith(`${tool} `)),
    getVideo: async () => (await call('POST', '/api/info', { url: 'https://example.org/v' })).body,
    // The list as the page gets it: the first message of the event stream.
    jobs: async () => {
      const stream = new AbortController();
      const res = await fetch(`${url}/api/events`, { signal: stream.signal });
      let text = '';
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        if (text.includes('\n\n')) break;
      }
      stream.abort();
      return JSON.parse(/^data: (.*)$/m.exec(text)[1]);
    },
    finished: (id) => waitFor(async () => (await server.jobs()).find((job) => job.id === id && !['running', 'finishing'].includes(job.status)), 'the download to finish'),
  };
  await waitFor(async () => child.exitCode !== null || (await fetch(url).then((res) => res.ok, () => false)), 'the server to start');
  if (child.exitCode) throw new Error(`The server didn't start:\n${output}`);
  return server;
}

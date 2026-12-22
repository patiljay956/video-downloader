// Media Downloader: a local one-page app for downloading videos with yt-dlp.
// `npm start` checks for yt-dlp and ffmpeg, serves http://localhost:8765 and
// opens it in the browser. Pass --no-open (or NO_OPEN=1) to skip the browser.

import { spawn } from 'node:child_process';
import path from 'node:path';
import express from 'express';
import open from 'open';
import { AppError } from './src/errors.js';
import { cancelJob, cleanStaging, listJobs, loadRecent, openJobFile, removeJob, shutdown, startJob, subscribe } from './src/jobs.js';
import { fetchMedia, getMedia } from './src/media.js';
import { BROWSERS, DEFAULT_DIR, ensureDir, getSettings, ROOT, updateSettings } from './src/settings.js';
import { checkForUpdate, checkTools, toolStatus, updateYtdlp } from './src/tools.js';

const PORT = Number(process.env.PORT) || 8765;
const APP_URL = `http://localhost:${PORT}`;
const SHOULD_OPEN = !process.argv.includes('--no-open') && !process.env.NO_OPEN;
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));

const app = express();
app.disable('x-powered-by');

// This server starts processes and opens files, so only this machine's
// browser may talk to it: the Host check blocks DNS rebinding, and requiring
// JSON (plus a same-origin Origin) blocks other websites from posting to it.
app.use((req, res, next) => {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return res.status(403).send('Forbidden');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin && !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ error: { message: 'Forbidden' } });
    if (!req.is('application/json')) return res.status(415).json({ error: { message: 'Send JSON.' } });
  }
  next();
});
app.use(express.json({ limit: '64kb' }));
app.use(express.static(path.join(ROOT, 'public')));

// ---------- API ----------

// The page opens at once; anything that needs yt-dlp waits for the startup check.
let markToolsReady;
const toolsReady = new Promise((resolve) => (markToolsReady = resolve));
app.use(['/api/status', '/api/info', '/api/ytdlp'], (req, res, next) => toolsReady.then(() => next()));

app.get('/api/status', (req, res) => {
  res.json({ api: 2, tools: toolStatus(), settings: getSettings(), defaultDir: DEFAULT_DIR, browsers: BROWSERS });
});

app.post('/api/info', async (req, res) => {
  res.json(await fetchMedia(req.body?.url));
});

// Thumbnails go through the server: Instagram's CDN blocks embedding on other origins.
app.get('/api/thumb/:token', async (req, res) => {
  const media = getMedia(req.params.token);
  for (const url of media.thumbnails) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) continue;
      // Any site can be the source, so never pass on a type the browser could run.
      const type = r.headers.get('content-type') ?? '';
      res.set({
        'Content-Type': /^image\/(?!svg)/i.test(type) ? type : 'image/jpeg',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      });
      return res.send(Buffer.from(await r.arrayBuffer()));
    } catch {
      // try the next candidate
    }
  }
  res.sendStatus(404);
});

app.get('/api/jobs', (req, res) => res.json(listJobs()));

app.post('/api/jobs', (req, res) => {
  const { token, ...spec } = req.body ?? {};
  res.status(201).json(startJob(getMedia(token), spec));
});

app.post('/api/jobs/:id/cancel', (req, res) => res.json(cancelJob(req.params.id)));

app.delete('/api/jobs/:id', (req, res) => {
  removeJob(req.params.id);
  res.sendStatus(204);
});

app.post('/api/jobs/:id/open', (req, res) => {
  openJobFile(req.params.id, { reveal: Boolean(req.body?.reveal) });
  res.sendStatus(204);
});

// Live progress as Server-Sent Events.
app.get('/jobs/:id/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (job) => res.write(`data: ${JSON.stringify(job)}\n\n`);
  const unsubscribe = subscribe(req.params.id, send);
  if (!unsubscribe) {
    res.write('event: gone\ndata: {}\n\n');
    return res.end();
  }
  const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
  req.on('close', () => {
    clearInterval(ping);
    unsubscribe();
  });
});

app.get('/api/settings', (req, res) => res.json(getSettings()));

app.put('/api/settings', (req, res) => res.json(updateSettings(req.body ?? {})));

app.post('/api/open-folder', (req, res) => {
  const { downloadDir } = getSettings();
  ensureDir(downloadDir);
  spawn('open', [downloadDir], { stdio: 'ignore', detached: true }).unref();
  res.sendStatus(204);
});

app.get('/api/ytdlp/latest', async (req, res) => res.json(await checkForUpdate()));

app.post('/api/ytdlp/update', async (req, res) => {
  try {
    res.json(await updateYtdlp());
  } catch (err) {
    throw new AppError('update_failed', "Couldn't update yt-dlp.", { hint: 'Check your internet connection.', details: err.stack, status: 502 });
  }
});

// For when the app was opened without a terminal, so there's no Ctrl-C.
app.post('/api/quit', (req, res) => {
  res.sendStatus(204);
  setTimeout(quit, 200);
});

app.use('/api', (req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Not found.' } }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof AppError) return res.status(err.status).json({ error: err.toJSON() });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'invalid', message: 'Bad request.' } });
  console.error(err);
  res.status(500).json({ error: { code: 'failed', message: 'Something went wrong on the server.', hint: '', details: err.stack ?? String(err) } });
});

// ---------- startup ----------

function listen(host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, host);
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

async function alreadyRunning() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(2000) });
    return r.ok && (await r.text()).includes('<title>Media Downloader</title>');
  } catch {
    return false;
  }
}

async function main() {
  if (await alreadyRunning()) return openRunning();
  loadRecent();

  try {
    await listen('127.0.0.1');
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    if (await alreadyRunning()) return openRunning();
    console.error(`Port ${PORT} is used by another program. Try: PORT=8766 npm start`);
    process.exit(1);
  }
  // Only once the port is ours: a second copy must not delete the files that
  // the first one is still downloading.
  const { downloadDir } = getSettings();
  try {
    ensureDir(downloadDir);
    cleanStaging(downloadDir);
  } catch (err) {
    console.warn(`  Download folder problem: ${err.message}`);
  }
  await listen('::1').catch(() => {}); // so "localhost" works whichever address the browser tries first

  console.log(`\nReady at ${APP_URL}`);
  console.log(`Saving to ${downloadDir}\n`);
  if (SHOULD_OPEN) open(APP_URL).catch(() => console.log('Open the address above in your browser.'));

  console.log('Checking tools…');
  await checkTools((line) => console.log(`  ${line}`)).finally(markToolsReady);

  const update = await checkForUpdate();
  if (update.updateAvailable) console.log(`yt-dlp ${update.latest} is out (you have ${update.current}). Update it from the page.`);
}

async function openRunning() {
  console.log(`Already running at ${APP_URL}.`);
  if (SHOULD_OPEN) await open(APP_URL);
  process.exit(0);
}

function quit() {
  shutdown();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, quit);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

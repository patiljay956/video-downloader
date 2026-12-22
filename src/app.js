// The HTTP side: who may talk to the server, and what each address does.

import path from 'node:path';
import express from 'express';
import { APP_URL, IN_DOCKER, PORT, ROOT } from './config.js';
import { AppError } from './errors.js';
import { cancelJob, jobFile, listJobs, openJobFile, removeJob, startJob, subscribe } from './jobs.js';
import { fetchMedia, getMedia } from './media.js';
import { openOnMac } from './process.js';
import { ensureDir, getSettings, updateSettings } from './settings.js';
import { checkForUpdate, toolStatus, updateYtdlp } from './tools.js';

const HOSTS = ['localhost', '127.0.0.1', '[::1]'].map((host) => `${host}:${PORT}`);
const ORIGINS = HOSTS.map((host) => `http://${host}`);
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * @param {{ toolsReady: Promise<unknown>, onQuit: () => void }} options
 */
export function createApp({ toolsReady, onQuit }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(onlyThisMac);
  app.use(express.json({ limit: '64kb' }));
  // A module of its own, so the page knows before it draws anything.
  app.get('/js/environment.js', (req, res) => res.type('js').send(`export const inDocker = ${IN_DOCKER};\n`));
  app.use(express.static(path.join(ROOT, 'public')));
  app.use('/shared', express.static(path.join(ROOT, 'shared')));

  // The page opens at once; anything that needs yt-dlp waits for the startup check.
  app.use(['/api/tools', '/api/info', '/api/ytdlp'], (req, res, next) => toolsReady.then(() => next()));

  app.get('/api/tools', (req, res) => res.json(toolStatus()));
  app.get('/api/ytdlp/latest', async (req, res) => res.json(await checkForUpdate()));
  app.post('/api/ytdlp/update', async (req, res) => res.json(await updateYtdlp()));

  app.get('/api/settings', (req, res) => res.json(getSettings()));
  app.put('/api/settings', (req, res) => res.json(updateSettings(req.body ?? {})));

  app.post('/api/info', async (req, res) => {
    // Stops yt-dlp when the page moves on to another link or is closed.
    const abandoned = new AbortController();
    res.on('close', () => abandoned.abort());
    res.json(await fetchMedia(req.body?.url, abandoned.signal));
  });
  app.get('/api/thumb/:token', sendThumbnail);

  app.post('/api/jobs', (req, res) => {
    const { token, ...request } = req.body ?? {};
    res.status(201).json(startJob(getMedia(token), request));
  });
  app.post('/api/jobs/:id/cancel', (req, res) => res.json(cancelJob(req.params.id)));
  app.post('/api/jobs/:id/open', (req, res) => {
    openJobFile(req.params.id, { reveal: Boolean(req.body?.reveal) });
    res.sendStatus(204);
  });
  // For Docker, where the browser has to play the file.
  app.get('/api/jobs/:id/file', (req, res) => res.sendFile(jobFile(req.params.id), { dotfiles: 'allow' }));
  app.delete('/api/jobs/:id', (req, res) => {
    removeJob(req.params.id);
    res.sendStatus(204);
  });
  app.get('/api/events', streamJobs);

  app.post('/api/open-folder', (req, res) => {
    const { downloadDir } = getSettings();
    ensureDir(downloadDir);
    openOnMac(downloadDir);
    res.sendStatus(204);
  });
  // For when the app was opened without a terminal, so there's no Ctrl-C.
  app.post('/api/quit', (req, res) => {
    res.on('finish', onQuit);
    res.sendStatus(204);
  });

  app.use('/api', () => {
    throw new AppError('not_found', 'Not found.', { status: 404 });
  });
  app.use(sendError);
  return app;
}

// This server starts processes and opens files, so only this Mac's browser may
// talk to it, and only from the app's own page. The Host check blocks DNS
// rebinding; requiring JSON and a same-origin Origin blocks other websites.
function onlyThisMac(req, res, next) {
  res.set(HEADERS);
  if (!HOSTS.includes(req.headers.host)) throw new AppError('forbidden', `Open ${APP_URL} instead.`, { status: 403 });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const { origin } = req.headers;
    if (origin && !ORIGINS.includes(origin)) throw new AppError('forbidden', 'Forbidden.', { status: 403 });
    if (!req.is('application/json')) throw new AppError('invalid', 'Send JSON.', { status: 415 });
  }
  next();
}

// Thumbnails go through the server: Instagram blocks showing them on other sites.
async function sendThumbnail(req, res) {
  for (const url of getMedia(req.params.token).thumbnails) {
    try {
      const image = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) });
      if (!image.ok) continue;
      const body = Buffer.from(await image.arrayBuffer());
      // Any site can be the source, so never pass on a type the browser could run.
      const type = image.headers.get('content-type') ?? '';
      res.set({ 'Content-Type': /^image\/(?!svg)/i.test(type) ? type : 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
      return res.send(body);
    } catch {
      // try the next one
    }
  }
  res.sendStatus(404);
}

// Server-Sent Events: the whole list first, then each job as it changes. One
// stream for all jobs, because browsers allow only six connections to a server.
function streamJobs(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('jobs', listJobs());
  const unsubscribe = subscribe((job) => send('job', job));
  const heartbeat = setInterval(() => res.write(': still here\n\n'), 15_000);
  res.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

function sendError(err, req, res, next) {
  if (res.destroyed) return; // the page has gone, so nobody is waiting for an answer
  if (res.headersSent) return next(err);
  if (err instanceof AppError) return res.status(err.status).json({ error: err });
  if (err.expose) return res.status(err.status).json({ error: { code: 'invalid', message: 'Bad request.' } }); // from express.json
  console.error(err);
  res.status(500).json({ error: { code: 'failed', message: 'Something went wrong in the app.', details: err.stack ?? String(err) } });
}

// Background downloads. Each one works in its own staging folder, reports
// progress to whoever is listening, then moves the result into the download
// folder under a name that never overwrites anything.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { download } from './download.js';
import { AppError } from './errors.js';
import { grabFrame, toH264 } from './ffmpeg.js';
import { moveUnique, writeJson } from './files.js';
import { probeFile, summarize, videoStream } from './probe.js';
import { openOnMac } from './process.js';
import { ensureDir, getSettings } from './settings.js';
import { parseSpec } from './spec.js';

const RECENT_FILE = path.join(DATA_DIR, 'recent.json');
const STAGING = '.partial';
const MAX_RECENT = 50;
const MAX_JOBS = 120;
const PUBLISH_EVERY = 250;

/**
 * @typedef {object} Job
 * @property {string} id
 * @property {string} kind
 * @property {string} label
 * @property {'running' | 'finishing' | 'done' | 'error' | 'canceled'} status   "finishing" is too late to cancel
 * @property {string} stage             What it's doing now
 * @property {number | null} percent    Null when there is no telling
 * @property {number | null} speed      Bytes per second
 * @property {number | null} eta        Seconds left
 * @property {string} title
 * @property {string} siteName
 * @property {string} url
 * @property {string} mediaId           The same for every download of one video
 * @property {string | null} file
 * @property {string | null} fileName
 * @property {number | null} size
 * @property {{ text: string, hasVideo?: boolean } | null} summary   What ffprobe found in the file
 * @property {{ code: string, message: string, hint: string, details: string } | null} error
 * @property {number} createdAt
 * @property {number | null} finishedAt
 */

/** @type {Map<string, Job>} */
const jobs = new Map();
/** @type {Map<string, AbortController>} Only for downloads that are still going */
const controllers = new Map();

const isActive = (job) => job.status === 'running' || job.status === 'finishing';
const newestFirst = (a, b) => b.createdAt - a.createdAt;

export function startJob(media, request) {
  const spec = parseSpec(media, request);
  const { downloadDir } = getSettings();
  ensureDir(downloadDir);

  /** @type {Job} */
  const job = {
    id: crypto.randomUUID(),
    kind: spec.kind,
    label: spec.label,
    siteName: media.siteName,
    mediaId: media.mediaId,
    url: media.url,
    title: media.title,
    status: 'running',
    stage: 'Starting',
    percent: null,
    speed: null,
    eta: null,
    file: null,
    fileName: null,
    size: null,
    summary: null,
    error: null,
    createdAt: Date.now(),
    finishedAt: null,
  };
  const controller = new AbortController();
  jobs.set(job.id, job);
  controllers.set(job.id, controller);
  forgetOldJobs();
  runJob(job, media, spec, downloadDir, controller.signal);
  return job;
}

// Never rejects: every failure ends up on the job.
async function runJob(job, media, spec, downloadDir, signal) {
  const dir = path.join(downloadDir, STAGING, job.id);
  const report = (progress) => update(job, progress);
  const context = { dir, signal, report };
  try {
    await fsp.mkdir(dir, { recursive: true });
    const output = await produce(media, spec, context);

    signal.throwIfAborted();
    report({ status: 'finishing', stage: 'Saving', percent: null, speed: null, eta: null });
    const file = await moveUnique(output, downloadDir);
    const { size } = await fsp.stat(file);
    const summary = await describeFile(file);
    report({ status: 'done', stage: 'Done', percent: 100, file, fileName: path.basename(file), size, summary, finishedAt: Date.now() });
    saveRecent();
  } catch (err) {
    if (signal.aborted) return;
    if (!(err instanceof AppError)) console.error(err);
    const error = err instanceof AppError ? err.toJSON() : { code: 'failed', message: err.message, hint: '', details: err.stack };
    report({ status: 'error', stage: 'Failed', speed: null, eta: null, error, finishedAt: Date.now() });
  } finally {
    controllers.delete(job.id);
    await fsp.rm(dir, { recursive: true, force: true }).catch((err) => console.warn(`Couldn't remove ${dir}: ${err.message}`));
    await fsp.rmdir(path.dirname(dir)).catch(() => {}); // only succeeds when no other download needs it
  }
}

async function produce(media, spec, context) {
  if (spec.kind === 'frame') {
    const source = frameSource(media);
    context.report({ stage: source.file ? 'Grabbing the frame from your download' : 'Grabbing the frame from the site' });
    return grabFrame(source, { name: `${media.uploader ?? 'Unknown'} - ${media.title}`, seconds: spec.seconds }, context);
  }
  const file = await download(media, spec, context);
  return spec.kind === 'h264' ? toH264(file, context) : file;
}

// A copy that's already here is quicker and sharper than the stream.
function frameSource(media) {
  const downloaded = [...jobs.values()]
    .sort(newestFirst)
    .find((j) => j.status === 'done' && j.mediaId === media.mediaId && j.summary?.hasVideo && fs.existsSync(j.file));
  if (downloaded) return { file: downloaded.file };

  const videos = media.rows.filter((r) => r.group !== 'audio' && media.streams.has(r.id));
  const row = videos.find((r) => r.id === media.bestId) ?? videos.find((r) => r.delivery !== 'HLS') ?? videos[0];
  if (!row) throw new AppError('frame_source', 'Download the video first, then grab a frame from it.');
  return media.streams.get(row.id);
}

async function describeFile(file) {
  const isImage = path.extname(file) === '.jpg';
  try {
    const probe = await probeFile(file);
    return { text: summarize(probe), hasVideo: !isImage && Boolean(videoStream(probe)) };
  } catch (err) {
    return { text: `Couldn't read the file's details: ${err.message}` };
  }
}

// ---------- the list ----------

function getJob(id) {
  const job = jobs.get(id);
  if (!job) throw new AppError('not_found', 'No such download.', { status: 404 });
  return job;
}

export const listJobs = () =>
  [...jobs.values()].sort(newestFirst).map((job) => ({ ...job, missing: job.status === 'done' && !fs.existsSync(job.file) }));

export function cancelJob(id) {
  const job = getJob(id);
  if (job.status === 'running') cancel(job);
  return job;
}

function cancel(job) {
  update(job, { status: 'canceled', stage: 'Canceled', speed: null, eta: null, finishedAt: Date.now() });
  controllers.get(job.id).abort(); // runJob then deletes the partial files
}

export function cancelAll() {
  for (const job of jobs.values()) if (job.status === 'running') cancel(job);
}

export function removeJob(id) {
  const job = jobs.get(id);
  if (!job) return; // already gone, for example after a restart
  if (isActive(job)) throw new AppError('busy', 'Cancel the download first.');
  jobs.delete(id);
  saveRecent();
}

// The finished file, if it's still there.
export function jobFile(id) {
  const job = getJob(id);
  if (job.status !== 'done') throw new AppError('not_ready', "This download hasn't finished.");
  if (!fs.existsSync(job.file)) throw new AppError('missing', 'That file was moved or deleted.', { status: 404 });
  return job.file;
}

export const openJobFile = (id, { reveal }) => openOnMac(...(reveal ? ['-R'] : []), jobFile(id));

function forgetOldJobs() {
  const finished = [...jobs.values()].filter((job) => !isActive(job)).sort(newestFirst);
  for (const job of finished.slice(Math.max(0, MAX_JOBS - controllers.size))) jobs.delete(job.id);
}

export function loadRecent() {
  try {
    for (const job of JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8'))) if (job?.id && job.file) jobs.set(job.id, job);
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Starting with an empty downloads list, because recent.json can't be used: ${err.message}`);
  }
}

function saveRecent() {
  const done = [...jobs.values()].filter((job) => job.status === 'done').sort(newestFirst).slice(0, MAX_RECENT);
  try {
    writeJson(RECENT_FILE, done);
  } catch (err) {
    console.warn(`Couldn't save recent.json: ${err.message}`);
  }
}

// Removes partial downloads: at startup, in case the app was killed, and on the way out.
export function clearStaging() {
  fs.rmSync(path.join(getSettings().downloadDir, STAGING), { recursive: true, force: true });
}

// ---------- live updates ----------

const listeners = new Set();
const waiting = new Set();
let publishTimer = null;

// Calls `listener` with a job whenever it changes. Returns a function that stops it.
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Progress arrives many times a second, so it's passed on in batches; a new stage goes out at once.
function update(job, changes) {
  if (!isActive(job)) return; // canceled a moment ago
  const isNews = changes.stage !== undefined && changes.stage !== job.stage;
  Object.assign(job, changes);
  waiting.add(job);
  if (isNews) publish();
  else publishTimer ??= setTimeout(publish, PUBLISH_EVERY);
}

function publish() {
  clearTimeout(publishTimer);
  publishTimer = null;
  for (const job of waiting) for (const listener of listeners) listener(job);
  waiting.clear();
}

// Background download jobs. Each job runs yt-dlp (and sometimes ffmpeg) in its
// own staging folder, streams progress to listeners, then moves the result
// into the download folder under a name that never overwrites anything.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { AppError, fromYtdlp } from './errors.js';
import { requireYtdlp } from './media.js';
import { audioStream, httpArgs, probeFile, summarize, videoStream } from './probe.js';
import { getSettings, ROOT } from './settings.js';
import { tools, ytdlpBaseArgs } from './tools.js';
import { formatBitrate } from './util.js';

const jobs = new Map();
const RECENT_FILE = path.join(ROOT, 'recent.json');
const MAX_RECENT = 50;
const MAX_JOBS = 120;
const KINDS = ['format', 'best', 'h264', 'mp3', 'audio', 'thumbnail', 'frame'];
const MP3_RATES = [320, 256, 192, 128];
const STAGING = '.partial';
const isActive = (job) => job.status === 'running' || job.status === 'finishing';

// Filename: "%(uploader)s - %(title)s [%(resolution)s].%(ext)s", trimmed by bytes.
const NAME = '%(uploader,channel,uploader_id|Unknown).80B - %(title|Untitled).150B';
const PROGRESS =
  'download:@@P %(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|' +
  '%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s|%(info.vcodec)s|%(info.acodec)s';
const PP_PROGRESS = 'postprocess:@@PP %(progress.status)s|%(progress.postprocessor)s';

// ---------- public API ----------

export function startJob(media, body = {}) {
  const spec = validate(media, body);
  const job = {
    id: crypto.randomUUID(),
    kind: spec.kind,
    label: spec.label,
    site: media.site,
    siteName: media.siteName,
    mediaId: media.mediaId,
    url: media.url,
    title: media.title,
    uploader: media.uploader,
    status: 'running',
    stage: 'Starting…',
    percent: null,
    speed: null,
    eta: null,
    part: 0,
    parts: 1,
    file: null,
    fileName: null,
    size: null,
    summary: null,
    probe: null,
    error: null,
    createdAt: Date.now(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  pruneJobs();
  runJob(job, media, spec);
  return publicJob(job);
}

export function listJobs() {
  return [...jobs.values()]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((j) => ({ ...publicJob(j), missing: j.status === 'done' && Boolean(j.file) && !fs.existsSync(j.file) }));
}

export function subscribe(id, listener) {
  const job = jobs.get(id);
  if (!job) return null;
  job._listeners ??= new Set();
  job._listeners.add(listener);
  listener(publicJob(job));
  return () => job._listeners.delete(listener);
}

export function cancelJob(id) {
  const job = getJob(id);
  if (job.status !== 'running') return publicJob(job);
  Object.assign(job, { _canceled: true, status: 'canceled', stage: 'Canceled', speed: null, eta: null, finishedAt: Date.now() });
  killTree(job._proc);
  emit(job, true);
  return publicJob(job); // runJob's cleanup deletes the partial files once the process exits
}

export function removeJob(id) {
  const job = getJob(id);
  if (isActive(job)) throw new AppError('busy', 'Cancel the download first.');
  jobs.delete(id);
  saveRecent();
}

export function openJobFile(id, { reveal = false } = {}) {
  const job = getJob(id);
  if (job.status !== 'done' || !job.file) throw new AppError('not_ready', "This download hasn't finished.");
  if (!fs.existsSync(job.file)) throw new AppError('missing', 'That file was moved or deleted.', { status: 404 });
  spawn('open', reveal ? ['-R', job.file] : [job.file], { stdio: 'ignore', detached: true }).unref();
}

export function loadRecent() {
  try {
    for (const j of JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8'))) if (j?.id && j.status === 'done') jobs.set(j.id, j);
  } catch {
    // first run, or an unreadable file: start with an empty list
  }
}

// Removes partial downloads left behind if the app was killed mid-download.
export function cleanStaging(dir) {
  fs.rmSync(path.join(dir, STAGING), { recursive: true, force: true });
}

export function shutdown() {
  for (const job of jobs.values()) {
    if (!isActive(job)) continue;
    killTree(job._proc, 'SIGKILL');
    if (job._staging) fs.rmSync(job._staging, { recursive: true, force: true });
  }
}

// ---------- internals ----------

function getJob(id) {
  const job = jobs.get(id);
  if (!job) throw new AppError('not_found', 'No such download.', { status: 404 });
  return job;
}

const publicJob = (job) => Object.fromEntries(Object.entries(job).filter(([k]) => !k.startsWith('_')));

function validate(media, body) {
  const kind = String(body.kind ?? '');
  if (!KINDS.includes(kind)) throw new AppError('invalid', 'Unknown download type.');
  const spec = { kind };

  // An H.264 conversion may name the row to convert; without one it takes the best.
  if (kind === 'format' || (kind === 'h264' && body.formatId != null)) {
    spec.row = media.rows.find((r) => r.id === String(body.formatId));
    if (!spec.row) throw new AppError('format', "That format isn't in the list.", { hint: 'Get the video again.' });
  }
  if (kind === 'best') spec.row = media.rows.find((r) => r.id === media.bestId);
  if (kind === 'mp3') {
    spec.kbps = Number(body.kbps);
    if (!MP3_RATES.includes(spec.kbps)) throw new AppError('invalid', 'Pick 320, 256, 192 or 128 kbps.');
  }
  if (kind === 'frame') {
    spec.seconds = Number(body.seconds);
    if (!Number.isFinite(spec.seconds) || spec.seconds < 0) throw new AppError('invalid', 'Enter a time in seconds, like 12 or 3.5.');
    if (media.duration && spec.seconds > media.duration)
      throw new AppError('invalid', `The video is only ${Math.floor(media.duration)} seconds long.`);
  }

  const needsFfmpeg = kind !== 'format' || spec.row.group === 'video';
  if (needsFfmpeg && !tools.ffmpeg.path)
    throw new AppError('ffmpeg_missing', "ffmpeg isn't installed.", { hint: 'Run "brew install ffmpeg" in Terminal, then restart the app.', status: 503 });
  if (kind !== 'frame') requireYtdlp();

  spec.label = labelFor(spec);
  return spec;
}

function labelFor({ kind, row, kbps, seconds }) {
  if (kind === 'format') {
    if (row.group === 'audio') return ['Audio', row.acodecName, formatBitrate(row.abr || row.tbr)].filter(Boolean).join(' ');
    return `${row.quality ?? 'Video'} ${row.saveExt.toUpperCase()}`;
  }
  return {
    best: 'Best quality (original codecs)',
    h264: `${row?.quality ?? 'Best quality'} MP4, converted to H.264`,
    mp3: `MP3 ${kbps} kbps`,
    audio: 'Original audio',
    thumbnail: 'Thumbnail',
    frame: `Frame at ${seconds}s`,
  }[kind];
}

function emit(job, force = false) {
  if (!job._listeners?.size) return;
  const wait = force ? 0 : 250 - (Date.now() - (job._lastEmit ?? 0));
  if (wait > 0) {
    job._emitTimer ??= setTimeout(() => {
      job._emitTimer = null;
      emit(job, true);
    }, wait);
    return;
  }
  clearTimeout(job._emitTimer);
  job._emitTimer = null;
  job._lastEmit = Date.now();
  const data = publicJob(job);
  for (const listener of job._listeners) listener(data);
}

function setStage(job, stage, extra = {}) {
  Object.assign(job, { stage, percent: null, speed: null, eta: null, ...extra });
  emit(job, true);
}

async function runJob(job, media, spec) {
  const { downloadDir } = getSettings();
  job._staging = path.join(downloadDir, STAGING, job.id);
  try {
    await fsp.mkdir(job._staging, { recursive: true });

    let output;
    if (spec.kind === 'frame') {
      output = await grabFrame(job, media, spec);
    } else {
      output = await runYtdlp(job, media, spec);
      if (output && spec.kind === 'h264' && !job._canceled) output = await toH264(job, output);
    }
    if (job._canceled) return;

    job.status = 'finishing'; // too late to cancel
    setStage(job, 'Saving…');
    const file = await moveUnique(output, downloadDir);
    Object.assign(job, { file, fileName: path.basename(file), size: (await fsp.stat(file)).size });

    setStage(job, 'Reading file info…');
    try {
      job.probe = await probeFile(file);
      job.summary = summarize(job.probe);
    } catch (err) {
      job.summary = { text: `ffprobe failed: ${err.message}` };
    }
    Object.assign(job, { status: 'done', stage: 'Done', percent: 100, finishedAt: Date.now() });
    emit(job, true);
    saveRecent();
  } catch (err) {
    if (job._canceled) return;
    const error = err instanceof AppError ? err.toJSON() : { code: 'failed', message: err.message, hint: '', details: err.stack ?? '' };
    Object.assign(job, { status: 'error', stage: 'Failed', error, speed: null, eta: null, finishedAt: Date.now() });
    emit(job, true);
  } finally {
    job._proc = null;
    await fsp.rm(job._staging, { recursive: true, force: true }).catch(() => {});
    await fsp.rmdir(path.dirname(job._staging)).catch(() => {}); // only succeeds when empty
  }
}

// ---------- yt-dlp ----------

function ytdlpArgs(job, media, spec) {
  const tag = { mp3: `MP3 ${spec.kbps}k`, audio: 'audio', thumbnail: 'thumbnail' }[spec.kind] ?? '%(resolution)s';
  const args = [
    ...ytdlpBaseArgs(),
    '--newline',
    '--no-mtime',
    '--no-overwrites',
    '--concurrent-fragments', '4',
    '--progress-template', PROGRESS,
    '--progress-template', PP_PROGRESS,
    '-P', job._staging,
    '-o', `${NAME} [${tag}].%(ext)s`,
    ...(media.playlistItem ? ['--playlist-items', String(media.playlistItem)] : ['--no-playlist']),
  ];

  switch (spec.kind) {
    case 'format':
      args.push(...formatArgs(spec.row));
      break;
    case 'best':
      // The same file as the row marked "Best", so the card and the result agree.
      if (spec.row) args.push(...formatArgs(spec.row, '/bv*+ba/b'));
      else args.push('-f', 'bv*+ba/b', '--merge-output-format', 'mp4/mkv');
      break;
    case 'h264':
      // Prefer SDR: HDR squeezed into 8-bit H.264 without tone mapping looks washed out.
      if (spec.row) args.push(...formatArgs(spec.row));
      else args.push('-f', 'bv*+ba/b', '-S', 'hdr:sdr', '--merge-output-format', 'mp4/mkv');
      break;
    case 'mp3':
      args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', `${spec.kbps}K`,
        '--embed-thumbnail', '--convert-thumbnails', 'jpg', '--add-metadata');
      break;
    case 'audio':
      // -x without --audio-format copies the stream out as-is (m4a / opus).
      args.push('-f', 'ba/b', '-x', '--add-metadata');
      break;
    case 'thumbnail':
      args.push('--skip-download', '--write-thumbnail', '--convert-thumbnails', 'jpg');
      break;
  }
  args.push('--', media.url);
  return args;
}

// Names the audio stream and container that the list promised, instead of
// letting yt-dlp choose again.
function formatArgs(row, fallback = '') {
  if (row.group !== 'video') return ['-f', `${row.id}${fallback}`];
  const exact = row.audioId ? `${row.id}+${row.audioId}/` : '';
  const container = row.audioId ? row.saveExt : 'mp4/mkv';
  return ['-f', `${exact}${row.id}+ba/${row.id}${fallback}`, '--merge-output-format', container];
}

async function runYtdlp(job, media, spec) {
  const r = await spawnTracked(job, tools.ytdlp.path, ytdlpArgs(job, media, spec), (line) => onYtdlpLine(job, line));
  if (job._canceled) return null;
  if (r.code !== 0) throw fromYtdlp(r.stderr);
  const output = await findOutput(job._staging);
  if (!output) throw new AppError('failed', 'yt-dlp finished but produced no file.', { details: r.stderr });
  return output;
}

const num = (s) => {
  const n = Number(s);
  return s !== 'NA' && Number.isFinite(n) ? n : null;
};

function onYtdlpLine(job, line) {
  if (line.startsWith('@@P ')) {
    const [status, done, total, estimate, speed, eta, fragIndex, fragCount, vcodec, acodec] = line.slice(4).split('|');
    const size = num(total) ?? num(estimate);
    let percent = size ? (num(done) / size) * 100 : num(fragCount) ? (num(fragIndex) / num(fragCount)) * 100 : null;
    if (status === 'finished') percent = 100;
    const what = vcodec === 'none' ? 'audio' : acodec === 'none' ? 'video' : '';
    job.part ||= 1;
    Object.assign(job, {
      stage: `Downloading${what ? ` ${what}` : ''}${job.parts > 1 ? ` (${job.part} of ${job.parts})` : ''}`,
      percent: percent == null ? null : Math.min(100, percent),
      speed: num(speed),
      eta: num(eta),
    });
    emit(job);
    return;
  }
  if (line.startsWith('@@PP ')) {
    const [status, pp] = line.slice(5).split('|');
    const stage = status === 'started' && postprocessStage(pp, job);
    if (stage) setStage(job, stage);
    return;
  }
  const formats = /^\[info\] .*Downloading \d+ format\(s\): (\S+)/.exec(line);
  if (formats) job.parts = formats[1].split('+').length;
  else if (line.startsWith('[download] Destination:')) job.part = Math.min(job.part + 1, job.parts);
  else if (/^\[info\] Writing video thumbnail/.test(line)) setStage(job, 'Saving thumbnail…');
}

function postprocessStage(pp, job) {
  if (/Merger/.test(pp)) return 'Merging video and audio…';
  if (/ExtractAudio/.test(pp)) return job.kind === 'mp3' ? 'Converting to MP3…' : 'Extracting audio…';
  if (/EmbedThumbnail/.test(pp)) return 'Embedding cover art…';
  if (/Metadata/.test(pp)) return 'Writing metadata…';
  if (/ThumbnailsConvertor/.test(pp)) return 'Converting thumbnail…';
  if (/Fixup/.test(pp)) return 'Fixing up container…';
  return null;
}

async function findOutput(dir) {
  const files = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.') || /\.(part|ytdl|temp|tmp)$|\.part-Frag|\.f[\w-]+\.\w+$/.test(entry.name)) continue;
    const p = path.join(dir, entry.name);
    files.push({ p, size: (await fsp.stat(p)).size });
  }
  return files.sort((a, b) => b.size - a.size)[0]?.p ?? null;
}

// ---------- ffmpeg steps ----------

async function toH264(job, input) {
  const probe = await probeFile(input);
  const v = videoStream(probe);
  const a = audioStream(probe);
  if (!v) throw new AppError('failed', 'The download has no video track to convert.');
  const copyVideo = v.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(v.pix_fmt);
  const copyAudio = !a || a.codec_name === 'aac';
  const duration = Number(probe.format?.duration) || null;

  const base = path.basename(input, path.extname(input));
  const out = path.join(job._staging, `${/\]$/.test(base) ? base.replace(/\]$/, ' H.264]') : `${base} [H.264]`}.mp4`);
  setStage(job, copyVideo && copyAudio ? 'Already H.264/AAC: making a fast-start MP4…' : 'Converting to H.264…', { percent: 0 });

  // At the same CRF, veryfast is about four times quicker than slow, with no visible difference.
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    '-i', input,
    '-map', '0:v:0', ...(a ? ['-map', '0:a:0'] : []),
    ...(copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p']),
    ...(a ? (copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']) : []),
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    out,
  ];
  const r = await spawnTracked(job, tools.ffmpeg.path, args, (line) => {
    const m = /^out_time_us=(\d+)/.exec(line);
    if (m && duration) {
      job.percent = Math.min(99.9, (Number(m[1]) / 1e6 / duration) * 100);
      emit(job);
    }
  });
  if (job._canceled) return null;
  if (r.code !== 0) throw new AppError('convert_failed', 'Converting to H.264 failed.', { details: r.stderr });
  await fsp.unlink(input).catch(() => {});
  return out;
}

async function grabFrame(job, media, spec) {
  let source = latestVideoFile(media.mediaId);
  let inputArgs = [];
  if (source) {
    setStage(job, 'Grabbing frame from your download…');
  } else {
    // Nothing downloaded yet: read the frame straight from the best stream.
    const stream = frameStream(media);
    if (!stream) throw new AppError('frame_source', 'Download the video first, then grab a frame from it.');
    source = stream.url;
    inputArgs = httpArgs(stream.headers);
    setStage(job, 'Grabbing frame from the stream…');
  }

  const base = safeBase(`${media.uploader ?? 'Unknown'} - ${media.title}`).slice(0, 150);
  const out = path.join(job._staging, `${base} [frame ${spec.seconds}s].jpg`);
  const r = await spawnTracked(job, tools.ffmpeg.path, [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    ...inputArgs, '-ss', String(spec.seconds), '-i', source,
    '-frames:v', '1', '-q:v', '2', '-update', '1', out,
  ]);
  if (job._canceled) return null;
  if (r.code !== 0 || !fs.existsSync(out))
    throw new AppError('frame_failed', "Couldn't grab that frame.", {
      hint: inputArgs.length ? 'Download the video first, then try again.' : 'Try a slightly earlier time.',
      details: r.stderr,
    });
  return out;
}

function latestVideoFile(mediaId) {
  return (
    [...jobs.values()]
      .filter((j) => j.status === 'done' && j.mediaId === mediaId && j.summary?.vcodec && !['thumbnail', 'frame'].includes(j.kind))
      .filter((j) => fs.existsSync(j.file))
      .sort((a, b) => b.finishedAt - a.finishedAt)[0]?.file ?? null
  );
}

function frameStream(media) {
  const candidates = media.rows.filter((r) => r.group !== 'audio');
  const ordered = [candidates.find((r) => r.id === media.bestId), ...candidates.filter((r) => r.delivery !== 'HLS'), ...candidates];
  for (const row of ordered) if (row && media.streams.has(row.id)) return media.streams.get(row.id);
  return null;
}

// ---------- processes ----------

// detached: true gives the child its own process group, so Cancel can kill
// yt-dlp together with the ffmpeg it spawned.
function spawnTracked(job, cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    job._proc = child;
    const tail = [];
    readline.createInterface({ input: child.stdout }).on('line', (l) => onLine?.(l));
    readline.createInterface({ input: child.stderr }).on('line', (l) => {
      tail.push(l);
      if (tail.length > 300) tail.shift();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (job._proc === child) job._proc = null;
      resolve({ code, stderr: tail.join('\n') });
    });
  });
}

function killTree(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
  if (signal !== 'SIGKILL') {
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL');
    }, 3000).unref();
  }
}

// ---------- files ----------

// Keeps names readable while removing characters that break on macOS,
// Windows drives or in scripts. yt-dlp's look-alike substitutes go too.
function safeBase(name) {
  return (
    name
      .normalize('NFC')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/["＂]/g, "'")
      .replace(/[<>*?＜＞＊？]/g, '')
      .replace(/\s*[\\/:|⧸⧹：｜]+\s*/g, ' - ')
      .replace(/\s+/g, ' ')
      .replace(/( - )+/g, ' - ')
      .replace(/^[\s.-]+|[\s.]+$/g, '') || 'download'
  );
}

function truncateBytes(text, max) {
  if (Buffer.byteLength(text) <= max) return text;
  let out = '';
  for (const ch of text) {
    if (Buffer.byteLength(out + ch) > max) break;
    out += ch;
  }
  return out.trimEnd();
}

async function moveUnique(src, dir) {
  const ext = path.extname(src);
  // Sites that don't name an uploader or resolution leave these fillers behind.
  let base = safeBase(path.basename(src, ext)).replace(/ \[NA\]$/, '').replace(/\[NA (?=[^\]]*\]$)/, '[').replace(/^Unknown - (?=.)/, '');
  const tag = / \[[^\]]*\]$/.exec(base)?.[0] ?? '';
  base = truncateBytes(base.slice(0, base.length - tag.length), 200 - Buffer.byteLength(tag)) + tag;

  for (let i = 1; i < 1000; i++) {
    const dest = path.join(dir, i === 1 ? `${base}${ext}` : `${base} (${i})${ext}`);
    try {
      await fsp.link(src, dest); // fails with EEXIST instead of overwriting
      await fsp.unlink(src);
      return dest;
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EMLINK'].includes(err.code)) throw err;
      try {
        await fsp.copyFile(src, dest, fs.constants.COPYFILE_EXCL); // drives without hard links
        await fsp.unlink(src);
        return dest;
      } catch (copyErr) {
        if (copyErr.code !== 'EEXIST') throw copyErr;
      }
    }
  }
  throw new AppError('failed', 'Too many files with the same name in the download folder.');
}

function saveRecent() {
  const done = [...jobs.values()]
    .filter((j) => j.status === 'done')
    .sort((a, b) => b.finishedAt - a.finishedAt)
    .slice(0, MAX_RECENT)
    .map(publicJob);
  fsp.writeFile(RECENT_FILE, JSON.stringify(done)).catch((err) => console.warn(`Couldn't save recent.json: ${err.message}`));
}

function pruneJobs() {
  const finished = [...jobs.values()].filter((j) => !isActive(j)).sort((a, b) => a.createdAt - b.createdAt);
  for (const j of finished.slice(0, Math.max(0, jobs.size - MAX_JOBS))) jobs.delete(j.id);
}

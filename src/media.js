// "Get video": asks yt-dlp what a link offers, fills in what Instagram leaves
// out, and remembers the answer so downloads can refer to it.

import crypto from 'node:crypto';
import { AppError, fromYtdlp } from './errors.js';
import { describeFormats } from './formats.js';
import { fps, probeUrl } from './probe.js';
import { run } from './process.js';
import { requireTool, toolStatus, ytdlpBaseArgs } from './tools.js';
import { normalizeUrl } from './urls.js';

const TTL = 3 * 60 * 60 * 1000; // stream links expire after a few hours
const MAX_CACHED = 30;
const MAX_PROBES = 12;
const PROBES_AT_ONCE = 4;
const SITE_NAMES = { youtube: 'YouTube', instagram: 'Instagram' };

/**
 * What the page gets, plus what only downloads need.
 * @typedef {ReturnType<typeof describeFormats> & {
 *   token: string, url: string, kind: string, title: string, uploader: string | null,
 *   siteName: string, duration: number | null,
 *   mediaId: string,
 *   playlistItem: number | null,
 *   info: string,
 *   streams: Map<string, import('./ffmpeg.js').Stream>,
 *   thumbnails: string[],
 *   fetchedAt: number,
 * }} Media
 */

/** @type {Map<string, Media>} */
const cache = new Map();

export function getMedia(token) {
  const media = cache.get(token);
  if (!media || Date.now() - media.fetchedAt > TTL)
    throw new AppError('expired', 'This format list is out of date.', { hint: 'Get the video again.', status: 410 });
  return media;
}

/**
 * @param {unknown} link   Whatever was pasted
 * @param {AbortSignal} [signal]
 */
export async function fetchMedia(link, signal) {
  const target = normalizeUrl(link);
  const { info, stderr } = await readPage(target, signal);
  const { entry, playlistItem, note } = pickVideo(info, target, stderr);
  // Before the probes below add to it: a download hands this back to yt-dlp.
  const infoJson = JSON.stringify({ ...entry, automatic_captions: undefined, subtitles: undefined });

  const probedDuration = await fillUnknownFormats(entry.formats, signal);
  const duration = entry.duration ?? info.duration ?? probedDuration;
  const thumbnails = thumbnailUrls(entry);
  const token = crypto.randomUUID();
  const formats = describeFormats(entry, duration);
  if (!formats.rows.length) throw nothingFound(stderr);
  const view = {
    token,
    url: target.url,
    kind: target.kind,
    siteName: SITE_NAMES[target.site] ?? entry.webpage_url_domain ?? target.site,
    title: entry.title ?? info.title ?? 'Untitled',
    uploader: entry.uploader ?? entry.channel ?? info.uploader ?? entry.uploader_id ?? null,
    duration,
    live: entry.live_status === 'is_live',
    note,
    thumbnailUrl: thumbnails.length ? `/api/thumb/${token}` : null,
    warnings: stderr.split('\n').filter((line) => line.startsWith('WARNING:')).slice(0, 10),
    ...formats,
  };
  remember({
    ...view,
    mediaId: `${target.site}:${entry.id ?? target.id}`,
    playlistItem,
    info: infoJson,
    streams: new Map(entry.formats.filter((f) => f.url).map((f) => [String(f.format_id), { url: f.url, headers: f.http_headers ?? {}, availableAt: f.available_at ?? 0 }])),
    thumbnails,
    fetchedAt: Date.now(),
  });
  return view;
}

function remember(media) {
  cache.set(media.token, media);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
}

async function readPage(target, signal) {
  // A channel or album page on another site could list hundreds of videos.
  const limit = target.kind === 'other' ? ['--playlist-items', '1:10'] : [];
  const args = [...ytdlpBaseArgs(), '--dump-single-json', '--no-playlist', ...limit, '--', target.url];
  const r = await run(requireTool('ytdlp'), args, { timeout: 120_000, signal });
  if (r.timedOut) throw new AppError('network', 'yt-dlp took too long to answer.', { hint: 'Check your connection and try again.', details: r.stderr });
  if (r.code !== 0) throw fromYtdlp(r.stderr);
  try {
    return { info: JSON.parse(r.stdout), stderr: r.stderr };
  } catch {
    throw new AppError('failed', 'yt-dlp returned something unexpected.', { details: `${r.stderr}\n${r.stdout.slice(0, 4000)}` });
  }
}

// A link can hold several videos: an album page, or an Instagram carousel, which
// comes back as a playlist even with --no-playlist. The first video is used.
function pickVideo(info, target, details) {
  if (info._type !== 'playlist') {
    if (info.formats?.length) return { entry: info, playlistItem: null, note: null };
    throw nothingFound(details);
  }
  const entries = (info.entries ?? []).filter(Boolean);
  const index = entries.findIndex((e) => e.formats?.length);
  if (index < 0) throw new AppError('unavailable', 'This post has no video in it.', { details });

  let note = null;
  if (entries.length > 1)
    note = target.kind === 'other'
      ? "This link has several videos. Showing the first one; for another, paste that video's own link."
      : `This post has ${entries.length} items. Showing item ${index + 1}, the first video.`;
  return { entry: entries[index], playlistItem: index + 1, note };
}

const nothingFound = (details) =>
  new AppError('unavailable', 'No downloadable video or audio found.', { hint: 'The post may be a photo, or yt-dlp may need updating.', details });

function thumbnailUrls(info) {
  const urls = [info.thumbnail, ...(info.thumbnails ?? []).map((t) => t.url).reverse()].filter(Boolean);
  return [...new Set(urls)].slice(0, 5);
}

// ---------- ffprobe for "unknown" formats ----------

// Instagram lists its ready-made MP4s without codec, resolution or bitrate.
const needsProbe = (f) =>
  f.url &&
  /^https?$/.test(f.protocol ?? 'https') &&
  !/_dash$/.test(f.container ?? '') &&
  (f.vcodec == null || f.acodec == null || (!f.height && f.vcodec !== 'none'));

// Fills in the formats, and returns the duration if a probe found one: Instagram often omits it.
async function fillUnknownFormats(formats, signal) {
  if (!toolStatus().ffprobe.path) return null;
  const queue = formats.filter(needsProbe).slice(0, MAX_PROBES);
  let duration = null;
  const worker = async () => {
    for (let format = queue.shift(); format; format = queue.shift()) {
      try {
        const probe = await probeUrl(format.url, format.http_headers, signal);
        applyProbe(format, probe);
        duration ??= Number(probe.format?.duration) || null;
      } catch {
        signal?.throwIfAborted(); // otherwise the row just stays "Unknown"
      }
    }
  };
  await Promise.all(Array.from({ length: PROBES_AT_ONCE }, worker));
  return duration;
}

function applyProbe(format, probe) {
  const video = probe.streams?.find((s) => s.codec_type === 'video');
  const audio = probe.streams?.find((s) => s.codec_type === 'audio');
  const kbps = (rate) => Number(rate) / 1000 || undefined;
  const found = {
    vcodec: video?.codec_name ?? 'none',
    acodec: audio?.codec_name ?? 'none',
    width: video?.width,
    height: video?.height,
    fps: fps(video?.avg_frame_rate) ?? undefined,
    abr: kbps(audio?.bit_rate),
    tbr: kbps(probe.format?.bit_rate),
    filesize: Number(probe.format?.size) || undefined,
    _probed: true,
  };
  for (const [key, value] of Object.entries(found)) if (value !== undefined) format[key] = value;
}

// "Get video": runs yt-dlp --dump-single-json, fills in unknown Instagram
// formats with ffprobe, and caches the result so downloads can refer to it.

import crypto from 'node:crypto';
import { AppError, fromYtdlp } from './errors.js';
import { buildRows, dedupeRows, explainBest, originalAudio, pairAudio, pickBest, pickMergeAudio, quickToConvert, recommend, simpleChoices, sortRows } from './formats.js';
import { fps, probeUrl } from './probe.js';
import { run, tools, ytdlpBaseArgs } from './tools.js';
import { normalizeUrl } from './urls.js';
import { mapLimit } from './util.js';

const TTL = 3 * 60 * 60 * 1000; // stream URLs expire after a few hours
const MAX_CACHED = 30;
const MAX_PROBES = 12;
const SITE_NAMES = { youtube: 'YouTube', instagram: 'Instagram' };
const cache = new Map();

export function getMedia(token) {
  const media = cache.get(token);
  if (!media || Date.now() - media.fetchedAt > TTL)
    throw new AppError('expired', 'This format list is out of date.', { hint: 'Get the video again.', status: 410 });
  return media;
}

export function requireYtdlp() {
  if (!tools.ytdlp.path)
    throw new AppError('ytdlp_missing', "yt-dlp isn't available.", {
      hint: 'Open Settings and choose Check for update to download it, or run "brew install yt-dlp".',
      status: 503,
    });
}

export async function fetchMedia(input) {
  const target = normalizeUrl(input);
  requireYtdlp();

  // A channel or album page on another site could list hundreds of videos.
  const scope = target.kind === 'other' ? ['--playlist-items', '1:10'] : [];
  const r = await run(tools.ytdlp.path, [...ytdlpBaseArgs(), '--dump-single-json', '--no-playlist', ...scope, '--', target.url], {
    timeout: 120_000,
  });
  if (r.timedOut) throw new AppError('network', 'yt-dlp took too long to answer.', { hint: 'Check your connection and try again.', details: r.stderr });
  if (r.code !== 0) throw fromYtdlp(r.stderr);

  let info;
  try {
    info = JSON.parse(r.stdout);
  } catch {
    throw new AppError('failed', 'yt-dlp returned something unexpected.', { details: `${r.stderr}\n${r.stdout.slice(0, 4000)}` });
  }

  // Instagram carousels come back as a playlist even with --no-playlist.
  let entry = info;
  let playlistItem = null;
  let note = null;
  if (info._type === 'playlist') {
    const entries = (info.entries ?? []).filter(Boolean);
    const i = entries.findIndex((e) => e.formats?.length);
    if (i < 0) throw new AppError('unavailable', 'This post has no video in it.', { details: r.stderr });
    entry = entries[i];
    playlistItem = i + 1;
    if (entries.length > 1)
      note = target.kind === 'other'
        ? "This link has several videos. Showing the first one; for another, paste that video's own link."
        : `This post has ${entries.length} items. Showing item ${i + 1}, the first video.`;
  }

  const formats = entry.formats ?? [];
  if (!formats.length)
    throw new AppError('unavailable', 'No downloadable video or audio found.', {
      hint: 'The post may be a photo, or yt-dlp may need updating.',
      details: r.stderr,
    });

  const probed = await fillUnknownFormats(formats, target.url, playlistItem);
  const duration = entry.duration ?? info.duration ?? formats.find((f) => f._duration)?._duration ?? null;
  const rows = dedupeRows(sortRows(buildRows(formats, duration)));
  const mergeAudio = pickMergeAudio(entry, rows);
  for (const row of rows) Object.assign(row, pairAudio(row, mergeAudio, rows));
  const { best } = pickBest(entry, rows);
  const audio = rows.find((r) => r.id === best?.audioId) ?? null;
  const choices = simpleChoices(rows, best?.id).map((c) => ({ ...c, convert: !c.plays && quickToConvert(c, duration) }));

  const media = {
    token: crypto.randomUUID(),
    fetchedAt: Date.now(),
    url: target.url,
    site: target.site,
    siteName: SITE_NAMES[target.site] ?? entry.webpage_url_domain ?? target.site,
    kind: target.kind,
    mediaId: `${target.site}:${entry.id ?? target.id}`,
    title: entry.title ?? info.title ?? 'Untitled',
    uploader: entry.uploader ?? entry.channel ?? info.uploader ?? entry.uploader_id ?? null,
    handle: entry.channel && entry.channel !== entry.uploader ? entry.channel : (entry.uploader_id ?? null),
    duration,
    uploadDate: uploadDate(entry) ?? uploadDate(info),
    live: entry.live_status === 'is_live',
    playlistItem,
    note,
    rows,
    bestId: best?.id ?? null,
    choices,
    recommendedId: recommend(choices, duration),
    originalAudio: originalAudio(mergeAudio),
    explanation: explainBest(best, audio, rows),
    probed,
    warnings: r.stderr
      .split('\n')
      .filter((l) => l.startsWith('WARNING:'))
      .slice(0, 10),
    // Server-side only: direct stream URLs, used to grab frames without a full download.
    streams: new Map(formats.filter((f) => f.url).map((f) => [String(f.format_id), { url: f.url, headers: f.http_headers ?? {} }])),
    thumbnails: thumbnailCandidates(entry),
  };

  cache.set(media.token, media);
  for (const key of [...cache.keys()].slice(0, Math.max(0, cache.size - MAX_CACHED))) cache.delete(key);
  return clientView(media);
}

export function clientView(media) {
  const { streams, thumbnails, ...rest } = media;
  return { ...rest, thumbnailUrl: thumbnails.length ? `/api/thumb/${media.token}` : null };
}

function uploadDate(i) {
  if (/^\d{8}$/.test(i.upload_date ?? '')) return `${i.upload_date.slice(0, 4)}-${i.upload_date.slice(4, 6)}-${i.upload_date.slice(6)}`;
  if (i.timestamp) return new Date(i.timestamp * 1000).toISOString().slice(0, 10);
  return null;
}

function thumbnailCandidates(info) {
  const urls = [info.thumbnail, ...(info.thumbnails ?? []).map((t) => t.url).reverse()].filter(Boolean);
  return [...new Set(urls)].slice(0, 5);
}

// ---------- ffprobe for "unknown" formats ----------

// Instagram lists its progressive MP4s without codec, resolution or bitrate.
const needsProbe = (f) =>
  /^https?$/.test(f.protocol ?? 'https') &&
  !/_dash$/.test(f.container ?? '') &&
  (f.vcodec == null || f.acodec == null || (!f.height && f.vcodec !== 'none'));

async function fillUnknownFormats(formats, pageUrl, playlistItem) {
  if (!tools.ffprobe.path) return 0;
  const targets = formats.filter(needsProbe).slice(0, MAX_PROBES);
  let filled = 0;
  await mapLimit(targets, 4, async (f) => {
    try {
      const url = f.url ?? (await directUrl(pageUrl, f.format_id, playlistItem));
      applyProbe(f, await probeUrl(url, f.http_headers));
      filled++;
    } catch (err) {
      f._probeError = String(err.message).slice(0, 300);
    }
  });
  return filled;
}

// Same as `yt-dlp -g -f <id> <url>`; only needed if the JSON lacks a direct URL.
async function directUrl(pageUrl, formatId, playlistItem) {
  const scope = playlistItem ? ['--playlist-items', String(playlistItem)] : ['--no-playlist'];
  const r = await run(tools.ytdlp.path, [...ytdlpBaseArgs(), '-g', '-f', String(formatId), ...scope, '--', pageUrl], { timeout: 60_000 });
  const url = r.stdout.split('\n').find((l) => /^https?:\/\//.test(l));
  if (r.code !== 0 || !url) throw new Error('could not resolve a direct URL');
  return url.trim();
}

function applyProbe(f, probe) {
  const v = probe.streams?.find((s) => s.codec_type === 'video');
  const a = probe.streams?.find((s) => s.codec_type === 'audio');
  f.vcodec = v ? v.codec_name : 'none';
  f.acodec = a ? a.codec_name : 'none';
  if (v) {
    f.width = v.width ?? f.width;
    f.height = v.height ?? f.height;
    f.fps = fps(v.avg_frame_rate) ?? f.fps;
    if (Number(v.bit_rate)) f.vbr = Number(v.bit_rate) / 1000;
  }
  if (a && Number(a.bit_rate)) f.abr = Number(a.bit_rate) / 1000;
  if (Number(probe.format?.bit_rate)) f.tbr = Number(probe.format.bit_rate) / 1000;
  if (Number(probe.format?.size) > 0) f.filesize = Number(probe.format.size);
  if (Number(probe.format?.duration) > 0) f._duration = Number(probe.format.duration); // Instagram often omits it
  f._probed = true;
}

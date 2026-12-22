// ffprobe helpers: probe a downloaded file or a direct stream URL, and turn the
// result into one readable line.

import { AppError } from './errors.js';
import { run, tools } from './tools.js';
import { codecName, formatBitrate, formatBytes, formatDuration } from './util.js';

const ENTRIES = [
  'format=format_name,duration,size,bit_rate',
  'stream=index,codec_type,codec_name,profile,width,height,pix_fmt,avg_frame_rate,bit_rate,sample_rate,channels,color_transfer',
  'stream_disposition=attached_pic',
].join(':');

async function ffprobe(input, extra = [], timeout = 30_000) {
  if (!tools.ffprobe.path) throw new AppError('ffmpeg_missing', "ffprobe isn't installed.", { hint: 'Run "brew install ffmpeg".' });
  const r = await run(tools.ffprobe.path, ['-v', 'error', ...extra, '-show_entries', ENTRIES, '-of', 'json', input], { timeout });
  if (r.timedOut) throw new Error('ffprobe timed out');
  if (r.code !== 0) throw new Error(r.stderr.trim() || `ffprobe exited with code ${r.code}`);
  return JSON.parse(r.stdout);
}

export const probeFile = (file) => ffprobe(file);

// ffmpeg/ffprobe input options that send the same headers yt-dlp would, since
// some CDNs check them.
export function httpArgs(headers = {}) {
  const args = ['-rw_timeout', '15000000'];
  const userAgent = Object.entries(headers).find(([k]) => k.toLowerCase() === 'user-agent')?.[1];
  if (userAgent) args.push('-user_agent', userAgent);
  const rest = Object.entries(headers)
    .filter(([k]) => k.toLowerCase() !== 'user-agent')
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('');
  if (rest) args.push('-headers', rest);
  return args;
}

export const probeUrl = (url, headers) => ffprobe(url, httpArgs(headers), 25_000);

export function fps(rate) {
  const [n, d] = String(rate ?? '').split('/').map(Number);
  if (!n || !d) return null;
  return Math.round((n / d) * 100) / 100;
}

export const videoStream = (probe) =>
  probe?.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) ?? null;
export const audioStream = (probe) => probe?.streams?.find((s) => s.codec_type === 'audio') ?? null;

// "1920×1080 · H.264 (High) · 30 fps · AAC 192 kbps · 5.2 Mbps · 45.6 MB"
export function summarize(probe) {
  const v = videoStream(probe);
  const a = audioStream(probe);
  const f = probe?.format ?? {};
  const size = Number(f.size) || null;
  const bitrate = Number(f.bit_rate) / 1000 || null;
  const isImage = /image2|_pipe$/.test(f.format_name ?? '');

  const parts = [];
  if (v) {
    parts.push(`${v.width}×${v.height}`);
    parts.push(isImage ? codecName(v.codec_name) : `${codecName(v.codec_name)}${v.profile ? ` (${v.profile})` : ''}`);
    if (!isImage && fps(v.avg_frame_rate)) parts.push(`${fps(v.avg_frame_rate)} fps`);
    if (v.color_transfer === 'smpte2084' || v.color_transfer === 'arib-std-b67') parts.push('HDR');
  }
  if (a) {
    const abr = Number(a.bit_rate) / 1000 || (!v ? bitrate : null);
    parts.push([codecName(a.codec_name), formatBitrate(abr)].filter(Boolean).join(' '));
    if (!v && a.sample_rate) parts.push(`${Number(a.sample_rate) / 1000} kHz${a.channels === 2 ? ' stereo' : a.channels === 1 ? ' mono' : ''}`);
  }
  if (!isImage && Number(f.duration)) parts.push(formatDuration(Number(f.duration)));
  if (v && a && bitrate) parts.push(formatBitrate(bitrate));
  if (size) parts.push(formatBytes(size));

  return {
    text: parts.filter(Boolean).join(' · '),
    width: v?.width ?? null,
    height: v?.height ?? null,
    vcodec: v ? codecName(v.codec_name) : null,
    acodec: a ? codecName(a.codec_name) : null,
    bitrate,
    size,
    duration: Number(f.duration) || null,
  };
}

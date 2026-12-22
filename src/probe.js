// ffprobe helpers: probe a downloaded file or a direct stream URL, and turn the
// result into one readable line.

import { formatBitrate, formatBytes, formatDuration, joined } from '../shared/format.js';
import { codecName } from './codecs.js';
import { run } from './process.js';
import { requireTool } from './tools.js';

const ENTRIES = [
  'format=format_name,duration,size,bit_rate',
  'stream=index,codec_type,codec_name,profile,width,height,pix_fmt,avg_frame_rate,bit_rate,sample_rate,channels,color_transfer',
  'stream_disposition=attached_pic',
].join(':');

/**
 * @param {string} input   A file or a direct link
 * @param {{ extra?: string[], signal?: AbortSignal }} [options]
 */
async function ffprobe(input, { extra = [], signal } = {}) {
  const args = ['-v', 'error', ...extra, '-show_entries', ENTRIES, '-of', 'json', input];
  const r = await run(requireTool('ffprobe'), args, { timeout: 30_000, signal });
  if (r.timedOut) throw new Error('ffprobe timed out');
  if (r.code !== 0) throw new Error(r.stderr.trim() || `ffprobe exited with code ${r.code}`);
  return JSON.parse(r.stdout);
}

export const probeFile = (file, signal) => ffprobe(file, { signal });
export const probeUrl = (url, headers, signal) => ffprobe(url, { extra: httpArgs(headers), signal });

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

export function fps(rate) {
  const [n, d] = String(rate ?? '').split('/').map(Number);
  if (!n || !d) return null;
  return Math.round((n / d) * 100) / 100;
}

export const videoStream = (probe) =>
  probe.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) ?? null;
export const audioStream = (probe) => probe.streams?.find((s) => s.codec_type === 'audio') ?? null;

// "1920×1080 · H.264 (High) · 30 fps · AAC 192 kbps · 1:23 · 5.2 Mbps · 45.6 MB"
export function summarize(probe) {
  const video = videoStream(probe);
  const audio = audioStream(probe);
  const format = probe.format ?? {};
  const size = formatBytes(Number(format.size));
  if (/image2|_pipe$/.test(format.format_name ?? '')) return joined(...(video ? [dimensions(video), codecName(video.codec_name)] : []), size);

  const kbps = Number(format.bit_rate) / 1000;
  return joined(
    ...(video ? describeVideo(video) : []),
    ...(audio ? describeAudio(audio, video ? null : kbps) : []),
    formatDuration(Number(format.duration) || NaN),
    video && audio && formatBitrate(kbps),
    size);
}

const dimensions = (video) => `${video.width}×${video.height}`;

function describeVideo(video) {
  const rate = fps(video.avg_frame_rate);
  const isHdr = ['smpte2084', 'arib-std-b67'].includes(video.color_transfer);
  return [dimensions(video), `${codecName(video.codec_name)}${video.profile ? ` (${video.profile})` : ''}`, rate && `${rate} fps`, isHdr && 'HDR'];
}

// An audio file's own bitrate stands in for the stream's, which Opus doesn't state.
function describeAudio(audio, fileKbps) {
  const rate = formatBitrate(Number(audio.bit_rate) / 1000 || fileKbps);
  const channels = { 1: ' mono', 2: ' stereo' }[audio.channels] ?? '';
  return [[codecName(audio.codec_name), rate].filter(Boolean).join(' '), fileKbps !== null && audio.sample_rate && `${Number(audio.sample_rate) / 1000} kHz${channels}`];
}

// The ffmpeg half of a download: converting to H.264, and saving a single frame.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppError } from './errors.js';
import { safeName } from './files.js';
import { audioStream, httpArgs, probeFile, videoStream } from './probe.js';
import { run } from './process.js';
import { requireTool } from './tools.js';

const QUIET = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
// At the same CRF, veryfast is about four times quicker than slow, with no visible difference.
const TO_H264 = ['-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'];
const TO_AAC = ['-c:a', 'aac', '-b:a', '192k'];

/**
 * Makes an MP4 that plays anywhere. Streams that already fit are copied, not re-encoded.
 * @param {string} input
 * @param {{ dir: string, signal: AbortSignal, report: (progress: object) => void }} context
 */
export async function toH264(input, { dir, signal, report }) {
  const probe = await probeFile(input, signal);
  const video = videoStream(probe);
  const audio = audioStream(probe);
  if (!video) throw new AppError('failed', 'The download has no video track to convert.');
  const videoFits = video.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(video.pix_fmt);
  const audioFits = !audio || audio.codec_name === 'aac';
  const duration = Number(probe.format?.duration) || null;

  const output = path.join(dir, `${addTag(path.basename(input, path.extname(input)), 'H.264')}.mp4`);
  report({ stage: videoFits && audioFits ? 'Making a fast-start MP4' : 'Converting to H.264', percent: 0, speed: null, eta: null });

  const args = [
    ...QUIET,
    '-i', input,
    '-map', '0:v:0', ...(videoFits ? ['-c:v', 'copy'] : TO_H264),
    ...(audio ? ['-map', '0:a:0', ...(audioFits ? ['-c:a', 'copy'] : TO_AAC)] : []),
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats',
    output,
  ];
  const onLine = (line) => {
    const time = /^out_time_us=(\d+)/.exec(line)?.[1];
    if (time && duration) report({ percent: Math.min(99.9, (Number(time) / 1e6 / duration) * 100) });
  };
  const r = await run(requireTool('ffmpeg'), args, { signal, onLine });
  if (r.code !== 0) throw new AppError('convert_failed', 'Converting to H.264 failed.', { hint: 'Check that your disk has enough free space.', details: r.stderr });
  await fsp.unlink(input).catch(() => {}); // the staging folder goes anyway
  return output;
}

// "Title [1920x1080]" → "Title [1920x1080 H.264]"
const addTag = (name, tag) => (name.endsWith(']') ? `${name.slice(0, -1)} ${tag}]` : `${name} [${tag}]`);

/**
 * A direct link to one format.
 * @typedef {{ url: string, headers: Record<string, string>, availableAt: number }} Stream
 */

/**
 * @param {{ file: string } | Stream} source
 * @param {{ name: string, seconds: number }} frame
 * @param {{ dir: string, signal: AbortSignal }} context
 */
export async function grabFrame(source, { name, seconds }, { dir, signal }) {
  const output = path.join(dir, `${safeName(name).slice(0, 150)} [frame ${seconds}s].jpg`);
  const isFile = 'file' in source;
  // YouTube refuses a new link for its first few seconds, and says until when.
  if (!isFile) await sleep(Math.max(0, source.availableAt * 1000 - Date.now()), null, { signal });
  const input = isFile ? ['-ss', String(seconds), '-i', source.file] : [...httpArgs(source.headers), '-ss', String(seconds), '-i', source.url];
  const r = await run(requireTool('ffmpeg'), [...QUIET, ...input, '-frames:v', '1', '-q:v', '2', '-update', '1', output], { signal });
  if (r.code !== 0 || !fs.existsSync(output))
    throw new AppError('frame_failed', "Couldn't grab that frame.", {
      hint: isFile ? 'Try a slightly earlier time.' : 'Download the video first, then try again.',
      details: r.stderr,
    });
  return output;
}

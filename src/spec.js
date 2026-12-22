// Checks what the page asked for, and turns it into a job description.

import { formatBitrate } from '../shared/format.js';
import { AppError } from './errors.js';
import { requireTool } from './tools.js';

const MP3_RATES = [320, 256, 192, 128];

/**
 * @typedef {object} Spec
 * @property {'format' | 'h264' | 'mp3' | 'audio' | 'thumbnail' | 'frame'} kind
 * @property {string} label    What the downloads list calls it
 * @property {import('./formats.js').Row} [row]   For format and h264
 * @property {number} [kbps]      For mp3
 * @property {number} [seconds]   For frame
 */

/**
 * @param {import('./media.js').Media} media
 * @param {Record<string, unknown>} request
 * @returns {Spec}
 */
export function parseSpec(media, request) {
  const spec = describe(media, request);
  // A stream that already has everything in it is saved as it is.
  if (spec.kind !== 'format' || spec.row.group === 'video') requireTool('ffmpeg');
  if (spec.kind !== 'frame') requireTool('ytdlp');
  return spec;
}

/**
 * @param {import('./media.js').Media} media
 * @param {Record<string, unknown>} request
 * @returns {Spec}
 */
function describe(media, { kind, ...options }) {
  switch (kind) {
    case 'format': {
      const row = findRow(media, options.formatId);
      return { kind, row, label: formatLabel(row) };
    }
    case 'h264': {
      const row = findRow(media, options.formatId);
      return { kind, row, label: `${row.quality ?? 'Video'} MP4, converted to H.264` };
    }
    case 'mp3': {
      const kbps = Number(options.kbps);
      if (!MP3_RATES.includes(kbps)) throw new AppError('invalid', 'Pick 320, 256, 192 or 128 kbps.');
      return { kind, kbps, label: `MP3 ${kbps} kbps` };
    }
    case 'audio':
      return { kind, label: 'Original audio' };
    case 'thumbnail':
      return { kind, label: 'Thumbnail' };
    case 'frame': {
      const seconds = parseSeconds(options.seconds, media.duration);
      return { kind, seconds, label: `Frame at ${seconds}s` };
    }
    default:
      throw new AppError('invalid', 'Unknown download type.');
  }
}

function findRow(media, id) {
  const row = media.rows.find((r) => r.id === String(id));
  if (!row) throw new AppError('format', "That format isn't in the list.", { hint: 'Get the video again.' });
  return row;
}

function formatLabel(row) {
  if (row.group === 'audio') return ['Audio', row.acodecName, formatBitrate(row.abr || row.tbr)].filter(Boolean).join(' ');
  return `${row.quality ?? 'Video'} ${row.saveExt.toUpperCase()}`;
}

function parseSeconds(input, duration) {
  const seconds = Number(input);
  if (!Number.isFinite(seconds) || seconds < 0) throw new AppError('invalid', 'Enter a time in seconds, like 12 or 3.5.');
  if (duration && seconds > duration) throw new AppError('invalid', `The video is only ${Math.floor(duration)} seconds long.`);
  return seconds;
}

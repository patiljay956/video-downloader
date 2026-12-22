// Turns yt-dlp's format list into table rows, finds the best option and
// explains in plain words why it is the best.

import { formatBitrate } from '../shared/format.js';
import { codecName } from './codecs.js';

/**
 * One line of the format table.
 * @typedef {object} Row
 * @property {string} id               yt-dlp's format ID
 * @property {string[]} sameAs         IDs of identical copies that were folded into this row
 * @property {'av' | 'video' | 'audio'} group   Both in one file, video only, or audio only
 * @property {string | null} quality   "1080p"
 * @property {string | null} audioId   For video-only rows: the audio it gets merged with
 * @property {string} saveExt          The type of file you end up with
 */

/**
 * One line of the short list: the best row at a given quality.
 * @typedef {object} Choice
 * @property {string} id
 * @property {string} quality
 * @property {string} ext
 * @property {boolean} plays     Plays on phones, in QuickTime and on TVs as it is
 * @property {boolean} convert   Whether converting is suggested
 */

// Rough ranking of how much picture a codec fits into each megabit.
const EFFICIENCY = { 'H.264': 1, VP8: 1, 'H.265': 2, VP9: 2, AV1: 3 };
// Codecs yt-dlp will put in an MP4 when merging; anything else becomes MKV.
const MP4_VIDEO = ['H.264', 'H.265', 'AV1'];
const MP4_AUDIO = ['AAC', 'E-AC-3'];
const MP4_FILES = ['mp4', 'm4a', 'm4v', 'mov'];
const EXTRACT_EXT = { Opus: 'opus', AAC: 'm4a', Vorbis: 'ogg', MP3: 'mp3', FLAC: 'flac' };

const isDownloadable = (f) =>
  f.format_id &&
  f.ext !== 'mhtml' &&
  !/storyboard/i.test(f.format_note ?? '') &&
  !f.has_drm &&
  !(f.vcodec === 'none' && f.acodec === 'none');

function delivery(f) {
  const protocol = f.protocol ?? '';
  if (protocol.includes('m3u8')) return 'HLS';
  if (protocol.includes('dash') || /_dash$/.test(f.container ?? '')) return 'DASH';
  return 'progressive';
}

// Named the way video sites do it: 1920×804 widescreen and 1080×1920 vertical are both 1080p.
const STANDARD = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144];
const qualityLabel = (w, h) => {
  const lines = w && h ? Math.max(Math.min(w, h), Math.round((Math.max(w, h) * 9) / 16)) : h;
  if (!lines) return null;
  return `${STANDARD.find((s) => Math.abs(s - lines) <= s * 0.02) ?? lines}p`;
};

/**
 * Everything the page needs in order to offer a choice.
 * @param {object} info   yt-dlp's entry for one video, with its `formats`
 * @param {number | null} duration
 */
export function describeFormats(info, duration) {
  const rows = dedupeRows(sortRows(buildRows(info.formats, duration)));
  const mergeAudio = pickMergeAudio(info, rows);
  for (const row of rows) Object.assign(row, pairAudio(row, mergeAudio, rows));
  const best = pickBest(info, rows);
  const choices = simpleChoices(rows, best?.id).map((c) => ({ ...c, convert: !c.plays && quickToConvert(c, duration) }));
  return {
    rows,
    bestId: best?.id ?? null,
    explanation: explainBest(best, rows),
    choices,
    recommendedId: recommend(choices, duration),
    originalAudio: originalAudio(mergeAudio),
  };
}

function buildRows(formats, duration) {
  return formats.filter(isDownloadable).map((f) => {
    // A missing codec means "unknown", which is different from "none".
    const hasVideo = f.vcodec != null ? f.vcodec !== 'none' : Boolean(f.width || f.height);
    const hasAudio = f.acodec != null ? f.acodec !== 'none' : hasVideo ? null : true;
    const group = !hasVideo ? 'audio' : hasAudio === false ? 'video' : 'av';
    const w = f.width ?? null;
    const h = f.height ?? null;

    let size = f.filesize ?? null;
    let sizeApprox = false;
    if (!size && f.filesize_approx) [size, sizeApprox] = [f.filesize_approx, true];
    if (!size && f.tbr && duration) [size, sizeApprox] = [Math.round(f.tbr * 125 * duration), true];

    return {
      id: String(f.format_id),
      group,
      ext: f.ext ?? null,
      delivery: delivery(f),
      width: w,
      height: h,
      pixels: w && h ? w * h : h ? (h * h * 16) / 9 : 0,
      quality: hasVideo ? qualityLabel(w, h) : null,
      fps: hasVideo && f.fps ? Math.round(f.fps * 100) / 100 : null,
      vcodec: hasVideo ? (f.vcodec ?? null) : null,
      vcodecName: hasVideo ? codecName(f.vcodec) : null,
      acodec: hasAudio ? (f.acodec ?? null) : null,
      acodecName: hasAudio ? codecName(f.acodec) : null,
      audioUnknown: hasAudio === null,
      tbr: f.tbr || null,
      abr: f.abr || null,
      size,
      sizeApprox,
      hdr: f.dynamic_range && f.dynamic_range !== 'SDR' ? f.dynamic_range : null,
      drc: /drc/i.test(f.format_id),
      language: f.language ?? null,
      probed: Boolean(f._probed),
    };
  });
}

const audioRate = (r) => r.abr || r.tbr || 0;

// Resolution first, then bitrate, highest first.
function sortRows(rows) {
  return [...rows].sort((a, b) => {
    if (a.group === 'audio' && b.group === 'audio') return audioRate(b) - audioRate(a);
    return b.pixels - a.pixels || (b.tbr ?? 0) - (a.tbr ?? 0);
  });
}

// Instagram often lists the very same MP4 several times under different URLs.
// Rows that ffprobe showed to be byte-for-byte the same size and shape collapse
// into one, remembering the other format IDs.
function dedupeRows(rows) {
  const seen = new Map();
  const out = [];
  for (const row of rows) {
    const key = row.probed && row.size && !row.sizeApprox ? [row.group, row.width, row.height, row.vcodec, row.acodec, row.size].join('|') : null;
    if (key && seen.has(key)) {
      seen.get(key).sameAs.push(row.id);
      continue;
    }
    const kept = { ...row, sameAs: [] };
    if (key) seen.set(key, kept);
    out.push(kept);
  }
  return out;
}

// Video + audio bitrate, for comparing a merged pair against a single file.
const totalRate = (video, audio) => (video?.tbr ?? 0) + (video?.group === 'video' ? (audio?.tbr ?? 0) : 0);

// How `a` (plus `audio` if it's video-only) compares with the ready-made file `b`.
function compare(a, audio, b) {
  if (a.pixels > b.pixels * 1.05) return { verdict: 'better', why: `more pixels (${dims(a)} vs ${dims(b)})` };
  if (b.pixels > a.pixels * 1.05) return { verdict: 'worse', why: `fewer pixels (${dims(a)} vs ${dims(b)})` };
  if (a.fps && b.fps && a.fps > b.fps + 1) return { verdict: 'better', why: `a higher frame rate (${a.fps} vs ${b.fps} fps)` };
  if (a.hdr && !b.hdr) return { verdict: 'better', why: `${a.hdr} instead of SDR` };
  if ((EFFICIENCY[a.vcodecName] ?? 0) > (EFFICIENCY[b.vcodecName] ?? 0))
    return { verdict: 'better', why: `the same resolution in ${a.vcodecName}, a more efficient codec than ${b.vcodecName ?? 'the other one'}` };
  const rateA = totalRate(a, audio);
  const rateB = b.tbr ?? 0;
  const rates = rateA && rateB ? ` (${formatBitrate(rateA)} vs ${formatBitrate(rateB)})` : '';
  if (rateA && rateB && rateA > rateB * 1.1) return { verdict: 'better', why: `a higher bitrate${rates}` };
  if (rateA && rateB && rateB > rateA * 1.1 && a.vcodecName === b.vcodecName) return { verdict: 'worse', why: `a lower bitrate${rates}` };
  return { verdict: 'equal', why: `same resolution and codec at about the same bitrate${rates}` };
}

// The audio stream that video-only rows are merged with: yt-dlp's own choice,
// or the highest bitrate if yt-dlp preferred a single ready-made file.
function pickMergeAudio(info, rows) {
  const id = info.requested_formats?.[1]?.format_id;
  const chosen = id != null && rows.find((r) => r.group === 'audio' && (r.id === String(id) || r.sameAs.includes(String(id))));
  return chosen || rows.find((r) => r.group === 'audio' && !r.drc) || rows.find((r) => r.group === 'audio') || null;
}

// Pairs a video-only row with its sound, and says what file comes out. MP4
// video gets MP4 audio in the same language, so the result can stay an MP4;
// anything else gets the best audio there is, which usually means an MKV.
function pairAudio(row, best, rows) {
  if (row.group !== 'video' || !best) return { audioId: null, saveExt: row.ext ?? 'mp4' };
  const fits = (a) => a.group === 'audio' && MP4_FILES.includes(a.ext) && MP4_AUDIO.includes(a.acodecName);
  let audio = best;
  if (MP4_FILES.includes(row.ext) && !fits(best)) {
    const same = rows.filter((a) => fits(a) && !a.drc && a.language === best.language);
    audio = same.find((a) => a.acodecName === 'AAC') ?? same[0] ?? best;
  }
  const bothMp4 = MP4_FILES.includes(row.ext) && fits(audio);
  const codecsFit = MP4_VIDEO.includes(row.vcodecName) && MP4_AUDIO.includes(audio.acodecName);
  return { audioId: audio.id, saveExt: bothMp4 || codecsFit ? 'mp4' : 'mkv' };
}

// Starts from yt-dlp's own ranking (what its default "bv*+ba/b" would pick),
// but switches to the ready-made file when that file is clearly better.
function pickBest(info, rows) {
  const requested = info.requested_formats ?? [];
  const ids = requested.length ? requested.map((f) => String(f.format_id)) : String(info.format_id ?? '').split('+');
  const find = (id) => rows.find((r) => r.id === id || r.sameAs.includes(id)) ?? null;
  let best = find(ids[0]) ?? rows.find((r) => r.group === 'av') ?? rows.find((r) => r.group === 'video') ?? rows[0] ?? null;
  const audio = (ids[1] && find(ids[1])) || rows.find((r) => r.group === 'audio');
  const ready = rows.find((r) => r.group === 'av' && r !== best);
  if (best?.group === 'video' && ready && compare(best, audio, ready).verdict === 'worse') best = ready;
  return best;
}

const dims = (r) => (r.width && r.height ? `${r.width}×${r.height}` : r.quality);
const ext = (r) => String(r.ext ?? '').toUpperCase();
const audioLabel = (r) => (r ? [r.acodecName ?? 'audio', formatBitrate(audioRate(r))].filter(Boolean).join(' ') : 'best audio');
const nameOf = (r) => `${[r.quality, r.vcodecName].filter(Boolean).join(' ')} (${r.delivery === 'progressive' ? `progressive ${ext(r)}` : r.delivery})`;
const theOther = (r) => `the ${r.quality ?? ''} ${r.delivery === 'progressive' ? 'progressive' : r.delivery} ${ext(r)}`.replace(/\s+/g, ' ');

function explainBest(best, rows) {
  if (!best) return null;
  if (best.group === 'audio') return `${audioLabel(best)} is the best audio stream. This link has no video formats.`;

  const sentences = [];
  if (best.group === 'av') {
    const topVideo = rows.find((r) => r.group === 'video');
    sentences.push(`${nameOf(best)} is the best option: it already holds video and audio, so it downloads as one file with nothing to merge.`);
    if (topVideo && topVideo.pixels <= best.pixels * 1.05) sentences.push('No video-only stream offers a higher resolution.');
  } else {
    const audio = rows.find((r) => r.id === best.audioId);
    const ready = rows.find((r) => r.group === 'av');
    const { verdict, why } = ready ? compare(best, audio, ready) : {};
    if (verdict === 'better') sentences.push(`${nameOf(best)} is higher quality than ${theOther(ready)}: ${why}.`);
    else if (verdict === 'equal') sentences.push(`${nameOf(best)} and ${theOther(ready)} are effectively the same quality: ${why}. Either is a fine choice.`);
    else sentences.push(`${nameOf(best)} is the highest-quality video stream.`);
    sentences.push(`It's video-only, so it gets merged with the audio (${audioLabel(audio)}) without re-encoding.`);
  }
  if (['VP9', 'AV1', 'H.265'].includes(best.vcodecName))
    sentences.push(`${best.vcodecName} may not play in some Safari and iOS versions; the main Download button can convert it.`);
  return sentences.join(' ');
}

// ---------- the short list ----------

const side = (r) => Number.parseInt(r.quality, 10) || 0;

// Will the finished file play on phones, in QuickTime and on TVs as it is?
function playsAnywhere(row, audio) {
  const sound = row.group === 'video' ? audio?.acodecName : row.acodecName;
  return row.vcodecName === 'H.264' && !row.hdr && row.saveExt === 'mp4' && (!sound || sound === 'AAC');
}

// One entry per resolution, so people choose a quality instead of a codec.
// Within a resolution: a file that plays anywhere wins, then smoother motion,
// then a direct file over a segmented stream, then bitrate.
function simpleChoices(rows, bestId) {
  const audioOf = (r) => rows.find((a) => a.id === r.audioId) ?? null;
  const groups = new Map();
  for (const r of rows) {
    if (r.group === 'audio') continue;
    const key = r.quality ?? 'Video';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const choices = [...groups].map(([quality, group]) => {
    const rank = (r) => [playsAnywhere(r, audioOf(r)), !r.hdr, r.fps ?? 0, r.id === bestId, r.saveExt === 'mp4', r.delivery !== 'HLS', r.tbr ?? 0].map(Number);
    const [r] = [...group].sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const i = x.findIndex((v, k) => v !== y[k]);
      return i < 0 ? 0 : y[i] - x[i];
    });
    const audio = audioOf(r);
    return {
      id: r.id,
      quality,
      fps: r.fps,
      codec: r.vcodecName,
      ext: r.saveExt,
      size: r.size ? r.size + (audio?.size ?? 0) : null,
      plays: playsAnywhere(r, audio),
    };
  });
  choices.sort((a, b) => side(b) - side(a));
  const useful = choices.filter((c) => side(c) >= 360);
  return (useful.length >= 3 ? useful : choices).slice(0, 5);
}

// 1080p is plenty for most screens. On a long video, a slightly smaller file
// that needs no conversion beats a slow conversion.
function recommend(choices, duration) {
  const upTo1080 = choices.filter((c) => side(c) <= 1080);
  const top = upTo1080[0] ?? choices.at(-1) ?? null;
  if (!top || top.plays || quickToConvert(top, duration)) return top?.id ?? null;
  return (upTo1080.find((c) => c.plays && side(c) >= 720) ?? top).id;
}

const quickToConvert = (choice, duration) => Boolean(duration) && duration <= 600 && side(choice) <= 1080;

// What "Original audio" will give you.
function originalAudio(row) {
  if (!row) return null;
  return { name: audioLabel(row), ext: EXTRACT_EXT[row.acodecName] ?? row.ext };
}

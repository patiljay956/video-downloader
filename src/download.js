// The yt-dlp half of a download: which arguments to pass, and what its output means.

import fsp from 'node:fs/promises';
import path from 'node:path';
import { AppError, fromYtdlp } from './errors.js';
import { run } from './process.js';
import { requireTool, ytdlpBaseArgs } from './tools.js';

// The page's file names: "Uploader - Title [1920x1080].mp4", cut to length by bytes.
const FILE_NAME = '%(uploader,channel,uploader_id|Unknown).80B - %(title|Untitled).150B';
const PROGRESS =
  'download:@@P %(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|' +
  '%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s|%(info.vcodec)s|%(info.acodec)s';
const POSTPROCESS = 'postprocess:@@PP %(progress.status)s|%(progress.postprocessor)s';
const INFO_FILE = '.info.json';

/**
 * Downloads into `dir` and returns the finished file.
 * @param {import('./media.js').Media} media
 * @param {import('./spec.js').Spec} spec
 * @param {{ dir: string, signal: AbortSignal, report: (progress: object) => void }} context
 */
export async function download(media, spec, { dir, signal, report }) {
  const infoFile = path.join(dir, INFO_FILE);
  await fsp.writeFile(infoFile, media.info, { mode: 0o600 }); // may hold sign-in cookies
  const attempt = (source) => {
    const read = progressReader(spec.kind);
    const onLine = (line) => {
      const progress = read(line);
      if (progress) report(progress);
    };
    return run(requireTool('ytdlp'), [...ytdlpArgs(spec, dir), ...source], { signal, onLine });
  };

  // Handing back what "Get video" found saves reading the page a second time,
  // about 10 seconds on YouTube. Links can expire though, so if that fails,
  // start from the page again.
  let r = await attempt(['--load-info-json', infoFile]);
  if (r.code !== 0) {
    const item = media.playlistItem ? ['--playlist-items', String(media.playlistItem)] : ['--no-playlist'];
    r = await attempt([...item, '--', media.url]);
  }
  if (r.code !== 0) throw fromYtdlp(r.stderr);

  const file = await findOutput(dir);
  if (!file) throw new AppError('failed', 'yt-dlp finished but produced no file.', { details: r.stderr });
  return file;
}

function ytdlpArgs(spec, dir) {
  const tag = { mp3: `MP3 ${spec.kbps}k`, audio: 'audio', thumbnail: 'thumbnail' }[spec.kind] ?? '%(resolution)s';
  return [
    ...ytdlpBaseArgs(),
    '--newline',
    '--no-mtime',
    '--no-overwrites',
    '--concurrent-fragments', '4',
    '--progress-template', PROGRESS,
    '--progress-template', POSTPROCESS,
    '-P', dir,
    '-o', `${FILE_NAME} [${tag}].%(ext)s`,
    ...selectionArgs(spec),
  ];
}

export function selectionArgs({ kind, row, kbps }) {
  switch (kind) {
    case 'mp3':
      return ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', `${kbps}K`,
        '--embed-thumbnail', '--convert-thumbnails', 'jpg', '--add-metadata'];
    case 'audio':
      // -x without --audio-format copies the stream out as it is (m4a or opus).
      return ['-f', 'ba/b', '-x', '--add-metadata'];
    case 'thumbnail':
      return ['--skip-download', '--write-thumbnail', '--convert-thumbnails', 'jpg'];
    default:
      return formatArgs(row);
  }
}

// Names the audio stream and container that the list promised, instead of
// letting yt-dlp choose again.
function formatArgs(row) {
  if (row.group !== 'video') return ['-f', row.id];
  if (!row.audioId) return ['-f', `${row.id}+ba/${row.id}`, '--merge-output-format', 'mp4/mkv'];
  return ['-f', `${row.id}+${row.audioId}/${row.id}+ba/${row.id}`, '--merge-output-format', row.saveExt];
}

// ---------- progress ----------

/** @type {[RegExp, string | ((kind: string) => string)][]} */
const STEPS = [
  [/Merger/, 'Merging video and audio'],
  [/ExtractAudio/, (kind) => (kind === 'mp3' ? 'Converting to MP3' : 'Extracting audio')],
  [/EmbedThumbnail/, 'Embedding cover art'],
  [/Metadata/, 'Writing metadata'],
  [/ThumbnailsConvertor/, 'Converting thumbnail'],
  [/Fixup/, 'Fixing up container'],
];

const number = (text) => (text === 'NA' || !Number.isFinite(Number(text)) ? null : Number(text));
const newStage = (stage) => ({ stage, percent: null, speed: null, eta: null });

// Returns a function that turns one line of yt-dlp output into progress, or null.
export function progressReader(kind) {
  let part = 0;
  let parts = 1;

  return (line) => {
    if (line.startsWith('@@P ')) {
      const [status, done, total, estimate, speed, eta, fragment, fragments, vcodec, acodec] = line.slice(4).split('|');
      const size = number(total) ?? number(estimate);
      const fraction = status === 'finished' ? 1 : size ? number(done) / size : number(fragments) ? number(fragment) / number(fragments) : null;
      const what = vcodec === 'none' ? ' audio' : acodec === 'none' ? ' video' : '';
      return {
        stage: `Downloading${what}${parts > 1 ? ` (${part || 1} of ${parts})` : ''}`,
        percent: fraction == null ? null : Math.min(100, fraction * 100),
        speed: number(speed),
        eta: number(eta),
      };
    }
    if (line.startsWith('@@PP ')) {
      const [status, processor] = line.slice(5).split('|');
      const step = status === 'started' && STEPS.find(([pattern]) => pattern.test(processor))?.[1];
      return step ? newStage(typeof step === 'function' ? step(kind) : step) : null;
    }
    const formats = /^\[info\] .*Downloading \d+ format\(s\): (\S+)/.exec(line);
    if (formats) parts = formats[1].split('+').length;
    else if (line.startsWith('[download] Destination:')) part = Math.min(part + 1, parts);
    else if (line.startsWith('[info] Writing video thumbnail')) return newStage('Saving thumbnail');
    return null;
  };
}

// ---------- the result ----------

const UNFINISHED = /\.(part|ytdl|temp|tmp)$|\.part-Frag|\.f[\w-]+\.\w+$/;

async function findOutput(dir) {
  const files = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.startsWith('.') || UNFINISHED.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    files.push({ file, size: (await fsp.stat(file)).size });
  }
  return files.sort((a, b) => b.size - a.size)[0]?.file ?? null;
}

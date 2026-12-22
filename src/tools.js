// Finds yt-dlp, ffmpeg and ffprobe, gets yt-dlp if it's missing, and keeps it up to date.

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { AppError, FFMPEG_MISSING } from './errors.js';
import { writeJson } from './files.js';
import { run } from './process.js';
import { getSettings } from './settings.js';
import { downloadRelease, isNewer, latestVersion } from './ytdlp-release.js';

const BIN_DIR = path.join(DATA_DIR, 'bin');
const OWN_YTDLP = path.join(BIN_DIR, 'yt-dlp');
const VERSION_CACHE = path.join(BIN_DIR, 'yt-dlp-version.json');
// Apps opened from Finder don't get Homebrew's folders in their PATH.
const EXTRA_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
const UPDATE_CHECK_EVERY = 12 * 60 * 60 * 1000;

const tools = {
  ytdlp: { path: null, version: null },
  ffmpeg: { path: null, version: null },
  ffprobe: { path: null, version: null },
};
let ffmpegLocation = null;

export const toolStatus = () => tools;

// The tool's path, or an error that says how to get the tool.
export function requireTool(name) {
  if (tools[name].path) return tools[name].path;
  if (name === 'ytdlp')
    throw new AppError('ytdlp_missing', "yt-dlp isn't available.", {
      hint: 'Open Settings and choose Check for update to download it, or run "brew install yt-dlp".',
      status: 503,
    });
  throw new AppError('ffmpeg_missing', FFMPEG_MISSING.message, { hint: FFMPEG_MISSING.hint, status: 503 });
}

export function ytdlpBaseArgs() {
  const args = ['--ignore-config', '--socket-timeout', '20'];
  // YouTube needs a JavaScript runtime for some formats. yt-dlp uses deno by
  // default; since 2025.11.12 it also accepts the Node that runs this app.
  if (isNewer(tools.ytdlp.version, '2025.11.11')) args.push('--js-runtimes', `node:${process.execPath}`);
  if (ffmpegLocation) args.push('--ffmpeg-location', ffmpegLocation);
  const { cookiesBrowser } = getSettings();
  if (cookiesBrowser) args.push('--cookies-from-browser', cookiesBrowser);
  return args;
}

export async function findTools() {
  await Promise.all([findYtdlp(), findFfmpeg('ffmpeg', 'ffmpeg-static'), findFfmpeg('ffprobe', 'ffprobe-static')]);
  ffmpegLocation = locateFfmpeg();
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function which(name) {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...EXTRA_DIRS].filter(Boolean);
  return dirs.map((dir) => path.join(dir, name)).find(isExecutable) ?? null;
}

async function firstLine(cmd, args) {
  try {
    const { code, stdout } = await run(cmd, args, { timeout: 60_000 });
    return code === 0 ? stdout.split('\n')[0].trim() : null;
  } catch {
    return null;
  }
}

// ---------- yt-dlp ----------

async function findYtdlp() {
  for (const file of [OWN_YTDLP, which('yt-dlp')]) {
    if (!file || !isExecutable(file)) continue;
    const version = await ytdlpVersion(file);
    if (version) return Object.assign(tools.ytdlp, { path: file, version });
  }
  console.log('  yt-dlp not found. Downloading it from GitHub into ./bin');
  try {
    await installYtdlp(await latestVersion());
  } catch (err) {
    console.warn(`  Couldn't download yt-dlp: ${err.message}`);
  }
}

// yt-dlp takes about 6 seconds just to say its version, because it unpacks
// itself on every run. So the answer is kept until the file changes.
async function ytdlpVersion(file) {
  const real = fs.realpathSync(file);
  const { mtimeMs, size } = fs.statSync(real);
  const cached = readJson(VERSION_CACHE);
  if (cached?.file === real && cached.mtimeMs === mtimeMs && cached.size === size) return cached.version;

  const version = await firstLine(file, ['--version']);
  if (version) {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    writeJson(VERSION_CACHE, { file: real, mtimeMs, size, version });
  }
  return version;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function installYtdlp(release) {
  const temporary = `${OWN_YTDLP}.download`;
  try {
    await downloadRelease(release, temporary);
    if (!(await firstLine(temporary, ['--version']))) throw new Error("The downloaded yt-dlp doesn't run on this computer.");
    fs.renameSync(temporary, OWN_YTDLP);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  Object.assign(tools.ytdlp, { path: OWN_YTDLP, version: await ytdlpVersion(OWN_YTDLP) });
}

// Puts the latest release into ./bin, where it takes priority over a Homebrew or pip copy.
let updating = null;
export function updateYtdlp() {
  updating ??= update().finally(() => (updating = null));
  return updating;
}

async function update() {
  const before = tools.ytdlp.version;
  try {
    const latest = await latestVersion();
    if (!before || isNewer(latest, before)) await installYtdlp(latest);
  } catch (err) {
    throw new AppError('update_failed', "Couldn't update yt-dlp.", { hint: 'Check your internet connection.', details: err.stack, status: 502 });
  }
  return { before, after: tools.ytdlp.version };
}

// Asks GitHub at most twice a day. Being offline is fine.
const lastCheck = { latest: null, at: 0 };
export async function checkForUpdate() {
  if (Date.now() - lastCheck.at > UPDATE_CHECK_EVERY) {
    const latest = await latestVersion().catch(() => null);
    if (latest) Object.assign(lastCheck, { latest, at: Date.now() });
  }
  const current = tools.ytdlp.version;
  return { current, latest: lastCheck.latest, updateAvailable: isNewer(lastCheck.latest, current) };
}

// ---------- ffmpeg ----------

async function findFfmpeg(name, fallbackPackage) {
  for (const locate of [() => which(name), () => packagedBinary(fallbackPackage)]) {
    const file = await locate();
    const line = file && isExecutable(file) && (await firstLine(file, ['-version']));
    if (line) return Object.assign(tools[name], { path: file, version: /version (\S+)/.exec(line)?.[1] ?? line });
  }
}

async function packagedBinary(name) {
  try {
    const { default: binary } = await import(name);
    return typeof binary === 'string' ? binary : binary?.path;
  } catch {
    return null; // optional dependency, not installed
  }
}

// yt-dlp wants one folder that holds both tools.
function locateFfmpeg() {
  const { ffmpeg, ffprobe } = tools;
  if (!ffmpeg.path || !ffprobe.path) return ffmpeg.path;
  if (path.dirname(ffmpeg.path) === path.dirname(ffprobe.path)) return path.dirname(ffmpeg.path);

  const dir = path.join(BIN_DIR, 'ffmpeg');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['ffmpeg', 'ffprobe']) {
    const link = path.join(dir, name);
    fs.rmSync(link, { force: true });
    fs.symlinkSync(tools[name].path, link);
  }
  return dir;
}

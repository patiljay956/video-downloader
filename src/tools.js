// Finds (or fetches) yt-dlp, ffmpeg and ffprobe, and runs child processes.
// Every spawn passes an argument array with no shell, so URLs and titles are
// never interpreted as shell syntax.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import YTDlpWrapPkg from 'yt-dlp-wrap';
import { getSettings, ROOT } from './settings.js';

const YTDlpWrap = YTDlpWrapPkg.default ?? YTDlpWrapPkg;

const BIN_DIR = path.join(ROOT, 'bin');
const LOCAL_YTDLP = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
// GUI-launched shells often miss Homebrew's folders, so look there too.
const EXTRA_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
// Standalone builds. yt-dlp-wrap's downloadFromGithub() fetches the plain
// "yt-dlp" zipapp, which needs Python, so we hand its downloader these instead.
const ASSETS = { darwin: 'yt-dlp_macos', linux: 'yt-dlp_linux', win32: 'yt-dlp.exe' };

export const tools = {
  ytdlp: { path: null, version: null, source: null },
  ffmpeg: { path: null, version: null, source: null },
  ffprobe: { path: null, version: null, source: null },
  ffmpegLocation: null,
  jsRuntimeArgs: [],
};

export function run(cmd, args, { timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    let timedOut = false;
    const timer = timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, timeout)
      : null;
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
  });
}

function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function which(name) {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...EXTRA_DIRS];
  for (const dir of dirs) {
    if (!dir || path.resolve(dir) === BIN_DIR) continue;
    const p = path.join(dir, name);
    if (isExecutable(p)) return p;
  }
  return null;
}

async function firstLine(cmd, args) {
  try {
    const r = await run(cmd, args, { timeout: 60_000 });
    return r.code === 0 ? r.stdout.split('\n')[0].trim() : null;
  } catch {
    return null;
  }
}

// ---------- yt-dlp ----------

async function downloadYtdlp(log) {
  const asset = ASSETS[process.platform] ?? 'yt-dlp';
  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
  log(`Downloading ${asset} from GitHub into ./bin …`);
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const tmp = `${LOCAL_YTDLP}.download`;
  await YTDlpWrap.downloadFile(url, tmp);
  fs.chmodSync(tmp, 0o755);
  const version = await firstLine(tmp, ['--version']);
  if (!version) {
    fs.rmSync(tmp, { force: true });
    throw new Error('The downloaded yt-dlp binary would not run.');
  }
  fs.renameSync(tmp, LOCAL_YTDLP);
  Object.assign(tools.ytdlp, { path: LOCAL_YTDLP, version, source: 'bundled' });
  log(`yt-dlp ${version} saved to ${LOCAL_YTDLP}`);
}

async function findYtdlp(log) {
  const candidates = [];
  if (isExecutable(LOCAL_YTDLP)) candidates.push([LOCAL_YTDLP, 'bundled']);
  const system = which('yt-dlp');
  if (system) candidates.push([system, 'system']);
  for (const [p, source] of candidates) {
    const version = await firstLine(p, ['--version']);
    if (version) {
      Object.assign(tools.ytdlp, { path: p, version, source });
      return;
    }
  }
  log('yt-dlp not found.');
  await downloadYtdlp(log);
}

function detectJsRuntimeSupport() {
  // YouTube needs a JavaScript runtime for some formats. yt-dlp uses deno by
  // default; since 2025.11.12 it also accepts the Node binary that runs this app.
  tools.jsRuntimeArgs = isNewer(tools.ytdlp.version, '2025.11.11') ? ['--js-runtimes', `node:${process.execPath}`] : [];
}

async function latestRelease() {
  try {
    const [release] = await YTDlpWrap.getGithubReleases(1, 1);
    return release?.tag_name ?? null;
  } catch {
    return null;
  }
}

// "2026.12.12" vs "2026.10.26": compares the numbers part by part.
export function isNewer(a, b) {
  if (!a || !b) return false;
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff > 0; // NaN (an unusual version string) also ends up false
  }
  return false;
}

const CHECK_EVERY = 12 * 60 * 60 * 1000;
const lastCheck = { latest: null, at: 0, pending: null };

// Asks GitHub for the newest yt-dlp release at most twice a day. Being offline is fine.
export async function checkForUpdate() {
  if (Date.now() - lastCheck.at > CHECK_EVERY) {
    lastCheck.pending ??= Promise.race([latestRelease(), new Promise((r) => setTimeout(r, 10_000, null).unref())]).then((latest) => {
      if (latest) Object.assign(lastCheck, { latest, at: Date.now() });
      lastCheck.pending = null;
    });
    await lastCheck.pending;
  }
  const current = tools.ytdlp.version;
  return { current, latest: lastCheck.latest, updateAvailable: isNewer(lastCheck.latest, current) };
}

export async function updateYtdlp() {
  const lines = [];
  const log = (l) => lines.push(l);
  const before = tools.ytdlp.version;

  if (!tools.ytdlp.path) {
    await downloadYtdlp(log);
  } else {
    log(`$ ${path.basename(tools.ytdlp.path)} -U`);
    const r = await run(tools.ytdlp.path, ['-U'], { timeout: 300_000 });
    log(`${r.stdout}${r.stderr}`.trim());
    if (r.code !== 0) {
      // Homebrew and pip installs refuse -U. Fetch the standalone binary into
      // ./bin instead; it takes priority over the system copy from now on.
      const latest = await latestRelease();
      if (latest && latest === tools.ytdlp.version) log(`Already on the latest release (${latest}).`);
      else await downloadYtdlp(log);
    }
  }

  tools.ytdlp.version = (await firstLine(tools.ytdlp.path, ['--version'])) ?? tools.ytdlp.version;
  detectJsRuntimeSupport();
  return { before, after: tools.ytdlp.version, ...tools.ytdlp, log: lines.join('\n') };
}

// ---------- ffmpeg / ffprobe ----------

async function staticPath(pkg) {
  try {
    const mod = (await import(pkg)).default;
    return typeof mod === 'string' ? mod : (mod?.path ?? null);
  } catch {
    return null;
  }
}

async function findFfmpegTool(name, pkg) {
  const candidates = [
    [which(name), 'system'],
    [await staticPath(pkg), pkg],
  ];
  for (const [p, source] of candidates) {
    if (!p || !isExecutable(p)) continue;
    const line = await firstLine(p, ['-version']);
    if (line) {
      Object.assign(tools[name], { path: p, version: /version (\S+)/.exec(line)?.[1] ?? line, source });
      return;
    }
  }
}

function setFfmpegLocation() {
  const { ffmpeg, ffprobe } = tools;
  if (!ffmpeg.path) return;
  if (!ffprobe.path || path.dirname(ffmpeg.path) === path.dirname(ffprobe.path)) {
    tools.ffmpegLocation = ffprobe.path ? path.dirname(ffmpeg.path) : ffmpeg.path;
    return;
  }
  // ffmpeg-static and ffprobe-static live in different folders; yt-dlp wants
  // one folder holding both, so link them side by side.
  const dir = path.join(BIN_DIR, 'ffmpeg');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, target] of [['ffmpeg', ffmpeg.path], ['ffprobe', ffprobe.path]]) {
    const link = path.join(dir, name);
    fs.rmSync(link, { force: true });
    fs.symlinkSync(target, link);
  }
  tools.ffmpegLocation = dir;
}

// ---------- startup ----------

export async function checkTools(log = console.log) {
  const ffmpegReady = Promise.all([findFfmpegTool('ffmpeg', 'ffmpeg-static'), findFfmpegTool('ffprobe', 'ffprobe-static')]);
  try {
    await findYtdlp(log);
    detectJsRuntimeSupport();
    log(`yt-dlp  ${tools.ytdlp.version}  (${tools.ytdlp.path})`);
  } catch (err) {
    log(`yt-dlp  MISSING: ${err.message}. Use Settings → Check for update, or run "brew install yt-dlp".`);
  }

  await ffmpegReady;
  setFfmpegLocation();
  for (const name of ['ffmpeg', 'ffprobe']) {
    const t = tools[name];
    log(t.path ? `${name.padEnd(7)} ${t.version}  (${t.path})` : `${name.padEnd(7)} MISSING. Run "brew install ffmpeg".`);
  }
}

export function ytdlpBaseArgs() {
  const args = ['--ignore-config', '--socket-timeout', '20', ...tools.jsRuntimeArgs];
  if (tools.ffmpegLocation) args.push('--ffmpeg-location', tools.ffmpegLocation);
  const { cookiesBrowser } = getSettings();
  if (cookiesBrowser) args.push('--cookies-from-browser', cookiesBrowser);
  return args;
}

export function toolStatus() {
  return {
    ytdlp: { ...tools.ytdlp },
    ffmpeg: { ...tools.ffmpeg },
    ffprobe: { ...tools.ffprobe },
  };
}

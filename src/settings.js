// The two settings: the download folder, and which browser (if any) to read
// cookies from. Kept in settings.json.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { AppError } from './errors.js';
import { writeJson } from './files.js';

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const DEFAULT_DIR = process.env.DOWNLOAD_DIR || path.join(os.homedir(), 'Downloads', 'media-downloader');
const BROWSERS = ['chrome', 'safari', 'firefox'];

let settings = load();

function load() {
  try {
    return parse(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`Using the default settings, because settings.json can't be used: ${err.message}`);
    return parse();
  }
}

/** @param {{ downloadDir?: unknown, cookiesBrowser?: unknown }} [input] */
function parse({ downloadDir, cookiesBrowser } = {}) {
  return { downloadDir: parseDir(downloadDir), cookiesBrowser: parseBrowser(cookiesBrowser) };
}

function parseDir(input) {
  let dir = String(input ?? '').trim();
  if (!dir) return DEFAULT_DIR;
  if (dir === '~' || dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(1));
  if (!path.isAbsolute(dir)) throw new AppError('folder', 'Use a full folder path, like ~/Movies/Downloads.');
  return path.resolve(dir);
}

function parseBrowser(input) {
  const browser = String(input ?? '').toLowerCase();
  if (browser && !BROWSERS.includes(browser)) throw new AppError('invalid', `Unknown browser "${browser}".`);
  return browser;
}

export const getSettings = () => ({ ...settings });

export function updateSettings(patch) {
  const next = parse({ ...settings, ...patch });
  ensureDir(next.downloadDir);
  writeJson(SETTINGS_FILE, next);
  settings = next;
  return getSettings();
}

export function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (err) {
    const hint = err.code === 'EPERM'
      ? 'Allow Media Downloader (or Terminal) to use this folder in System Settings → Privacy & Security → Files and Folders.'
      : 'Pick a folder you own, like ~/Downloads/media-downloader.';
    throw new AppError('folder', `Can't write to ${dir}.`, { hint, details: err.message });
  }
}

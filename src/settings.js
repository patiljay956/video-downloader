// Settings live in ./settings.json next to the app: just the download folder and
// which browser (if any) to read cookies from.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './errors.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DIR = path.join(os.homedir(), 'Downloads', 'media-downloader');
export const BROWSERS = ['chrome', 'safari', 'firefox'];

const SETTINGS_FILE = path.join(ROOT, 'settings.json');
const DEFAULTS = { downloadDir: DEFAULT_DIR, cookiesBrowser: '' };

let settings = load();

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function getSettings() {
  return { ...settings };
}

export function updateSettings(patch = {}) {
  const next = { ...settings };
  if ('downloadDir' in patch) next.downloadDir = resolveDir(patch.downloadDir);
  if ('cookiesBrowser' in patch) {
    const browser = String(patch.cookiesBrowser ?? '').toLowerCase();
    if (browser && !BROWSERS.includes(browser)) throw new AppError('invalid', `Unknown browser "${browser}".`);
    next.cookiesBrowser = browser;
  }
  ensureDir(next.downloadDir);
  settings = next;
  fs.writeFileSync(SETTINGS_FILE, `${JSON.stringify(settings, null, 2)}\n`);
  return getSettings();
}

export function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (err) {
    throw new AppError('folder', `Can't write to ${dir}.`, { hint: 'Pick a folder you own, like ~/Downloads/media-downloader.', details: err.message });
  }
}

function resolveDir(input) {
  let dir = String(input ?? '').trim();
  if (!dir) return DEFAULT_DIR;
  if (dir === '~' || dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(1));
  if (!path.isAbsolute(dir)) throw new AppError('folder', 'Use a full folder path, like ~/Movies/Downloads.');
  return path.resolve(dir);
}

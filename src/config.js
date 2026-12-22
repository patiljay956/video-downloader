// Where things live, and the few environment variables the app reads.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Everything the app writes: settings.json, recent.json and bin/. The tests point it elsewhere.
export const DATA_DIR = path.resolve(process.env.DATA_DIR || ROOT);

export const PORT = Number(process.env.PORT) || 8765;
export const APP_URL = `http://localhost:${PORT}`;
export const OPEN_BROWSER = !process.argv.includes('--no-open') && !process.env.NO_OPEN;

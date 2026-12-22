// Where things live, and the few environment variables the app reads.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Everything the app writes: settings.json, recent.json and bin/. The tests point it elsewhere.
export const DATA_DIR = path.resolve(process.env.DATA_DIR || ROOT);

// Set in the Dockerfile. From inside a container the app can't open files on the
// computer it runs on, or use the sign-ins of its browsers.
export const IN_DOCKER = process.env.IN_DOCKER === '1';

export const PORT = Number(process.env.PORT) || 8765;
// Anything else lets other computers connect. In Docker that's needed, and compose.yaml keeps them out instead.
export const LISTEN_HOST = process.env.LISTEN_HOST || '127.0.0.1';
export const APP_URL = `http://localhost:${PORT}`;
export const OPEN_BROWSER = !process.argv.includes('--no-open') && !process.env.NO_OPEN;

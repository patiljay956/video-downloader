// Gets yt-dlp's official standalone build from GitHub and checks it against the
// published checksum before anything runs it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const REPO = 'https://github.com/yt-dlp/yt-dlp';
const LATEST = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const ASSET = 'yt-dlp_macos';

async function get(url, timeout) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res;
}

export async function latestVersion() {
  const release = await (await get(LATEST, 10_000)).json();
  return release.tag_name;
}

// Saves the build next to `target`; the caller tries it out, then moves it into place.
export async function downloadRelease(version, target) {
  const folder = `${REPO}/releases/download/${version}`;
  const sums = await (await get(`${folder}/SHA2-256SUMS`, 30_000)).text();
  const expected = sums.split('\n').map((line) => line.trim().split(/\s+/)).find(([, name]) => name === ASSET)?.[0];
  if (!expected) throw new Error(`No checksum is published for ${ASSET} ${version}.`);

  const file = Buffer.from(await (await get(`${folder}/${ASSET}`, 300_000)).arrayBuffer());
  const actual = crypto.createHash('sha256').update(file).digest('hex');
  if (actual !== expected) throw new Error(`The downloaded ${ASSET} doesn't match its published checksum.`);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, file, { mode: 0o755 });
}

// "2026.12.12" vs "2026.10.26": compares the numbers part by part.
export function isNewer(a, b) {
  if (!a || !b) return false;
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference) return difference > 0; // NaN (an unusual version string) also ends up false
  }
  return false;
}

// Gets yt-dlp's official standalone build from GitHub and checks it against the
// published checksum before anything runs it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const REPO = 'https://github.com/yt-dlp/yt-dlp';
// "musl" is the C library of Alpine Linux, which the Docker image is based on.
const ASSETS = {
  'darwin-arm64': 'yt-dlp_macos',
  'darwin-x64': 'yt-dlp_macos',
  'linux-arm64': 'yt-dlp_musllinux_aarch64',
  'linux-x64': 'yt-dlp_musllinux',
};

export const assetFor = (platform, arch) => ASSETS[`${platform}-${arch}`] ?? null;

async function get(url, timeout) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res;
}

// The "latest" page redirects to /releases/tag/<version>. GitHub's API says the
// same, but only answers 60 times an hour for everyone on one network.
export async function latestVersion() {
  const res = await fetch(`${REPO}/releases/latest`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  const version = /\/releases\/tag\/([\w.-]+)$/.exec(res.headers.get('location') ?? '')?.[1];
  if (!version) throw new Error(`GitHub didn't name the latest yt-dlp release (it answered ${res.status}).`);
  return version;
}

// Saves the build next to `target`; the caller tries it out, then moves it into place.
export async function downloadRelease(version, target) {
  const asset = assetFor(process.platform, process.arch);
  if (!asset) throw new Error(`There is no yt-dlp build for ${process.platform} ${process.arch}. Use Docker instead.`);
  const folder = `${REPO}/releases/download/${version}`;
  const sums = await (await get(`${folder}/SHA2-256SUMS`, 30_000)).text();
  const expected = sums.split('\n').map((line) => line.trim().split(/\s+/)).find(([, name]) => name === asset)?.[0];
  if (!expected) throw new Error(`No checksum is published for ${asset} ${version}.`);

  const file = Buffer.from(await (await get(`${folder}/${asset}`, 300_000)).arrayBuffer());
  const actual = crypto.createHash('sha256').update(file).digest('hex');
  if (actual !== expected) throw new Error(`The downloaded ${asset} doesn't match its published checksum.`);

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

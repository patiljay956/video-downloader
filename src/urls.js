// Turns whatever the user pasted into a clean URL, dropping tracking parameters.
// YouTube and Instagram links are rebuilt from their IDs; any other site's link
// goes to yt-dlp as it is, and yt-dlp decides whether it supports it.

import { AppError } from './errors.js';

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const IG_CODE = /^[A-Za-z0-9_-]{5,}$/;
const IG_TYPES = { reel: 'reel', reels: 'reel', p: 'p', tv: 'tv' };
const TRACKING = /^(utm_\w+|fbclid|gclid|mibextid|igshid|igsh)$/i;
const YT_PATHS = { shorts: 'short', embed: 'video', live: 'live', v: 'video', e: 'video' };

const invalid = (message) =>
  new AppError('invalid_url', message, {
    hint: 'Paste the link of a single video, Short, reel or post.',
  });

/**
 * @param {unknown} input
 * @returns {{ site: string, kind: string, id: string | null, url: string }}
 */
export function normalizeUrl(input) {
  const url = parseLink(String(input ?? '').trim());
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);

  if (['youtu.be', 'youtube.com', 'youtube-nocookie.com'].includes(host)) return youtube(url, host, parts);
  if (['instagram.com', 'instagr.am'].includes(host)) return instagram(parts);

  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key);
  return { site: host, kind: 'other', id: null, url: url.href };
}

function parseLink(text) {
  if (!text) throw invalid('Paste a video link first.');
  const link = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(link)) throw invalid("That doesn't look like a link.");
  const url = new URL(link);
  if (!['https:', 'http:'].includes(url.protocol)) throw invalid('Only http and https links are supported.');
  if (!url.hostname.includes('.')) throw invalid("That doesn't look like a link.");
  return url;
}

function youtube(url, host, parts) {
  const [first, second] = parts;
  let id = null;
  let kind = 'video';
  if (host === 'youtu.be') id = first;
  else if (first === 'watch') id = url.searchParams.get('v');
  else if (Object.hasOwn(YT_PATHS, first)) [id, kind] = [second, YT_PATHS[first]];
  if (!YT_ID.test(id ?? '')) throw invalid("That YouTube link doesn't point to a single video.");
  return { site: 'youtube', kind, id, url: `https://www.youtube.com/${kind === 'short' ? 'shorts/' : 'watch?v='}${id}` };
}

function instagram(parts) {
  // Also matches the newer instagram.com/<user>/reel/<code>/ form.
  const i = parts.findIndex((part) => Object.hasOwn(IG_TYPES, part));
  const code = parts[i + 1];
  if (i < 0 || !IG_CODE.test(code ?? '')) throw invalid("That Instagram link doesn't point to a reel or post.");
  const type = IG_TYPES[parts[i]];
  return { site: 'instagram', kind: type === 'p' ? 'post' : type, id: code, url: `https://www.instagram.com/${type}/${code}/` };
}

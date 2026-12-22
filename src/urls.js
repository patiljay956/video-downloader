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

export function normalizeUrl(input) {
  let text = String(input ?? '').trim();
  if (!text) throw invalid('Paste a video link first.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;

  let u;
  try {
    u = new URL(text);
  } catch {
    throw invalid("That doesn't look like a link.");
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalid('Only http and https links are supported.');

  if (!u.hostname.includes('.')) throw invalid("That doesn't look like a link.");

  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);

  if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
    let id = null;
    let kind = 'video';
    if (host === 'youtu.be') id = parts[0];
    else if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (Object.hasOwn(YT_PATHS, parts[0])) {
      id = parts[1];
      kind = YT_PATHS[parts[0]];
    }
    if (!id || !YT_ID.test(id)) throw invalid("That YouTube link doesn't point to a single video.");
    const url = kind === 'short' ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`;
    return { site: 'youtube', kind, id, url };
  }

  if (host === 'instagram.com' || host === 'instagr.am') {
    // Also matches the newer instagram.com/<user>/reel/<code>/ form.
    const i = parts.findIndex((p) => Object.hasOwn(IG_TYPES, p));
    const code = i >= 0 ? parts[i + 1] : null;
    if (!code || !IG_CODE.test(code)) throw invalid("That Instagram link doesn't point to a reel or post.");
    const type = IG_TYPES[parts[i]];
    return { site: 'instagram', kind: type === 'p' ? 'post' : type, id: code, url: `https://www.instagram.com/${type}/${code}/` };
  }

  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  return { site: host, kind: 'other', id: null, url: u.href };
}

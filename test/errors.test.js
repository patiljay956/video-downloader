import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromYtdlp } from '../src/errors.js';

const cases = {
  'ERROR: unable to download video data: HTTP Error 403: Forbidden': 'forbidden',
  'ERROR: [Instagram] x: Requested content is not available, rate-limit reached or login required': 'login',
  'ERROR: [youtube] x: Private video. Sign in if you have been granted access': 'private',
  "ERROR: [generic] Unable to download webpage: <urlopen error [Errno 8] nodename nor servname provided>": 'network',
  'ERROR: [youtube] x: Video unavailable': 'unavailable',
  'ERROR: Unsupported URL: https://example.org/': 'invalid_url',
  'ERROR: [x] The requested site is known to use DRM protection': 'drm',
  'ERROR: unable to write data: [Errno 28] No space left on device': 'disk_full',
  "PermissionError: [Errno 1] Operation not permitted: '/Users/x/Library/Cookies/Cookies.binarycookies'": 'cookies',
  // macOS refusing the download folder has nothing to do with cookies.
  "ERROR: unable to open for writing: [Errno 1] Operation not permitted: '/Users/x/Downloads/a.mp4.part'": 'failed',
  'ERROR: something nobody has seen before': 'failed',
};
for (const [stderr, code] of Object.entries(cases)) {
  test(`${code}: ${stderr.slice(0, 60)}`, () => {
    const error = fromYtdlp(`Extracting cookies from chrome\n${stderr}`);
    assert.equal(error.code, code);
    assert.match(error.details, /Extracting cookies/);
  });
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeUrl } from '../src/urls.js';

const cases = {
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&t=5s': ['youtube', 'video', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  'youtu.be/dQw4w9WgXcQ?si=abc': ['youtube', 'video', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  'https://m.youtube.com/shorts/dQw4w9WgXcQ': ['youtube', 'short', 'https://www.youtube.com/shorts/dQw4w9WgXcQ'],
  'https://www.youtube.com/live/dQw4w9WgXcQ': ['youtube', 'live', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  'https://www.instagram.com/reels/DgSupZTAcvy/?igsh=x': ['instagram', 'reel', 'https://www.instagram.com/reel/DgSupZTAcvy/'],
  'https://instagram.com/someone/p/DgSupZTAcvy': ['instagram', 'post', 'https://www.instagram.com/p/DgSupZTAcvy/'],
  'https://vimeo.com/123?utm_source=x&h=keep&fbclid=y': ['vimeo.com', 'other', 'https://vimeo.com/123?h=keep'],
};
for (const [link, [site, kind, url]] of Object.entries(cases)) {
  test(`cleans up ${link}`, () => {
    const result = normalizeUrl(link);
    assert.deepEqual([result.site, result.kind, result.url], [site, kind, url]);
  });
}

for (const link of ['', null, 'hello', 'ftp://example.org/a', 'file:///etc/passwd', 'javascript:alert(1)', 'http://localhost/x', 'https://www.youtube.com/@someone', 'https://www.youtube.com/constructor/x', 'https://www.instagram.com/someone/']) {
  test(`refuses ${JSON.stringify(link)}`, () => {
    assert.throws(() => normalizeUrl(link), { code: 'invalid_url' });
  });
}

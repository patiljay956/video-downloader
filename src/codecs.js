/** @type {[RegExp, string][]} */
const CODECS = [
  [/^(avc|h264)/i, 'H.264'],
  [/^(hev|hvc|h265)/i, 'H.265'],
  [/^vp0?9/i, 'VP9'],
  [/^vp0?8/i, 'VP8'],
  [/^(av01|av1)/i, 'AV1'],
  [/^(mp4a|aac)/i, 'AAC'],
  [/^opus/i, 'Opus'],
  [/^vorbis/i, 'Vorbis'],
  [/^mp3/i, 'MP3'],
  [/^(ec-3|eac3)/i, 'E-AC-3'],
  [/^(ac-3|ac3)/i, 'AC-3'],
  [/^flac/i, 'FLAC'],
  [/^mjpeg/i, 'JPEG'],
];

// "avc1.640028" → "H.264", "opus" → "Opus". Null for missing or "none".
export function codecName(codec) {
  if (!codec || codec === 'none') return null;
  return CODECS.find(([pattern]) => pattern.test(codec))?.[1] ?? codec.split('.')[0].toUpperCase();
}

const CODECS = [
  [/^(avc|h264)/i, 'H.264'],
  [/^(hev|hvc|h265|hevc)/i, 'H.265'],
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
  for (const [re, name] of CODECS) if (re.test(codec)) return name;
  return codec.split('.')[0].toUpperCase();
}

// Decimal units, like Finder.
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function formatBitrate(kbps) {
  if (!Number.isFinite(kbps) || kbps <= 0) return null;
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(kbps >= 10_000 ? 0 : 1)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export async function mapLimit(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

// "All formats": every stream yt-dlp found, for people who want a specific one.

import { formatBitrate, formatBytes, joined } from '/shared/format.js';
import { h, icon, segments } from './dom.js';

const GROUPS = [['av', 'Video with sound'], ['video', 'Video, sound added'], ['audio', 'Audio only']];

export function formatsTable(media, onDownload) {
  const container = h('div');
  const options = GROUPS.filter(([group]) => media.rows.some((row) => row.group === group));
  let selected = media.rows.find((row) => row.id === media.bestId)?.group ?? options[0][0];

  const render = () => container.replaceChildren(
    ...[
      media.explanation && h('p', { class: 'explain' }, media.explanation),
      options.length > 1 && segments({ name: 'group', label: 'Kind of format', options, selected, onSelect: (group) => {
        selected = group;
        render();
        container.querySelector('input:checked').focus();
      } }),
      table(media, selected, onDownload),
      media.warnings.length > 0 && h('details', {}, h('summary', {}, 'yt-dlp warnings'), h('pre', {}, media.warnings.join('\n'))),
    ].filter(Boolean),
  );
  render();
  return container;
}

function table(media, group, onDownload) {
  const number = { class: 'num' };
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {},
      group !== 'audio' && [h('th', {}, 'Quality'), h('th', number, 'FPS'), h('th', {}, 'Video')],
      h('th', {}, 'Audio'), h('th', number, 'Bitrate'), h('th', {}, 'File'), h('th', number, 'Size'), h('th', {}, h('span', { class: 'sr-only' }, 'Download')))),
    h('tbody', {}, media.rows.filter((row) => row.group === group).map((row) => tableRow(row, media, onDownload)))));
}

function tableRow(row, media, onDownload) {
  const isAudio = row.group === 'audio';
  const copies = row.sameAs.length > 0 && `listed ${row.sameAs.length + 1} times`;
  const name = joined(row.quality, row.vcodecName ?? row.acodecName, row.saveExt.toUpperCase());
  return h('tr', { title: joined(`Format ${row.id}`, row.delivery, row.vcodec, row.acodec, copies) },
    !isAudio && [
      h('td', {},
        h('strong', {}, row.quality ?? 'Unknown'), ' ',
        h('span', { class: 'dim' }, joined(row.width && row.height && `${row.width}×${row.height}`, row.hdr)),
        row.id === media.bestId && h('span', { class: 'best' }, ' Best')),
      h('td', { class: 'num' }, row.fps && String(Math.round(row.fps))),
      h('td', {}, row.vcodecName)],
    h('td', {}, isAudio ? audioDetails(row) : soundOf(row, media)),
    h('td', { class: 'num' }, formatBitrate(row.tbr)),
    h('td', {}, row.saveExt.toUpperCase()),
    h('td', { class: 'num' }, row.size && `${row.sizeApprox ? '≈ ' : ''}${formatBytes(row.size)}`),
    h('td', {}, h('button', {
      class: 'btn square', type: 'button', 'aria-label': `Download ${name}`,
      onclick: (event) => onDownload({ kind: 'format', formatId: row.id }, event.currentTarget),
    }, icon('download'))));
}

const audioDetails = (row) => `${row.acodecName ?? 'Unknown'}${row.language ? ` (${row.language})` : ''}${row.drc ? ', quieter peaks' : ''}`;

function soundOf(row, media) {
  if (row.audioUnknown) return 'Unknown';
  const sound = row.audioId ? media.rows.find((other) => other.id === row.audioId) : row;
  return sound?.acodecName;
}

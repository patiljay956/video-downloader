// The video that was found, and the choice of what to download from it.

import { formatBytes, formatDuration, joined } from '/shared/format.js';
import { $, h, icon, segments } from './dom.js';
import { formatsTable } from './formats-table.js';

const MP3_QUALITIES = [[320, 'High, 320 kbps'], [256, '256 kbps'], [192, 'Medium, 192 kbps'], [128, 'Small, 128 kbps']];

const qualityName = (choice) => (choice.quality === '2160p' ? '4K' : choice.quality);

export function hideResult() {
  $('#result').hidden = true;
}

export function showSkeleton() {
  $('#result').hidden = false;
  $('#result').replaceChildren(
    h('p', { class: 'sr-only' }, 'Getting the video'),
    h('div', { class: 'head' },
      h('div', { class: 'thumb skeleton' }),
      h('div', { class: 'grow' }, h('div', { class: 'skeleton line' }), h('div', { class: 'skeleton line short' }))),
    h('div', { class: 'skeleton list' }));
}

/**
 * @param {object} media   What /api/info answered
 * @param {(request: object, button: HTMLButtonElement) => void} onDownload
 */
export function showResult(media, onDownload) {
  const hasVideo = media.choices.length > 0;
  const picked = {
    mode: hasVideo ? 'video' : 'audio',
    videoId: media.recommendedId,
    convert: new Map(media.choices.map((choice) => [choice.id, choice.convert])),
    audio: 'mp3',
    kbps: 320,
    image: 'thumbnail',
    seconds: 0,
  };
  const choices = h('div');
  const button = h('button', { class: 'btn primary big go', type: 'button', onclick: () => onDownload(toRequest(media, picked), button) });
  const updateButton = () => button.replaceChildren(icon('download'), buttonLabel(media, picked));
  const render = () => {
    choices.replaceChildren(...PANELS[picked.mode]({ media, picked, render, updateButton }));
    updateButton();
  };
  render();

  $('#result').hidden = false;
  $('#result').replaceChildren(
    header(media),
    hasVideo ? segments({ name: 'mode', label: 'What to download', options: [['video', 'Video'], ['audio', 'Audio'], ['image', 'Image']], selected: picked.mode, onSelect: (mode) => {
      picked.mode = mode;
      render();
    } }) : '',
    choices,
    button,
    h('details', { class: 'advanced' }, h('summary', {}, `All ${media.rows.length} formats`), formatsTable(media, onDownload)));
  button.focus({ preventScroll: true }); // so Enter, Enter is enough
}

function header(media) {
  return h('div', { class: 'head' },
    media.thumbnailUrl && h('img', {
      class: `thumb${['short', 'reel'].includes(media.kind) ? ' vertical' : ''}`, src: media.thumbnailUrl, alt: '',
      onload: (event) => event.target.classList.toggle('vertical', event.target.naturalHeight > event.target.naturalWidth),
      onerror: (event) => event.target.remove(),
    }),
    h('div', { class: 'grow' },
      h('h2', {}, h('a', { href: media.url, target: '_blank', rel: 'noopener noreferrer' }, media.title)),
      h('p', { class: 'sub' }, joined(media.uploader, formatDuration(media.duration), media.siteName)),
      media.live && h('p', { class: 'sub live' }, 'Live now. It records until you cancel.'),
      media.note && h('p', { class: 'sub' }, media.note)));
}

// ---------- what gets downloaded ----------

const currentChoice = (media, picked) => media.choices.find((choice) => choice.id === picked.videoId);
const willConvert = (choice, picked) => !choice.plays && picked.convert.get(choice.id);

function toRequest(media, picked) {
  switch (picked.mode) {
    case 'audio':
      return picked.audio === 'mp3' ? { kind: 'mp3', kbps: picked.kbps } : { kind: 'audio' };
    case 'image':
      return picked.image === 'frame' ? { kind: 'frame', seconds: picked.seconds } : { kind: 'thumbnail' };
    default:
      return { kind: willConvert(currentChoice(media, picked), picked) ? 'h264' : 'format', formatId: picked.videoId };
  }
}

function buttonLabel(media, picked) {
  const { kind } = toRequest(media, picked);
  if (kind === 'mp3') return 'Download MP3';
  if (kind === 'audio') return 'Download original audio';
  if (kind === 'thumbnail') return 'Download thumbnail';
  if (kind === 'frame') return 'Save this frame';
  const choice = currentChoice(media, picked);
  return `Download ${qualityName(choice)} ${kind === 'h264' ? 'and convert to MP4' : choice.ext.toUpperCase()}`;
}

// ---------- the three panels ----------

const PANELS = { video: videoPanel, audio: audioPanel, image: imagePanel };

const optionList = (...options) => h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Quality' }, options);

/** @param {{ name: string, checked: boolean, onSelect: () => void, title: string, tag?: string | false, note?: string | Node, end?: Node }} props */
function option({ name, checked, onSelect, title, tag, note, end }) {
  return h('label', { class: 'choice' },
    h('input', { type: 'radio', name, checked, onchange: onSelect }),
    h('span', { class: 'grow' }, h('strong', {}, title), tag && h('em', {}, tag), note && h('small', {}, note)),
    end);
}

function videoPanel({ media, picked, updateButton }) {
  const convertRow = h('div');
  const notes = new Map();
  const describe = (choice) => {
    const { note, size } = notes.get(choice.id);
    note.textContent = videoNote(choice, willConvert(choice, picked));
    // A converted file ends up a different size, so don't promise one.
    size.textContent = choice.size && !willConvert(choice, picked) ? `about ${formatBytes(choice.size)}` : '';
  };
  const showConvert = () => {
    const choice = currentChoice(media, picked);
    convertRow.replaceChildren(choice.plays ? '' : convertOption(picked.convert.get(choice.id), (on) => {
      picked.convert.set(choice.id, on);
      describe(choice);
      updateButton();
    }));
  };

  const list = media.choices.map((choice) => {
    notes.set(choice.id, { note: h('span'), size: h('span', { class: 'size' }) });
    describe(choice);
    return option({
      name: 'quality',
      checked: choice.id === picked.videoId,
      onSelect: () => {
        picked.videoId = choice.id;
        showConvert();
        updateButton();
      },
      title: qualityName(choice),
      tag: choice.id === media.recommendedId && media.choices.length > 1 && 'Recommended',
      note: notes.get(choice.id).note,
      end: notes.get(choice.id).size,
    });
  });
  showConvert();
  return [optionList(list), convertRow];
}

function videoNote(choice, converted) {
  return joined(
    converted ? 'MP4' : choice.ext.toUpperCase(),
    choice.fps > 31 && `${Math.round(choice.fps)} fps`,
    choice.plays ? 'plays on any device' : converted ? 'converted to play on any device' : 'may not play on every device');
}

function convertOption(checked, onChange) {
  return h('label', { class: 'convert' },
    h('input', { type: 'checkbox', checked, onchange: (event) => onChange(event.target.checked) }),
    h('span', {}, 'Convert it so it plays on any device', h('small', {}, 'iPhone, QuickTime and older TVs included. Slower, especially for long or 4K videos.')));
}

function audioPanel({ media, picked, render, updateButton }) {
  const pick = (audio) => () => {
    picked.audio = audio;
    updateButton();
  };
  const quality = h('select', { 'aria-label': 'MP3 quality', onchange: (event) => {
    picked.kbps = Number(event.target.value);
    picked.audio = 'mp3';
    render();
  } }, MP3_QUALITIES.map(([kbps, label]) => h('option', { value: kbps, selected: kbps === picked.kbps }, label)));
  const original = media.originalAudio;
  return [optionList(
    option({ name: 'audio', checked: picked.audio === 'mp3', onSelect: pick('mp3'), title: 'MP3', note: 'Plays on any device, with cover art', end: quality }),
    option({ name: 'audio', checked: picked.audio === 'audio', onSelect: pick('audio'), title: 'Original audio',
      note: original ? `${original.ext.toUpperCase()}, ${original.name}, not converted` : 'Taken from the video, not converted' }))];
}

function imagePanel({ media, picked, updateButton }) {
  const pick = (image) => () => {
    picked.image = image;
    updateButton();
  };
  const seconds = h('input', { type: 'number', min: 0, max: media.duration, step: 0.1, value: picked.seconds, 'aria-label': 'Time in seconds', oninput: (event) => {
    picked.seconds = Number(event.target.value);
    event.target.closest('.choice').querySelector('[type=radio]').checked = true;
    pick('frame')();
  } });
  return [optionList(
    option({ name: 'image', checked: picked.image === 'thumbnail', onSelect: pick('thumbnail'), title: 'Thumbnail', note: 'The cover picture, as a JPG' }),
    option({ name: 'image', checked: picked.image === 'frame', onSelect: pick('frame'), title: 'A frame from the video', note: 'At this many seconds in', end: seconds }))];
}

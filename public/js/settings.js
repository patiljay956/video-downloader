// The settings window, the update banner and the notice about missing tools.

import { api } from './api.js';
import { $, h, toast, whileBusy } from './dom.js';
import { inDocker } from './environment.js';

export const BROWSERS = { chrome: 'Chrome', safari: 'Safari', firefox: 'Firefox' };

let settings = { downloadDir: '', cookiesBrowser: '' };

export const getSettings = () => settings;

export async function saveSettings(changes) {
  showSettings(await api.put('/api/settings', changes));
}

function showSettings(next) {
  settings = next;
  $('#dir-input').value = settings.downloadDir;
  $('#cookies-select').value = settings.cookiesBrowser;
}

export function warn(text) {
  $('#tool-warning').textContent = text;
  $('#tool-warning').hidden = !text;
}

function showTools(tools) {
  const { ytdlp, ffmpeg, ffprobe } = tools;
  $('#ytdlp-info').textContent = ytdlp.path ? `yt-dlp ${ytdlp.version}` : 'yt-dlp is missing';
  $('#tool-info').textContent = Object.entries({ 'yt-dlp': ytdlp, ffmpeg, ffprobe })
    .map(([name, tool]) => (tool.path ? `${name} ${tool.version}\n${tool.path}` : `${name} not found`))
    .join('\n\n');
  warn([
    !ytdlp.path && 'The download engine is missing. Open Settings and choose Check for update to get it.',
    !ffmpeg.path && "ffmpeg is missing, so most downloads won't work. Run \"brew install ffmpeg\" in Terminal, then restart the app.",
  ].filter(Boolean).join(' '));
}

async function saveFolder() {
  const message = $('#dir-msg');
  try {
    await saveSettings({ downloadDir: $('#dir-input').value });
    message.className = 'ok';
    message.textContent = 'Saved.';
  } catch (err) {
    message.className = 'bad';
    message.textContent = [err.message, err.hint].filter(Boolean).join(' ');
  }
}

async function saveBrowser(event) {
  try {
    await saveSettings({ cookiesBrowser: event.target.value });
  } catch (err) {
    toast(err.message);
  }
}

// ---------- updates ----------

// Resolves to true if yt-dlp is now up to date.
function updateYtdlp(button) {
  const log = $('#update-log');
  log.hidden = true;
  return whileBusy(button, 'Updating', async () => {
    try {
      const { before, after } = await api.post('/api/ytdlp/update');
      log.textContent = before === after ? `You have the latest version, ${after}.` : `Updated from ${before ?? 'nothing'} to ${after}.`;
      showTools(await api.get('/api/tools'));
      $('#update-banner').hidden = true;
      return true;
    } catch (err) {
      log.textContent = [err.message, err.hint, err.details].filter(Boolean).join('\n\n');
      return false;
    } finally {
      log.hidden = false;
    }
  });
}

// An outdated yt-dlp is the usual reason links stop working, so say so early.
async function offerUpdate() {
  const { updateAvailable } = await api.get('/api/ytdlp/latest');
  if (!updateAvailable) return;
  const button = h('button', { class: 'btn', type: 'button', onclick: async () => {
    const updated = await updateYtdlp(button);
    toast(updated ? $('#update-log').textContent : "The update didn't work. Settings has the details.");
  } }, 'Update');
  $('#update-banner').replaceChildren(h('span', {}, 'A download engine update is ready. Old versions are the usual reason downloads fail.'), button);
  $('#update-banner').hidden = false;
}

// ---------- setup ----------

export async function initSettings({ onQuit }) {
  // compose.yaml decides where files go, and Docker starts and stops the app.
  for (const el of document.querySelectorAll('.not-docker')) el.toggleAttribute('hidden', inDocker);
  $('#docker-info').hidden = !inDocker;
  $('#cookies-select').append(...Object.entries(BROWSERS).map(([value, name]) => h('option', { value }, name)));
  $('#settings-btn').addEventListener('click', () => {
    $('#update-log').hidden = true;
    $('#settings').showModal();
  });
  $('#dir-save').addEventListener('click', saveFolder);
  $('#dir-input').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    saveFolder();
  });
  $('#cookies-select').addEventListener('change', saveBrowser);
  $('#update-btn').addEventListener('click', (event) => updateYtdlp(event.currentTarget));
  $('#quit-btn').addEventListener('click', onQuit);

  try {
    showSettings(await api.get('/api/settings'));
    showTools(await api.get('/api/tools')); // waits until the server has found them
    await offerUpdate();
  } catch (err) {
    warn([err.message, err.hint].filter(Boolean).join(' '));
  }
}

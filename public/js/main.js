// Ties the page together: paste a link, get the video, start a download.

import { joined } from '/shared/format.js';
import { api } from './api.js';
import { $, h, spinner, toast } from './dom.js';
import { activeDownloads, initDownloads, scrollToJob, stopListening } from './downloads.js';
import { errorBox } from './errors.js';
import { hideResult, showResult, showSkeleton } from './result.js';
import { initSettings } from './settings.js';

// ---------- get the video ----------

let lookup = null; // the one in progress; a newer link replaces it

async function getVideo() {
  const input = $('#url');
  const url = input.value.trim();
  if (!url) {
    showError({ message: 'Paste a video link first.' });
    return input.focus();
  }

  lookup?.abort();
  const current = (lookup = new AbortController());
  $('#fetch-error').replaceChildren();
  $('#hint').hidden = true;
  setLoading(true);
  showSkeleton();
  try {
    const media = await api.post('/api/info', { url }, current.signal);
    if (input.value.trim() === url) input.value = media.url;
    showResult(media, (request, button) => startDownload(media, request, button));
  } catch (err) {
    if (current.signal.aborted) return;
    hideResult();
    showError(err, { retry: getVideo });
  } finally {
    if (lookup === current) setLoading(false);
  }
}

function getLink(url) {
  $('#url').value = url;
  return getVideo();
}

function setLoading(loading) {
  $('#fetch-btn').disabled = loading;
  $('#fetch-btn').replaceChildren(...(loading ? [spinner(), 'Getting video'] : ['Get video']));
}

const showError = (error, options) => $('#fetch-error').replaceChildren(errorBox(error, options));

// ---------- download ----------

async function startDownload(media, request, button) {
  button.disabled = true;
  try {
    scrollToJob(await api.post('/api/jobs', { token: media.token, ...request }));
  } catch (err) {
    if (err.code === 'expired') {
      toast('That page was old, so the video is being loaded again.');
      await getLink(media.url);
    } else {
      toast(joined(err.message, err.hint));
    }
  } finally {
    setTimeout(() => (button.disabled = false), 500); // a double click is one download
  }
}

// ---------- quit ----------

async function quit() {
  const active = activeDownloads();
  if (active && !confirm(`${active === 1 ? '1 download is' : `${active} downloads are`} still running and will be canceled. Quit anyway?`)) return;
  try {
    await api.post('/api/quit');
  } catch (err) {
    return toast(err.message);
  }
  stopListening();
  document.body.replaceChildren(h('div', { class: 'app' },
    h('h1', {}, 'Media Downloader has quit'),
    h('p', {}, 'You can close this tab. Open the app again whenever you need it.')));
}

// ---------- setup ----------

$('#fetch-form').addEventListener('submit', (event) => {
  event.preventDefault();
  getVideo();
});
$('#url').addEventListener('focus', (event) => event.target.select());
// Pasting a whole link is a clear enough request: skip the extra click.
$('#url').addEventListener('paste', (event) => {
  const text = event.clipboardData.getData('text').trim();
  if (!/^https?:\/\/\S+$/i.test(text)) return;
  event.preventDefault();
  getLink(text);
});
$('#paste-btn').addEventListener('click', async () => {
  try {
    const text = (await navigator.clipboard.readText()).trim();
    if (text) await getLink(text);
    else toast('The clipboard is empty.');
  } catch {
    $('#url').focus();
    toast('Your browser blocked that. Paste the link into the box instead.');
  }
});

initDownloads({ onRetry: (url) => {
  scrollTo({ top: 0, behavior: 'smooth' });
  getLink(url);
} });
initSettings({ onQuit: quit });
$('#url').focus();

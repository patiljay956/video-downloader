// The downloads list, kept up to date by one stream of events from the server.

import { formatBytes, formatDuration, joined } from '/shared/format.js';
import { api } from './api.js';
import { $, h, icon, toast } from './dom.js';
import { inDocker } from './environment.js';
import { errorBox } from './errors.js';

const SHOWN_AT_FIRST = 5;

/** @type {Map<string, { job: object, el: HTMLElement }>} */
const rows = new Map();
let events = null;
let retry = (/** @type {string} */ url) => {};

const isActive = (job) => job.status === 'running' || job.status === 'finishing';

export const activeDownloads = () => [...rows.values()].filter(({ job }) => isActive(job)).length;

/** @param {{ onRetry: (url: string) => void }} options */
export function initDownloads({ onRetry }) {
  retry = onRetry;
  $('#show-all').addEventListener('click', () => {
    $('#jobs').classList.add('all');
    updateSection();
  });
  $('#open-folder').hidden = inDocker;
  $('#open-folder').addEventListener('click', () => attempt(() => api.post('/api/open-folder')));

  events = new EventSource('/api/events');
  events.addEventListener('jobs', (event) => showList(JSON.parse(event.data)));
  events.addEventListener('job', (event) => showJob(JSON.parse(event.data)));
}

export const stopListening = () => events.close();

export function scrollToJob(job) {
  if (!rows.has(job.id)) showJob(job);
  rows.get(job.id).el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function attempt(action) {
  try {
    return await action();
  } catch (err) {
    toast(err.message);
  }
}

// Arrives on every (re)connection, so it's also how the page learns that the app was restarted.
function showList(jobs) {
  const known = new Set(jobs.map((job) => job.id));
  for (const { job } of [...rows.values()]) {
    if (isActive(job) && !known.has(job.id)) showJob({ ...job, status: 'error', error: { message: 'The app restarted, so this download stopped.' } });
  }
  for (const job of jobs.toReversed()) showJob(job);
}

function showJob(job) {
  const row = rows.get(job.id);
  if (row && row.job.status === job.status && isActive(job)) {
    row.job = job;
    return showProgress(row.el, job);
  }
  const el = jobRow(job);
  if (row) row.el.replaceWith(el);
  else $('#jobs').prepend(el);
  rows.set(job.id, { job, el });
  updateSection();
}

function updateSection() {
  $('#downloads').hidden = rows.size === 0;
  $('#show-all').hidden = rows.size <= SHOWN_AT_FIRST || $('#jobs').classList.contains('all');
  $('#show-all').textContent = `Show all ${rows.size}`;
}

function jobRow(job) {
  const active = isActive(job);
  const done = job.status === 'done';
  const facts = joined(job.label, done && formatBytes(job.size), job.siteName, job.status === 'canceled' && 'canceled', job.missing && 'moved or deleted');
  const el = h('li', { class: 'job' },
    h('div', { class: 'job-head' },
      h('div', { class: 'job-main' },
        h('div', { class: 'job-title', title: job.title }, job.title),
        h('div', { class: 'job-sub' }, facts)),
      h('div', { class: 'job-actions' }, active ? cancelButton(job) : finishedButtons(job))),
    active && h('div', { class: 'progress' }, h('div', { class: 'bar' })),
    job.status === 'error' && errorBox(job.error),
    done && h('details', {}, h('summary', {}, 'Details'), h('p', {}, job.fileName), h('p', {}, job.summary?.text)));
  if (active) showProgress(el, job);
  return el;
}

const button = (label, onclick) => h('button', { class: 'btn', type: 'button', onclick }, label);

function cancelButton(job) {
  if (job.status !== 'running') return null; // too late
  return button('Cancel', async (event) => {
    const { currentTarget } = event;
    currentTarget.disabled = true;
    const canceled = await attempt(() => api.post(`/api/jobs/${job.id}/cancel`));
    if (canceled) showJob(canceled);
    else currentTarget.disabled = false;
  });
}

function finishedButtons(job) {
  return [
    job.status === 'done' && !job.missing && openButtons(job),
    job.status !== 'done' && button('Try again', () => retry(job.url)),
    h('button', { class: 'btn quiet square', type: 'button', title: 'Remove from this list. The file stays.', 'aria-label': `Remove ${job.title} from this list`, onclick: () => remove(job) }, icon('close')),
  ];
}

function openButtons(job) {
  const label = job.kind === 'thumbnail' || job.kind === 'frame' ? 'Open' : 'Play';
  if (inDocker) return h('a', { class: 'btn', href: `/api/jobs/${job.id}/file`, target: '_blank' }, label);
  const open = (reveal) => attempt(() => api.post(`/api/jobs/${job.id}/open`, { reveal }));
  return [button(label, () => open(false)), button('Show in Finder', () => open(true))];
}

function showProgress(el, job) {
  const known = Number.isFinite(job.percent);
  el.querySelector('.progress').classList.toggle('indeterminate', !known);
  el.querySelector('.bar').style.width = known ? `${job.percent.toFixed(1)}%` : '';
  el.querySelector('.job-sub').textContent = joined(
    job.stage,
    known && `${Math.floor(job.percent)}%`,
    job.speed && `${formatBytes(job.speed)}/s`,
    Number.isFinite(job.eta) && `${formatDuration(job.eta)} left`);
}

function remove(job) {
  return attempt(async () => {
    await api.delete(`/api/jobs/${job.id}`);
    rows.get(job.id)?.el.remove();
    rows.delete(job.id);
    updateSection();
  });
}

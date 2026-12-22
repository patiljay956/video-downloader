// Media Downloader: a local one-page app for downloading videos with yt-dlp.
// `npm start` serves http://localhost:8765 and opens it in the browser.
// Pass --no-open (or NO_OPEN=1) to skip the browser.

import { createApp } from './src/app.js';
import { APP_URL, LISTEN_HOST, OPEN_BROWSER, PORT } from './src/config.js';
import { cancelAll, clearStaging, loadRecent } from './src/jobs.js';
import { killAll, openOnMac, stopAll } from './src/process.js';
import { ensureDir, getSettings } from './src/settings.js';
import { checkForUpdate, findTools, toolStatus } from './src/tools.js';

async function main() {
  if (await alreadyRunning()) return showRunning();

  loadRecent();
  /** @type {(value?: unknown) => void} */
  let markToolsReady = () => {};
  const toolsReady = new Promise((resolve) => (markToolsReady = resolve));
  const app = createApp({ toolsReady, onQuit: quit });
  try {
    await listen(app, LISTEN_HOST);
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    if (await alreadyRunning()) return showRunning(); // it started a moment ago
    console.error(`Port ${PORT} is used by another program. Try: PORT=8766 npm start`);
    process.exit(1);
  }
  // Only now that the port is ours: a second copy must not delete the files
  // that the first one is still downloading.
  cleanUpOnExit();
  prepareFolder();
  await listen(app, '::1').catch(() => {}); // so "localhost" works whichever address the browser tries first

  console.log(`\nReady at ${APP_URL}`);
  console.log(`Saving to ${getSettings().downloadDir}\n`);
  if (OPEN_BROWSER) openOnMac(APP_URL);

  await findTools();
  markToolsReady();
  for (const [name, { path, version }] of Object.entries(toolStatus())) console.log(`  ${name.padEnd(7)} ${path ? `${version}  (${path})` : 'MISSING'}`);

  const update = await checkForUpdate();
  if (update.updateAvailable) console.log(`yt-dlp ${update.latest} is out (you have ${update.current}). Update it from the page.`);
}

function listen(app, host) {
  return new Promise((resolve, reject) => {
    app.listen(PORT, host, (err) => (err ? reject(err) : resolve()));
  });
}

async function alreadyRunning() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(2000) });
    return res.ok && (await res.text()).includes('<title>Media Downloader</title>');
  } catch {
    return false;
  }
}

function showRunning() {
  console.log(`Already running at ${APP_URL}.`);
  if (OPEN_BROWSER) openOnMac(APP_URL);
}

function prepareFolder() {
  try {
    ensureDir(getSettings().downloadDir);
    clearStaging();
  } catch (err) {
    console.warn(`  Download folder problem: ${err.message}`);
  }
}

// ---------- stopping ----------

let quitting = false;
async function quit() {
  if (quitting) process.exit(1); // asked twice: don't wait
  quitting = true;
  cancelAll();
  await stopAll();
  process.exit(0);
}

function cleanUpOnExit() {
  // Closing the terminal window sends SIGHUP. The launcher has no terminal and uses nohup, so leave that alone.
  const signals = ['SIGINT', 'SIGTERM', ...(process.stdout.isTTY ? ['SIGHUP'] : [])];
  for (const signal of signals) process.on(signal, quit);
  // Also covers a crash.
  process.on('exit', () => {
    killAll();
    clearStaging();
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

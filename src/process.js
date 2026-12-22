// Runs yt-dlp, ffmpeg and ffprobe. Every call passes an argument array with no
// shell, so URLs and titles are never interpreted as shell syntax.

import { spawn } from 'node:child_process';
import readline from 'node:readline';

const KILL_AFTER = 3000;
const MAX_STDERR_LINES = 300;
const running = new Set();

/**
 * Resolves once the process and everything it started has ended. Rejects if it
 * can't be started, or if `signal` aborts it, so callers never have to check.
 * With `onLine`, stdout goes there line by line instead of into the result.
 *
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ timeout?: number, signal?: AbortSignal, onLine?: (line: string) => void }} [options]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, timedOut: boolean }>}
 */
export async function run(cmd, args, { timeout, signal, onLine } = {}) {
  signal?.throwIfAborted();
  // detached gives the child its own process group. yt-dlp's standalone build is
  // two processes and starts ffmpeg as a third; stopping it must reach them all.
  const child = spawn(cmd, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(child);

  let stdout = '';
  let timedOut = false;
  const stderr = [];
  if (onLine) {
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (!signal?.aborted) onLine(line);
    });
  } else {
    child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
  }
  readline.createInterface({ input: child.stderr }).on('line', (line) => {
    stderr.push(line);
    if (stderr.length > MAX_STDERR_LINES) stderr.shift();
  });

  const abort = () => stop(child);
  const timer = timeout && setTimeout(() => {
    timedOut = true;
    stop(child);
  }, timeout);
  signal?.addEventListener('abort', abort);

  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal?.throwIfAborted();
    return { code, stdout, stderr: stderr.join('\n'), timedOut };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    running.delete(child);
  }
}

// Asks nicely first: yt-dlp then removes the 74 MB it unpacks to a temporary folder.
function stop(child) {
  killGroup(child, 'SIGTERM');
  setTimeout(() => running.has(child) && killGroup(child, 'SIGKILL'), KILL_AFTER).unref();
}

function killGroup(child, signal) {
  if (!child.pid) return; // it never started
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

// Stops everything and waits until it has gone.
export async function stopAll() {
  for (const child of running) stop(child);
  const deadline = Date.now() + KILL_AFTER + 1000;
  while (running.size && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
}

// The last resort for a crash, when there is no time to wait.
export function killAll() {
  for (const child of running) killGroup(child, 'SIGKILL');
}

// macOS's `open`: a web address, a file or a folder. Pass '-R' first to show it in Finder.
export function openOnMac(...args) {
  spawn('open', args, { stdio: 'ignore', detached: true })
    .on('error', (err) => console.warn(`Couldn't open ${args.at(-1)}: ${err.message}`))
    .unref();
}

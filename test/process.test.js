import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { run } from '../src/process.js';
import { temporaryFolder, waitFor } from './helpers.js';

const isAlive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
// Like yt-dlp's standalone build: one process that starts another and waits for it.
const TWO_PROCESSES = 'sleep 30 & echo $!; wait';

test('returns the output and the exit code', async () => {
  const result = await run('bash', ['-c', 'echo "héllo"; echo oops >&2; exit 3']);
  assert.deepEqual(result, { code: 3, stdout: 'héllo\n', stderr: 'oops', timedOut: false });
});

test('passes on output line by line', async () => {
  const lines = [];
  const { stdout } = await run('bash', ['-c', 'printf "one\\ntwo\\nlast"'], { onLine: (line) => lines.push(line) });
  assert.deepEqual([lines, stdout], [['one', 'two', 'last'], '']);
});

test('a time limit stops every process and returns', async () => {
  const { stdout, timedOut } = await run('bash', ['-c', TWO_PROCESSES], { timeout: 300 });
  assert.ok(timedOut);
  await waitFor(() => !isAlive(Number(stdout)), 'the second process to stop', 2000);
});

test('aborting stops every process', async () => {
  const controller = new AbortController();
  let pid;
  const onLine = (line) => {
    pid = Number(line);
    controller.abort();
  };
  await assert.rejects(run('bash', ['-c', TWO_PROCESSES], { signal: controller.signal, onLine }), { name: 'AbortError' });
  await waitFor(() => !isAlive(pid), 'the second process to stop', 2000);
});

test('starts nothing once aborted', async (t) => {
  const file = path.join(temporaryFolder(t), 'started');
  await assert.rejects(run('touch', [file], { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.ok(!fs.existsSync(file));
});

test("rejects when the program doesn't exist", async () => {
  await assert.rejects(run('/no/such/program', []), { code: 'ENOENT' });
});

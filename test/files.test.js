import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { finalName, moveUnique, safeName, writeJson } from '../src/files.js';
import { temporaryFolder } from './helpers.js';

test('replaces characters that break on some drives', () => {
  assert.equal(safeName('A/B: "C" <d>? | e\n'), "A - B - 'C' d - e");
  assert.equal(safeName('...'), 'download');
});

test('drops the fillers for a missing uploader or resolution', () => {
  assert.equal(finalName('Unknown - clip [NA]'), 'clip');
  assert.equal(finalName('Unknown - clip [NA H.264]'), 'clip [H.264]');
  assert.equal(finalName('Someone - clip [640x360]'), 'Someone - clip [640x360]');
});

test('shortens long names by bytes, keeping the tag and whole characters', () => {
  const name = finalName(`${'🎬'.repeat(100)} [1920x1080]`);
  assert.ok(Buffer.byteLength(name) <= 200);
  assert.match(name, /^(🎬)+ \[1920x1080\]$/u);
});

test('moves without overwriting', async (t) => {
  const dir = temporaryFolder(t);
  const source = path.join(dir, 'source');
  fs.mkdirSync(source);
  for (const text of ['one', 'two']) {
    fs.writeFileSync(path.join(source, 'a.txt'), text);
    await moveUnique(path.join(source, 'a.txt'), dir);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one');
  assert.equal(fs.readFileSync(path.join(dir, 'a (2).txt'), 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(source), []);
});

test('writes JSON in one step', (t) => {
  const file = path.join(temporaryFolder(t), 'data.json');
  writeJson(file, { a: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1 });
  assert.ok(!fs.existsSync(`${file}.tmp`));
});

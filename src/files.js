// File names that are safe everywhere, and moves that never overwrite anything.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';

const MAX_NAME_BYTES = 200;
const NO_HARD_LINKS = ['EXDEV', 'EPERM', 'ENOTSUP', 'EMLINK'];

// Keeps names readable while removing characters that break on macOS,
// Windows drives or in scripts. yt-dlp's look-alike substitutes go too.
export function safeName(name) {
  return (
    name
      .normalize('NFC')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/["＂]/g, "'")
      .replace(/[<>*?＜＞＊？]/g, '')
      .replace(/\s*[\\/:|⧸⧹：｜]+\s*/g, ' - ')
      .replace(/\s+/g, ' ')
      .replace(/( - )+/g, ' - ')
      .replace(/^[\s.-]+|[\s.]+$/g, '') || 'download'
  );
}

// Shortens a name but keeps its "[1920x1080]" tag. Sites that don't name an
// uploader or resolution leave "Unknown" and "NA" behind; those go.
export function finalName(name) {
  const clean = safeName(name)
    .replace(/ \[NA\]$/, '')
    .replace(/\[NA (?=[^\]]*\]$)/, '[')
    .replace(/^Unknown - (?=.)/, '');
  const tag = / \[[^\]]*\]$/.exec(clean)?.[0] ?? '';
  return truncateBytes(clean.slice(0, clean.length - tag.length), MAX_NAME_BYTES - Buffer.byteLength(tag)) + tag;
}

function truncateBytes(text, max) {
  let bytes = 0;
  let out = '';
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > max) return out.trimEnd();
    out += char;
  }
  return out;
}

// Moves a file into `dir`, adding " (2)", " (3)" and so on if the name is taken.
export async function moveUnique(source, dir) {
  const ext = path.extname(source);
  const name = finalName(path.basename(source, ext));
  for (let i = 1; i < 1000; i++) {
    const target = path.join(dir, `${name}${i > 1 ? ` (${i})` : ''}${ext}`);
    try {
      await linkOrCopy(source, target);
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
    await fsp.unlink(source);
    return target;
  }
  throw new AppError('failed', 'Too many files with the same name in the download folder.');
}

// Both ways fail with EEXIST instead of overwriting; a rename would not.
async function linkOrCopy(source, target) {
  try {
    await fsp.link(source, target);
  } catch (err) {
    if (!NO_HARD_LINKS.includes(err.code)) throw err;
    await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL);
  }
}

// Written in one step, so quitting halfway can't leave a broken file.
export function writeJson(file, data) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

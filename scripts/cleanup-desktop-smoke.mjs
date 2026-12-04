import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function ownedDirectory(directory, prefix) {
  assert.match(prefix, /^mingshen-[a-z0-9-]+-$/);
  const target = resolve(directory);
  const name = basename(target);
  assert.ok(name.startsWith(prefix) && /^[a-z0-9]{6}$/i.test(name.slice(prefix.length)), 'Not a fixture created by mkdtemp');
  assert.equal(relative(resolve(tmpdir()), dirname(target)), '', 'Not a direct child of the temporary directory');
  const [root, actual, stat] = await Promise.all([realpath(tmpdir()), realpath(target), lstat(target)]);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink() && relative(root, actual) === name, 'Unsafe temporary cleanup path');
  return target;
}

export async function removeOwnedSmokeDirectory(directory, prefix) {
  // Keep slow Windows minifilter I/O in a disposable Node helper, never in the Electron process.
  await exec(process.execPath, [fileURLToPath(import.meta.url), '--remove-owned-root', directory, prefix], {
    windowsHide: true, timeout: 10_000, maxBuffer: 32 * 1024,
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.equal(process.argv.length, 5);
  assert.equal(process.argv[2], '--remove-owned-root');
  await rm(await ownedDirectory(process.argv[3], process.argv[4]), { recursive: true, force: false, maxRetries: 0 });
}

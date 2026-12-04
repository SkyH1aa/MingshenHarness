import assert from 'node:assert/strict';
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeOwnedSmokeDirectory } from './cleanup-desktop-smoke.mjs';

test('desktop cleanup only removes the named, directly owned temporary directory', async () => {
  const prefix = 'mingshen-cleanup-test-';
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    const nested = join(directory, `${prefix}a1b2c3`);
    await mkdir(nested);
    await writeFile(join(nested, 'fixture.txt'), 'synthetic');
    await assert.rejects(removeOwnedSmokeDirectory(nested, prefix), /direct child/);
    await assert.rejects(removeOwnedSmokeDirectory(directory, 'mingshen-unrelated-'), /mkdtemp/);
    assert.ok((await stat(join(nested, 'fixture.txt'))).isFile());
  } finally {
    await removeOwnedSmokeDirectory(directory, prefix);
  }
  await assert.rejects(stat(directory), { code: 'ENOENT' });
});

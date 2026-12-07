const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { restoreDatabaseBackup } = require('./restore-database-backup.cjs');

function fixture(run, schema = 10) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mingshen-recovery-copy-'));
  const source = path.join(root, 'backup.sqlite');
  const output = path.join(root, 'recovery.sqlite');
  const database = new DatabaseSync(source);
  database.exec(`pragma user_version=${schema};
    create table sessions(id text primary key);
    create table messages(id text primary key, session_id text references sessions(id), text text);
    create table app_settings(key text primary key, value_json text);
    insert into sessions values ('preserved');
    insert into messages values ('message', 'preserved', 'exact original content');
    insert into app_settings values ('fixture.checkpoint', '{"hash":"fixture"}');`);
  database.close();
  try { run({ root, source, output }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('recovers a byte-identical standalone copy without touching the backup', () => fixture(({ source, output }) => {
  const original = fs.readFileSync(source);
  const receipt = restoreDatabaseBackup(source, output);
  assert.equal(receipt.schema, 10);
  assert.equal(receipt.activated, false);
  assert.equal(receipt.sha256.length, 64);
  assert.deepEqual(fs.readFileSync(source), original);
  assert.deepEqual(fs.readFileSync(output), original);
}));

for (const schema of [11, 12, 13]) {
  test(`recovers schema ${schema} without upgrading or activating it`, () => fixture(({ source, output }) => {
    const original = fs.readFileSync(source);
    const receipt = restoreDatabaseBackup(source, output);
    assert.equal(receipt.schema, schema);
    assert.equal(receipt.activated, false);
    assert.deepEqual(fs.readFileSync(output), original);
  }, schema));
}

test('refuses the source path, existing outputs and orphan journals', () => fixture(({ source, output }) => {
  assert.throws(() => restoreDatabaseBackup(source, source), /different/);
  fs.writeFileSync(output, 'keep');
  assert.throws(() => restoreDatabaseBackup(source, output), /already exists/);
  assert.equal(fs.readFileSync(output, 'utf8'), 'keep');
  fs.unlinkSync(output);
  fs.writeFileSync(`${output}-wal`, 'keep');
  assert.throws(() => restoreDatabaseBackup(source, output), /sidecar/);
  assert.equal(fs.existsSync(output), false);
}));

test('rejects a live backup journal before creating an output', () => fixture(({ source, output }) => {
  fs.writeFileSync(`${source}-wal`, 'uncheckpointed');
  assert.throws(() => restoreDatabaseBackup(source, output), /live journal/);
  assert.equal(fs.existsSync(output), false);
}));

test('rejects future schemas and corrupt databases without making a recovery copy', () => fixture(({ source, output }) => {
  assert.throws(() => restoreDatabaseBackup(source, output), /Unsupported/);
  fs.writeFileSync(source, 'not a database');
  assert.throws(() => restoreDatabaseBackup(source, output));
  assert.equal(fs.existsSync(output), false);
}, 99));

test('rejects databases with foreign key violations', () => fixture(({ source, output }) => {
  const database = new DatabaseSync(source);
  database.exec("pragma foreign_keys=off; insert into messages values ('orphan','missing','keep');");
  database.close();
  assert.throws(() => restoreDatabaseBackup(source, output), /foreign key/);
  assert.equal(fs.existsSync(output), false);
}));

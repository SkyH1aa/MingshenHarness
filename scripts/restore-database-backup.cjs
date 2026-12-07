const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function sha256(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let length;
    while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) !== 0)
      hash.update(buffer.subarray(0, length));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function assertStandaloneFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new Error('The backup must be a regular file, not a link or directory.');
  for (const suffix of ['-wal', '-journal']) {
    const sidecar = `${file}${suffix}`;
    if (fs.existsSync(sidecar) && fs.statSync(sidecar).size > 0)
      throw new Error('A live journal accompanies this database. Use a completed SQLite backup.');
  }
}

function inspectDatabase(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    database.exec('pragma trusted_schema = off; pragma query_only = on;');
    const schema = database.prepare('pragma user_version').get().user_version;
    if (!Number.isInteger(schema) || schema < 1 || schema > 13)
      throw new Error(`Unsupported backup schema ${schema}; supported range is 1 through 13.`);
    const integrity = database.prepare('pragma integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok')
      throw new Error('The backup failed SQLite integrity validation.');
    const violations = database.prepare('pragma foreign_key_check').all();
    if (violations.length !== 0) throw new Error('The backup has foreign key violations.');
    const tables = database.prepare(
      "select name from sqlite_master where type='table' and name in ('sessions','messages','app_settings')",
    ).all();
    if (tables.length !== 3) throw new Error('This is not a supported Mingshen Harness database.');
    return { schema, integrity: 'ok' };
  } finally {
    database.close();
  }
}

function restoreDatabaseBackup(sourceInput, destinationInput) {
  if (!sourceInput || !destinationInput) throw new Error('Both backup and output paths are required.');
  const source = path.resolve(sourceInput);
  const destination = path.resolve(destinationInput);
  if (source.toLowerCase() === destination.toLowerCase())
    throw new Error('The output must be a different, unused path.');
  if (fs.existsSync(destination) || ['-wal', '-shm', '-journal'].some(
    (suffix) => fs.existsSync(`${destination}${suffix}`),
  )) throw new Error('The output path or a database sidecar already exists; nothing was overwritten.');
  assertStandaloneFile(source);
  const sourceInfo = inspectDatabase(source);
  const expectedHash = sha256(source);
  // COPYFILE_EXCL rejects a destination created between the check and the copy.
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  assertStandaloneFile(source);
  const actualHash = sha256(destination);
  if (actualHash !== expectedHash || sha256(source) !== expectedHash)
    throw new Error('The backup changed during copying. The output is not approved for recovery.');
  const destinationInfo = inspectDatabase(destination);
  if (destinationInfo.schema !== sourceInfo.schema) throw new Error('The restored schema does not match.');
  return {
    source, destination, ...destinationInfo, bytes: fs.statSync(destination).size,
    sha256: actualHash, activated: false,
    note: 'Verified recovery copy only. No application database, profile, credentials, or workspace files were replaced.',
  };
}

function main(argv) {
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    console.log('node scripts/restore-database-backup.cjs --backup <backup.sqlite> --output <unused-path.sqlite>');
    return;
  }
  if (argv.length !== 4 || argv[0] !== '--backup' || argv[2] !== '--output')
    throw new Error('Usage: --backup <backup.sqlite> --output <unused-path.sqlite>. Existing files are never replaced.');
  console.log(JSON.stringify(restoreDatabaseBackup(argv[1], argv[3]), null, 2));
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { restoreDatabaseBackup };

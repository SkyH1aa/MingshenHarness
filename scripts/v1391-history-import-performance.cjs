const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const desktop = createRequire(path.join(root, 'apps/desktop/package.json'));
const load = desktop('jiti').createJiti(path.join(root, 'package.json'), { fsCache: false });
const { openDatabase } = load('./apps/desktop/src/main/storage/database.ts');
const { Repository } = load('./apps/desktop/src/main/storage/repository.ts');
const { collectLocalHistory } = load('./apps/desktop/src/main/sessions/history-import-collector.ts');
const { HistoryImportService } = load('./apps/desktop/src/main/sessions/history-import-service.ts');
const payloadBytes = 16 * 1024;
const targetMiB = Number(process.env.MSH_IMPORT_PERF_MIB || 1024);
assert.ok(Number.isInteger(targetMiB) && targetMiB >= 8 && targetMiB <= 3072);
const messageCount = targetMiB * 1024 ** 2 / payloadBytes;
const now = () => performance.now();
const ms = (value) => Number(value.toFixed(2));
const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));

function makeSource(directory) {
  const file = path.join(directory, 'db.sqlite');
  const db = new DatabaseSync(file);
  const digest = createHash('sha256');
  const paragraph = 'Synthetic performance fixture. Work item.\n'.repeat(500);
  try {
    db.exec(`PRAGMA journal_mode=DELETE; BEGIN;
      CREATE TABLE session(id TEXT PRIMARY KEY,directory TEXT,title TEXT,time_created INTEGER,time_updated INTEGER,time_archived INTEGER,time_deleted INTEGER,task_type TEXT);
      CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,data TEXT);
      CREATE INDEX message_order ON message(session_id,time_created);
      CREATE TABLE part(id TEXT PRIMARY KEY,session_id TEXT,message_id TEXT,time_created INTEGER,data TEXT);
      CREATE INDEX parts_by_message ON part(session_id,message_id,time_created,id);
      CREATE TABLE session_purge(session_id TEXT,state TEXT);`);
    db.prepare('INSERT INTO session VALUES(?,?,?,?,?,NULL,NULL,?)').run('large', directory, 'Large synthetic conversation', 1700000000000, 1700000000000 + messageCount, 'interactive');
    const message = db.prepare('INSERT INTO message VALUES(?,?,?,?)');
    const part = db.prepare('INSERT INTO part VALUES(?,?,?,?,?)');
    for (let i = 0; i < messageCount; i++) {
      const id = `m${String(i).padStart(9, '0')}`;
      const text = `${id}\n${paragraph}`.slice(0, payloadBytes);
      digest.update(text);
      const date = 1700000000000 + i;
      message.run(id, 'large', date, JSON.stringify({ role: i % 2 ? 'assistant' : 'user' }));
      part.run(id, 'large', id, date, JSON.stringify({ type: 'text', text }));
    }
    db.exec('COMMIT');
  } finally { db.close(); }
  return { file, expectedHash: digest.digest('hex') };
}

function distribution(values) {
  if (!values.length) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, medianMs: ms(sorted[Math.floor((sorted.length - 1) / 2)]),
    p95Ms: ms(sorted[Math.ceil(sorted.length * 0.95) - 1]), maxMs: ms(sorted.at(-1)) };
}

async function probe(repository, baselineId, operation, progress) {
  const gaps = [], readings = [], started = now();
  let last = started, error, peakRss = process.memoryUsage.rss();
  const timer = setInterval(() => {
    const tick = now();
    gaps.push(Math.max(0, tick - last - 16));
    last = tick;
    try {
      const page = repository.messagePage({ sessionId: baselineId, limit: 1 });
      assert.equal(page.messages[0].parts[0].text, 'Stable');
      if (gaps.length % 8 === 1) repository.setSetting('perf.probe', gaps.length);
      peakRss = Math.max(peakRss, process.memoryUsage.rss());
    } catch (e) { error = e; }
    readings.push(now() - tick);
  }, 16);
  try {
    const value = await operation();
    const wallMs = ms(now() - started);
    await sleep(20);
    if (error) throw error;
    assert.ok(readings.length > 0);
    return { value, metrics: { wallMs, timerLateness: distribution(gaps), otherSessionProbe: distribution(readings), peakSampledRssBytes: peakRss, progressEvents: progress.events } };
  } finally { clearInterval(timer); }
}

async function main() {
  const capacity = fs.statfsSync(os.tmpdir());
  assert.ok(capacity.bavail * capacity.bsize >= (targetMiB * 7 + 1024) * 1024 ** 2, 'Insufficient space for profile, source and staged copies');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'msh-v1391-import-perf-'));
  const receipt = path.join(root, '.impeccable', 'review', `v1391-history-import-${Date.now()}.json`);
  const report = { version: desktop('./package.json').version, node: process.version, startedAt: new Date().toISOString(), inputTextBytes: messageCount * payloadBytes, messageCount };
  const targetFile = path.join(temporary, 'harness.sqlite');
  let db, service, stagingDirectory;
  try {
    console.log(`Generating ${messageCount} synthetic messages (${targetMiB} MiB) in a private temporary directory`);
    const source = makeSource(temporary);
    report.zcodeFileBytes = fs.statSync(source.file).size;
    db = openDatabase(targetFile);
    const repository = new Repository(db);
    const provider = repository.insertProvider({ name: 'Synthetic local', baseUrl: 'http://127.0.0.1:1/v1', protocol: 'openai_responses', authMode: 'bearer', customHeaderName: null });
    repository.insertModel({ providerId: provider.id, modelId: 'offline', displayName: 'Offline', contextWindow: 16000, maxOutputTokens: 2000, inputModalities: ['text'], outputModalities: ['text'], toolCalls: false, parallelToolCalls: false, reasoningLevels: [], anthropicNoneBehavior: 'disabled' });
    const modelId = repository.getProvider(provider.id).models[0].id;
    const baseline = repository.insertSession({ title: 'Probe', agentMode: 'code', providerId: provider.id, modelId, agentProfileId: 'primary', workspacePath: temporary, systemPrompt: '', reasoningLevel: null, permissionMode: 'request_approval', executionMode: 'host', patchOnly: false });
    repository.appendMessage({ sessionId: baseline.id, role: 'user', parts: [{ type: 'text', text: 'Stable' }] });
    service = new HistoryImportService(repository, {
      async collector(input, signal, onProgress) {
        const result = await collectLocalHistory(input, signal, { home: temporary, appData: temporary, env: {} }, { staged: true, onProgress });
        stagingDirectory = result.staging.directory;
        return result;
      },
    });
    const scanProgress = { events: 0 }, writeProgress = { events: 0 };
    console.log('Scanning the Zcode source through the production worker');
    const scan = await probe(repository, baseline.id, () => service.scan({ sources: ['zcode'], customPaths: [{ source: 'zcode', path: source.file }] }, () => scanProgress.events++), scanProgress);
    report.scan = scan.metrics;
    assert.equal(scan.value.candidates.length, 1, JSON.stringify(scan.value.sources));
    assert.equal(scan.value.candidates[0].messageCount, messageCount);
    console.log('Importing through the production service and probing another session');
    const write = await probe(repository, baseline.id, () => service.import({ scanId: scan.value.scanId, candidateIds: [scan.value.candidates[0].id] }, () => writeProgress.events++), writeProgress);
    report.import = write.metrics;
    assert.equal(write.value.imported, 1, JSON.stringify({ failed: write.value.failed, reason: write.value.stoppedReason }));
    assert.equal(write.value.messageCount, messageCount);
    const id = write.value.sessionIds[0];
    service.dispose();
    service = undefined;
    db.close();
    db = undefined;
    report.harnessFileBytes = fs.statSync(targetFile).size;
    const restartAt = now();
    db = openDatabase(targetFile);
    const reopened = new Repository(db);
    const groupCount = reopened.sessionGroups().length;
    report.reopenAndGroupsMs = ms(now() - restartAt);
    assert.ok(groupCount > 0);
    const pageStart = now();
    let page = reopened.messagePage({ sessionId: id, includeQuestions: true });
    report.firstPageWithQuestionsMs = ms(now() - pageStart);
    assert.equal(page.total, messageCount);
    assert.equal(page.questions.length, 20);
    assert.equal(page.totalQuestions, messageCount / 2);
    const pageTimes = [];
    while (page.hasEarlier && pageTimes.length < 50) {
      const before = page.firstSeq, start = now();
      page = reopened.messagePage({ sessionId: id, beforeSeq: before, totalHint: messageCount });
      pageTimes.push(now() - start);
      assert.equal(page.lastSeq, before - 1);
    }
    report.earlierPage = distribution(pageTimes);
    const digest = createHash('sha256');
    let rows = 0;
    for (const row of db.prepare('select seq,role,parts_json from messages where session_id=? order by seq').iterate(id)) {
      assert.equal(row.seq, ++rows);
      assert.equal(row.role, rows % 2 ? 'user' : 'assistant');
      digest.update(JSON.parse(row.parts_json)[0].text);
    }
    assert.equal(rows, messageCount);
    report.verifiedContentSha256 = digest.digest('hex');
    assert.equal(report.verifiedContentSha256, source.expectedHash);
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
    assert.equal(db.prepare('pragma quick_check').get().quick_check, 'ok');
    assert.equal(db.prepare('select count(*) as n from history_import_pending_v1').get().n, 0);
    report.passed = true;
  } finally {
    service?.dispose();
    db?.close();
    if (stagingDirectory) {
      for (let i = 0; i < 250 && fs.existsSync(stagingDirectory); i++) await sleep(20);
      assert.equal(fs.existsSync(stagingDirectory), false, 'Staging service did not finish cleanup');
    }
    const parent = fs.realpathSync(os.tmpdir());
    const absolute = fs.realpathSync(temporary);
    assert.equal(path.dirname(absolute), parent);
    assert.ok(/^msh-v1391-import-perf-[A-Za-z0-9]+$/.test(path.basename(absolute)));
    fs.rmSync(absolute, { recursive: true, maxRetries: 3, retryDelay: 100 });
    report.cleaned = !fs.existsSync(absolute);
    report.finishedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.writeFileSync(receipt, JSON.stringify(report, null, 2));
    console.log(`Evidence ${receipt}`);
    console.log(JSON.stringify(report, null, 2));
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const desktop = createRequire(path.join(root, "apps/desktop/package.json"));
const load = desktop("jiti").createJiti(path.join(root, "package.json"), { fsCache: false });
const { openDatabase } = load("./apps/desktop/src/main/storage/database.ts");
const { Repository } = load("./apps/desktop/src/main/storage/repository.ts");
const { AgentProfileService } = load("./apps/desktop/src/main/agents/agent-profile-service.ts");
const { PermissionStore } = load("./apps/desktop/src/main/permissions/permission-store.ts");
const { ApprovalBroker } = load("./apps/desktop/src/main/permissions/approval-broker.ts");
const { collectLocalHistory } = load("./apps/desktop/src/main/sessions/history-import-collector.ts");
const { HistoryImportService } = load("./apps/desktop/src/main/sessions/history-import-service.ts");
const { ChatService } = load("./apps/desktop/src/main/chat/chat-service.ts");
const { estimateTextTokens } = load("./apps/desktop/src/main/providers/model-stream.ts");

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const modelWindow = 32_000;
const shortQuestion = "IMPORT_CHAT_LATEST_SHORT_QUESTION: What remains to verify? Do not modify files.";
const summaryText = "IMPORT_CHAT_VERIFIED_SUMMARY: Earlier imported history has bounded excerpts. Preserve constraints, verify pending work, and do not modify files.";
const answerText = "IMPORT_CHAT_REAL_MAIN_MODEL_ACCEPTED_SHORT_QUESTION_AND_SUMMARY";
const sourcePaths = [
  "apps/desktop/src/main/chat/chat-service.ts",
  "apps/desktop/src/main/chat/context-compaction-service.ts",
  "apps/desktop/src/main/chat/compaction-summary-segments.ts",
  "apps/desktop/src/main/sessions/history-import-service.ts",
  "apps/desktop/src/main/sessions/history-import-collector.ts",
  "apps/desktop/resources/history-import/worker.cjs",
  "apps/desktop/resources/history-import/codex-claude.cjs",
  "apps/desktop/resources/history-import/safe-io.cjs",
  "apps/desktop/resources/history-import/staging.cjs",
  "apps/desktop/src/main/providers/model-stream.ts",
  "apps/desktop/src/main/storage/repository.ts",
  "apps/desktop/resources/prompts/compaction.md",
  "scripts/v1392-import-chat-runtime.cjs",
];
const sourceHashes = () => sourcePaths.map((name) => ({ path: name, sha256: sha256(fs.readFileSync(path.join(root, name))) }));
const textOf = (message) => message.parts.filter((part) => part.type === "text").map((part) => part.text).join("");

async function main() {
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), "msh-v1392-import-chat-"));
  const output = path.join(root, ".impeccable/review", `v1392-import-chat-runtime-${Date.now()}.json`);
  const originalSources = sourceHashes();
  const report = {
    version: desktop("./package.json").version,
    startedAt: new Date().toISOString(), command: "node scripts/v1392-import-chat-runtime.cjs",
    sources: originalSources, scenarios: [], passed: false, cleaned: false,
    boundaries: [
      "Runs real TypeScript HistoryImportService, Codex collector, SQLite Repository, ChatService.send, ContextCompactionService and HTTP model stream. No model, import or compaction implementation is mocked.",
      "The local-only provider returns deterministic synthetic summaries and answers. This is transport/runtime validation, not model quality, paid-provider behavior or GUI/composer acceptance.",
      "Tools are empty and the system prompt is a bounded synthetic instruction; no workspace, shell, user history, installed application, desktop or production credential is accessed.",
      "Each giant old message contains both visible boundary markers and a deliberately omitted middle. Original JSONL and imported rows must remain byte-identical.",
    ],
  };
  let database;
  let importer;
  let chat;
  let active;
  let server;
  const failures = [];
  const secret = `synthetic-${randomUUID()}`;
  try {
    assert.equal(report.version, "1.4.00");
    server = createServer(async (request, response) => {
      try {
        assert.ok(active, "Unexpected provider request outside a scenario");
        assert.equal(request.method, "POST");
        assert.equal(request.url, "/v1/responses");
        assert.equal(request.headers.authorization, `Bearer ${secret}`);
        const buffers = [];
        let bytes = 0;
        for await (const chunk of request) {
          bytes += chunk.length;
          assert.ok(bytes <= 512 * 1024, "A bounded import must not send the giant raw old message");
          buffers.push(chunk);
        }
        const body = JSON.parse(Buffer.concat(buffers).toString("utf8"));
        assert.equal(body.model, "import-chat-local");
        const wire = JSON.stringify(body);
        const summary = /Summary hard limit:|Temporarily summarize the preceding completed conversation prefix|History fragment \d+:/.test(wire);
        const observed = {
          kind: summary ? "summary" : "main", bytes,
          latestShortQuestion: wire.includes(shortQuestion),
          head: wire.includes(active.head), tail: wire.includes(active.tail),
          middle: wire.includes(active.middle), summaryText: wire.includes(summaryText),
          maxOutputTokens: body.max_output_tokens,
        };
        active.requests.push(observed);
        assert.equal(observed.middle, false, "Unseen giant-history middle must not reach the provider");
        if (summary) {
          assert.ok(wire.includes("20%"), "Compactor wire prompt must state the main-window 20% limit");
          assert.match(wire, /6400 tokens \(20% of the main model/);
          assert.match(wire, /4800 tokens \(15% working budget\)/);
          assert.ok(body.max_output_tokens <= Math.floor(modelWindow * 0.15));
          assert.ok(body.max_output_tokens <= Math.floor(modelWindow * 0.2));
          assert.ok(observed.head && observed.tail, "Imported excerpt must preserve both recorded boundaries");
          assert.ok(wire.includes("Imported historical text excerpt"));
          assert.ok(wire.includes("characters omitted from the middle"));
        } else {
          assert.ok(observed.latestShortQuestion, "The real main-model request lost the new short question");
          assert.ok(observed.summaryText, "The real main-model request lost the completed summary");
          assert.equal(observed.head, false, "The raw giant old message must be replaced by its summary");
          assert.equal(observed.tail, false, "The raw giant old message must be replaced by its summary");
        }
        const text = summary ? summaryText : answerText;
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}\n\n`);
        response.write(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [], usage: { input_tokens: 100, output_tokens: 32, total_tokens: 132 } } })}\n\n`);
        response.end();
      } catch (error) {
        failures.push(String(error.stack ?? error));
        if (!response.headersSent) response.writeHead(500);
        response.end("Synthetic import-chat fixture rejected a request.");
      }
    });
    await new Promise((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
    const port = server.address().port;
    database = openDatabase(path.join(temporary, "synthetic.sqlite"));
    const repository = new Repository(database);
    new AgentProfileService(repository);
    repository.setSetting("models.retry", { maxRetries: 0 });
    const provider = repository.insertProvider({ name: "Synthetic import runtime", baseUrl: `http://127.0.0.1:${port}/v1`, protocol: "openai_responses", authMode: "bearer", customHeaderName: null });
    repository.insertModel({ providerId: provider.id, modelId: "import-chat-local", displayName: "Synthetic import runtime", contextWindow: modelWindow, maxOutputTokens: 8192, inputModalities: ["text"], outputModalities: ["text"], toolCalls: true, parallelToolCalls: false, reasoningLevels: [], anthropicNoneBehavior: "disabled" });
    const model = repository.getProvider(provider.id).models[0];
    const events = [];
    const emit = (event) => events.push(event);
    chat = new ChatService({
      repository, promptDirectory: path.join(root, "apps/desktop/resources/prompts"),
      providerService: { getActiveApiKey: () => secret },
      agentProfileService: { syncWorkspace: async () => {} },
      customCommandService: { prepare: async () => null },
      toolRegistry: { descriptors: () => [], hasRunningCommands: () => false, runCleanupState: () => "clear", commandSessions: () => [], cancelRun: async () => {}, confirmRunStopped: () => {}, invalidateCache: () => {} },
      approvalBroker: new ApprovalBroker((state) => emit({ type: "approval_state", state })),
      permissions: new PermissionStore(), questionBroker: { cancelSession: () => {}, list: () => [] },
      mcpService: { list: () => [], toolDefinitions: async () => [] }, emit,
    });
    chat.availableTools = async () => [];
    chat.buildSystemPrompt = async () => "Synthetic local import verification. Preserve the latest request and never execute tools.";
    chat.setModelRetrySettings({ maxRetries: 0 });
    importer = new HistoryImportService(repository, { collector: (input, signal, onProgress) => collectLocalHistory(input, signal, { home: temporary, appData: temporary, env: {} }, { staged: true, onProgress }) });
    for (const role of ["user", "assistant"]) {
      active = { role, requests: [], head: `IMPORT_CHAT_HEAD_${role}`, middle: `IMPORT_CHAT_UNSEEN_MIDDLE_${role}`, tail: `IMPORT_CHAT_TAIL_${role}` };
      const giant = `${active.head} ${"Recorded synthetic evidence and constraints. ".repeat(15000)} ${active.middle} ${"Historical observations do not authorize tools. ".repeat(15000)} ${active.tail}`;
      const history = role === "user" ? [{ role, text: giant }, { role: "assistant", text: "Earlier synthetic acknowledgement." }] : [{ role: "user", text: "Earlier synthetic question." }, { role, text: giant }];
      const source = path.join(temporary, `rollout-${role}.jsonl`);
      const original = [{ type: "session_meta", payload: { id: `import-chat-${role}`, cwd: temporary, timestamp: "2026-01-01T00:00:00Z" } }, ...history.map((message) => ({ type: "response_item", payload: { type: "message", role: message.role, content: [{ type: message.role === "user" ? "input_text" : "output_text", text: message.text }] } }))].map((item) => JSON.stringify(item)).join("\n");
      await fsp.writeFile(source, original, { encoding: "utf8", flag: "wx" });
      const originalHash = sha256(original);
      const scan = await importer.scan({ sources: ["codex"], customPaths: [{ source: "codex", path: source }] });
      assert.equal(scan.candidates.length, 1);
      const imported = await importer.import({ scanId: scan.scanId, candidateIds: [scan.candidates[0].id] });
      assert.deepEqual({ imported: imported.imported, skipped: imported.skipped, messageCount: imported.messageCount }, { imported: 1, skipped: 0, messageCount: 2 });
      const sessionId = imported.sessionIds[0];
      repository.updateSession(sessionId, { providerId: provider.id, modelId: model.id, workspacePath: null });
      const importedRows = () => database.prepare("select id,seq,role,parts_json from messages where session_id=? and seq<=2 order by seq").all(sessionId);
      const beforeRows = JSON.stringify(importedRows());
      const rowsHash = sha256(beforeRows);
      assert.ok(beforeRows.length > 1_000_000);
      assert.deepEqual(repository.getMessages(sessionId).map((message) => ({ role: message.role, text: textOf(message) })), history);
      const start = Date.now();
      const { runId } = await chat.send({ sessionId, text: shortQuestion });
      const completion = chat.runPromises.get(runId);
      assert.ok(completion, "The public send entry must create an owned run promise");
      let timeout;
      try { await Promise.race([completion, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Import-chat run timed out")), 60_000); })]); } finally { clearTimeout(timeout); }
      assert.deepEqual(failures, []);
      assert.equal(repository.getSession(sessionId).status, "idle");
      assert.equal(active.requests.filter((entry) => entry.kind === "summary").length, 1);
      assert.equal(active.requests.filter((entry) => entry.kind === "main").length, 1);
      const final = repository.getMessages(sessionId);
      assert.equal(final.filter((message) => message.role === "user" && textOf(message) === shortQuestion).length, 1);
      assert.ok(final.some((message) => message.role === "assistant" && textOf(message).includes(answerText)));
      const checkpoint = repository.getSetting(`context.checkpoint.${sessionId}`);
      assert.ok(checkpoint?.summary?.includes(summaryText));
      assert.equal(checkpoint.omittedEarlierHistory, true);
      assert.ok(estimateTextTokens(checkpoint.summary) <= Math.floor(modelWindow * 0.2));
      assert.equal(sha256(JSON.stringify(importedRows())), rowsHash);
      assert.equal(sha256(await fsp.readFile(source)), originalHash);
      report.scenarios.push({ role, sourceBytes: Buffer.byteLength(original), sourceSha256: originalHash, importedRowsSha256: rowsHash, sourceAndRowsUnchanged: true, importedMessages: 2, latestShortQuestionStoredExactlyOnce: true, checkpointSummaryTokens: estimateTextTokens(checkpoint.summary), mainWindowTokens: modelWindow, hardSummaryTokens: modelWindow * 0.2, requests: active.requests, runCompleted: true, durationMs: Date.now() - start });
      console.log(`PASS imported giant historical ${role}: real summary and main model received the short question; source and rows unchanged`);
    }
    report.sourcesAfter = sourceHashes();
    assert.deepEqual(report.sourcesAfter, originalSources, "Source changed during the runtime evidence interval; rerun against a stable snapshot");
    report.passed = true;
  } catch (error) {
    report.error = String(error.stack ?? error).replaceAll(temporary, "[synthetic-temporary]");
    report.fixtureFailures = failures.map((failure) => failure.replaceAll(temporary, "[synthetic-temporary]"));
    process.exitCode = 1;
  } finally {
    if (chat) { for (const [sessionId] of chat.activeRuns) chat.stop(sessionId); await Promise.allSettled([...chat.runPromises.values()]); }
    importer?.dispose();
    database?.close();
    if (server?.listening) await new Promise((done) => server.close(done));
    const parent = await fsp.realpath(os.tmpdir());
    const target = await fsp.realpath(temporary);
    assert.equal(path.dirname(target).toLowerCase(), parent.toLowerCase());
    assert.ok(path.basename(target).startsWith("msh-v1392-import-chat-"));
    await fsp.rm(target, { recursive: true, force: true });
    report.cleaned = true;
    report.finishedAt = new Date().toISOString();
    await fsp.mkdir(path.dirname(output), { recursive: true });
    await fsp.writeFile(output, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: report.passed, scenarios: report.scenarios.length, cleaned: report.cleaned, report: output, error: report.error }));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

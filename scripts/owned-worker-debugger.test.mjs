import assert from "node:assert/strict";
import test from "node:test";
import { createOwnedWorkerDebugger } from "./owned-worker-debugger.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fixture({ verify = () => {}, timeout = 1000 } = {}) {
  const events = new Map();
  const commands = [];
  const failures = [];
  const receipt = {};
  const client = {
    onEvent(method, listener) {
      if (!events.has(method)) events.set(method, new Set());
      events.get(method).add(listener);
      return () => events.get(method)?.delete(listener);
    },
    async send(method, params) {
      const outer = deferred();
      commands.push({ method, params, outer });
      if (method === "NodeWorker.enable") outer.resolve({});
      return outer.promise;
    },
  };
  const debuggerClient = createOwnedWorkerDebugger({ client, verify, receipt,
    onFailure: (error) => failures.push(error), acknowledgementTimeoutMs: timeout });
  const emit = (method, params) => { for (const callback of events.get(method) ?? []) callback(params); };
  const attach = (sessionId = "owned-session", workerId = "12") => emit("NodeWorker.attachedToWorker", {
    sessionId, workerInfo: { workerId, type: "worker" }, waitingForDebugger: true,
  });
  const acknowledge = (command, extra = {}) => emit("NodeWorker.receivedMessageFromWorker", {
    sessionId: command.params.sessionId,
    message: JSON.stringify({ id: JSON.parse(command.params.message).id, result: {}, ...extra }),
  });
  const tick = () => new Promise((done) => setImmediate(done));
  return { debuggerClient, commands, failures, receipt, emit, attach, acknowledge, tick, events };
}

test("enables only after startup ownership verification", async () => {
  const gate = deferred();
  const { debuggerClient, commands } = fixture({ verify: () => gate.promise });
  const enabling = debuggerClient.enable();
  assert.equal(commands.length, 0);
  gate.resolve();
  await enabling;
  assert.deepEqual(commands.map(({ method, params }) => [method, params]), [
    ["NodeWorker.enable", { waitForDebuggerOnStart: false }],
  ]);
  debuggerClient.connectionClosed();
  await debuggerClient.assertHealthy();
});

test("ownership failure prevents enabling and worker transport", async () => {
  const { debuggerClient, commands } = fixture({ verify: () => { throw new Error("PID/profile changed"); } });
  await assert.rejects(debuggerClient.enable(), /PID\/profile changed/);
  assert.equal(commands.length, 0);
  debuggerClient.connectionClosed();
});

for (const nestedFirst of [true, false]) {
  test(`resume requires both acknowledgements, nested first ${nestedFirst}`, async () => {
    let verifies = 0;
    const f = fixture({ verify: () => { verifies++; } });
    await f.debuggerClient.enable();
    f.attach();
    await f.tick();
    const command = f.commands.at(-1);
    assert.equal(command.method, "NodeWorker.sendMessageToWorker");
    assert.deepEqual(JSON.parse(command.params.message), { id: 1, method: "Runtime.runIfWaitingForDebugger" });
    if (nestedFirst) f.acknowledge(command); else command.outer.resolve({});
    await f.tick();
    assert.equal(f.receipt.resumed.length, 0);
    let healthy = false;
    const check = f.debuggerClient.assertHealthy().then(() => { healthy = true; });
    await f.tick();
    assert.equal(healthy, false);
    if (nestedFirst) command.outer.resolve({}); else f.acknowledge(command);
    await check;
    assert.equal(verifies, 2);
    assert.equal(f.receipt.resumed.length, 1);
    assert.equal(f.receipt.resumed[0].outerAcknowledged, true);
    assert.equal(f.receipt.resumed[0].nestedAcknowledged, true);
    f.emit("NodeWorker.detachedFromWorker", { sessionId: "owned-session" });
    f.debuggerClient.connectionClosed();
    await f.debuggerClient.assertHealthy();
  });
}

test("outer failure remains fatal after a successful nested reply", async () => {
  const f = fixture();
  await f.debuggerClient.enable();
  f.attach();
  await f.tick();
  const command = f.commands.at(-1);
  f.acknowledge(command);
  command.outer.reject(new Error("outer transport rejected"));
  await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
  assert.equal(f.receipt.resumed.length, 0);
  assert.match(f.receipt.failures[0], /outer transport rejected/);
  f.debuggerClient.connectionClosed();
});

test("missing acknowledgement times out without weakening the product budget", async () => {
  const f = fixture({ timeout: 15 });
  await f.debuggerClient.enable();
  f.attach();
  await f.tick();
  f.commands.at(-1).outer.resolve({});
  await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
  assert.match(f.receipt.failures[0], /acknowledgements timed out/);
  f.debuggerClient.connectionClosed();
});

test("detach before acknowledgement fails and drains the command", async () => {
  const f = fixture();
  await f.debuggerClient.enable();
  f.attach();
  await f.tick();
  f.emit("NodeWorker.detachedFromWorker", { sessionId: "owned-session" });
  await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
  assert.match(f.receipt.failures[0], /detached before acknowledgements/);
  f.debuggerClient.connectionClosed();
});

test("connection close rejects in-flight acknowledgements and stays failed at the final gate", async () => {
  const f = fixture();
  await f.debuggerClient.enable();
  f.attach();
  await f.tick();
  f.debuggerClient.connectionClosed();
  await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
  assert.match(f.receipt.failures[0], /connection closed/);
  assert.ok([...f.events.values()].every((listeners) => listeners.size === 0));
});

test("attach ownership is rechecked before a worker can resume", async () => {
  let checks = 0;
  const f = fixture({ verify: () => { if (++checks > 1) throw new Error("Owned profile changed"); } });
  await f.debuggerClient.enable();
  f.attach();
  await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
  assert.equal(f.commands.length, 1);
  assert.match(f.receipt.failures[0], /Owned profile changed/);
  f.debuggerClient.connectionClosed();
});

test("duplicate or foreign worker sessions cannot satisfy the health gate", async () => {
  const f = fixture();
  await f.debuggerClient.enable();
  f.attach();
  await f.tick();
  const command = f.commands.at(-1);
  command.outer.resolve({});
  f.acknowledge(command);
  await f.debuggerClient.assertHealthy();
  f.attach();
  f.emit("NodeWorker.receivedMessageFromWorker", { sessionId: "foreign", message: "{}" });
  await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
  assert.ok(f.receipt.failures.some((message) => message.includes("Duplicate")));
  assert.ok(f.receipt.failures.some((message) => message.includes("attached owned session")));
  f.debuggerClient.connectionClosed();
});

test("malformed nested replies and duplicate pending replies fail closed", async () => {
  for (const malformed of [true, false]) {
    const f = fixture();
    await f.debuggerClient.enable();
    f.attach();
    await f.tick();
    const command = f.commands.at(-1);
    if (malformed) f.emit("NodeWorker.receivedMessageFromWorker", { sessionId: "owned-session", message: "{" });
    else { f.acknowledge(command); f.acknowledge(command); }
    await assert.rejects(f.debuggerClient.assertHealthy(), /Owned Worker debugger failed/);
    assert.equal(f.receipt.resumed.length, 0);
    f.debuggerClient.connectionClosed();
  }
});

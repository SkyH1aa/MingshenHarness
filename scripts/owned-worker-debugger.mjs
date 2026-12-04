import assert from "node:assert/strict";

export function createOwnedWorkerDebugger({
  client,
  verify,
  receipt = {},
  onFailure = () => {},
  acknowledgementTimeoutMs = 1000,
}) {
  assert.equal(typeof client?.send, "function", "Owned Worker debugger requires a main inspector");
  assert.equal(typeof client.onEvent, "function", "Owned Worker debugger requires main inspector events");
  assert.equal(typeof verify, "function", "Owned Worker debugger requires an ownership verifier");
  assert.ok(Number.isFinite(acknowledgementTimeoutMs) && acknowledgementTimeoutMs > 0);
  Object.assign(receipt, { enabled: false, resumed: [], detached: [], failures: [] });
  const sessions = new Map();
  const seenSessions = new Set();
  const pending = new Map();
  const resumes = new Set();
  let enabled = false;
  let closed = false;
  let sequence = 0;

  const recordFailure = (error) => {
    const text = String(error);
    if (!receipt.failures.includes(text)) {
      receipt.failures.push(text);
      onFailure(error);
    }
  };
  const rejectCommand = (key, error) => {
    const command = pending.get(key);
    if (!command) return;
    pending.delete(key);
    clearTimeout(command.timer);
    command.reject(error);
  };
  const finishCommand = (key) => {
    const command = pending.get(key);
    if (!command?.outerAcknowledged || !command.nestedAcknowledged) return;
    pending.delete(key);
    clearTimeout(command.timer);
    command.done();
  };
  const rejectSession = (sessionId, error) => {
    for (const [key, command] of pending)
      if (command.sessionId === sessionId) rejectCommand(key, error);
  };

  async function resume(params) {
    assert.ok(enabled && !closed, "Owned Worker debugger is not enabled");
    assert.equal(params?.workerInfo?.type, "worker");
    assert.match(params.workerInfo.workerId, /^[0-9]+$/);
    assert.ok(typeof params.sessionId === "string" && params.sessionId.length > 0
      && params.sessionId.length <= 128, "Invalid owned Worker debugger session");
    assert.ok(!seenSessions.has(params.sessionId), "Duplicate owned Worker debugger session");
    seenSessions.add(params.sessionId);
    const session = { workerId: params.workerInfo.workerId, detached: false };
    sessions.set(params.sessionId, session);
    await verify();
    assert.ok(enabled && !closed && !session.detached,
      "Owned Worker debugger detached before resume");
    const commandId = ++sequence;
    const key = `${params.sessionId}:${commandId}`;
    const started = Date.now();
    await new Promise((done, reject) => {
      const command = {
        done, reject, sessionId: params.sessionId,
        outerAcknowledged: false, nestedAcknowledged: false,
      };
      command.timer = setTimeout(() => rejectCommand(key,
        new Error("Owned Worker debugger resume acknowledgements timed out")), acknowledgementTimeoutMs);
      pending.set(key, command);
      // The nested command reply alone does not confirm the outer transport accepted it.
      void Promise.resolve().then(() => client.send("NodeWorker.sendMessageToWorker", {
        sessionId: params.sessionId,
        message: JSON.stringify({ id: commandId, method: "Runtime.runIfWaitingForDebugger" }),
      })).then(() => {
        const current = pending.get(key);
        if (current) { current.outerAcknowledged = true; finishCommand(key); }
      }, (error) => rejectCommand(key, error));
    });
    receipt.resumed.push({ workerId: session.workerId, sessionId: params.sessionId,
      waitingForDebugger: params.waitingForDebugger === true,
      acknowledgementMs: Date.now() - started, outerAcknowledged: true, nestedAcknowledged: true });
  }

  const unsubscribe = [
    client.onEvent("NodeWorker.attachedToWorker", (params) => {
      const task = resume(params).catch(recordFailure);
      resumes.add(task);
      void task.finally(() => resumes.delete(task));
    }),
    client.onEvent("NodeWorker.receivedMessageFromWorker", (params) => {
      try {
        assert.ok(enabled && !closed && sessions.has(params?.sessionId),
          "Worker message did not belong to an attached owned session");
        const reply = JSON.parse(params.message);
        assert.ok(reply && typeof reply === "object", "Invalid owned Worker debugger message");
        if (!Object.hasOwn(reply, "id")) return;
        const key = `${params.sessionId}:${reply.id}`;
        const command = pending.get(key);
        if (!command) return;
        if (reply.error) rejectCommand(key, new Error(reply.error.message));
        else {
          assert.ok(Object.hasOwn(reply, "result"), "Invalid owned Worker resume acknowledgement");
          assert.equal(command.nestedAcknowledged, false, "Duplicate owned Worker resume acknowledgement");
          command.nestedAcknowledged = true;
          finishCommand(key);
        }
      } catch (error) {
        recordFailure(error);
        rejectSession(params?.sessionId, error);
      }
    }),
    client.onEvent("NodeWorker.detachedFromWorker", (params) => {
      const session = sessions.get(params?.sessionId);
      if (!session) { recordFailure(new Error("Detached Worker did not belong to an attached owned session")); return; }
      session.detached = true;
      rejectSession(params.sessionId, new Error("Owned Worker debugger detached before acknowledgements"));
      receipt.detached.push({ workerId: session.workerId, sessionId: params.sessionId });
      sessions.delete(params.sessionId);
    }),
  ];

  return {
    receipt,
    async enable() {
      assert.ok(!enabled && !closed, "Owned Worker debugger was already enabled or closed");
      await verify();
      enabled = true;
      try {
        await client.send("NodeWorker.enable", { waitForDebuggerOnStart: false });
        receipt.enabled = true;
      } catch (error) {
        enabled = false;
        recordFailure(error);
        throw error;
      }
    },
    async assertHealthy() {
      while (resumes.size) await Promise.allSettled([...resumes]);
      assert.deepEqual(receipt.failures, [], "Owned Worker debugger failed");
      assert.equal(pending.size, 0, "Owned Worker debugger acknowledgement is pending");
      assert.equal(resumes.size, 0, "Owned Worker debugger resume is pending");
    },
    connectionClosed() {
      if (closed) return;
      closed = true;
      enabled = false;
      for (const key of pending.keys()) rejectCommand(key, new Error("Owned Worker debugger connection closed"));
      sessions.clear();
      for (const remove of unsubscribe) remove();
    },
  };
}

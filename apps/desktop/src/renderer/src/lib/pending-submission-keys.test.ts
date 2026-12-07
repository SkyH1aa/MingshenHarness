import { describe, expect, it } from "vitest";
import { PendingSubmissionKeys } from "./pending-submission-keys";

describe("pending submission idempotency keys", () => {
  it("reuses a key only for the same uncertain draft submission", () => {
    let sequence = 0;
    const keys = new PendingSubmissionKeys(() => `key-${++sequence}`);
    const first = { sessionId: "session", draftRevision: "revision-1" };

    expect(keys.acquire(first)).toBe("key-1");
    expect(keys.acquire(first)).toBe("key-1");
    expect(keys.acquire({ ...first, temporaryInstruction: "instruction" })).toBe("key-2");
    expect(keys.acquire({ ...first, goalId: "goal-1" })).toBe("key-3");
    expect(keys.acquire({ ...first, draftRevision: "revision-2" })).toBe("key-4");
  });

  it("clears only the confirmed signature and starts a new request afterwards", () => {
    let sequence = 0;
    const keys = new PendingSubmissionKeys(() => `key-${++sequence}`);
    const first = { sessionId: "session", draftRevision: "revision-1" };
    const second = { sessionId: "session", draftRevision: "revision-2" };

    expect(keys.acquire(first)).toBe("key-1");
    keys.release(second);
    expect(keys.acquire(first)).toBe("key-1");
    keys.release(first);
    expect(keys.acquire(first)).toBe("key-2");
  });

  it("keeps three simultaneous mode submissions distinct through out-of-order receipts", () => {
    let sequence = 0;
    const keys = new PendingSubmissionKeys(() => `key-${++sequence}`);
    const [code, work, chat] = ["code-session", "work-session", "chat-session"].map(
      (sessionId) => ({ sessionId, draftRevision: "same-revision" }),
    );
    expect.assert(code && work && chat);
    expect([keys.acquire(code), keys.acquire(work), keys.acquire(chat)]).toEqual([
      "key-1",
      "key-2",
      "key-3",
    ]);
    keys.release(work);
    expect(keys.acquire(code)).toBe("key-1");
    expect(keys.acquire(chat)).toBe("key-3");
    keys.forgetSession(chat.sessionId);
    expect(keys.acquire(code)).toBe("key-1");
    expect(keys.acquire(work)).toBe("key-4");
    expect(keys.acquire(chat)).toBe("key-5");
  });

  it("reuses an uncertain rewrite key only for the same message and edited text", () => {
    let sequence = 0;
    const keys = new PendingSubmissionKeys(() => `rewrite-${++sequence}`);
    const rewrite = {
      sessionId: "session",
      draftRevision: "rewrite:message-1",
      rewriteMessageId: "message-1",
      rewriteText: "  revised request  ",
    };

    expect(keys.acquire(rewrite)).toBe("rewrite-1");
    expect(keys.acquire({ ...rewrite, rewriteText: "revised request" })).toBe("rewrite-1");
    expect(keys.acquire({ ...rewrite, rewriteText: "another request" })).toBe("rewrite-2");
    expect(keys.acquire({ ...rewrite, rewriteMessageId: "message-2" })).toBe("rewrite-3");
    keys.release(rewrite);
    expect(keys.acquire(rewrite)).toBe("rewrite-4");
  });
});

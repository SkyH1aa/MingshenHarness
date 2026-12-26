import type { DatabaseSync } from "node:sqlite";
import type { MessagePart, SessionMessage } from "../../shared/domain";
import type { ToolOutcome } from "../../shared/tool-outcome";

type ToolResultPart = Extract<MessagePart, { type: "tool_result" }>;
type Phase = "queued" | "reading" | "dispatched" | "hook" | "settled";
type OutstandingCall = {
  callId: string;
  seq: number;
  name: string | null;
  phase: Phase;
};
interface Receipt {
  phase: Phase;
  effect: ToolOutcome["effect"] | null;
  status: ToolOutcome["status"] | null;
  retryable: number | null;
}

/** Only outstanding tool messages live here. The message FK also handles rewinds and deletion. */
export class ToolDispatchOutbox {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`create table if not exists chat_tool_dispatch_v1 (
      session_id text not null, run_id text not null, call_id text not null,
      message_id text not null references messages(id) on delete cascade,
      phase text not null, effect text, status text, retryable integer,
      primary key(session_id, run_id, call_id)
    )`);
    db.exec(
      "create index if not exists chat_tool_dispatch_message_idx on chat_tool_dispatch_v1(message_id)",
    );
  }

  enqueue(message: SessionMessage, runId: string): void {
    const insert = this.db.prepare(`insert into chat_tool_dispatch_v1
      (session_id, run_id, call_id, message_id, phase) values (?, ?, ?, ?, 'queued')`);
    for (const part of message.parts) {
      if (part.type === "tool_call") insert.run(message.sessionId, runId, part.callId, message.id);
    }
  }

  dispatch(sessionId: string, runId: string, callId: string, readOnly: boolean): void {
    this.db
      .prepare(`update chat_tool_dispatch_v1 set phase = ?
      where session_id = ? and run_id = ? and call_id = ? and phase in ('queued','reading')`)
      .run(readOnly ? "reading" : "dispatched", sessionId, runId, callId);
  }

  hookStarted(sessionId: string, runId: string, callId: string): void {
    this.db
      .prepare(`update chat_tool_dispatch_v1 set phase = 'hook'
        where session_id = ? and run_id = ? and call_id = ?`)
      .run(sessionId, runId, callId);
  }

  settle(
    sessionId: string,
    runId: string,
    callId: string,
    outcome: ToolOutcome,
    unfinished: boolean,
  ): void {
    this.db
      .prepare(`update chat_tool_dispatch_v1 set phase = 'settled', effect = ?, status = ?, retryable = ?
      where session_id = ? and run_id = ? and call_id = ? and phase <> 'hook'`)
      .run(
        unfinished ? "uncertain" : outcome.effect,
        outcome.status,
        Number(!unfinished && outcome.retryable),
        sessionId,
        runId,
        callId,
      );
  }

  consume(sessionId: string, runId: string, callId: string): void {
    this.db
      .prepare(
        "delete from chat_tool_dispatch_v1 where session_id = ? and run_id = ? and call_id = ?",
      )
      .run(sessionId, runId, callId);
  }

  /** Outstanding requests in committed assistant order, including a crash
   * between enqueuing the assistant message and saving the step checkpoint. */
  outstandingForTurn(sessionId: string, runId: string): OutstandingCall[] {
    return this.db
      .prepare(
        `select d.call_id as callId, m.seq as seq, d.phase,
       (select json_extract(p.value, '$.name') from json_each(m.parts_json) p
         where json_extract(p.value,'$.type') = 'tool_call' and json_extract(p.value,'$.callId') = d.call_id limit 1) as name
       from chat_tool_dispatch_v1 d
       join messages m on m.id = d.message_id and m.session_id = d.session_id
       where d.session_id = ? and d.run_id = ? order by m.seq, d.rowid`,
      )
      .all(sessionId, runId) as OutstandingCall[];
  }

  recover(sessionId: string, seq: number, callId: string, name: string): ToolResultPart {
    const receipt = this.db
      .prepare(`select d.phase, d.effect, d.status, d.retryable from messages m
      join chat_tool_dispatch_v1 d on d.message_id = m.id
      where m.session_id = ? and m.seq = ? and d.call_id = ?`)
      .get(sessionId, seq, callId) as Receipt | undefined;
    let effect: ToolOutcome["effect"] = "uncertain";
    let retryable = false;
    let detail =
      "No confirmed result was saved. Do not replay this operation automatically. Inspect affected state before continuing.";
    let code = "INTERRUPTED_OUTCOME_UNKNOWN";
    if (receipt?.phase === "queued" || receipt?.phase === "reading") {
      effect = "none";
      retryable = true;
      code = receipt.phase === "queued" ? "TOOL_NOT_DISPATCHED" : "READ_RESULT_UNAVAILABLE";
      detail =
        receipt.phase === "queued"
          ? "The host recorded the request but did not dispatch the tool. Configured hooks may have run; inspect their effects separately. A fresh request can be made if the task still needs it."
          : "The host dispatched a read-only operation. Its output was not committed. Read again if the task still needs it.";
    } else if (receipt?.phase === "hook") {
      code = "HOOK_OUTCOME_UNKNOWN";
      detail =
        "An executable hook started during this tool call. Its effects or the tool result may not have been recorded. Inspect affected state before continuing; do not replay automatically.";
    } else if (receipt?.phase === "settled" && receipt.effect !== null) {
      effect = receipt.effect;
      retryable = effect === "none" && receipt.retryable === 1;
      code = "TOOL_SETTLED_OUTPUT_UNAVAILABLE";
      detail =
        `The host settled the tool (${receipt.status}, effect ${effect}) before its output was committed. ` +
        (effect === "none"
          ? "Continue from this receipt or request a fresh read as needed."
          : effect === "confirmed"
            ? "The recorded effect already happened. Do not repeat it to recover the output."
            : "Inspect the affected state before further effects. Do not replay automatically.");
    }
    return {
      type: "tool_result",
      callId,
      isError: true,
      output: `INTERRUPTED_TOOL: ${name}. ${detail}`,
      outcome: {
        status: "unverified",
        effect,
        retryable,
        codes: [code],
        validation: { status: "unverified", source: null },
        evidence: [
          {
            kind: "recovery",
            summary: receipt
              ? `Host dispatch phase: ${receipt.phase}`
              : "No matching host dispatch receipt",
          },
        ],
      },
    };
  }

  consumeRecovered(sessionId: string, seq: number, callId: string): void {
    this.db
      .prepare(`delete from chat_tool_dispatch_v1 where call_id = ? and message_id =
      (select id from messages where session_id = ? and seq = ?)`)
      .run(callId, sessionId, seq);
  }
}

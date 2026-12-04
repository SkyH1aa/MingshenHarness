import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { MingshenClient } from "../apps/desktop/resources/sdk/mingshen-client.mjs";

const cliPath = fileURLToPath(new URL("../apps/desktop/resources/sdk/mingshen-cli.mjs", import.meta.url));
const token = "synthetic-sdk-fixture";
const requests = [];

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  let rawBody = "";
  for await (const chunk of request) rawBody += chunk;
  const body = rawBody ? JSON.parse(rawBody) : null;
  requests.push({
    path: url.pathname,
    search: Object.fromEntries(url.searchParams),
    method: request.method,
    authorization: request.headers.authorization,
    idempotencyKey: request.headers["idempotency-key"],
    body,
  });
  if (request.headers.authorization !== `Bearer ${token}`) {
    response.setHeader("Content-Type", "application/json");
    response.writeHead(401);
    response.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }
  if (url.pathname === "/v1/events") {
    response.setHeader("Content-Type", "text/event-stream");
    response.end(`id: 7\ndata: ${JSON.stringify({
      eventId: 7,
      runId: "run/one",
      type: "runtime.recovered",
      event: { type: "runtime.recovered", runId: "run/one", status: "interrupted" },
    })}\n\n`);
    return;
  }
  response.setHeader("Content-Type", "application/json");
  if (url.pathname.endsWith("/snapshot")) {
    response.end(JSON.stringify({ eventCursor: 12, messagePage: {}, runsPage: {} }));
  } else if (url.pathname.endsWith("/text")) {
    response.end(JSON.stringify({ text: "sample", offset: 13, nextOffset: null, totalCharacters: 19 }));
  } else if (url.pathname.endsWith("/steer")) {
    response.end(JSON.stringify({
      runId: "run/one",
      messageId: "steer-one",
      accepted: true,
      items: [{ id: "steer-one", status: "pending", text: body.text }],
    }));
  } else if (url.pathname.endsWith("/activity")) {
    response.end(JSON.stringify({
      run: { runId: "run/one", status: "running" },
      steering: { messages: [{ id: "steer-one", status: "pending", text: "keep format" }] },
      subagents: [{ id: "child-one", status: "running", label: "Review", activity: "reading" }],
    }));
  } else if (url.pathname.endsWith("/turns")) {
    response.end(JSON.stringify({ runId: "run/one" }));
  } else {
    response.writeHead(404);
    response.end(JSON.stringify({ error: "Not found" }));
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address === "object");
const baseUrl = `http://127.0.0.1:${address.port}`;
const client = new MingshenClient({ baseUrl, token });

function cli(args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      env: { ...process.env, MINGSHEN_SERVER_URL: baseUrl, MINGSHEN_SERVER_TOKEN: token },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 10_000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (timedOut) reject(new Error(`CLI timed out: ${args[0]}`));
      else if (code !== 0) reject(new Error(`CLI failed (${code}): ${stderr}`));
      else resolve({ stdout, stderr });
    });
    child.stdin.end(input);
  });
}

try {
  await client.snapshot("session one");
  assert.equal(requests.at(-1).path, "/v1/sessions/session%20one/snapshot");
  assert.deepEqual(requests.at(-1).search, { messageLimit: "60" });

  await client.snapshot("session one", {
    messageLimit: 2,
    beforeSeq: 120,
    runLimit: 5,
    runCursor: "opaque+/=? ",
  });
  assert.deepEqual(requests.at(-1).search, {
    messageLimit: "2", beforeSeq: "120", runLimit: "5", runCursor: "opaque+/=? ",
  });
  await client.snapshot("session one", { afterSeq: 120 });
  assert.deepEqual(requests.at(-1).search, { messageLimit: "60", afterSeq: "120" });

  assert.equal((await client.messageTextPage("session one", "message/one", 13)).text, "sample");
  assert.equal(requests.at(-1).path, "/v1/sessions/session%20one/messages/message%2Fone/text");
  assert.deepEqual(requests.at(-1).search, { offset: "13" });

  const accepted = await client.steerRun("run/one", "keep format", "request-one");
  assert.equal(accepted.items[0].status, "pending");
  assert.equal(requests.at(-1).path, "/v1/runs/run%2Fone/steer");
  assert.equal(requests.at(-1).idempotencyKey, "request-one");
  assert.deepEqual(requests.at(-1).body, { text: "keep format", requestId: "request-one" });
  assert.equal((await client.runActivity("run/one")).subagents[0].id, "child-one");

  const cliSteer = await cli(["steer", "run/one", "-", "--key", "stdin-key", "--ndjson"], "guide from stdin\n");
  assert.equal(JSON.parse(cliSteer.stdout).accepted, true);
  assert.equal(requests.at(-1).idempotencyKey, "stdin-key");
  assert.deepEqual(requests.at(-1).body, { text: "guide from stdin", requestId: "stdin-key" });
  const cliPrompt = await cli(["prompt", "session one", "-", "--key", "prompt-key", "--ndjson"], "prompt from stdin\n");
  assert.equal(JSON.parse(cliPrompt.stdout).runId, "run/one");
  assert.deepEqual(requests.at(-1).body, { text: "prompt from stdin" });
  assert.equal(requests.at(-1).idempotencyKey, "prompt-key");

  const cliSnapshot = await cli(["snapshot", "session one", "--json"]);
  assert.equal(JSON.parse(cliSnapshot.stdout).eventCursor, 12);
  assert.deepEqual(requests.at(-1).search, { messageLimit: "60" });
  await cli(["snapshot", "session one", "--message-limit", "5", "--after-seq", "10", "--run-limit", "3", "--run-cursor", "cursor/+", "--json"]);
  assert.deepEqual(requests.at(-1).search, {
    messageLimit: "5", afterSeq: "10", runLimit: "3", runCursor: "cursor/+",
  });
  const cliActivity = await cli(["activity", "run/one"]);
  assert.match(cliActivity.stdout, /steering steer-one \[pending\] keep format/);
  assert.match(cliActivity.stdout, /subagent child-one \[running\] Review \(reading\)/);
  const cliMessage = await cli(["message-text", "session one", "message/one", "--offset", "13", "--json"]);
  assert.equal(JSON.parse(cliMessage.stdout).totalCharacters, 19);
  const cliWatch = await cli(["watch", "run/one", "--events", "--ndjson"]);
  assert.equal(JSON.parse(cliWatch.stdout).event.status, "interrupted");
  assert.equal(requests.at(-1).search.runId, "run/one");
  assert.ok(requests.every((request) => request.authorization === `Bearer ${token}`));

  console.log(JSON.stringify({ ok: true, passed: [
    "SDK defaults to bounded snapshots and encodes message and run cursors",
    "SDK addresses oversized message text pages",
    "SDK steering uses matching idempotency header and body and exposes activity",
    "CLI prompt and steer read standard input and forward idempotency keys",
    "CLI uses bounded snapshots and accepts message and run paging options",
    "CLI prints active steering and subagent state and reads message segments",
    "CLI event watching stops on a recovered interrupted run",
  ] }, null, 2));
} finally {
  await new Promise((resolve) => server.close(resolve));
}

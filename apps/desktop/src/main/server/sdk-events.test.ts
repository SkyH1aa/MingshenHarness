import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error The standalone SDK is distributed as JavaScript without TypeScript declarations.
import * as sdk from "../../../resources/sdk/mingshen-client.mjs";

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function clientFor(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test address.");
  return new sdk.MingshenClient({ baseUrl: `http://127.0.0.1:${address.port}`, token: "test" });
}

it("requests a finite replay and resolves after the final event", async () => {
  let follow: string | null = null;
  const client = await clientFor((request, response) => {
    follow = new URL(request.url ?? "/", "http://localhost").searchParams.get("follow");
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end('id: 1\nevent: runtime\ndata: {"eventId":1}\n\n');
  });
  const events: number[] = [];
  for await (const event of client.runtimeEvents({ follow: false })) events.push(event.eventId);
  expect(events).toEqual([1]);
  expect(follow).toBe("false");
});

it("surfaces an expired cursor after a live stream disconnects", async () => {
  const cursors: Array<string | null> = [];
  const client = await clientFor((request, response) => {
    const cursor = new URL(request.url ?? "/", "http://localhost").searchParams.get("after");
    cursors.push(cursor);
    if (cursor === "0") {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write('id: 3\nevent: runtime\ndata: {"eventId":3}\n\n');
      setTimeout(() => response.destroy(), 25);
      return;
    }
    response.writeHead(410, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ snapshotRequired: true, earliestCursor: 4 }));
  });
  const events: number[] = [];
  await expect(async () => {
    for await (const event of client.runtimeEvents({ retryMs: 5 })) events.push(event.eventId);
  }).rejects.toBeInstanceOf(sdk.MingshenCursorExpiredError);
  expect(events).toEqual([3]);
  expect(cursors).toEqual(["0", "3"]);
});

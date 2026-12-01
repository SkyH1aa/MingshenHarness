import type { EventEmitter as NodeEventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  scenario: "small",
  requests: 0,
  dnsCalls: 0,
  chunks: 0,
}));

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async (host: string) => {
    transport.dnsCalls++;
    const privateAddress =
      host === "127.0.0.1" || (transport.scenario === "rebind" && transport.dnsCalls > 1);
    return [{ address: privateAddress ? "127.0.0.1" : "93.184.216.34", family: 4 }];
  }),
}));

vi.mock("node:https", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    request: (
      url: URL,
      options: {
        signal?: AbortSignal;
        lookup: (
          host: string,
          options: { all: boolean },
          callback: (error: Error | null) => void,
        ) => void;
      },
      callback: (incoming: NodeEventEmitter & { statusCode: number; headers: object }) => void,
    ) => {
      transport.requests++;
      const request = new EventEmitter() as NodeEventEmitter & { end: () => void };
      options.signal?.addEventListener(
        "abort",
        () => request.emit("error", options.signal?.reason),
        {
          once: true,
        },
      );
      request.end = () => {
        options.lookup(url.hostname, { all: false }, (error) => {
          if (error) {
            request.emit("error", error);
            return;
          }
          if (transport.scenario === "pending") return;
          const redirect =
            transport.scenario === "redirect" ||
            (transport.scenario === "public-redirect" && transport.requests === 1);
          const incoming = Object.assign(new EventEmitter(), {
            statusCode: transport.scenario === "bad-status" ? 650 : redirect ? 302 : 200,
            headers: redirect
              ? {
                  location:
                    transport.scenario === "redirect"
                      ? "http://127.0.0.1/private"
                      : "https://cdn.example/file",
                }
              : {},
            destroyed: false,
            destroy(this: NodeEventEmitter & { destroyed: boolean }, error: Error) {
              this.destroyed = true;
              this.emit("error", error);
            },
          });
          callback(incoming);
          setImmediate(() => {
            if (redirect || transport.scenario === "bad-status") {
              incoming.emit("end");
            } else if (transport.scenario === "truncated") {
              incoming.emit("data", Buffer.from("partial"));
              incoming.emit("aborted");
            } else {
              const chunk = Buffer.alloc(1024 * 1024, 7);
              const count = transport.scenario === "large" ? 26 : 3;
              for (let index = 0; index < count && !incoming.destroyed; index++) {
                transport.chunks++;
                incoming.emit("data", chunk);
              }
              if (!incoming.destroyed) incoming.emit("end");
            }
          });
        });
      };
      return request;
    },
  };
});

import { publicDownload, publicFetch } from "./network-policy";

beforeEach(() => {
  transport.scenario = "small";
  transport.requests = 0;
  transport.dnsCalls = 0;
  transport.chunks = 0;
});

describe("public binary download transport", () => {
  it("keeps the ordinary fetch limit at 2 MiB and allows a 3 MiB download", async () => {
    await expect(publicFetch("https://files.example/test")).rejects.toThrow("2 MiB");
    expect(transport.chunks).toBe(3);
    transport.chunks = 0;
    const result = await publicDownload(
      "https://files.example/test",
      new AbortController().signal,
      "fixture",
    );
    expect((await result.arrayBuffer()).byteLength).toBe(3 * 1024 * 1024);
    expect(transport.chunks).toBe(3);
  });

  it("destroys the incoming response as soon as streamed bytes exceed 25 MiB", async () => {
    transport.scenario = "large";
    await expect(
      publicDownload("https://files.example/large", new AbortController().signal, "fixture"),
    ).rejects.toThrow("25 MiB");
    expect(transport.chunks).toBe(26);
  });

  it("rejects a truncated response instead of waiting for end", async () => {
    transport.scenario = "truncated";
    await expect(
      publicDownload("https://files.example/truncated", new AbortController().signal, "fixture"),
    ).rejects.toThrow("interrupted");
  });

  it("rejects an invalid HTTP status received on an asynchronous network event", async () => {
    transport.scenario = "bad-status";
    await expect(
      publicDownload("https://files.example/status", new AbortController().signal, "fixture"),
    ).rejects.toThrow("Invalid HTTP response status");
  });

  it("checks each redirect destination before issuing its HTTP request", async () => {
    transport.scenario = "public-redirect";
    const seen: string[] = [];
    await expect(
      publicDownload(
        "https://files.example/start",
        new AbortController().signal,
        "fixture",
        async (previous, next) => {
          seen.push(`${previous?.hostname ?? "initial"}->${next.hostname}`);
          if (next.hostname === "cdn.example") throw new Error("destination denied");
        },
      ),
    ).rejects.toThrow("destination denied");
    expect(seen).toEqual(["initial->files.example", "files.example->cdn.example"]);
    expect(transport.requests).toBe(1);
  });

  it("rejects private redirects and DNS rebinding before a private connection", async () => {
    transport.scenario = "redirect";
    await expect(
      publicDownload("https://files.example/redirect", new AbortController().signal, "fixture"),
    ).rejects.toThrow(/private|loopback/i);
    expect(transport.requests).toBe(1);
    transport.scenario = "rebind";
    transport.dnsCalls = 0;
    await expect(
      publicDownload("https://files.example/rebind", new AbortController().signal, "fixture"),
    ).rejects.toThrow("Private DNS result blocked");
  });

  it("passes cancellation to the actual HTTP request", async () => {
    transport.scenario = "pending";
    const controller = new AbortController();
    const pending = publicDownload("https://files.example/wait", controller.signal, "fixture");
    await vi.waitFor(() => expect(transport.requests).toBe(1));
    controller.abort(new Error("cancelled by caller"));
    await expect(pending).rejects.toThrow("cancelled by caller");
  });
});

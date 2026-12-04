import { describe, expect, it, vi } from "vitest";
import { GuardedProtocolLines } from "./guarded-protocol-lines";

describe("GuardedProtocolLines", () => {
  it("preserves UTF-8 and CRLF split across transport chunks", () => {
    const lines: string[] = [];
    const failure = vi.fn();
    const reader = new GuardedProtocolLines(64, (line) => lines.push(line), failure);
    const bytes = Buffer.from("READY\r\n水青\r\nlast");
    for (const byte of bytes) reader.write(Buffer.from([byte]));
    reader.end();
    expect(lines).toEqual(["READY", "水青", "last"]);
    expect(failure).not.toHaveBeenCalled();
  });

  it("rejects an oversized line across chunks without waiting for a newline", () => {
    const line = vi.fn();
    const failure = vi.fn();
    const reader = new GuardedProtocolLines(8, line, failure);
    reader.write(Buffer.from("1234"));
    reader.write(Buffer.from("5678"));
    expect(failure).not.toHaveBeenCalled();
    reader.write(Buffer.from("9"));
    expect(failure).toHaveBeenCalledOnce();
    reader.write(Buffer.from("\nignored\n"));
    reader.end();
    expect(failure).toHaveBeenCalledOnce();
    expect(line).not.toHaveBeenCalled();
  });

  it("applies the existing character limit rather than a smaller UTF-8 byte limit", () => {
    const lines: string[] = [];
    const failure = vi.fn();
    const reader = new GuardedProtocolLines(4, (line) => lines.push(line), failure);
    reader.write(Buffer.from("水青水青\n"));
    reader.write(Buffer.from("next"));
    reader.end();
    expect(lines).toEqual(["水青水青", "next"]);
    expect(failure).not.toHaveBeenCalled();
  });

  it("does not count a fragmented CRLF terminator against the line limit", () => {
    const lines: string[] = [];
    const failure = vi.fn();
    const reader = new GuardedProtocolLines(4, (line) => lines.push(line), failure);
    reader.write(Buffer.from("1234\r"));
    reader.write(Buffer.from("\nnext\r\n"));
    reader.end();
    expect(lines).toEqual(["1234", "next"]);
    expect(failure).not.toHaveBeenCalled();
  });
});

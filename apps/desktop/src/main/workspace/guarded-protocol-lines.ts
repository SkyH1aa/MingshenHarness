import { StringDecoder } from "node:string_decoder";

// Bound a line while it arrives, before concatenation or JSON parsing. A missing
// newline must not bypass the guarded protocol's existing character limit.
export class GuardedProtocolLines {
  private readonly decoder = new StringDecoder("utf8");
  private readonly parts: string[] = [];
  private length = 0;
  private failed = false;

  constructor(
    private readonly maxChars: number,
    private readonly onLine: (line: string) => void,
    private readonly onFailure: () => void,
  ) {}

  write(chunk: Buffer): void {
    if (!this.failed) this.accept(this.decoder.write(chunk));
  }

  end(): void {
    if (this.failed) return;
    this.accept(this.decoder.end());
    if (!this.failed && this.length > 0) this.flush();
  }

  private accept(text: string): void {
    let offset = 0;
    while (!this.failed && offset < text.length) {
      const end = text.indexOf("\n", offset);
      const part = text.slice(offset, end < 0 ? undefined : end);
      const nextLength = this.length + part.length;
      const lastPart = part || this.parts.at(-1);
      const trailingCr = nextLength === this.maxChars + 1 && lastPart?.endsWith("\r");
      if (nextLength > this.maxChars && !trailingCr) {
        this.failed = true;
        this.parts.length = 0;
        this.length = 0;
        this.onFailure();
        return;
      }
      this.parts.push(part);
      this.length += part.length;
      if (end < 0) return;
      this.flush();
      offset = end + 1;
    }
  }

  private flush(): void {
    const line = this.parts.join("");
    this.parts.length = 0;
    this.length = 0;
    this.onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
  }
}

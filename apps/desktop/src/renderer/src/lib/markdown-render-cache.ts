interface CachedHtml {
  html: string;
  bytes: number;
}

/** Renderer-local only: never persisted, exposed as text, or sent as telemetry. */
export class MarkdownRenderCache {
  private readonly entries = new Map<string, CachedHtml>();
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private oversized = 0;

  constructor(
    private readonly maxBytes = 4 * 1024 * 1024,
    private readonly maxEntries = 128,
    private readonly maxEntryBytes = 512 * 1024,
  ) {}

  render(source: string, variant: string, generate: () => string): string {
    const key = `${variant}\0${source}`;
    const cached = this.entries.get(key);
    if (cached) {
      this.hits += 1;
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.html;
    }
    this.misses += 1;
    // Only successful, already-sanitized output is admitted by the caller.
    const html = generate();
    const bytes = (key.length + html.length) * 2;
    if (bytes > this.maxEntryBytes || bytes > this.maxBytes || this.maxEntries < 1) {
      this.oversized += 1;
      return html;
    }
    while (this.entries.size >= this.maxEntries || this.bytes + bytes > this.maxBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.bytes -= this.entries.get(oldest)?.bytes ?? 0;
      this.entries.delete(oldest);
      this.evictions += 1;
    }
    this.entries.set(key, { html, bytes });
    this.bytes += bytes;
    return html;
  }

  snapshot() {
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: this.hits + this.misses ? this.hits / (this.hits + this.misses) : 0,
      entries: this.entries.size,
      retainedTextBytes: this.bytes,
      maxBytes: this.maxBytes,
      maxEntries: this.maxEntries,
      evictions: this.evictions,
      oversized: this.oversized,
    };
  }
}

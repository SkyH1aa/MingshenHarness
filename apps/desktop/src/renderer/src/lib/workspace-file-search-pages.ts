import type {
  WorkspaceFileSearchInput,
  WorkspaceFileSearchItem,
  WorkspaceFileSearchResult,
} from "../../../shared/project-navigation";

type Search = (input: WorkspaceFileSearchInput) => Promise<WorkspaceFileSearchResult>;

/** Owns one query's cursor; discarded responses cannot leak a live scan. */
export class WorkspaceFileSearchPages {
  private readonly requestId = crypto.randomUUID();
  private cursor: string | null = null;
  private requested = false;
  private started = false;
  private disposed = false;
  private pending: Promise<WorkspaceFileSearchResult | null> | null = null;

  constructor(
    private readonly scope: { sessionId: string; query: string },
    private readonly search: Search,
  ) {}

  load(): Promise<WorkspaceFileSearchResult | null> {
    if (this.disposed || (this.started && !this.cursor)) return Promise.resolve(null);
    if (this.pending) return this.pending;
    const pending = this.fetchPage();
    this.pending = pending;
    void pending
      .finally(() => {
        if (this.pending === pending) this.pending = null;
      })
      .catch(() => {});
    return pending;
  }

  cancel(): void {
    this.disposed = true;
    this.release(this.cursor ?? (this.requested ? this.requestId : null));
    this.cursor = null;
  }

  private async fetchPage(): Promise<WorkspaceFileSearchResult | null> {
    this.requested = true;
    const result = await this.search({
      ...this.scope,
      limit: 40,
      ...(this.cursor ? { cursor: this.cursor } : { requestId: this.requestId }),
    });
    if (this.disposed) {
      this.release(result.nextCursor);
      return null;
    }
    this.started = true;
    this.cursor = result.nextCursor;
    return result;
  }

  private release(cursor: string | null): void {
    if (!cursor) return;
    void this.search({ ...this.scope, cursor, cancel: true }).catch(() => {});
  }
}

export function mergeWorkspaceFileSearchItems(
  previous: WorkspaceFileSearchItem[],
  incoming: WorkspaceFileSearchItem[],
): WorkspaceFileSearchItem[] {
  const paths = new Set(previous.map((item) => item.path));
  return [
    ...previous,
    ...incoming.filter((item) => {
      if (paths.has(item.path)) return false;
      paths.add(item.path);
      return true;
    }),
  ];
}

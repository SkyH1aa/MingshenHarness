export interface HistorySendToken {
  readonly sessionId: string;
  readonly generation: number;
}

// A send may finish after the reader has navigated or left the conversation.
export class HistorySendIntent {
  private generation = 0;
  private sessionId: string | null = null;
  private mounted = false;

  mount(sessionId: string | null): void {
    this.generation += 1;
    this.sessionId = sessionId;
    this.mounted = true;
  }

  unmount(): void {
    this.generation += 1;
    this.sessionId = null;
    this.mounted = false;
  }

  capture(sessionId: string): HistorySendToken {
    return { sessionId, generation: this.generation };
  }

  accept(token: HistorySendToken, sessionId: string): boolean {
    return (
      this.mounted &&
      this.sessionId === sessionId &&
      token.sessionId === sessionId &&
      token.generation === this.generation
    );
  }

  navigate(): void {
    this.generation += 1;
  }
}

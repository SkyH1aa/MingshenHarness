export interface TaskRegistrySnapshot {
  revision: number;
}

export class LegacyTaskRegistry {
  constructor(private snapshot: TaskRegistrySnapshot) {}

  registerLegacyTask(id: string): string {
    this.snapshot = { revision: this.snapshot.revision + 1 };
    return `legacy-task:${id}`;
  }
}

export function createLegacyTaskRegistry(): LegacyTaskRegistry {
  return new LegacyTaskRegistry({ revision: 0 });
}

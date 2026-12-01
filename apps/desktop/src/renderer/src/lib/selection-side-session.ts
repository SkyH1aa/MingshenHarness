import type { SessionView } from "../../../shared/domain";

const storagePrefix = "mingshen.selection-side.";
const pendingCreations = new Map<string, Promise<SessionView>>();

export function readSideStorage(key: string): string | null {
  try {
    return sessionStorage.getItem(`${storagePrefix}${key}`);
  } catch {
    return null;
  }
}

export function writeSideStorage(key: string, value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(`${storagePrefix}${key}`);
    else sessionStorage.setItem(`${storagePrefix}${key}`, value);
  } catch {
    // The conversation remains available in ChatAgent when browser storage is unavailable.
  }
}

export function readSideSession(parentId: string): string | null {
  try {
    return (
      localStorage.getItem(`${storagePrefix}session.${parentId}`) ??
      readSideStorage(`session.${parentId}`)
    );
  } catch {
    return readSideStorage(`session.${parentId}`);
  }
}

export function writeSideSession(parentId: string, value: string | null): void {
  writeSideStorage(`session.${parentId}`, value);
  try {
    if (value === null) localStorage.removeItem(`${storagePrefix}session.${parentId}`);
    else localStorage.setItem(`${storagePrefix}session.${parentId}`, value);
  } catch {
    // sessionStorage remains a usable fallback for the current app window.
  }
}

export function pendingSideSession(parentId: string): Promise<SessionView> | undefined {
  return pendingCreations.get(parentId);
}

export function createSideSessionOnce(
  parentId: string,
  create: () => Promise<SessionView>,
): Promise<SessionView> {
  const existing = pendingCreations.get(parentId);
  if (existing) return existing;

  const created = Promise.resolve()
    .then(create)
    .then((session) => {
      writeSideSession(parentId, session.id);
      return session;
    });
  const pending = created.finally(() => {
    if (pendingCreations.get(parentId) === pending) pendingCreations.delete(parentId);
  });
  pendingCreations.set(parentId, pending);
  return pending;
}

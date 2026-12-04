type SignatureStorage = Pick<Storage, "getItem" | "setItem">;

/** Session storage owns receipts; only storage-denied windows need a bounded fallback. */
export function createHomeSignatureDecisions(storage?: () => SignatureStorage | undefined) {
  const receipts = new Map<string, boolean>();
  return (identity: string, random = Math.random): boolean => {
    if (!identity) return false;
    const known = receipts.get(identity);
    if (known !== undefined) return known;
    const key = `mingshen.home.signature:${identity}`;
    let store: SignatureStorage | undefined;
    let saved: string | null | undefined;
    try {
      store = storage?.();
      saved = store?.getItem(key);
    } catch {
      /* The in-memory receipt remains authoritative in restricted storage. */
    }
    if (saved === "show" || saved === "hide") return saved === "show";
    const sample = random();
    const visible = Number.isFinite(sample) && sample >= 0 && sample < 0.15;
    let persisted = false;
    try {
      if (store) {
        store.setItem(key, visible ? "show" : "hide");
        persisted = true;
      }
    } catch {
      /* No user data is removed or rewritten when storage is full. */
    }
    if (!persisted) {
      receipts.set(identity, visible);
      if (receipts.size > 256) {
        const oldest = receipts.keys().next().value;
        if (oldest !== undefined) receipts.delete(oldest);
      }
    }
    return visible;
  };
}

export const shouldShowHomeSignature = createHomeSignatureDecisions(() => window.sessionStorage);

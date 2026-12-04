/** Cancel one observer without changing the lifetime of the shared run. */
export async function awaitRunCompletion(
  completion: Promise<unknown>,
  signal?: AbortSignal,
): Promise<void> {
  if (!signal) {
    await completion;
    return;
  }
  let abortHandler: (() => void) | undefined;
  try {
    await Promise.race([
      completion,
      new Promise<void>((_resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("运行已取消。"));
          return;
        }
        abortHandler = () => reject(new Error("运行已取消。"));
        signal.addEventListener("abort", abortHandler, { once: true });
      }),
    ]);
  } finally {
    if (abortHandler) signal.removeEventListener("abort", abortHandler);
  }
}

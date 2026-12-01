// This is a syntax check, not a test of whether a drive is a mapped network drive.
export function isLocalModelPath(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
): value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 4096 || value.includes("\0"))
    return false;

  if (platform !== "win32") return !value.startsWith("//");

  // Reject UNC shares and Win32/NT device namespaces before filesystem access.
  if (/^[\\/]{2}/.test(value) || /^[\\/](?:\?\?|Device|GLOBALROOT|DosDevices)[\\/]/i.test(value))
    return false;

  const rest = /^[A-Za-z]:/.test(value) ? value.slice(2) : value;
  if (rest.includes(":")) return false;
  return !rest.split(/[\\/]/).some((part) => {
    const segment = part.replace(/[ .]+$/, "");
    return /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(
      segment,
    );
  });
}

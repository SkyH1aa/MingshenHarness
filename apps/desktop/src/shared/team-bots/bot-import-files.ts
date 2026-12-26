// Owner-selected exports only. Do not read credentials, databases, scripts, histories or
// arbitrary descendants in a profile. The same allowlist runs before File.text() and on IPC.
export function botImportFile(path: string) {
  if (path.length > 180 || path.includes("..") || /[\\:\p{Cc}]/u.test(path)) return false;
  return (
    /^(?:(?:SOUL|MEMORY|IDENTITY|USER|SKILL)[.]md|memories\/(?:MEMORY|USER)[.]md|memory\/[\p{L}\p{N}_-]{1,80}[.]md|skills\/[\p{L}\p{N}_-]{1,64}\/SKILL[.]md|cron\/jobs[.]json)$/iu.test(
      path,
    ) &&
    !/(?:^|\/)(?:tokens?|sessions?|keys?|secrets?|credentials?|auth|login|cookies?)(?:\.|\/|$)/i.test(
      path,
    )
  );
}

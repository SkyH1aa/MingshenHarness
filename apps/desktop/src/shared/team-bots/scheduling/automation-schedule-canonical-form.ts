// Adapted from stablyai/orca@d0ea8932dcc6 (MIT, Lovecast Inc.). See THIRD_PARTY_NOTICES.md.
/** The form parsed, sent and stored: RRULE keywords are case-insensitive ASCII (RFC 5545 §3.3.10), and older parsers match only uppercase. */
export function canonicalAutomationSchedule(schedule: string): string {
  return schedule.includes("=")
    ? schedule.replace(/[a-z]+/g, (text) => text.toUpperCase())
    : schedule;
}

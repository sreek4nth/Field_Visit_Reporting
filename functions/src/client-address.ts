// Caller address for rate limiting (no dependencies, so it can be tested on its own).
//
// A caller can put anything in X-Forwarded-For. Google's front end and Firebase Hosting APPEND the addresses they saw at
// the right end, so only those rightmost entries are trustworthy. `trustedEntries` = how many entries at the right end
// were added by that trusted infrastructure; the leftmost of them is the address that connected to it, i.e. the caller.
//   0 (default; emulator and local runs): the header is ignored entirely, because nothing trusted appends to it there.
//   N > 0 (hosted): FORWARDED_TRUSTED_ENTRIES, measured on the deployed project in P3.2 (docs/P031_RUNBOOK.md §7).
// A value that is too small selects a Google address and groups callers together (stricter). Only a value larger than the
// real number of appended entries could select a caller-written entry, so the configured value must be the measured one.
// Express `trust proxy` is off, so nothing else in the API reads the header.
export function clientAddress(forwardedFor: string | undefined, socketAddress: string | undefined, trustedEntries: number): string {
  const trusted = Math.max(0, Math.trunc(trustedEntries) || 0);
  const chain = (forwardedFor ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (trusted > 0 && chain.length >= trusted) return chain[chain.length - trusted];
  return socketAddress ?? 'unknown';
}
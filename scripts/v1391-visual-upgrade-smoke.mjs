// Reuse the isolated source host, ownership checks and normal-exit cleanup.
process.argv.push('--visual-upgrade-only');
await import('./v1391-material-smoke.mjs');

'use strict';

// Same absolute window as Next.js so restarts do not restart the pause.
const migrationStart = Date.parse('2026-12-31T18:37:00Z');
const duration = 2 * 60 * 60 * 1000;

module.exports = function maintenanceSeconds(now = Date.now()) {
  const configured = process.env.CELEBRATION_MAINTENANCE_START;
  if (configured === 'off') return 0;
  const scheduled = configured?.endsWith('Z') ? Date.parse(configured) : NaN;
  const migration = process.env.NODE_ENV === 'production' &&
    now >= migrationStart && now < migrationStart + duration;
  const elapsed = now - (migration ? migrationStart : scheduled);
  return elapsed >= 0 && elapsed < duration ? Math.ceil((duration - elapsed) / 1000) : 0;
};

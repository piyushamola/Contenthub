'use strict';

module.exports = function maintenanceSeconds() {
  const start = process.env.CELEBRATION_MAINTENANCE_START;
  if (!start?.endsWith('Z')) return 0;
  const elapsed = Date.now() - Date.parse(start);
  const duration = 2 * 60 * 60 * 1000;
  if (!(elapsed >= 0 && elapsed < duration)) return 0;
  return Math.ceil((duration - elapsed) / 1000);
};

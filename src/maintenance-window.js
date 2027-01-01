'use strict';

// Only an explicit override reopens production.
module.exports = function maintenanceActive() {
  const mode = process.env.CELEBRATION_MAINTENANCE;
  return process.env.NODE_ENV === 'production' ? mode !== 'off' : mode === 'on';
};

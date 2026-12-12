'use strict';

const { errors } = require('@strapi/utils');

const UID = 'api::happy-birthday.happy-birthday';

async function normalizeAndEnforceUniqueRoute(event) {
  const data = event?.params?.data;
  if (!data || typeof data.customroute !== 'string') return;

  const normalized = data.customroute.trim().toLowerCase();
  if (!normalized) return;
  data.customroute = normalized;

  const query = globalThis.strapi?.db?.query?.(UID);
  if (!query || typeof query.findOne !== 'function') return;

  let currentDocumentId = data.documentId || event.params?.where?.documentId || null;
  if (!currentDocumentId && event.params?.where?.id) {
    const existingRow = await query.findOne({
      where: { id: event.params.where.id },
      select: ['documentId'],
    });
    currentDocumentId = existingRow?.documentId || null;
  }

  const conflict = await query.findOne({
    where: {
      customroute: { $eqi: normalized },
      ...(currentDocumentId ? { documentId: { $ne: currentDocumentId } } : {}),
    },
    select: ['id', 'documentId', 'customroute'],
  });
  if (conflict) {
    throw new errors.ValidationError('Custom route is already taken');
  }
}

module.exports = {
  beforeCreate: normalizeAndEnforceUniqueRoute,
  beforeUpdate: normalizeAndEnforceUniqueRoute,
};

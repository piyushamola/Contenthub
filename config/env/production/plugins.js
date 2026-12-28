'use strict';

const { productionEmail } = require('../../../src/email/provider');
const { productionUpload } = require('../../../src/upload/settings');

module.exports = ({ env }) => ({
  ...productionEmail({ env }),
  upload: { config: productionUpload(env) },
});

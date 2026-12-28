'use strict';
const { logUpload } = require('./upload/settings');
const bootstrap = require("./bootstrap");

const { registerEmail } = require('./email/provider');

module.exports = {
  register({ strapi }) {
    registerEmail({ strapi });
    logUpload(strapi);
  },
  bootstrap,
};

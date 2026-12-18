'use strict';
const bootstrap = require("./bootstrap");

const { registerEmail } = require('./email/provider');

module.exports = {
  register({ strapi }) {
    registerEmail({ strapi });
  },
  bootstrap,
};

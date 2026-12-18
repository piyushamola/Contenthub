'use strict';

const { REPLY_TO } = require('../../../src/email/settings');

module.exports = ({ env }) => {
  const enabled = env('SES_ENABLED', 'false');
  if (enabled === 'false') {
    return { email: { config: { settings: { defaultFrom: REPLY_TO, defaultReplyTo: REPLY_TO } } } };
  }
  if (enabled !== 'true') throw new Error('SES_ENABLED must be true or false');

  const required = (key) => {
    const value = env(key)?.trim();
    if (!value) throw new Error(`Missing ${key} for Amazon SES`);
    return value;
  };
  const region = required('SES_REGION');
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)) throw new Error('Invalid SES_REGION');
  // Mail Manager issues a dedicated endpoint with each credential set.
  // IAM SMTP credentials use the regional default.
  const mailManagerHost = env('SES_SMTP_HOST');
  if (mailManagerHost !== undefined &&
      !/^[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.mail-manager-smtp\.amazonaws\.com$/.test(mailManagerHost)) {
    throw new Error('Invalid SES_SMTP_HOST. Use the bare Mail Manager SMTP hostname.');
  }
  const sender = required('EMAIL_DEFAULT_FROM');
  const mailbox = '[^\\s<>,;@]+@[^\\s<>,;@]+\\.[^\\s<>,;@]+';
  if (/[\r\n]/.test(sender) || !new RegExp(`^(?:${mailbox}|[^<>,;]*<${mailbox}>)$`).test(sender)) {
    throw new Error('EMAIL_DEFAULT_FROM must specify a single SES sender');
  }

  return {
    email: {
      config: {
        provider: '@strapi/provider-email-nodemailer',
        providerOptions: {
          host: mailManagerHost ?? `email-smtp.${region}.amazonaws.com`,
          port: 587,
          secure: false, // Upgrade the connection with STARTTLS before authentication.
          requireTLS: true,
          auth: { user: required('SES_SMTP_USER'), pass: required('SES_SMTP_PASSWORD') },
        },
        settings: { defaultFrom: sender, defaultReplyTo: REPLY_TO },
      },
    },
  };
};

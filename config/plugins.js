const { productionUpload } = require('../src/upload/settings');
const { REPLY_TO } = require('../src/email/settings');

module.exports = ({ env }) => ({
  "pod-orders": { enabled: true, resolve: "./src/plugins/pod-orders" },
  upload: {
    config: env('NODE_ENV') === 'production' ? productionUpload(env) : { breakpoints: {} },
  },

  "webp-converter": {
    enabled: true,
    config: {
      mimeTypes: ["image/png", "image/jpeg", "image/jpg"],
      options: {
        quality: 100,
        effort: 4,
        smartSubsample: true,
      },
    },
  },
  // email: {
  //   config: {
  //     provider: "sendgrid",
  //     providerOptions: {
  //       apiKey: env("SENDGRID_API_KEY"),
  //     },
  //     settings: {
  //       defaultFrom: env("EMAIL_DEFAULT_FROM"),
  //       defaultReplyTo: env("EMAIL_DEFAULT_REPLY_TO"),
  //     },
  //   },
  // },
  // "strapi-plugin-ckeditor": {
  //   enabled: true,
  // },
  email: {
    config: {
      settings: {
        // Format: "Sender Name <sender-email@domain.com>"
        defaultFrom: REPLY_TO,
        // Format: "Reply Name <reply-email@domain.com>" or "reply-email@domain.com"
        defaultReplyTo: REPLY_TO,
      },
    },
  },
});

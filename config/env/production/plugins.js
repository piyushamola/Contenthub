module.exports = ({ env }) => ({
  email: {
    config: {
      provider: "@strapi/provider-email-nodemailer",
      providerOptions: {
        host: env("SMTP_HOST", "smtp-relay.brevo.com"),
        port: Number(env("SMTP_PORT", 587)),
        secure: false, // STARTTLS on 587
        auth: {
          user: env("SMTP_USER", env("BREVO_SMTP_USER")),
          pass: env("SMTP_PASS", env("BREVO_SMTP_KEY")),
        },
      },
      settings: {
        defaultFrom: env("EMAIL_DEFAULT_FROM", "wishhappybday@gmail.com"),
        defaultReplyTo: "wishhappybday@gmail.com",
      },
    },
  },
});

module.exports = ({ env }) => ({
  email: {
    config: {
      provider: "@strapi/provider-email-nodemailer",
      providerOptions: {
        host: "smtp-relay.brevo.com",
        port: 587,
        secure: false, // STARTTLS on 587
        auth: {
          user: env("BREVO_SMTP_USER"),
          pass: env("BREVO_SMTP_KEY"),
        },
      },
      settings: {
        defaultFrom: env("EMAIL_DEFAULT_FROM", "wishhappybday@gmail.com"),
        defaultReplyTo: "wishhappybday@gmail.com",
      },
    },
  },
});

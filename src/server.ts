import { buildApp } from './app';
import { config } from './config';
import { startAllJobs } from './jobs';
import { isEmailConfigured, emailProviderSummary } from './services/email.service';

const app = buildApp();

const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`[server] listening on :${config.port} (${config.env})`);

  // Surface mail configuration at boot so a bad env var is obvious in the
  // deploy log, instead of only showing up as a failed booking email later.
  // Host/user/port only — never the password.
  if (isEmailConfigured()) {
    // eslint-disable-next-line no-console
    console.log(`[email] ready via ${emailProviderSummary()}`);
  } else {
    // eslint-disable-next-line no-console
    console.warn(
      '[email] NOT configured — booking confirmation emails will be skipped. ' +
        `RESEND_API_KEY=${config.resend.apiKey ? 'set' : 'MISSING'} EMAIL_FROM=${config.resend.from ? 'set' : 'MISSING'} ` +
        `SMTP_HOST=${config.smtp.host ? 'set' : 'MISSING'} SMTP_USER=${config.smtp.user ? 'set' : 'MISSING'}`
    );
  }

  startAllJobs();
});

function shutdown(sig: string) {
  // eslint-disable-next-line no-console
  console.log(`[server] received ${sig}, closing...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

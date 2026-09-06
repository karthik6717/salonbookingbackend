import { buildApp } from './app';
import { config } from './config';
import { startAllJobs } from './jobs';
import { isEmailConfigured } from './services/email.service';

const app = buildApp();

const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`[server] listening on :${config.port} (${config.env})`);

  // Surface mail configuration at boot so a bad env var is obvious in the
  // deploy log, instead of only showing up as a failed booking email later.
  // Host/user/port only — never the password.
  if (isEmailConfigured()) {
    // eslint-disable-next-line no-console
    console.log(
      `[email] SMTP ready: ${config.smtp.host}:${config.smtp.port} secure=${config.smtp.secure} as ${config.smtp.user}`
    );
  } else {
    // eslint-disable-next-line no-console
    console.warn(
      '[email] SMTP NOT configured — booking confirmation emails will be skipped. ' +
        `host=${config.smtp.host ? 'set' : 'MISSING'} user=${config.smtp.user ? 'set' : 'MISSING'} password=${config.smtp.password ? 'set' : 'MISSING'}`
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

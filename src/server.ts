import { buildApp } from './app';
import { config } from './config';
import { startAllJobs } from './jobs';

const app = buildApp();

const server = app.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log(`[server] listening on :${config.port} (${config.env})`);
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

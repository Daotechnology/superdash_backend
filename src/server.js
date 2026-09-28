'use strict';

const createApp = require('./app');
const config = require('./config');
const logger = require('./utils/logger');
const { connect, disconnect } = require('./db');
const { seedDefaults: seedDefaultRoles } = require('./models/role');
const { startSnapshotJob } = require('./services/assetSnapshot');

const start = async () => {
  await connect();
  await seedDefaultRoles();

  // Records fleet-wide asset counts on an interval. Nothing else writes
  // this history, so the dashboard activity chart is empty until this runs.
  const stopSnapshotJob = startSnapshotJob();

  const app = createApp();

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.env }, `${config.appName} started`);
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down');
    stopSnapshotJob();
    server.close(async () => {
      await disconnect();
      logger.info('Server closed');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

start().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Failed to start server:', err);
  process.exit(1);
});

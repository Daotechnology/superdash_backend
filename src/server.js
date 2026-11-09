'use strict';

const createApp = require('./app');
const config = require('./config');
const logger = require('./utils/logger');
const { connect, disconnect } = require('./db');
const { seedDefaults: seedDefaultRoles, convertLegacyRoles } = require('./models/role');
const { startSnapshotJob } = require('./services/assetSnapshot');
const { attachLiveSocket } = require('./services/liveSocket');
const { attachTrackerSocket } = require('./services/trackerSocket');
// TEMPORARY - campaign only, remove with src/api/promo/.
const { startPromoReminderJob } = require('./api/promo/reminderJob');

const start = async () => {
  await connect();
  await seedDefaultRoles();
  // One-time move from the old coarse permissions to per-action keys; a
  // no-op once every role is converted. See models/permissions.js.
  await convertLegacyRoles();

  // Records fleet-wide asset counts on an interval. Nothing else writes
  // this history, so the dashboard activity chart is empty until this runs.
  const stopSnapshotJob = startSnapshotJob();

  // Emails promo bookings an hour before their slot. Nothing else sends it,
  // so a customer's only warning is gone if this is not running.
  const stopPromoReminderJob = startPromoReminderJob();

  const app = createApp();

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.env }, `${config.appName} started`);
  });

  // Live charging sessions over WebSocket at /ws/sessions — see
  // services/liveSocket.js. Shares the HTTP server and port.
  const liveSocket = attachLiveSocket(server);
  // Live tracker positions at /ws/trackers — see services/trackerSocket.js.
  const trackerSocket = attachTrackerSocket(server);

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down');
    stopSnapshotJob();
    stopPromoReminderJob();
    liveSocket.close();
    trackerSocket.close();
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

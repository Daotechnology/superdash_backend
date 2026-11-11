'use strict';

require('express-async-errors');

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const pinoHttp = require('pino-http');

const config = require('./config');
const logger = require('./utils/logger');
const { errorHandler, notFoundHandler } = require('./middlewares/errorHandler');
const { defaultLimiter } = require('./middlewares/rateLimiter');
const apiRouter = require('./api');
const publicApiRouter = require('./api/public/routes');

const createApp = () => {
  const app = express();

  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: config.cors.origin, credentials: true }));
  app.use(compression());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Public static files - the email logo (src/assets/email/qoray-logo.jpg,
  // referenced by MAIL_LOGO_IMAGE). Before the rate limiter, so mail apps
  // fetching images aren't counted as API traffic. Cross-origin, as
  // helmet's default same-origin policy would stop webmail loading it.
  app.use('/assets', express.static(path.join(__dirname, 'assets'), {
    maxAge: '7d',
    index: false,
    setHeaders: (res) => res.set('Cross-Origin-Resource-Policy', 'cross-origin'),
  }));

  if (config.isDev) {
    app.use(morgan('dev'));
  } else {
    app.use(pinoHttp({ logger }));
  }

  app.use(defaultLimiter);

  app.use('/api/v1', apiRouter);

  // Third-party partner API. Mounted outside /api/v1 and versioned
  // independently: our internal API changes whenever the dashboard needs it to,
  // and a partner's integration must not break because we moved a button. The
  // two version numbers are unrelated and are meant to stay that way.
  app.use('/api/public/v1', publicApiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

module.exports = createApp;

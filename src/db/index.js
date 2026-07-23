'use strict';

const mongoose = require('mongoose');
const config = require('../config');
const logger = require('../utils/logger');

const connect = async () => {
  await mongoose.connect(config.db.url);
  logger.info('MongoDB connected');
};

const disconnect = async () => {
  await mongoose.disconnect();
};

mongoose.connection.on('error', (err) => {
  logger.error({ err }, 'MongoDB connection error');
});

module.exports = { connect, disconnect };

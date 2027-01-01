/**
 * Loaded into the production server of the tests before the application, with
 * node --require. The application is not changed for it.
 */
const path = require('path');
const { createRequire } = require('module');
const { listRoutes } = require('./listRoutes');

const fromBackend = createRequire(path.join(__dirname, '..', 'v2.js'));

// No scheduled job may run: they delete data and call Stripe
fromBackend('node-cron').schedule = (expression) => {
  console.log(`Scheduled job not started: ${expression}`);
};

// The addresses of the application as production builds it
const express = fromBackend('express');
const { listen } = express.application;
express.application.listen = function (...args) {
  console.log(`API map: ${JSON.stringify(listRoutes(this))}`);
  return listen.apply(this, args);
};

/**
 * Images an account can send to storage in a day, logos and previews together.
 * What is stored costs money, so it counts when it is sent: it is stored even
 * if whoever uploads it doesn't wait for the answer.
 */

const config = require("../config/environment");
const { createQuota } = require("./quota");

const images = createQuota({
  windowMs: 24 * 60 * 60 * 1000,
  max: config.env.isDevelopment ? 1000 : 100,
});

const takeImage = (userId) => images.take(userId);

module.exports = { takeImage };

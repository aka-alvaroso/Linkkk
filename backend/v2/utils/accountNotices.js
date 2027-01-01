const emailService = require("../services/emailService");
const logger = require("./logger");

/**
 * Tells the owner about a change already made. It never holds the answer nor
 * undoes the change: if it can't be sent, it stays in the log.
 */
const notify = async (userId, notice, send) => {
  try {
    if (await send()) return;
  } catch {
    // Same as not sent. The error could carry the address, so it is not logged
  }
  logger.error("Account notice not sent", { type: "AUTH", userId, notice });
};

const noticeEmailChanged = (userId, toEmail, newEmail) =>
  notify(userId, "email", () => emailService.sendEmailChangedNotice({ toEmail, newEmail }));

const noticePasswordChanged = (userId, toEmail) =>
  notify(userId, "password", () => emailService.sendPasswordChangedNotice({ toEmail }));

module.exports = { noticeEmailChanged, noticePasswordChanged };

const prisma = require("../prisma/client");
const { successResponse, errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const planLimits = require("../utils/limits");
const config = require("../config/environment");
const stripeService = require("../services/stripe");
const auditLog = require("../services/auditLog");
const telegramService = require("../services/telegramService");
const logger = require("../utils/logger");
const sentryService = require("../services/sentry");

const getStatus = async (req, res) => {
  try {
    const userId = req.user.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        subscription: true,
        links: {
          select: { id: true },
        },
      },
    });

    if (!user) {
      return errorResponse(res, ERRORS.USER_NOT_FOUND);
    }

    // Get plan limits
    const role = user.role.toLowerCase(); // 'STANDARD' -> 'standard', 'PRO' -> 'pro'
    const limits = planLimits[role === "standard" ? "user" : role];

    // Count current usage
    const linkCount = user.links.length;

    const response = {
      plan: user.role,
      subscription: user.subscription
        ? {
            status: user.subscription.status,
            currentPeriodEnd: user.subscription.currentPeriodEnd,
            cancelAtPeriodEnd: user.subscription.cancelAtPeriodEnd,
          }
        : null,
      limits: {
        links: {
          used: linkCount,
          max: limits.links,
          unlimited: limits.links === null,
        },
        rulesPerLink: limits.rulesPerLink,
        conditionsPerRule: limits.conditionsPerRule,
        linkAnalytics: limits.linkAnalytics,
      },
    };

    return successResponse(res, response);
  } catch (error) {
    console.error("Error getting subscription status:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// TODO: Remove
const simulateUpgrade = async (req, res) => {
  if (config.env.isProduction) {
    return errorResponse(res, {
      code: "FORBIDDEN",
      message: "This endpoint is only available in development",
      statusCode: 403,
    });
  }

  try {
    const userId = req.user.id;

    // Update user role to PRO
    await prisma.user.update({
      where: { id: userId },
      data: { role: "PRO" },
    });

    // Create or update subscription
    const existingSubscription = await prisma.subscription.findUnique({
      where: { userId },
    });

    const periodEnd = new Date();
    periodEnd.setDate(periodEnd.getDate() + 30); // 30 days from now

    if (existingSubscription) {
      await prisma.subscription.update({
        where: { userId },
        data: {
          status: "ACTIVE",
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          updatedAt: new Date(),
        },
      });
    } else {
      await prisma.subscription.create({
        data: {
          userId,
          status: "ACTIVE",
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
        },
      });
    }

    return successResponse(res, {
      message: "Successfully upgraded to PRO (simulated)",
      role: "PRO",
      periodEnd: periodEnd.toISOString(),
    });
  } catch (error) {
    console.error("Error simulating upgrade:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// TODO: Remove
const simulateCancel = async (req, res) => {
  if (config.env.isProduction) {
    return errorResponse(res, {
      code: "FORBIDDEN",
      message: "This endpoint is only available in development",
      statusCode: 403,
    });
  }

  try {
    const userId = req.user.id;

    // Execute downgrade logic
    await executeDowngrade(userId);

    return successResponse(res, {
      message: "Successfully downgraded to STANDARD (simulated)",
      role: "STANDARD",
    });
  } catch (error) {
    console.error("Error simulating cancel:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// TODO: Remove
const testTelegram = async (req, res) => {
  if (config.env.isProduction) {
    return errorResponse(res, {
      code: "FORBIDDEN",
      message: "This endpoint is only available in development",
      statusCode: 403,
    });
  }

  try {
    const result = await telegramService.sendTestNotification();

    if (result.success) {
      return successResponse(res, {
        message: "Telegram test notification sent successfully",
        messageId: result.messageId,
      });
    } else {
      return errorResponse(res, {
        code: "TELEGRAM_ERROR",
        message: result.error || "Failed to send Telegram notification",
        statusCode: 500,
      });
    }
  } catch (error) {
    console.error("Error testing Telegram:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// TODO: Remove
const cancelSubscription = async (req, res) => {
  try {
    const userId = req.user.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { subscription: true },
    });

    if (!user) {
      return errorResponse(res, ERRORS.USER_NOT_FOUND);
    }

    if (user.role !== "PRO") {
      return errorResponse(res, {
        code: "NOT_PRO_USER",
        message: "User is not on PRO plan",
        statusCode: 400,
      });
    }

    if (!user.subscription) {
      return errorResponse(res, {
        code: "NO_SUBSCRIPTION",
        message: "No active subscription found",
        statusCode: 400,
      });
    }

    // In development: immediate downgrade
    if (config.env.isDevelopment) {
      await executeDowngrade(userId);

      // Log cancellation with immediate downgrade
      await auditLog.logSubscriptionCanceled(userId, {
        cancelAtPeriodEnd: false,
        immediateDowngrade: true,
        source: "user_action",
        stripeSubscriptionId: user.subscription.stripeSubscriptionId,
      });

      return successResponse(res, {
        message:
          "Subscription canceled and downgraded immediately (development mode)",
        role: "STANDARD",
      });
    }

    // In production: Stripe must stop the renewal first. Nothing is saved here
    // unless it confirms, so the web never says "canceled" while it still charges.
    const { stripeSubscriptionId } = user.subscription;

    if (!stripeSubscriptionId) {
      return errorResponse(res, {
        code: "SUBSCRIPTION_NOT_BILLED",
        message: "This plan has no recurring payment to cancel",
        statusCode: 409,
      });
    }

    let outcome;
    try {
      outcome = await stripeService.cancelSubscriptionAtPeriodEnd(stripeSubscriptionId);
    } catch (error) {
      logger.error("Stripe did not cancel the subscription", {
        userId,
        error: error.message,
      });
      outcome = "failed";
    }

    if (outcome === "missing") {
      logger.error("Subscription to cancel does not exist in Stripe", { userId });
      return errorResponse(res, {
        code: "SUBSCRIPTION_NOT_IN_STRIPE",
        message: "The payment provider does not know this subscription. Nothing was changed, please contact us",
        statusCode: 409,
      });
    }

    if (outcome !== "canceled") {
      return errorResponse(res, {
        code: "SUBSCRIPTION_CANCEL_FAILED",
        message: "The subscription could not be canceled. Nothing was changed, please try again",
        statusCode: 502,
      });
    }

    // The actual downgrade is done at the end of the paid period, by the Stripe
    // webhook or, if it does not arrive, by the subscription sync job.
    await prisma.subscription.update({
      where: { userId },
      data: {
        cancelAtPeriodEnd: true,
        updatedAt: new Date(),
      },
    });

    // Log cancellation request. It is already canceled, so failing to write the
    // history must not tell the person that it was not.
    try {
      await auditLog.logSubscriptionCanceled(userId, {
        cancelAtPeriodEnd: true,
        currentPeriodEnd: user.subscription.currentPeriodEnd,
        source: "user_action",
        stripeSubscriptionId,
      });
    } catch (error) {
      logger.error("Could not log the subscription cancellation", {
        userId,
        error: error.message,
      });
    }

    return successResponse(res, {
      message: "Subscription will be canceled at the end of the billing period",
      cancelAtPeriodEnd: true,
      currentPeriodEnd: user.subscription.currentPeriodEnd,
    });
  } catch (error) {
    console.error("Error canceling subscription:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

/**
 * @param {number} userId
 * @param {string} [endedSubscriptionId] - Only if this is still the saved one:
 *   the person may have bought another meanwhile
 * @returns {Promise<boolean>} false if it was not, and nothing was changed
 */
const executeDowngrade = async (userId, endedSubscriptionId) => {
  console.log(`⬇️  Starting downgrade for user ${userId}`);

  const STANDARD_LIMITS = planLimits.user;
  const ACCESS_RETENTION_DAYS =
    STANDARD_LIMITS.linkAnalytics.linkAccessesDuration;

  // Links, rules and conditions are NEVER deleted on downgrade: a QR printed
  // months ago must keep working after the owner stops paying, and the public
  // FAQ promises existing links keep working. The plan limits only block
  // creating more (enforced where links and rules are created), so someone over
  // the limit keeps what they have and can only reduce it themselves.
  //
  // KNOWN ABUSE RISK (accepted for now, revisit once there are paying users):
  // someone can subscribe for a month, create far more than the free limits and
  // cancel, keeping all of it for free. If that ever happens, freeze editing of
  // whatever exceeds the limits instead of deleting it.
  const stats = { accessesDeleted: 0, blockedAccessesDeleted: 0 };

  const isDone = await prisma.$transaction(async (tx) => {
    // Waits for a purchase being saved, which starts by the user too
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    if (endedSubscriptionId) {
      const current = await tx.subscription.findUnique({ where: { userId } });
      if (current?.stripeSubscriptionId !== endedSubscriptionId) return false;
    }

    // Access history is the one thing trimmed: the free plan only keeps 30 days.
    const accessExpirationDate = new Date(
      Date.now() - ACCESS_RETENTION_DAYS * 24 * 60 * 60 * 1000
    );

    const expired = {
      link: { userId },
      createdAt: { lt: accessExpirationDate },
    };

    const deletedAccesses = await tx.access.deleteMany({ where: expired });
    stats.accessesDeleted = deletedAccesses.count;

    const deletedBlockedAccesses = await tx.blockedAccess.deleteMany({ where: expired });
    stats.blockedAccessesDeleted = deletedBlockedAccesses.count;

    await tx.user.update({
      where: { id: userId },
      data: { role: "STANDARD" },
    });

    await tx.subscription.update({
      where: { userId },
      data: {
        status: "CANCELED",
        cancelAtPeriodEnd: false,
        updatedAt: new Date(),
      },
    });
    return true;
  });
  if (!isDone) return false;

  await auditLog.logSubscriptionDowngraded(userId, {
    reason: "subscription_canceled",
    accessesDeleted: stats.accessesDeleted,
    blockedAccessesDeleted: stats.blockedAccessesDeleted,
  });

  console.log(`✅ User ${userId} successfully downgraded to STANDARD`);
  return true;
};

const createCheckoutSession = async (req, res) => {
  try {
    const userId = req.user.id;
    const { billingPeriod = 'monthly' } = req.body;

    // Validate billing period
    if (!['monthly', 'yearly'].includes(billingPeriod)) {
      return errorResponse(res, {
        code: "INVALID_BILLING_PERIOD",
        message: "Billing period must be 'monthly' or 'yearly'",
        statusCode: 400,
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { subscription: true },
    });

    if (!user) {
      return errorResponse(res, ERRORS.USER_NOT_FOUND);
    }

    // Check if user is already PRO
    if (user.role === "PRO") {
      return errorResponse(res, {
        code: "ALREADY_PRO",
        message: "User is already on PRO plan",
        statusCode: 400,
      });
    }

    // Select price ID based on billing period
    const priceId = billingPeriod === 'yearly'
      ? config.stripe.proYearlyPriceId
      : config.stripe.proPriceId;

    // Validate price ID is configured
    if (!priceId) {
      console.error(`Missing Stripe price ID for ${billingPeriod} billing`);
      return errorResponse(res, {
        code: "PRICE_ID_NOT_CONFIGURED",
        message: `${billingPeriod} billing is not configured`,
        statusCode: 500,
      });
    }

    // Create Stripe checkout session
    const { sessionUrl } = await stripeService.createCheckoutSession(
      userId,
      user.email,
      priceId
    );

    return successResponse(res, {
      url: sessionUrl,
    });
  } catch (error) {
    console.error("Error creating checkout session:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const createPortalSession = async (req, res) => {
  try {
    const userId = req.user.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { subscription: true },
    });

    if (!user) {
      return errorResponse(res, ERRORS.USER_NOT_FOUND);
    }

    // Check if user has a subscription with Stripe customer ID
    if (!user.subscription || !user.subscription.stripeCustomerId) {
      return errorResponse(res, {
        code: "NO_STRIPE_CUSTOMER",
        message: "No Stripe customer found for this user",
        statusCode: 400,
      });
    }

    // Create Stripe customer portal session
    const { sessionUrl } = await stripeService.createCustomerPortalSession(
      user.subscription.stripeCustomerId
    );

    return successResponse(res, {
      url: sessionUrl,
    });
  } catch (error) {
    console.error("Error creating portal session:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const handleWebhook = async (req, res) => {
  const signature = req.headers["stripe-signature"];
  const startTime = Date.now();

  if (!signature) {
    logger.error("Webhook signature header missing", {
      type: "WEBHOOK",
      headers: Object.keys(req.headers),
    });
    return res.status(400).send("Missing stripe-signature header");
  }

  let event;

  try {
    // Verify webhook signature and construct event
    event = stripeService.constructWebhookEvent(req.body, signature);
  } catch (error) {
    logger.error("Webhook signature verification failed", {
      type: "WEBHOOK",
      error: error.message,
      bodyType: typeof req.body,
      isBuffer: Buffer.isBuffer(req.body),
      webhookConfigured: !!config.stripe.webhookSecret,
    });
    sentryService.captureException(error, {
      tags: { type: "webhook_verification" },
      extra: { bodyType: typeof req.body },
    });
    return res.status(400).send(`Webhook Error: ${error.message}`);
  }

  logger.info("Webhook received", {
    type: "WEBHOOK",
    eventType: event.type,
    eventId: event.id,
  });

  try {
    // Saved before processing, so that it can be retried. If it was already
    // there, this changes nothing.
    const { count: isNew } = await prisma.stripeEvent.createMany({
      data: {
        stripeEventId: event.id,
        type: event.type,
        payload: event,
        status: "PENDING",
        lastAttemptAt: new Date(),
      },
      skipDuplicates: true,
    });
    if (isNew) {
      // Notify Telegram (non-blocking)
      telegramService.notifyWebhookReceived(event.type, event.id).catch(() => {});
    }

    const outcome = await processSavedEvent(event);

    if (outcome === "already_done") {
      logger.info("Webhook already processed", { type: "WEBHOOK", eventId: event.id });
      return res.json({ received: true, alreadyProcessed: true });
    }

    if (outcome === "in_progress") {
      // Not a success: if the one working on it fails, Stripe has to send it again
      logger.info("Webhook already in progress", { type: "WEBHOOK", eventId: event.id });
      return res.status(409).json({ error: "Webhook already in progress" });
    }

    const duration = Date.now() - startTime;

    logger.info("Webhook processed successfully", {
      type: "WEBHOOK",
      eventId: event.id,
      eventType: event.type,
      duration: `${duration}ms`,
    });

    // Notify Telegram (non-blocking)
    telegramService.notifyWebhookProcessed(event.type, event.id, duration).catch(() => {});

    // Return 200 to acknowledge receipt
    return res.json({ received: true });
  } catch (error) {
    const duration = Date.now() - startTime;

    logger.error("Error processing webhook", {
      type: "WEBHOOK",
      eventId: event.id,
      eventType: event.type,
      error: error.message,
      stack: error.stack,
      duration: `${duration}ms`,
    });

    // Notify Telegram (non-blocking)
    telegramService.notifyWebhookFailed(event.type, event.id, error.message, 1).catch(() => {});

    // Send to Sentry
    sentryService.captureException(error, {
      tags: {
        type: "webhook_processing",
        eventType: event.type,
      },
      extra: {
        eventId: event.id,
        duration: `${duration}ms`,
      },
    });

    // Return 500 so Stripe will retry
    return res.status(500).json({ error: "Webhook processing failed" });
  }
};

const MAX_ATTEMPTS = 3;

/**
 * Note that an event failed. After the last attempt our own retries give up and
 * we are told, once: Stripe can still resend it, and those do not warn again.
 * @param {Object} taken - StripeEvent as it was when that attempt began
 * @param {string} error
 */
const markEventFailed = async (taken, error) => {
  const gaveUp = taken.attempts >= MAX_ATTEMPTS;
  const { count } = await prisma.stripeEvent.updateMany({
    // Unless somebody else has dealt with it meanwhile
    where: { id: taken.id, status: taken.status, attempts: taken.attempts },
    data: { status: gaveUp ? "DEAD_LETTER" : "FAILED", error },
  });
  if (count && taken.attempts === MAX_ATTEMPTS) {
    telegramService.notifyDeadLetter(taken.type, taken.stripeEventId, error).catch(() => {});
  }
};

/**
 * Process a saved event, unless it is already done or somebody else is on it.
 * Used by the webhook and by the retry job, which can coincide.
 * @param {Object} event - Stripe event object, already in the StripeEvent table
 * @returns {Promise<'done'|'already_done'|'in_progress'>} Throws if it fails,
 *   leaving the event ready to be tried again
 */
const processSavedEvent = async (event) => {
  const where = { stripeEventId: event.id };

  // A single UPDATE, so the database lets only one of them through
  const { count: isOurs } = await prisma.stripeEvent.updateMany({
    where: { ...where, status: { in: ["PENDING", "FAILED", "DEAD_LETTER"] } },
    data: { status: "PROCESSING", attempts: { increment: 1 }, lastAttemptAt: new Date() },
  });

  const saved = await prisma.stripeEvent.findUnique({ where });
  if (!isOurs) return saved.status === "PROCESSED" ? "already_done" : "in_progress";

  try {
    const nothingChanged = await processWebhookEvent(event);

    if (nothingChanged) {
      logger.warn("Webhook changed nothing", {
        type: "WEBHOOK",
        eventId: event.id,
        eventType: event.type,
        reason: nothingChanged,
      });
    }

    await prisma.stripeEvent.update({
      where,
      data: {
        status: "PROCESSED",
        processedAt: new Date(),
        error: nothingChanged ? `Nothing changed: ${nothingChanged}` : null,
      },
    });
    return "done";
  } catch (error) {
    await markEventFailed(saved, error.message);
    throw error;
  }
};

// Webhook event handlers
//
// Each one returns nothing when it did its work, or the reason why it changed
// nothing. Notices can arrive late or out of order, so the state is always asked
// to Stripe instead of trusting the copy inside the notice.

const SAVED_STATUS = {
  active: "ACTIVE",
  past_due: "PAST_DUE",
  canceled: "CANCELED",
  trialing: "TRIALING",
};

// Always by its own id: without one there is nothing to look for
const findSavedSubscription = (subscriptionId) =>
  subscriptionId
    ? prisma.subscription.findUnique({
        where: { stripeSubscriptionId: subscriptionId },
        include: { user: true },
      })
    : null;

const notFoundReason = (subscriptionId) =>
  subscriptionId
    ? `subscription ${subscriptionId} is not ours, or its purchase has not arrived yet`
    : "it does not belong to a subscription";

const stateFromStripe = (subscription, saved) => ({
  status: SAVED_STATUS[subscription.status] || saved.status,
  currentPeriodEnd: stripeService.getPeriodEnd(subscription) || saved.currentPeriodEnd,
  cancelAtPeriodEnd: subscription.cancel_at_period_end,
  updatedAt: new Date(),
});

/**
 * Save what Stripe says now about a subscription. If it has ended, the plan goes
 * with it: the notice of the end may never arrive.
 *
 * Something else can be saved while Stripe answers, and that would be newer. In
 * that case it is asked again.
 * @param {string|null} subscriptionId
 * @param {Function} [alsoSave] - (db, saved, state): saved together with it
 * @returns {Promise<Object|null>} null if it is not one of ours, or else `saved`
 *   (as it was before), `state` (as it is now) and `ended`
 */
const syncWithStripe = async (subscriptionId, alsoSave = async () => {}) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const saved = await findSavedSubscription(subscriptionId);
    if (!saved) return null;

    const subscription = await stripeService.retrieveSubscription(subscriptionId);
    const state = stateFromStripe(subscription, saved);

    if (stripeService.hasEnded(subscription)) {
      if (!(await endPlan(saved))) continue;
      await alsoSave(prisma, saved, state);
      return { saved, state, ended: true };
    }

    const isSaved = await prisma.$transaction(async (tx) => {
      const { count } = await tx.subscription.updateMany({
        where: { id: saved.id, stripeSubscriptionId: subscriptionId, updatedAt: saved.updatedAt },
        data: state,
      });
      if (count) await alsoSave(tx, saved, state);
      return count > 0;
    });
    if (isSaved) return { saved, state, ended: false };
  }
  throw new Error(`Subscription ${subscriptionId} keeps changing`);
};

// Several notices can tell the same end: only the first one has work to do
const endPlan = async ({ userId, user, status, stripeSubscriptionId }) =>
  (user.role === "STANDARD" && status === "CANCELED") ||
  executeDowngrade(userId, stripeSubscriptionId);

const handleCheckoutSessionCompleted = async (session) => {
  const userId = /^\d+$/.test(session.metadata?.userId) ? Number(session.metadata.userId) : null;
  const customerId = stripeService.getId(session.customer);
  const subscriptionId = stripeService.getId(session.subscription);

  if (!subscriptionId) return notFoundReason(null);
  const buyer = userId && (await prisma.user.findUnique({ where: { id: userId } }));
  if (!buyer) {
    const reason = `purchase ${session.id} does not say a user that exists`;
    // Somebody paid and gets nothing. Only its id: the rest is in Stripe
    sentryService.captureException(new Error(`Nobody was given PRO: ${reason}`), {
      tags: { type: "webhook_processing", eventType: "checkout.session.completed" },
    });
    return reason;
  }

  // Get subscription details from Stripe to get price ID and period end
  const subscription = await stripeService.retrieveSubscription(subscriptionId);
  if (stripeService.hasEnded(subscription)) {
    return `subscription ${subscriptionId} has already ended`;
  }

  console.log(`✅ Checkout completed for user ${userId}`);

  const priceId = subscription.items.data[0].price.id;
  const currentPeriodEnd = stripeService.getPeriodEnd(subscription);

  // Check if subscription exists (to determine if upgrade or new)
  const existingSubscription = await prisma.subscription.findUnique({
    where: { userId },
  });
  const isUpgrade = !!existingSubscription;

  // Update user to PRO and create/update subscription
  await prisma.$transaction(async (tx) => {
    // Update user role to PRO
    await tx.user.update({
      where: { id: userId },
      data: { role: "PRO" },
    });

    // Create or update subscription
    if (existingSubscription) {
      await tx.subscription.update({
        where: { userId },
        data: {
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
          stripePriceId: priceId,
          status: "ACTIVE",
          currentPeriodEnd: currentPeriodEnd,
          cancelAtPeriodEnd: false,
          updatedAt: new Date(),
        },
      });
    } else {
      await tx.subscription.create({
        data: {
          userId,
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
          stripePriceId: priceId,
          status: "ACTIVE",
          currentPeriodEnd: currentPeriodEnd,
          cancelAtPeriodEnd: false,
        },
      });
    }
  });

  // Log subscription creation or upgrade
  const logData = {
    stripeSessionId: session.id,
    stripeSubscriptionId: subscriptionId,
    currentPeriodEnd: currentPeriodEnd,
    source: "stripe_webhook",
    webhookEventId: session.id,
  };

  if (isUpgrade) {
    await auditLog.logSubscriptionUpgraded(userId, logData);
  } else {
    await auditLog.logSubscriptionCreated(userId, logData);
  }

  console.log(`✅ User ${userId} upgraded to PRO`);

  // Send Telegram notification to admin
  await telegramService.notifyNewSubscription(
    buyer.email,
    buyer.username,
    subscription.items.data[0].price.unit_amount || 0,
    currentPeriodEnd
  );
};

const handleSubscriptionUpdated = async ({ id: subscriptionId }) => {
  try {
    const synced = await syncWithStripe(subscriptionId);
    // Normal when it arrives before checkout.session.completed
    if (!synced) return notFoundReason(subscriptionId);
    if (synced.ended) return;

    const { saved: existingSubscription, state } = synced;
    const { status, currentPeriodEnd, cancelAtPeriodEnd } = state;

    console.log(
      `✅ Subscription ${subscriptionId} updated to status: ${status}, cancelAtPeriodEnd: ${cancelAtPeriodEnd}`
    );

    // If subscription is being canceled (cancel_at_period_end = true),
    // optionally downgrade immediately instead of waiting for period end
    if (cancelAtPeriodEnd && !config.env.isDevelopment) {
      // In production, wait for period end (Stripe will send subscription.deleted webhook)
      console.log(
        `ℹ️  Subscription will cancel at ${currentPeriodEnd?.toISOString()}`
      );

      // Send Telegram notification to admin
      if (existingSubscription.user) {
        await telegramService.notifyCancellation(
          existingSubscription.user.email,
          existingSubscription.user.username,
          currentPeriodEnd,
          "user_action"
        );
      }
    } else if (cancelAtPeriodEnd && config.env.isDevelopment) {
      // In development, downgrade immediately for testing
      console.log(
        `⚠️  Development mode: Downgrading user ${existingSubscription.userId} immediately`
      );
      try {
        await executeDowngrade(existingSubscription.userId);
      } catch (downgradeError) {
        console.error(`❌ Error during downgrade:`, downgradeError);
        throw downgradeError;
      }
    }
  } catch (error) {
    console.error(`❌ Error updating subscription ${subscriptionId}:`, error);
    throw error; // Re-throw to trigger 500 response
  }
};

const handleSubscriptionDeleted = async ({ id: subscriptionId }) => {
  const existingSubscription = await findSavedSubscription(subscriptionId);
  if (!existingSubscription) return notFoundReason(subscriptionId);

  if (!(await endPlan(existingSubscription))) return notFoundReason(subscriptionId);
};

const handlePaymentFailed = async (invoice) => {
  const subscriptionId = stripeService.getInvoiceSubscriptionId(invoice);
  const synced = await syncWithStripe(subscriptionId);
  if (!synced) return notFoundReason(subscriptionId);
  const { saved: existingSubscription } = synced;

  // Log payment failure
  await auditLog.logPaymentFailed(existingSubscription.userId, {
    stripeInvoiceId: invoice.id,
    amount: invoice.amount_due,
    currency: invoice.currency,
    attemptCount: invoice.attempt_count,
    webhookEventId: invoice.id,
    failureMessage:
      invoice.last_finalization_error?.message || "Payment failed",
  });

  console.log(`⚠️ Payment failed for subscription ${subscriptionId}`);

  // Send Telegram notification to admin
  await telegramService.notifyPaymentFailed(
    existingSubscription.user.email,
    existingSubscription.user.username,
    invoice.amount_due || 0,
    invoice.attempt_count || 1
  );
};

const handlePaymentSucceeded = async (invoice) => {
  const subscriptionId = stripeService.getInvoiceSubscriptionId(invoice);
  let isRecovered = false;

  // Together, so that a retry does not find it ACTIVE but without its history
  const synced = await syncWithStripe(subscriptionId, async (db, { userId, status }, state) => {
    // customer.subscription.updated may have set it back to ACTIVE already, so the
    // failure of this same invoice is looked up too
    isRecovered =
      (status === "PAST_DUE" && state.status === "ACTIVE") ||
      !!(await db.auditLog.findFirst({
        where: {
          userId,
          eventType: "PAYMENT_FAILED",
          eventData: { path: ["stripeInvoiceId"], equals: invoice.id },
        },
      }));

    if (isRecovered) {
      await auditLog.logPaymentSucceeded(
        userId,
        {
          stripeInvoiceId: invoice.id,
          amount: invoice.amount_paid,
          currency: invoice.currency,
          webhookEventId: invoice.id,
          previousStatus: "PAST_DUE",
        },
        db
      );
    }
  });
  if (!synced) return notFoundReason(subscriptionId);
  const { saved: { user }, state } = synced;

  console.log(`✅ Payment succeeded for subscription ${subscriptionId}`);

  // Send Telegram notification to admin
  if (isRecovered) {
    await telegramService.notifyPaymentRecovered(user.email, user.username, invoice.amount_paid);
  } else {
    await telegramService.notifyRenewalSuccess(
      user.email,
      user.username,
      invoice.amount_paid,
      state.currentPeriodEnd
    );
  }
};

/**
 * Do what a webhook event asks for
 * @param {Object} event - Stripe event object
 * @returns {Promise<string|undefined>} Why nothing was changed, if so
 */
const processWebhookEvent = async (event) => {
  switch (event.type) {
    case "checkout.session.completed":
      return handleCheckoutSessionCompleted(event.data.object);

    case "customer.subscription.updated":
      return handleSubscriptionUpdated(event.data.object);

    case "customer.subscription.deleted":
      return handleSubscriptionDeleted(event.data.object);

    case "invoice.payment_failed":
      return handlePaymentFailed(event.data.object);

    case "invoice.payment_succeeded":
      return handlePaymentSucceeded(event.data.object);

    default:
      console.log(`ℹ️  Unhandled event type: ${event.type}`);
  }
};

module.exports = {
  getStatus,
  cancelSubscription,
  createCheckoutSession,
  createPortalSession,
  handleWebhook,
  processSavedEvent, // For cron job retry
  markEventFailed,
  MAX_ATTEMPTS,
  executeDowngrade, // For cron job sync
  // DEV ONLY - Remove before production
  simulateUpgrade,
  simulateCancel,
  testTelegram,
};

const prisma = require("../prisma/client");
const { createLinkSchema, updateLinkSchema } = require("../validators/link");
const { isbot } = require("isbot");

const { getLimitsForUser } = require("../utils/limits");
const { successResponse, errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const logger = require("../utils/logger");
const config = require("../config/environment");

const { defineCountry, defineIsVPN, defineIsDatacenter } = require("../utils/access");
const { getClientIp, visitorKey } = require("../utils/clientIp");
const { recordHit } = require("../utils/burstTracker");
const { evaluateLinkRules, detectDevice } = require("../utils/linkRulesEngine");
const { comparePassword } = require("../utils/password");
const { tryPassword } = require("../utils/passwordAttempts");
const { createQuota } = require("../utils/quota");
const { sanitizeQueryParams, extractUtm, escapeParamForHtml } = require("../utils/queryParamsSanitizer");
const { forwardedUrl } = require("../utils/forwardParams");
const { toStorableText } = require("../utils/text");
const { sendRuleNotificationEmail } = require("../services/emailService");
const { publish } = require("../realtime/broadcaster");
const telegramService = require("../services/telegramService");
const safeBrowsing = require("../services/safeBrowsing");
const { freeHostWarning, accountAgeDays } = require("../utils/linkAbuse");
const { recordLinkHit } = require("../utils/linkBurstAlert");
const { trackBlockedAccess, truncateIp } = require("../utils/blockedAccess");
const { hasVisitLimit, withTotalVisits, admitVisit } = require("../utils/visitLimit");
const {
  DEFAULT_OG_TITLE,
  DEFAULT_OG_DESCRIPTION,
  DEFAULT_OG_IMAGE,
  DEFAULT_OG_SITE_NAME,
} = require("../constants/defaultMetadata");

// Real browsers stay well under this; the header itself can be up to 16 KB
const MAX_STORED_USER_AGENT = 512;

/**
 * Records an Access row and increments the link's click/scan counter
 * atomically, then publishes the result to the link owner's realtime stream
 * so an open dashboard can update without a refetch. Called from every place
 * that tracks a real (non-bot) hit — redirect, notify, password-gate success,
 * and the unknown-action fallback all shared this same block before.
 *
 * Guest-owned links have no userId, so there's nothing to publish to.
 *
 * Never throws: a visit that can't be saved is logged, and the visitor still
 * reaches the destination.
 *
 * `counters` are the ones admitVisit returns for links with a visit limit: the
 * visit is already counted there, so only its details are left to save.
 */
const trackAccess = async (link, visit, counters) => {
  try {
    await saveAccess(link, visit, counters);
  } catch (error) {
    logger.error("Failed to save access", {
      shortUrl: link.shortUrl,
      error: error.message,
    });
  }
};

const saveAccess = async (
  link,
  { userAgent, ip, country, isVpn, isBot, isDatacenter = false, source, device, utm = {} },
  counters
) => {
  const counterField = source === "qr" ? "scanCount" : "accessCount";
  const data = {
    linkId: link.id,
    userAgent: toStorableText(userAgent || "Unknown", MAX_STORED_USER_AGENT),
    ip,
    country,
    isVPN: isVpn,
    isBot,
    isDatacenter,
    source,
    ...utm,
  };

  let updatedLink = counters;
  if (counters) {
    await prisma.access.create({ data });
  } else {
    updatedLink = await prisma.$transaction(async (tx) => {
      await tx.access.create({ data });

      return tx.link.update({
        where: { id: link.id },
        data: { [counterField]: { increment: 1 } },
        select: { accessCount: true, scanCount: true },
      });
    });
  }

  // First real visit to this link: activation signal (non-blocking)
  if (!isBot && updatedLink.accessCount + updatedLink.scanCount === 1) {
    (async () => {
      const owner = link.userId
        ? await prisma.user.findUnique({
            where: { id: link.userId },
            select: { username: true, email: true },
          })
        : null;
      await telegramService.notifyFirstClick(owner, link.shortUrl, { source, country, device });
    })().catch(() => {});
  }

  if (link.userId) {
    publish(link.userId, {
      type: "access",
      payload: {
        shortUrl: link.shortUrl,
        source,
        country,
        device,
        accessCount: updatedLink.accessCount,
        scanCount: updatedLink.scanCount,
        createdAt: new Date().toISOString(),
      },
    });
  }
};

/** Who the checks and the notifications of a link count for. */
const ownerKey = ({ id, userId, guestSessionId }) => {
  if (userId) return `user:${userId}`;
  // The guest session of an old link may be gone
  return guestSessionId ? `guest:${guestSessionId}` : `link:${id}`;
};

// Requests to other addresses in a minute, for each link and for all the links
// of an account. The ones over it are dropped, and the visit goes on.
const MINUTE = { windowMs: 60 * 1000 };
const webhooksOfLink = { max: 60, sent: createQuota({ ...MINUTE, max: 60 }) };
const webhooksOfOwner = { max: 120, sent: createQuota({ ...MINUTE, max: 120 }) };

const canSendWebhook = (link) => {
  const fits = ({ max, sent }, key) => {
    const count = sent.add(key);
    if (count === max + 1) {
      logger.warn("[NOTIFY] Too many webhooks, dropping the rest of this minute", {
        shortUrl: link.shortUrl,
        max,
      });
    }
    return count <= max;
  };
  return fits(webhooksOfLink, link.id) && fits(webhooksOfOwner, ownerKey(link));
};

/**
 * Sends the non-terminal `notify` actions collected by evaluateLinkRules:
 * webhook (SSRF-validated) and/or owner email. Fire-and-forget — failures are
 * logged and never affect the response. Each notification carries the id of
 * the rule that produced it, which keys the per-rule email throttle.
 *
 * `accessCount` is the count reported to the recipient (the hit being served,
 * or the current total when the visit isn't going to be counted).
 */
const sendNotifications = (
  link,
  notifications,
  { country, device, ip, isBot, isVpn, queryParams = {}, accessCount, blocked = false }
) => {
  for (const notification of notifications) {
    if (notification.webhookUrl) {
      const { isValidWebhookUrl } = require("../utils/webhookValidator");

      // SECURITY: Validate webhook URL to prevent SSRF attacks
      if (!isValidWebhookUrl(notification.webhookUrl)) {
        logger.security("[SECURITY] Blocked SSRF attempt on webhook", {
          webhookUrl: String(notification.webhookUrl).slice(0, 200),
          shortUrl: link.shortUrl,
        });
      } else if (canSendWebhook(link)) {
        const webhookPayload = {
          event: "link_accessed",
          link: {
            shortUrl: link.shortUrl,
            longUrl: link.longUrl,
          },
          timestamp: new Date().toISOString(),
          context: {
            country,
            device,
            // Of a stopped visit we don't keep the whole address, so it isn't sent either
            ip: blocked ? truncateIp(ip) : ip,
            isBot,
            isVPN: isVpn,
            accessCount: link.accessCount,
            // Query params captured from the access URL.
            // Values are sanitized: control chars stripped, template
            // injection blocked, limited to 10 params / 500 chars each.
            // Callers rendering these in HTML must apply HTML-escaping
            // (use escapeParamsForHtml from queryParamsSanitizer).
            queryParams: Object.keys(queryParams).length > 0 ? queryParams : undefined,
          },
          customMessage: notification.message || null,
        };

        // Send webhook asynchronously (don't await, don't block the response)
        fetch(notification.webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Linkkk-Webhook/1.0",
          },
          body: JSON.stringify(webhookPayload),
          signal: AbortSignal.timeout(5000), // 5 second timeout
        }).catch((error) => {
          logger.warn("[NOTIFY] Webhook failed", {
            shortUrl: link.shortUrl,
            webhookUrl: notification.webhookUrl,
            error: error.message,
          });
        });
      }
    }

    if (notification.sendEmail && link.user?.email) {
      sendRuleNotificationEmail({
        ruleId: notification.ruleId ?? link.id,
        toEmail: link.user.email,
        shortUrl: link.shortUrl,
        longUrl: link.longUrl,
        country,
        device,
        ip,
        isBot,
        isVPN: isVpn,
        accessCount,
        queryParams,
        message: notification.message || undefined,
      }).catch((err) => {
        logger.warn("[EMAIL] Unexpected error sending rule notification", {
          shortUrl: link.shortUrl,
          error: err.message,
        });
      });
    }
  }
};

/**
 * Checks a destination against Google Safe Browsing before it is saved.
 * Returns the error to answer with when it can't be used: it is flagged (the
 * admin is alerted) or the account has asked about too many today. Returns null
 * when it's clean or the check couldn't run (fail-open).
 */
const findDestinationError = async (longUrl, { owner, guest, stage, shortUrl }) => {
  const result = await safeBrowsing.checkUrl(longUrl, {
    account: ownerKey({ userId: owner?.id, guestSessionId: guest?.guestSessionId }),
  });
  if (result.skipped === "account_quota") return ERRORS.DESTINATION_CHECK_LIMIT_EXCEEDED;
  if (!result.flagged) return null;

  logger.warn("[SECURITY] Unsafe destination refused", {
    stage,
    shortUrl,
    userId: owner?.id ?? null,
    threats: result.threats,
  });
  telegramService
    .notifyUnsafeUrl(owner, { stage, shortUrl, longUrl, threats: result.threats })
    .catch(() => {});
  return ERRORS.UNSAFE_DESTINATION_URL;
};

/**
 * Warns the admin (never blocks) when a young account or a guest points a
 * link at a free hosting subdomain popular with phishers.
 */
const warnIfSuspiciousDestination = (owner, { shortUrl, longUrl, stage }) => {
  const warning = freeHostWarning(longUrl, owner?.createdAt ?? null);
  if (!warning) return;
  telegramService
    .notifySuspiciousDestination(owner, { shortUrl, longUrl, stage, ...warning })
    .catch(() => {});
};

// 1. Create link
const createLink = async (req, res) => {
  const user = req.user;
  const guest = req.guest;
  const isGuest = !!guest;
  const limits = getLimitsForUser(user, guest);

  const validate = createLinkSchema.safeParse(req.body);

  if (!validate.success) {
    const issues = validate.error.issues.map((issue) => {
      return {
        field: issue.path[0],
        message: issue.message,
      };
    });

    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  const { longUrl, status, customSuffix, customDomainId, forwardParams } = validate.data;

  // Custom suffix only allowed for authenticated users (not guests)
  if (customSuffix && isGuest) {
    return errorResponse(res, ERRORS.UNAUTHORIZED);
  }

  // Custom domain only allowed for authenticated users
  if (customDomainId && isGuest) {
    return errorResponse(res, ERRORS.UNAUTHORIZED);
  }

  // Validate that the custom domain belongs to this user and is ACTIVE
  if (customDomainId && user) {
    const domain = await prisma.customDomain.findUnique({ where: { id: customDomainId } });
    if (!domain || domain.userId !== user.id) {
      return errorResponse(res, ERRORS.DOMAIN_NOT_FOUND);
    }
    if (domain.status !== "ACTIVE") {
      return errorResponse(res, ERRORS.INVALID_DATA, [{ field: "customDomainId", message: "Custom domain is not active" }]);
    }
  }

  // Check link limit (skip if unlimited - null)
  if (limits.links !== null) {
    if (isGuest) {
      const count = await prisma.link.count({
        where: {
          guestSessionId: guest.guestSessionId,
        },
      });

      if (count >= limits.links) {
        return errorResponse(res, ERRORS.LINK_LIMIT_EXCEEDED);
      }
    } else {
      const count = await prisma.link.count({
        where: {
          userId: user.id,
        },
      });

      if (count >= limits.links) {
        return errorResponse(res, ERRORS.LINK_LIMIT_EXCEEDED);
      }
    }
  }

  const destinationError = await findDestinationError(longUrl, { owner: user, guest, stage: "create" });
  if (destinationError) return errorResponse(res, destinationError);

  const shortUrl = customSuffix || (await generateShortCode());

  // groupId only allowed for authenticated users
  const groupId = (!isGuest && req.body.groupId) ? parseInt(req.body.groupId, 10) : undefined;

  if (groupId) {
    const group = await prisma.group.findUnique({ where: { id: groupId } });
    if (!group || group.userId !== user.id) {
      return errorResponse(res, ERRORS.GROUP_NOT_FOUND);
    }
  }

  try {
    const link = await prisma.link.create({
      data: {
        userId: user?.id,
        guestSessionId: guest?.guestSessionId,
        longUrl,
        status: status ?? true,
        forwardParams,
        shortUrl,
        groupId: groupId || null,
        customDomainId: customDomainId || null,
      },
      include: { tags: { include: { tag: true } }, customDomain: true },
    });

    // Notify Telegram (non-blocking)
    telegramService.notifyLinkCreated(user, link.shortUrl, link.longUrl).catch(() => {});
    warnIfSuspiciousDestination(user, { shortUrl: link.shortUrl, longUrl: link.longUrl, stage: "create" });

    return successResponse(res, link, 201);
  } catch (error) {
    if (error.code === "P2002") {
      // Prisma unique constraint error
      return errorResponse(res, ERRORS.SHORT_URL_EXISTS);
    }
    logger.error("Link creation error", {
      error: error.message,
      stack: error.stack,
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// 2. Get link
const getLink = async (req, res) => {
  const { shortUrl } = req.params;
  const guest = req.guest;
  const user = req.user;

  try {
    const link = await prisma.link.findUnique({
      where: { shortUrl },
      include: {
        tags: { include: { tag: true } },
        group: true,
      },
    });

    if (!link) {
      return errorResponse(res, ERRORS.LINK_NOT_FOUND);
    }

    // SECURITY: Strict authorization check with null validation (prevents BOLA)
    let hasAccess = false;

    // User access: Both IDs must exist and match
    if (user?.id && link.userId && link.userId === user.id) {
      hasAccess = true;
    }

    // Guest access: Both IDs must exist and match
    if (
      !hasAccess &&
      guest?.guestSessionId &&
      link.guestSessionId &&
      link.guestSessionId === guest.guestSessionId
    ) {
      hasAccess = true;
    }

    if (!hasAccess) {
      return errorResponse(res, ERRORS.LINK_ACCESS_DENIED);
    }

    return successResponse(res, {
      shortUrl: link.shortUrl,
      longUrl: link.longUrl,
      status: link.status,
      forwardParams: link.forwardParams,
      utmParams: link.utmParams ?? [],
      createdAt: link.createdAt,
      group: link.group,
      tags: link.tags.map((lt) => lt.tag),
    });
  } catch (error) {
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// 3. Get all links
const getAllLinks = async (req, res) => {
  try {
    const user = req.user;
    const guest = req.guest;

    const whereClause = {};
    if (user) {
      whereClause.userId = user.id;
    } else if (guest) {
      whereClause.guestSessionId = guest.guestSessionId;
    } else {
      return errorResponse(res, ERRORS.UNAUTHORIZED);
    }

    // Optional filters
    const { groupId, tag } = req.query;
    if (groupId) whereClause.groupId = parseInt(groupId, 10) || null;
    if (tag) whereClause.tags = { some: { tag: { name: tag } } };

    // Get all links
    const links = await prisma.link.findMany({
      where: whereClause,
      include: {
        tags: { include: { tag: true } },
        group: true,
        customDomain: true,
      },
      orderBy: { createdAt: "desc" },
    });

    if (!links) {
      return errorResponse(res, ERRORS.LINK_NOT_FOUND);
    }

    // Calculate totals from permanent counters (not affected by cleanup)
    let totalClicks = 0;
    let totalScans = 0;

    const mappedLinks = links.map((link) => {
      totalClicks += link.accessCount;
      totalScans += link.scanCount || 0;
      return {
        id: link.id,
        shortUrl: link.shortUrl,
        longUrl: link.longUrl,
        status: link.status,
        forwardParams: link.forwardParams,
        utmParams: link.utmParams ?? [],
        createdAt: link.createdAt,
        accessCount: link.accessCount,
        scanCount: link.scanCount || 0,
        group: link.group,
        tags: link.tags.map((lt) => lt.tag),
        customDomain: link.customDomain,
      };
    });

    return successResponse(res, {
      links: mappedLinks,
      stats: {
        totalClicks,
        totalScans,
      },
    });
  } catch (error) {
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// 4. Update link
const updateLink = async (req, res) => {
  const { shortUrl } = req.params;
  const user = req.user;
  const guest = req.guest;

  const validatedData = updateLinkSchema.safeParse(req.body);

  if (!validatedData.success) {
    const issues = validatedData.error.issues.map((issue) => ({
      field: issue.path[0],
      message: issue.message,
    }));

    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  const { longUrl, status, newShortUrl, customDomainId, forwardParams, utmParams } = validatedData.data;

  // Custom suffix change only allowed for authenticated users (not guests)
  if (newShortUrl !== undefined && guest) {
    return errorResponse(res, ERRORS.UNAUTHORIZED);
  }

  // Validate custom domain if provided
  if (customDomainId && user) {
    const domain = await prisma.customDomain.findUnique({ where: { id: customDomainId } });
    if (!domain || domain.userId !== user.id) {
      return errorResponse(res, ERRORS.DOMAIN_NOT_FOUND);
    }
    if (domain.status !== "ACTIVE") {
      return errorResponse(res, ERRORS.INVALID_DATA, [{ field: "customDomainId", message: "Custom domain is not active" }]);
    }
  }

  try {
    const existingLink = await prisma.link.findUnique({
      where: { shortUrl },
    });

    if (!existingLink) {
      return errorResponse(res, ERRORS.LINK_NOT_FOUND);
    }

    // SECURITY: Strict authorization check with null validation (prevents BOLA)
    let hasAccess = false;

    // User access: Both IDs must exist and match
    if (user?.id && existingLink.userId && existingLink.userId === user.id) {
      hasAccess = true;
    }

    // Guest access: Both IDs must exist and match
    if (
      !hasAccess &&
      guest?.guestSessionId &&
      existingLink.guestSessionId &&
      existingLink.guestSessionId === guest.guestSessionId
    ) {
      hasAccess = true;
    }

    if (!hasAccess) {
      return errorResponse(res, ERRORS.LINK_ACCESS_DENIED);
    }

    const destinationChanged = longUrl !== undefined && longUrl !== existingLink.longUrl;
    const destinationError =
      destinationChanged &&
      (await findDestinationError(longUrl, { owner: user, guest, stage: "update", shortUrl }));
    if (destinationError) return errorResponse(res, destinationError);

    const updateData = {};
    if (longUrl !== undefined) updateData.longUrl = longUrl;
    if (status !== undefined) updateData.status = status;
    if (forwardParams !== undefined) updateData.forwardParams = forwardParams;
    if (utmParams !== undefined) updateData.utmParams = utmParams;
    if (newShortUrl !== undefined) updateData.shortUrl = newShortUrl;
    if (customDomainId !== undefined) updateData.customDomainId = customDomainId ?? null;

    // groupId: allow null to ungroup, or a valid group id (auth users only)
    if (req.body.groupId !== undefined && user) {
      const newGroupId = req.body.groupId === null ? null : parseInt(req.body.groupId, 10);
      if (newGroupId !== null) {
        const group = await prisma.group.findUnique({ where: { id: newGroupId } });
        if (!group || group.userId !== user.id) {
          return errorResponse(res, ERRORS.GROUP_NOT_FOUND);
        }
      }
      updateData.groupId = newGroupId;
    }

    const updatedLink = await prisma.link.update({
      where: { shortUrl },
      data: updateData,
      include: { tags: { include: { tag: true } }, group: true, customDomain: true },
    });

    if (destinationChanged) {
      warnIfSuspiciousDestination(user, {
        shortUrl: updatedLink.shortUrl,
        longUrl: updatedLink.longUrl,
        stage: "update",
      });
    }

    return successResponse(res, {
      shortUrl: updatedLink.shortUrl,
      longUrl: updatedLink.longUrl,
      status: updatedLink.status,
      forwardParams: updatedLink.forwardParams,
      utmParams: updatedLink.utmParams ?? [],
      createdAt: updatedLink.createdAt,
      group: updatedLink.group,
      tags: updatedLink.tags.map((lt) => lt.tag),
      customDomain: updatedLink.customDomain,
    });
  } catch (error) {
    if (error.code === "P2002") {
      return errorResponse(res, ERRORS.SHORT_URL_EXISTS);
    }
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// 6. Delete link
const deleteLink = async (req, res) => {
  const { shortUrl } = req.params;
  const user = req.user;
  const guest = req.guest;

  try {
    const existingLink = await prisma.link.findUnique({
      where: { shortUrl },
    });

    if (!existingLink) {
      return errorResponse(res, ERRORS.LINK_NOT_FOUND);
    }

    // SECURITY: Strict authorization check with null validation (prevents BOLA)
    let hasAccess = false;

    // User access: Both IDs must exist and match
    if (user?.id && existingLink.userId && existingLink.userId === user.id) {
      hasAccess = true;
    }

    // Guest access: Both IDs must exist and match
    if (
      !hasAccess &&
      guest?.guestSessionId &&
      existingLink.guestSessionId &&
      existingLink.guestSessionId === guest.guestSessionId
    ) {
      hasAccess = true;
    }

    if (!hasAccess) {
      return errorResponse(res, ERRORS.LINK_ACCESS_DENIED);
    }

    const deletedLink = await prisma.link.delete({
      where: { shortUrl },
    });

    return successResponse(res, deletedLink);
  } catch (error) {
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

const generateShortCode = async () => {
  // SECURITY: Use crypto.randomBytes instead of Math.random for cryptographically secure codes
  const crypto = require("crypto");
  const characters =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

  let shortCode;
  let isUnique = false;

  while (!isUnique) {
    shortCode = "";
    // Generate 8 cryptographically random bytes
    const randomBytes = crypto.randomBytes(8);

    for (let i = 0; i < 8; i++) {
      // Use each byte to select a character from our alphabet
      const randomIndex = randomBytes[i] % characters.length;
      shortCode += characters.charAt(randomIndex);
    }

    // Verificar que el código sea único
    const existingLink = await prisma.link.findUnique({
      where: { shortUrl: shortCode },
    });

    if (!existingLink) {
      isUnique = true;
    }
  }

  return shortCode;
};

// `reason` is shown as it is; `notice` is one the page has in its languages
const blockedPage = (shortUrl, { reason, notice }) =>
  `${config.frontend.url}/blocked?url=${shortUrl}&` +
  (notice ? `notice=${notice}` : `reason=${encodeURIComponent(reason)}`);

// Keys the password page already uses for its own state
const GATE_PAGE_KEYS = new Set(["shortUrl", "hint"]);

/**
 * Redirect-time Safe Browsing check. Returns what the page that stops the visitor
 * has to say when the link can't lead there, or null. Alerts the admin at most once per
 * link per cooldown, so a flagged link being hammered doesn't flood Telegram.
 */
const UNSAFE_REDIRECT_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const unsafeRedirectAlertedAt = new Map();

const findStop = async (link, target) => {
  if (process.env.SAFE_BROWSING_CHECK_ON_REDIRECT === "false") return null;
  const timeoutMs = parseInt(process.env.SAFE_BROWSING_REDIRECT_TIMEOUT_MS, 10) || 800;
  const result = await safeBrowsing.checkUrl(target, {
    timeoutMs,
    account: ownerKey(link),
    visit: true,
  });
  // The destination of the link was checked when it was saved, but the ones of its
  // rules were not: letting those through would make the limit a way around the check
  if (result.skipped === "account_quota" && target !== link.longUrl) return { notice: "unchecked" };
  if (!result.flagged) return null;

  const now = Date.now();
  const last = unsafeRedirectAlertedAt.get(link.id);
  if (!last || now - last >= UNSAFE_REDIRECT_ALERT_COOLDOWN_MS) {
    if (unsafeRedirectAlertedAt.size >= 5000) unsafeRedirectAlertedAt.clear();
    unsafeRedirectAlertedAt.set(link.id, now);
    logger.warn("[SECURITY] Redirect to unsafe destination blocked", {
      shortUrl: link.shortUrl,
      threats: result.threats,
    });
    telegramService
      .notifyUnsafeUrl(link.userId ? link.user : null, {
        stage: "redirect",
        shortUrl: link.shortUrl,
        longUrl: target,
        threats: result.threats,
      })
      .catch(() => {});
  }
  return { reason: "This link leads to a site flagged as unsafe" };
};

/**
 * What a link with a visit limit does when its rules can't be evaluated (for
 * example, a redirect rule that leads nowhere): without them there is no way to
 * know if the limit allows the visit, so it is stopped. The label tells the
 * owner why in the list of blocked visits.
 */
const stoppedByBrokenRules = () => ({
  allowed: false,
  action: { type: "block", reason: "This link is not available right now" },
  notifications: [],
  blockLabel: "A rule of this link does not work",
});

// 5. Link redirect
const redirectLink = async (req, res) => {
  const { shortUrl } = req.params;
  const userAgent = req.headers["user-agent"];
  const ip = getClientIp(req);
  const source = req.query.src === "qr" ? "qr" : "direct";

  // Every visit has to reach us: it is counted, and its rules can change
  res.set("Cache-Control", "no-store");

  try {
    // Resolve owner from custom domain if request comes from one
    let customDomainUserId = null;
    const host = (req.headers["host"] || "").split(":")[0].toLowerCase();
    const isLocalHost = host === "localhost" || host === "127.0.0.1";
    if (host && !isLocalHost && host !== "linkkk.dev" && !host.endsWith(".linkkk.dev")) {
      const customDomain = await prisma.customDomain.findFirst({
        where: { domain: host, status: "ACTIVE" },
      });
      if (!customDomain) {
        return res.redirect(`${config.frontend.url}/404?url=${shortUrl}`);
      }
      customDomainUserId = customDomain.userId;
    }

    // Fetch link with rules — scope to domain owner when using a custom domain
    const link = await prisma.link.findUnique({
      where: {
        shortUrl,
        ...(customDomainUserId !== null ? { userId: customDomainUserId } : {}),
      },
      include: {
        rules: {
          where: { enabled: true },
          include: {
            conditions: true,
          },
          orderBy: { priority: "asc" },
        },
        customDomain: true,
        metadata: true,
        // email for rule notifications, blockedAt stops a banned owner's links,
        // username/createdAt for abuse alerts
        user: { select: { email: true, blockedAt: true, username: true, createdAt: true } },
        guestSession: { select: { createdAt: true } },
      },
    });

    if (!link) {
      return res.redirect(`${config.frontend.url}/404?url=${shortUrl}`);
    }

    // Links of a banned account never reach their destination. Checked before
    // the custom-domain canonical redirect so nothing about them is followed.
    if (link.user?.blockedAt) {
      return res.redirect(`${config.frontend.url}/disabled`);
    }

    // If the link has a custom domain assigned but the request came through
    // linkkk.dev/r/, redirect to the canonical custom domain URL instead.
    if (link.customDomain && customDomainUserId === null) {
      return res.redirect(301, `https://${link.customDomain.domain}/${shortUrl}`);
    }

    // Check status
    if (!link.status) {
      return res.redirect(`${config.frontend.url}/disabled`);
    }

    // Build evaluation context
    const country = await defineCountry(ip);
    const isVpn = await defineIsVPN(ip);
    const isDatacenter = await defineIsDatacenter(ip);
    const device = detectDevice(userAgent);
    const isBot = isbot(userAgent);
    // Hits from this IP on this owner's links, including the current one
    const recentHits = recordHit(link, ip);

    // Traffic burst on a young account's link → one admin alert per cooldown
    const ownerCreatedAt = link.user?.createdAt ?? link.guestSession?.createdAt ?? null;
    const burst = recordLinkHit(link, { ownerCreatedAt, country, isBot });
    if (burst) {
      telegramService
        .notifyLinkBurst(link.userId ? link.user : null, {
          shortUrl,
          longUrl: link.longUrl,
          ...burst,
          accountAgeDays: accountAgeDays(ownerCreatedAt),
        })
        .catch(() => {});
    }

    // Sanitize query params before including in context.
    // 'src' is reserved and filtered out by the sanitizer automatically.
    const { params: queryParams, droppedCount } = sanitizeQueryParams(req.query);
    if (droppedCount > 0) {
      logger.warn("[SECURITY] Query params dropped during sanitization", {
        shortUrl,
        droppedCount,
      });
    }

    const utm = extractUtm(queryParams);

    const context = {
      country,
      device,
      ip,
      isVPN: isVpn,
      isBot,
      isDatacenter,
      recentHits,
      currentDate: new Date(),
      queryParams,
    };

    const limited = hasVisitLimit(link);

    const decide = async (seenLink) => {
      let evaluation;

      // Evaluate link rules with timeout protection
      try {
        const RULE_EVALUATION_TIMEOUT = 5000; // 5 seconds max

        const evaluationPromise = evaluateLinkRules(seenLink, {
          ...context,
          accessCount: seenLink.accessCount,
        });
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("Rule evaluation timeout")),
            RULE_EVALUATION_TIMEOUT,
          ),
        );

        evaluation = await Promise.race([evaluationPromise, timeoutPromise]);
      } catch (ruleError) {
        logger.error("[CRITICAL] Rule evaluation failed", {
          shortUrl,
          error: ruleError.message || ruleError,
        });

        // TODO: Implement email notification to link owner when rule evaluation fails
        // This will help owners know when their rules are broken and links are falling back to default behavior

        // Fallback to default redirect (fail-open approach), except with a limit
        evaluation = limited
          ? stoppedByBrokenRules()
          : { action: { type: "redirect", url: link.longUrl }, notifications: [] };
      }

      const { action } = evaluation;

      // Re-check the destination we're about to send the visitor to: it may
      // have been flagged after the link was saved, or come from a rule. Cached
      // per URL, short timeout, fail-open. Applies to bots too, since link
      // scanners judge our domain by where it leads.
      const reachesDestination = action.type !== "block" && action.type !== "password_gate";
      const unsafe =
        reachesDestination &&
        (await findStop(
          link,
          action.type === "redirect" && action.url ? action.url : link.longUrl,
        ));

      return {
        ...evaluation,
        seenLink,
        unsafe,
        // Bots only get a preview page, so they never use up a visit
        enters: reachesDestination && !unsafe && !isBot,
      };
    };

    const { action, notifications, blockLabel, seenLink, unsafe, counters } = await admitVisit(
      link,
      source,
      decide,
    );

    if (unsafe) {
      return res.redirect(blockedPage(shortUrl, unsafe));
    }

    // Bots/crawlers never get redirected — they get a metadata preview page
    // instead, so social platforms never see the destination site's own OG
    // tags. `action` (already resolved above) is only used to compute the
    // fallback link for a human whose client ignores the meta-refresh; no
    // Access row is written and no notify webhook/email fires for this hit,
    // since crawler preview fetches aren't real visits (see plan doc).
    if (isBot) {
      return serveBotPreview(res, link, action, { shortUrl, host, customDomainUserId, queryParams, limited });
    }

    // Notifications evaluated before the terminal action always fire, even
    // when that action blocks or gates the visit. A visit that isn't counted
    // (block, password gate) reports the current total instead of +1.
    const countsAsAccess = action.type !== "block" && action.type !== "password_gate";
    sendNotifications(seenLink, notifications, {
      country,
      device,
      ip,
      isBot,
      isVpn,
      queryParams,
      accessCount: seenLink.accessCount + (countsAsAccess ? 1 : 0),
      blocked: action.type === "block",
    });

    // Apply the terminal action
    switch (action.type) {
      case "redirect":
        await trackAccess(link, { userAgent, ip, country, isVpn, isBot, isDatacenter, source, device, utm }, counters);

        return res.redirect(302, forwardedUrl(link, action.url, queryParams));

      case "block":
        // Do NOT increment counter for blocked requests
        // so access_count conditions remain accurate (e.g. "equals 10 → block" stays blocked)
        await trackBlockedAccess(link, { userAgent, ip, country, isVpn, isDatacenter, source, blockLabel });
        return res.redirect(
          `${
            config.frontend.url
          }/blocked?url=${shortUrl}&reason=${encodeURIComponent(action.reason)}`,
        );

      case "password_gate":
        // DO NOT increment counter here - it will be incremented after successful password verification
        // This prevents counting failed password attempts as actual access
        // Carry the sanitized query params through the gate so the visit keeps
        // its UTM attribution once the password is verified.
        return res.redirect(
          `${config.frontend.url}/password?shortUrl=${shortUrl}${
            action.hint ? `&hint=${encodeURIComponent(action.hint)}` : ""
          }${source === "qr" ? "&src=qr" : ""}${Object.entries(queryParams)
            .filter(([key]) => !GATE_PAGE_KEYS.has(key))
            .map(([key, value]) => `&${key}=${encodeURIComponent(value)}`)
            .join("")}`,
        );

      default:
        // Unknown action type - fallback to redirect
        logger.warn("Unknown action type", {
          actionType: action.type,
          shortUrl,
        });

        await trackAccess(link, { userAgent, ip, country, isVpn, isBot, isDatacenter, source, device, utm }, counters);

        return res.redirect(302, forwardedUrl(link, link.longUrl, queryParams));
    }
  } catch (error) {
    logger.error("Redirect error", {
      shortUrl,
      error: error.message,
      stack: error.stack,
    });
    return res.redirect(`${config.frontend.url}/error`);
  }
};

/**
 * Render a minimal HTML page with Open Graph / Twitter Card metadata for
 * bots and crawlers, instead of redirecting them. This is what lets a link
 * owner control what social platforms show as a preview: their own custom
 * metadata if configured and enabled, otherwise Linkkk's site defaults —
 * never the destination URL's real metadata (which is what a raw redirect
 * would otherwise leak, since crawlers generally follow redirects).
 *
 * A human whose client got misidentified as a bot isn't stuck: the page
 * redirects instantly via JS, falls back to a delayed meta-refresh for
 * clients without JS, and also shows a visible "Continue" link — using the
 * same `action` the normal redirect path already computed (so is_bot-
 * conditioned rules still apply to where a human actually ends up, only the
 * initial bot-facing response differs).
 *
 * The meta-refresh is deliberately delayed (not 0s): social crawlers that
 * don't execute JS (Facebook, WhatsApp, LinkedIn, Discord, X/Slack) never
 * navigate off this page, so they see our OG tags. Telegram's crawler is a
 * known exception — it follows `http-equiv="refresh"` when scraping for a
 * preview, which made it pick up the destination's metadata instead of ours
 * when this used `content="0;..."`. A several-second delay makes it read as
 * a real page rather than a redirect stub, so it stops following it too.
 *
 * On links with a visit limit the page doesn't say where the link leads: this
 * hit isn't counted, and there the destination is only for counted visits.
 */
const serveBotPreview = (
  res,
  link,
  action,
  { shortUrl, host, customDomainUserId, queryParams = {}, limited = false }
) => {
  const metadata = link.metadata;
  const hasCustomMetadata =
    metadata &&
    metadata.enabled &&
    (metadata.ogTitle || metadata.ogDescription || metadata.ogImageUrl);

  const title = (hasCustomMetadata && metadata.ogTitle) || DEFAULT_OG_TITLE;
  const description = (hasCustomMetadata && metadata.ogDescription) || DEFAULT_OG_DESCRIPTION;
  const image = (hasCustomMetadata && metadata.ogImageUrl) || DEFAULT_OG_IMAGE;

  const canonicalUrl =
    customDomainUserId !== null && link.customDomain
      ? `https://${link.customDomain.domain}/${shortUrl}`
      : `https://${host || "linkkk.dev"}/r/${shortUrl}`;

  // Resolve the fallback destination from the already-evaluated action —
  // mirrors the URLs the normal switch(action.type) block below would send
  // a human to, without exposing that logic twice.
  let fallbackUrl;
  switch (action.type) {
    case "block":
      fallbackUrl = `${config.frontend.url}/blocked?url=${shortUrl}&reason=${encodeURIComponent(action.reason || "")}`;
      break;
    case "password_gate":
      fallbackUrl = `${config.frontend.url}/password?shortUrl=${shortUrl}${action.hint ? `&hint=${encodeURIComponent(action.hint)}` : ""}`;
      break;
    case "redirect":
    case "notify":
    default:
      fallbackUrl = limited ? null : forwardedUrl(link, action.url || link.longUrl, queryParams);
      break;
  }

  const safeTitle = escapeParamForHtml(title);
  const safeDescription = escapeParamForHtml(description);
  const safeImage = escapeParamForHtml(image);
  const safeCanonicalUrl = escapeParamForHtml(canonicalUrl);
  const safeFallbackUrl = fallbackUrl && escapeParamForHtml(fallbackUrl);
  // Prevents a fallbackUrl containing "</script>" from breaking out of the inline script below.
  const jsFallbackUrl = JSON.stringify(fallbackUrl).replace(/</g, "\\u003c");
  const refresh = fallbackUrl ? `<meta http-equiv="refresh" content="8;url=${safeFallbackUrl}">\n` : "";
  const body = fallbackUrl
    ? `<script>window.location.replace(${jsFallbackUrl});</script>
<p><a href="${safeFallbackUrl}">Continue to ${escapeParamForHtml(shortUrl)}</a></p>`
    : `<p lang="en">Open this link in your web browser to continue.</p>
<p lang="es">Abre este enlace en tu navegador para continuar.</p>`;
  const cardType = image ? "summary_large_image" : "summary";

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<meta name="description" content="${safeDescription}">
<meta property="og:type" content="website">
<meta property="og:title" content="${safeTitle}">
<meta property="og:description" content="${safeDescription}">
<meta property="og:url" content="${safeCanonicalUrl}">
${image ? `<meta property="og:image" content="${safeImage}">\n` : ""}<meta property="og:site_name" content="${escapeParamForHtml(DEFAULT_OG_SITE_NAME)}">
<meta name="twitter:card" content="${cardType}">
<meta name="twitter:title" content="${safeTitle}">
<meta name="twitter:description" content="${safeDescription}">
${image ? `<meta name="twitter:image" content="${safeImage}">\n` : ""}${refresh}</head>
<body>
${body}
</body>
</html>`;

  res.set("Content-Type", "text/html; charset=utf-8");
  return res.status(200).send(html);
};

// 7. Verify password for password_gate action
const verifyPasswordGate = async (req, res) => {
  const { shortUrl } = req.params;
  const { password } = req.body;
  const userAgent = req.headers["user-agent"];
  const ip = getClientIp(req);
  const source = req.body.src === "qr" ? "qr" : "direct";
  // Query params of the original visit, relayed by the password page; never
  // trusted as-is, so they go through the same sanitizer as a live request.
  const { params: queryParams } = sanitizeQueryParams(req.body.params);
  const utm = extractUtm(queryParams);

  try {
    // Validate input
    if (!password || typeof password !== "string") {
      return errorResponse(res, ERRORS.INVALID_DATA, [
        { field: "password", message: "Password is required" },
      ]);
    }

    // Fetch link with all enabled rules (not just password_gate)
    // so we can evaluate remaining rules after password verification
    const link = await prisma.link.findUnique({
      where: { shortUrl },
      include: {
        rules: {
          where: { enabled: true },
          include: { conditions: true },
          orderBy: { priority: "asc" },
        },
        // email for notify rules, blockedAt rejects a banned owner's links,
        // username for the unsafe-destination alert
        user: { select: { email: true, blockedAt: true, username: true } },
      },
    });

    // Use generic error for all failure cases to prevent enumeration attacks
    const GENERIC_ACCESS_DENIED = {
      code: "ACCESS_DENIED",
      message: "Access denied",
      userMessage: "Invalid link or password",
      statusCode: 403,
      retryable: false,
    };

    if (!link || !link.status || link.user?.blockedAt) {
      // Don't reveal if link exists, is disabled or its owner is banned
      return errorResponse(res, GENERIC_ACCESS_DENIED);
    }

    // Build evaluation context to find which rule should apply
    const country = await defineCountry(ip);
    const isVpn = await defineIsVPN(ip);
    const isDatacenter = await defineIsDatacenter(ip);
    const device = detectDevice(userAgent);
    const isBot = isbot(userAgent);

    const context = {
      country,
      device,
      ip,
      isVPN: isVpn,
      isBot,
      isDatacenter,
      // Submitting a password isn't a new visit, so it isn't added to the burst window
      recentHits: [],
      currentDate: new Date(),
      queryParams,
    };

    // Evaluate rules to get the correct password_gate action
    let passwordHash = null;
    // Rules that already notified when the gate was served (redirectLink)
    let alreadyNotifiedRuleIds = [];

    try {
      const seenLink = withTotalVisits(link);
      const { action, notifications } = await evaluateLinkRules(seenLink, {
        ...context,
        accessCount: seenLink.accessCount,
      });
      alreadyNotifiedRuleIds = notifications.map((n) => n.ruleId);

      if (action.type !== "password_gate") {
        // Don't reveal that link exists but has no password - use generic error
        return errorResponse(res, GENERIC_ACCESS_DENIED);
      }

      passwordHash = action.passwordHash;
    } catch (error) {
      logger.error("Error evaluating rules for password verification", {
        shortUrl,
        error: error.message,
      });
      return errorResponse(res, ERRORS.INTERNAL_ERROR);
    }

    // Verify password
    const attempt = await tryPassword({
      linkId: link.id,
      address: visitorKey(req),
      compare: () => comparePassword(password, passwordHash),
    });

    if (attempt === "busy") return errorResponse(res, ERRORS.TRY_AGAIN_SOON);
    if (attempt === "address_limit") return errorResponse(res, ERRORS.RATE_LIMIT_EXCEEDED);
    if (attempt === "link_limit") return errorResponse(res, ERRORS.PASSWORD_VERIFY_LIMIT_EXCEEDED);
    if (attempt === "wrong") {
      // Use same generic error for invalid password
      return errorResponse(res, GENERIC_ACCESS_DENIED);
    }

    // Password verified - now evaluate remaining rules (skip password_gate)
    const decide = async (seenLink) => {
      let evaluation;
      try {
        evaluation = await evaluateLinkRules(
          seenLink,
          { ...context, accessCount: seenLink.accessCount },
          { skipActionTypes: ["password_gate"] },
        );
      } catch (error) {
        logger.error(
          "Error evaluating remaining rules after password verification",
          {
            shortUrl,
            error: error.message,
          },
        );
        // Fallback to longUrl on error, except with a limit
        evaluation = hasVisitLimit(link)
          ? stoppedByBrokenRules()
          : { allowed: true, action: { type: "redirect", url: link.longUrl }, notifications: [] };
      }

      const { allowed, action } = evaluation;
      const url = (action.type === "redirect" && action.url) || link.longUrl;
      // Same Safe Browsing re-check as the plain redirect
      const unsafe = allowed && (await findStop(link, url));

      return { ...evaluation, seenLink, url, unsafe, enters: allowed && !unsafe };
    };

    const { allowed, action, notifications, blockLabel, seenLink, url, unsafe, enters, counters } =
      await admitVisit(link, source, decide);

    // Notify rules ahead of the gate already fired when the gate was served;
    // only the ones that come after it are new.
    sendNotifications(
      seenLink,
      notifications.filter((n) => !alreadyNotifiedRuleIds.includes(n.ruleId)),
      {
        country,
        device,
        ip,
        isBot,
        isVpn,
        accessCount: seenLink.accessCount + (allowed ? 1 : 0),
        blocked: !enters,
      }
    );

    const visit = { userAgent, ip, country, isVpn, isBot, isDatacenter, source, device, utm };
    let finalUrl;

    if (enters) {
      finalUrl = forwardedUrl(link, url, queryParams);
      await trackAccess(link, visit, counters);
    } else {
      finalUrl = blockedPage(shortUrl, unsafe || { reason: action.reason || "" });
      // Detected bots are never saved (redirectLink answers them earlier)
      if (!unsafe && !isBot) {
        await trackBlockedAccess(link, { ...visit, blockLabel });
      }
    }

    return successResponse(res, {
      success: true,
      url: finalUrl,
    });
  } catch (error) {
    logger.error("Password verification error", {
      shortUrl,
      error: error.message,
    });
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

module.exports = {
  createLink,
  getLink,
  getAllLinks,
  updateLink,
  deleteLink,
  redirectLink,
  verifyPasswordGate,
};

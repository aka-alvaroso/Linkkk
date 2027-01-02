const prisma = require("../prisma/client");
const {
  createLinkRuleSchema,
  updateLinkRuleSchema,
  createMultipleLinkRulesSchema,
} = require("../validators/linkRules");
const { successResponse, errorResponse } = require("../utils/response");
const ERRORS = require("../constants/errorCodes");
const { getLimitsForUser } = require("../utils/limits");
const {
  hashPassword,
  isPasswordHash,
  isServerPasswordHash,
} = require("../utils/password");
const telegramService = require("../services/telegramService");

// Helper: Check link access
const checkLinkAccess = async (shortUrl, user, guest) => {
  const link = await prisma.link.findUnique({
    where: { shortUrl },
  });

  if (!link) {
    return { link: null, hasAccess: false, error: ERRORS.LINK_NOT_FOUND };
  }

  // SECURITY: Strict authorization check with null validation (prevents BOLA)
  let hasAccess = false;

  // User access: Both IDs must exist and match
  if (user?.id && link.userId && link.userId === user.id) {
    hasAccess = true;
  }

  // Guest access: Both IDs must exist and match
  if (!hasAccess && guest?.guestSessionId && link.guestSessionId &&
      link.guestSessionId === guest.guestSessionId) {
    hasAccess = true;
  }

  if (!hasAccess) {
    return { link, hasAccess: false, error: ERRORS.LINK_ACCESS_DENIED };
  }

  return { link, hasAccess: true };
};

// Passwords are only ever hashed here. A value that is already a hash is
// accepted in a single case: the web form sends back the stored one when the
// password was not changed.
const isUnchangedPassword = (value, storedHashes) =>
  isServerPasswordHash(value) && storedHashes.includes(value);

// Helper: issues for the actions of a rule whose password arrives already hashed
const findPasswordIssues = ({ action, elseAction }, storedHashes = [], path = []) =>
  Object.entries({ action, elseAction })
    .filter(([, value]) => value?.type === "password_gate")
    .filter(([, value]) => {
      const { passwordHash } = value.settings;
      return isPasswordHash(passwordHash) && !isUnchangedPassword(passwordHash, storedHashes);
    })
    .map(([name]) => ({
      field: [...path, name, "settings", "passwordHash"].join("."),
      message: "Enter the password again",
    }));

// Helper: the numbers of visits of a rule, in a form that can be compared
const visitNumbers = (conditions) =>
  conditions
    .filter(({ field }) => field === "access_count")
    .map(({ operator, value }) => `${operator} ${value}`)
    .sort()
    .join();

// Helper: settings of an action ready to be stored, with its password hashed
const toStoredSettings = async (action, storedHashes = []) => {
  const settings = action?.settings || null;
  if (action?.type !== "password_gate" || !settings) return settings;
  if (isUnchangedPassword(settings.passwordHash, storedHashes)) return settings;
  return { ...settings, passwordHash: await hashPassword(settings.passwordHash) };
};

// Of all the rules of a link together: about 160 ordinary ones, whatever the plan.
// The fixed part is so that many tiny ones count too.
const MAX_RULES_SIZE = 64 * 1024;
const sizeOfRules = async (db, linkId) => {
  const [{ size }] = await db.$queryRaw`
    SELECT (
      SELECT coalesce(sum(200 + octet_length(concat("actionSettings"::text, "elseActionSettings"::text))), 0)
      FROM "LinkRule" WHERE "linkId" = ${linkId}
    ) + (
      SELECT coalesce(sum(100 + octet_length(c."value"::text)), 0)
      FROM "RuleCondition" c JOIN "LinkRule" r ON r."id" = c."ruleId" WHERE r."linkId" = ${linkId}
    ) AS size`;
  return Number(size);
};

class RulesTooLarge extends Error {}
const answerError = (res, error, what) => {
  if (error instanceof RulesTooLarge) return errorResponse(res, ERRORS.RULES_TOO_LARGE);
  console.error(`${what} error:`, error);
  return errorResponse(res, ERRORS.INTERNAL_ERROR);
};

/**
 * Changes the rules of a link with the link locked, so that what is counted is
 * still true when it ends. It is undone if they end up taking too much, unless they
 * already did and don't grow: those saved before this have to be editable.
 */
const changeRules = (linkId, change) =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Link" WHERE id = ${linkId} FOR NO KEY UPDATE`;
    const before = await sizeOfRules(tx, linkId);
    const result = await change(tx);
    const after = await sizeOfRules(tx, linkId);
    if (after > MAX_RULES_SIZE && after > before) throw new RulesTooLarge();
    return result;
  });

// Helper: create rules, all or none. Returns null if they go over the limit of
// the plan. Counting and creating go together with the link locked, or several
// requests at once would all see room for theirs.
const createRules = async (linkId, rules, limit) => {
  const fits = async (db) =>
    limit === null || (await db.linkRule.count({ where: { linkId } })) + rules.length <= limit;
  // Hashing passwords is slow: not for nothing, and not with the link locked
  if (!(await fits(prisma))) return null;

  const rows = [];
  for (const { name, priority, enabled, match, conditions, action, elseAction } of rules) {
    rows.push({
      linkId,
      name: name || null,
      priority: priority ?? 0,
      enabled: enabled ?? true,
      match: match ?? "AND",
      actionType: action.type,
      actionSettings: (await toStoredSettings(action)) || {},
      elseActionType: elseAction?.type,
      elseActionSettings: await toStoredSettings(elseAction),
      conditions: {
        create: (conditions || []).map(({ field, operator, value }) => ({ field, operator, value })),
      },
    });
  }

  return changeRules(linkId, async (tx) => {
    if (!(await fits(tx))) return null;

    const created = [];
    for (const data of rows) {
      created.push(await tx.linkRule.create({ data, include: { conditions: true } }));
    }
    return created;
  });
};

// ============================================
// CRUD OPERATIONS
// ============================================

// 1. Create link rule
const createLinkRule = async (req, res) => {
  const { shortUrl } = req.params;
  const user = req.user;
  const guest = req.guest;

  // Check link access
  const { link, hasAccess, error } = await checkLinkAccess(shortUrl, user, guest);
  if (!hasAccess) {
    return errorResponse(res, error);
  }

  // Validate rule data
  const validate = createLinkRuleSchema.safeParse(req.body);
  if (!validate.success) {
    const issues = validate.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  const { conditions, action } = validate.data;

  const passwordIssues = findPasswordIssues(validate.data);
  if (passwordIssues.length > 0) {
    return errorResponse(res, ERRORS.INVALID_DATA, passwordIssues);
  }

  // Check limits based on user type
  const limits = getLimitsForUser(user, guest);

  // Check conditions count limit (skip if limit is null/unlimited)
  if (limits.conditionsPerRule !== null && conditions && conditions.length > limits.conditionsPerRule) {
    return errorResponse(res, ERRORS.CONDITION_LIMIT_EXCEEDED);
  }

  try {
    const created = await createRules(link.id, [validate.data], limits.rulesPerLink);
    if (!created) return errorResponse(res, ERRORS.RULE_LIMIT_EXCEEDED);

    // Notify Telegram (non-blocking)
    telegramService
      .notifyRuleCreated(user, shortUrl, action.type, conditions?.length ?? 0)
      .catch(() => {});

    return successResponse(res, created[0], 201);
  } catch (error) {
    return answerError(res, error, "Create rule");
  }
};

// 2. Get all rules for a link
const getLinkRules = async (req, res) => {
  const { shortUrl } = req.params;
  const user = req.user;
  const guest = req.guest;

  // Check link access
  const { link, hasAccess, error } = await checkLinkAccess(shortUrl, user, guest);
  if (!hasAccess) {
    return errorResponse(res, error);
  }

  try {
    const rules = await prisma.linkRule.findMany({
      where: { linkId: link.id },
      include: {
        conditions: true,
      },
      orderBy: {
        priority: "asc",
      },
    });

    return successResponse(res, rules);
  } catch (error) {
    console.error("Get rules error:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// 3. Get single rule
const getLinkRule = async (req, res) => {
  const { shortUrl, ruleId } = req.params;
  const user = req.user;
  const guest = req.guest;

  // Check link access
  const { link, hasAccess, error } = await checkLinkAccess(shortUrl, user, guest);
  if (!hasAccess) {
    return errorResponse(res, error);
  }

  try {
    const rule = await prisma.linkRule.findFirst({
      where: {
        id: parseInt(ruleId),
        linkId: link.id,
      },
      include: {
        conditions: true,
      },
    });

    if (!rule) {
      return errorResponse(res, ERRORS.RULE_NOT_FOUND);
    }

    return successResponse(res, rule);
  } catch (error) {
    console.error("Get rule error:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// 4. Update link rule
const updateLinkRule = async (req, res) => {
  const { shortUrl, ruleId } = req.params;
  const user = req.user;
  const guest = req.guest;

  // Check link access
  const { link, hasAccess, error } = await checkLinkAccess(shortUrl, user, guest);
  if (!hasAccess) {
    return errorResponse(res, error);
  }

  // Validate update data
  const validate = updateLinkRuleSchema.safeParse(req.body);
  if (!validate.success) {
    const issues = validate.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  // Check limits based on user type
  const limits = getLimitsForUser(user, guest);

  try {
    // Check rule exists and belongs to link
    const existingRule = await prisma.linkRule.findFirst({
      where: {
        id: parseInt(ruleId),
        linkId: link.id,
      },
      include: { conditions: true },
    });

    if (!existingRule) {
      return errorResponse(res, ERRORS.RULE_NOT_FOUND);
    }

    const storedHashes = [
      existingRule.actionSettings?.passwordHash,
      existingRule.elseActionSettings?.passwordHash,
    ].filter(Boolean);
    const passwordIssues = findPasswordIssues(validate.data, storedHashes);
    if (passwordIssues.length > 0) {
      return errorResponse(res, ERRORS.INVALID_DATA, passwordIssues);
    }

    // Conditions limit (skipped if unlimited). A rule that is already over the
    // limit, for example one created on PRO and kept after the plan ended, stays
    // editable as long as the edit does not ADD conditions. Otherwise the owner
    // could not even change the destination of a QR that is already printed.
    const newConditions = validate.data.conditions;
    if (
      limits.conditionsPerRule !== null &&
      newConditions &&
      newConditions.length > limits.conditionsPerRule
    ) {
      const currentCount = await prisma.ruleCondition.count({
        where: { ruleId: existingRule.id },
      });
      if (newConditions.length > currentCount) {
        return errorResponse(res, ERRORS.CONDITION_LIMIT_EXCEEDED);
      }
    }

    const { name, priority, enabled, match, conditions, action, elseAction } = validate.data;

    // Build update data
    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (priority !== undefined) updateData.priority = priority;
    if (enabled !== undefined) updateData.enabled = enabled;
    if (match !== undefined) updateData.match = match;
    if (action) {
      updateData.actionType = action.type;
      updateData.actionSettings = (await toStoredSettings(action, storedHashes)) || {};
    }
    if (elseAction !== undefined) {
      updateData.elseActionType = elseAction?.type || null;
      updateData.elseActionSettings = await toStoredSettings(elseAction, storedHashes);
    }

    // A new number of visits starts afresh, adding up clicks and scans
    if (conditions && visitNumbers(conditions) !== visitNumbers(existingRule.conditions)) {
      updateData.countsScans = true;
    }

    if (conditions !== undefined) {
      updateData.conditions = {
        deleteMany: {},
        create: conditions.map(({ field, operator, value }) => ({ field, operator, value })),
      };
    }

    const completeRule = await changeRules(link.id, (tx) =>
      tx.linkRule.update({
        where: { id: existingRule.id },
        data: updateData,
        include: { conditions: true },
      })
    );

    return successResponse(res, completeRule);
  } catch (error) {
    return answerError(res, error, "Update rule");
  }
};

// 5. Delete link rule
const deleteLinkRule = async (req, res) => {
  const { shortUrl, ruleId } = req.params;
  const user = req.user;
  const guest = req.guest;

  // Check link access
  const { link, hasAccess, error } = await checkLinkAccess(shortUrl, user, guest);
  if (!hasAccess) {
    return errorResponse(res, error);
  }

  try {
    // Check rule exists and belongs to link
    const existingRule = await prisma.linkRule.findFirst({
      where: {
        id: parseInt(ruleId),
        linkId: link.id,
      },
    });

    if (!existingRule) {
      return errorResponse(res, ERRORS.RULE_NOT_FOUND);
    }

    // Delete rule (conditions will be deleted automatically via cascade)
    await prisma.linkRule.delete({
      where: { id: parseInt(ruleId) },
    });

    return successResponse(res, { message: "Rule deleted successfully" });
  } catch (error) {
    console.error("Delete rule error:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
  }
};

// ============================================
// BATCH OPERATIONS
// ============================================

// 6. Create multiple rules at once
const createMultipleLinkRules = async (req, res) => {
  const { shortUrl } = req.params;
  const user = req.user;
  const guest = req.guest;

  // Check link access
  const { link, hasAccess, error } = await checkLinkAccess(shortUrl, user, guest);
  if (!hasAccess) {
    return errorResponse(res, error);
  }

  // Validate batch data
  const validate = createMultipleLinkRulesSchema.safeParse(req.body);
  if (!validate.success) {
    const issues = validate.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    return errorResponse(res, ERRORS.INVALID_DATA, issues);
  }

  const { rules } = validate.data;

  const passwordIssues = rules.flatMap((rule, index) =>
    findPasswordIssues(rule, [], ["rules", index])
  );
  if (passwordIssues.length > 0) {
    return errorResponse(res, ERRORS.INVALID_DATA, passwordIssues);
  }

  // Same limits as creating them one by one
  const limits = getLimitsForUser(user, guest);
  if (
    limits.conditionsPerRule !== null &&
    rules.some(({ conditions }) => conditions?.length > limits.conditionsPerRule)
  ) {
    return errorResponse(res, ERRORS.CONDITION_LIMIT_EXCEEDED);
  }

  try {
    const createdRules = await createRules(link.id, rules, limits.rulesPerLink);
    if (!createdRules) return errorResponse(res, ERRORS.RULE_LIMIT_EXCEEDED);

    return successResponse(res, createdRules, 201);
  } catch (error) {
    return answerError(res, error, "Batch create rules");
  }
};

module.exports = {
  createLinkRule,
  getLinkRules,
  getLinkRule,
  updateLinkRule,
  deleteLinkRule,
  createMultipleLinkRules,
};

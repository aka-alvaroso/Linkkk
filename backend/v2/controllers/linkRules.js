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

// Helper: settings of an action ready to be stored, with its password hashed
const toStoredSettings = async (action, storedHashes = []) => {
  const settings = action?.settings || null;
  if (action?.type !== "password_gate" || !settings) return settings;
  if (isUnchangedPassword(settings.passwordHash, storedHashes)) return settings;
  return { ...settings, passwordHash: await hashPassword(settings.passwordHash) };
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

  const { name, priority, enabled, match, conditions, action, elseAction } = validate.data;

  const passwordIssues = findPasswordIssues(validate.data);
  if (passwordIssues.length > 0) {
    return errorResponse(res, ERRORS.INVALID_DATA, passwordIssues);
  }

  // Check limits based on user type
  const limits = getLimitsForUser(user, guest);

  // Check rule count limit (skip if limit is null/unlimited)
  if (limits.rulesPerLink !== null) {
    const existingRulesCount = await prisma.linkRule.count({
      where: { linkId: link.id }
    });

    if (existingRulesCount >= limits.rulesPerLink) {
      return errorResponse(res, ERRORS.RULE_LIMIT_EXCEEDED);
    }
  }

  // Check conditions count limit (skip if limit is null/unlimited)
  if (limits.conditionsPerRule !== null && conditions && conditions.length > limits.conditionsPerRule) {
    return errorResponse(res, ERRORS.CONDITION_LIMIT_EXCEEDED);
  }

  try {
    const actionSettings = (await toStoredSettings(action)) || {};
    const elseActionSettings = await toStoredSettings(elseAction);

    // Create rule with conditions
    const rule = await prisma.linkRule.create({
      data: {
        linkId: link.id,
        name: name || null,
        priority: priority ?? 0,
        enabled: enabled ?? true,
        match: match ?? "AND",
        actionType: action.type,
        actionSettings,
        elseActionType: elseAction?.type,
        elseActionSettings,
      },
    });

    // Create conditions separately
    if (conditions && conditions.length > 0) {
      await prisma.ruleCondition.createMany({
        data: conditions.map((cond) => ({
          ruleId: rule.id,
          field: cond.field,
          operator: cond.operator,
          value: cond.value,
        })),
      });
    }

    // Fetch complete rule with conditions
    const completeRule = await prisma.linkRule.findUnique({
      where: { id: rule.id },
      include: {
        conditions: true,
      },
    });

    // Notify Telegram (non-blocking)
    telegramService
      .notifyRuleCreated(user, shortUrl, action.type, conditions?.length ?? 0)
      .catch(() => {});

    return successResponse(res, completeRule, 201);
  } catch (error) {
    console.error("Create rule error:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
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

    // Update rule
    const updatedRule = await prisma.linkRule.update({
      where: { id: parseInt(ruleId) },
      data: updateData,
    });

    // Update conditions if provided
    if (conditions !== undefined) {
      // Delete existing conditions
      await prisma.ruleCondition.deleteMany({
        where: { ruleId: updatedRule.id },
      });

      // Create new conditions
      if (conditions.length > 0) {
        await prisma.ruleCondition.createMany({
          data: conditions.map((cond) => ({
            ruleId: updatedRule.id,
            field: cond.field,
            operator: cond.operator,
            value: cond.value,
          })),
        });
      }
    }

    // Fetch complete rule with conditions
    const completeRule = await prisma.linkRule.findUnique({
      where: { id: updatedRule.id },
      include: {
        conditions: true,
      },
    });

    return successResponse(res, completeRule);
  } catch (error) {
    console.error("Update rule error:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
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
    if (limits.rulesPerLink !== null) {
      const existing = await prisma.linkRule.count({ where: { linkId: link.id } });
      if (existing + rules.length > limits.rulesPerLink) {
        return errorResponse(res, ERRORS.RULE_LIMIT_EXCEEDED);
      }
    }

    const createdRules = [];

    // Create each rule in a transaction
    for (const ruleData of rules) {
      const actionSettings = (await toStoredSettings(ruleData.action)) || {};
      const elseActionSettings = await toStoredSettings(ruleData.elseAction);

      const rule = await prisma.linkRule.create({
        data: {
          linkId: link.id,
          priority: ruleData.priority ?? 0,
          enabled: ruleData.enabled ?? true,
          match: ruleData.match ?? "AND",
          actionType: ruleData.action.type,
          actionSettings,
          elseActionType: ruleData.elseAction?.type,
          elseActionSettings,
        },
      });

      // Create conditions
      if (ruleData.conditions && ruleData.conditions.length > 0) {
        await prisma.ruleCondition.createMany({
          data: ruleData.conditions.map((cond) => ({
            ruleId: rule.id,
            field: cond.field,
            operator: cond.operator,
            value: cond.value,
          })),
        });
      }

      // Fetch complete rule
      const completeRule = await prisma.linkRule.findUnique({
        where: { id: rule.id },
        include: {
          conditions: true,
        },
      });

      createdRules.push(completeRule);
    }

    return successResponse(res, createdRules, 201);
  } catch (error) {
    console.error("Batch create rules error:", error);
    return errorResponse(res, ERRORS.INTERNAL_ERROR);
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

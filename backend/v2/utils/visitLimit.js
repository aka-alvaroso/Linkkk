/**
 * Visit limits.
 *
 * A link has a limit when the number of visits decides where the visitor ends
 * up: some rule with an `access_count` condition redirects, blocks or asks for
 * a password. Rules that only notify don't make a limit.
 *
 * Every rule sees clicks and QR scans added up. On links with a limit a visit
 * is also counted before the destination is handed out, by a single UPDATE that
 * only succeeds while the total is still in the range the decision was made for.
 */

const prisma = require("../prisma/client");

// Above any total: both counters are 32-bit integers
const MAX_TOTAL = 2 ** 32;

const isCountCondition = (condition) =>
  condition?.field === "access_count" && typeof condition.value === "number";

const decidesDestination = (rule) =>
  [rule.actionType, rule.elseActionType].some((type) => type && type !== "notify");

const hasVisitLimit = (link) =>
  (link.rules || []).some(
    (rule) => decidesDestination(rule) && (rule.conditions || []).some(isCountCondition)
  );

/**
 * "Block when it equals N" means "no more than N": it has to stay closed if the
 * total is already past N (a limit lowered later, or earlier scans).
 */
const closeForGood = (rule) =>
  rule.actionType !== "block_access"
    ? rule
    : {
        ...rule,
        conditions: (rule.conditions || []).map((condition) =>
          isCountCondition(condition) && condition.operator === "equals"
            ? { ...condition, operator: "greater_than", value: condition.value - 1 }
            : condition
        ),
      };

/**
 * Rules that only notify and whose number was already behind because of the
 * scans made before these counted: they go on seeing clicks (`countsScans`).
 */
const keepCountingClicks = (rule, clicks) =>
  rule.countsScans === false && !decidesDestination(rule) ? { ...rule, accessCount: clicks } : rule;

/** The link as its rules have to see it: `accessCount` is the total of visits. */
const withTotalVisits = (link) => ({
  ...link,
  accessCount: link.accessCount + link.scanCount,
  rules: (link.rules || []).map((rule) => keepCountingClicks(closeForGood(rule), link.accessCount)),
});

/** The totals at which some condition starts or stops matching. */
const turningPoints = (rules) =>
  rules
    .flatMap((rule) => rule.conditions || [])
    .filter(isCountCondition)
    .flatMap(({ operator, value }) => {
      if (operator === "equals") return [value, value + 1];
      return [operator === "greater_than" ? value + 1 : value];
    });

/** First and last total, around `total`, for which every condition gives the same result. */
const sameResultRange = (rules, total) => {
  const points = turningPoints(rules);
  return {
    from: Math.max(0, ...points.filter((point) => point <= total)),
    to: Math.min(MAX_TOTAL, ...points.filter((point) => point > total).map((point) => point - 1)),
  };
};

/** Counts the visit if the total is still in range. Returns the new counters, or null. */
const countVisit = async (linkId, source, { from, to }) => {
  const scans = source === "qr" ? 1 : 0;
  const [counters] = await prisma.$queryRaw`
    UPDATE "Link"
    SET "accessCount" = "accessCount" + ${1 - scans}, "scanCount" = "scanCount" + ${scans}
    WHERE "id" = ${linkId}
      AND "accessCount"::bigint + "scanCount" BETWEEN ${from} AND ${to}
    RETURNING "accessCount", "scanCount"`;
  return counters ?? null;
};

/**
 * Decides what happens with a visit and, on links with a limit, counts it.
 *
 * `decide(link)` evaluates the rules and returns at least `{ enters }`: whether
 * the visitor is about to get a destination. If other visits change the outcome
 * before this one is counted, it is asked again with the new total.
 *
 * Returns the decision, plus `counters` when the visit is already counted.
 * Throws if it can't be counted, so that nobody gets in without counting.
 */
const admitVisit = async (link, source, decide) => {
  if (!hasVisitLimit(link)) return decide(withTotalVisits(link));

  let current = link;
  // The total only grows, so each new attempt is past one more turning point
  const attempts = turningPoints(link.rules).length + 1;
  for (let i = 0; i < attempts; i++) {
    const seen = withTotalVisits(current);
    const decision = await decide(seen);
    if (!decision.enters) return decision;

    const counters = await countVisit(link.id, source, sameResultRange(seen.rules, seen.accessCount));
    if (counters) return { ...decision, counters };

    current = {
      ...link,
      ...(await prisma.link.findUniqueOrThrow({
        where: { id: link.id },
        select: { accessCount: true, scanCount: true },
      })),
    };
  }
  throw new Error("Visit could not be counted");
};

module.exports = { hasVisitLimit, withTotalVisits, sameResultRange, admitVisit };

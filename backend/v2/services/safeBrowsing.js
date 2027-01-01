/**
 * Google Safe Browsing Lookup API v4 client.
 *
 * Used to refuse link destinations Google already knows are phishing or
 * malware, and to stop redirecting to a destination that became flagged after
 * the link was created.
 *
 * Fail-open by design: with no GOOGLE_SAFE_BROWSING_KEY, on timeout, or on any
 * API error the URL is treated as clean. Link creation and redirects must
 * never break because Google is slow or down.
 *
 * Results are cached per URL (clean results shorter than flagged ones) so a
 * busy link costs at most one lookup per TTL, and redirects normally answer
 * from memory.
 *
 * Google gives the whole site one daily quota, so each account has its share:
 * one for what it saves and two for the visits to its links, for addresses we
 * know nothing about and for asking again. Only what Google answers counts.
 *
 * When it can't be asked again, the last answer stands: "clean" for a day, and
 * "flagged" until Google says otherwise.
 */

const NodeCache = require("node-cache");
const logger = require("../utils/logger");
const telegramService = require("./telegramService");
const { createQuota } = require("../utils/quota");

const API_URL = "https://safebrowsing.googleapis.com/v4/threatMatches:find";

const THREAT_TYPES = [
  "MALWARE",
  "SOCIAL_ENGINEERING",
  "UNWANTED_SOFTWARE",
  "POTENTIALLY_HARMFUL_APPLICATION",
];

const intFromEnv = (name, fallback) => {
  const value = parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const CLEAN_TTL_SECONDS = 30 * 60;
const FLAGGED_TTL_SECONDS = 6 * 60 * 60;
const DAY_SECONDS = 24 * 60 * 60;

const DAY = { windowMs: DAY_SECONDS * 1000 };
const savedAddresses = createQuota({ ...DAY, max: 500 });
const newVisited = createQuota({ ...DAY, max: 500 });
const repeatedVisited = createQuota({ ...DAY, max: 500 });
// Of the whole site. Google gives 10,000 a day unless more are asked for
const WARN_AT = 8000;
const allChecks = createQuota({ ...DAY, max: Infinity });

const cache = new NodeCache({ maxKeys: 20000, useClones: false, checkperiod: 600 });

const isEnabled = () => !!process.env.GOOGLE_SAFE_BROWSING_KEY;

const CLEAN = Object.freeze({ flagged: false, threats: [] });

const cacheResult = (url, result) => {
  const fresh = result.flagged ? FLAGGED_TTL_SECONDS : CLEAN_TTL_SECONDS;
  const keep = result.flagged ? 0 : DAY_SECONDS; // 0: for good
  try {
    cache.set(url, { result, freshUntil: Date.now() + fresh * 1000 }, keep);
  } catch {
    // maxKeys reached: just don't cache
  }
};

/**
 * Looks a URL up in Safe Browsing.
 *
 * @param {string} url
 * @param {{ timeoutMs?: number, account?: string, visit?: boolean }} [options]
 *   account: who the check counts for, and visit: if it is to visit a link and not
 *   to save it. `skipped: "account_quota"` means that it has no more for today and
 *   nothing is known about the address.
 * @returns {Promise<{ flagged: boolean, threats: string[], skipped?: string, cached?: boolean }>}
 */
const checkUrl = async (url, { timeoutMs, account, visit = false } = {}) => {
  if (!isEnabled()) return { ...CLEAN, skipped: "not_configured" };
  if (typeof url !== "string" || !url) return { ...CLEAN, skipped: "invalid_url" };

  const last = cache.get(url);
  if (last && Date.now() < last.freshUntil) return { ...last.result, cached: true };

  const quota = !visit ? savedAddresses : last ? repeatedVisited : newVisited;
  const answer =
    account && quota.isSpent(account)
      ? { ...CLEAN, skipped: "account_quota" }
      : await askOnce(url, timeoutMs, () => account && quota.add(account));

  return answer.skipped && last ? { ...last.result, cached: true } : answer;
};

// Url and time limit -> the question on its way. Many people can open the same
// link at the same time, and one answer is enough for all of them.
const asking = new Map();

const askOnce = (url, timeoutMs, onAnswer) => {
  const key = `${timeoutMs} ${url}`;
  if (!asking.has(key)) {
    const question = askGoogle(url, timeoutMs).then((answer) => {
      if (!answer.skipped) onAnswer();
      return answer;
    });
    asking.set(key, question.finally(() => asking.delete(key)));
  }
  return asking.get(key);
};

const askGoogle = async (url, timeoutMs) => {
  const timeout = timeoutMs ?? intFromEnv("SAFE_BROWSING_TIMEOUT_MS", 2000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(
      `${API_URL}?key=${encodeURIComponent(process.env.GOOGLE_SAFE_BROWSING_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          client: { clientId: "linkkk", clientVersion: "2.0.0" },
          threatInfo: {
            threatTypes: THREAT_TYPES,
            platformTypes: ["ANY_PLATFORM"],
            threatEntryTypes: ["URL"],
            threatEntries: [{ url }],
          },
        }),
      }
    );

    if (!response.ok) {
      logger.warn("[SafeBrowsing] API error, failing open", { status: response.status });
      return { ...CLEAN, skipped: "api_error" };
    }

    if (allChecks.add("site") === WARN_AT) {
      logger.warn("[SafeBrowsing] Close to the daily quota", { checks: WARN_AT });
      telegramService.notifySafeBrowsingQuota(WARN_AT).catch(() => {});
    }

    const data = await response.json();
    const matches = Array.isArray(data?.matches) ? data.matches : [];
    const threats = [...new Set(matches.map((m) => m.threatType).filter(Boolean))];
    const result = { flagged: threats.length > 0, threats };

    cacheResult(url, result);
    return result;
  } catch (error) {
    const reason = error.name === "AbortError" ? "timeout" : "network_error";
    logger.warn("[SafeBrowsing] Lookup failed, failing open", { reason, error: error.message });
    return { ...CLEAN, skipped: reason };
  } finally {
    clearTimeout(timer);
  }
};

const _resetCache = () => {
  cache.flushAll();
  [savedAddresses, newVisited, repeatedVisited, allChecks].forEach((quota) => quota.reset());
};

module.exports = {
  checkUrl,
  isEnabled,
  THREAT_TYPES,
  _resetCache,
};

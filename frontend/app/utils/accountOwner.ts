import type { User } from "@/app/stores/authStore";
import type { HttpError } from "@/app/utils/errors";

/** How long the server takes a confirmation with Google or GitHub for good */
export const CONFIRMATION_MS = 5 * 60 * 1000;

/** What can be confirmed, and the tab of the settings where it is done */
const ACTION_TABS = { email: "account", password: "security", delete: "danger" } as const;
export type OwnerAction = keyof typeof ACTION_TABS;

const RESULTS: Record<string, string> = {
  "1": "toastConfirmed",
  canceled: "toastConfirmCanceled",
  expired: "toastConfirmExpired",
  limited: "toastTooManyAttempts",
};

/** What the server says in the address when coming back from Google or GitHub */
export const readConfirmation = (search: string) => {
  const params = new URLSearchParams(search);
  const result = params.get("confirmed");
  if (result === null) return null;
  const asked = params.get("action") ?? "";
  const action = Object.hasOwn(ACTION_TABS, asked) ? (asked as OwnerAction) : null;
  const ok = result === "1" && action !== null;
  const known = Object.hasOwn(RESULTS, result) && (ok || result !== "1");
  return { action, tab: action && ACTION_TABS[action], ok, message: known ? RESULTS[result] : "toastNotConfirmed" };
};

// The new email, while the person goes to Google or GitHub and back. It stays in this
// tab of the browser: never in an address, where it would end up in the logs.
const EMAIL_KEY = "settings-email";
const EMAIL_KEPT_MS = 30 * 60 * 1000;
type TabStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const keepEmail = (storage: TabStorage, userId: User["id"], email: string, now = Date.now()) => {
  try {
    storage.setItem(EMAIL_KEY, JSON.stringify({ userId, email, at: now }));
  } catch {
    // Without storage it has to be written again
  }
};

export const takeEmail = (storage: TabStorage, userId: User["id"], now = Date.now()): string | null => {
  try {
    const kept = JSON.parse(storage.getItem(EMAIL_KEY) ?? "null");
    storage.removeItem(EMAIL_KEY);
    return kept?.userId === userId && now - kept.at < EMAIL_KEPT_MS ? kept.email : null;
  } catch {
    return null;
  }
};

const KEYS: Record<string, string> = {
  CURRENT_PASSWORD_REQUIRED: "toastCurrentPasswordRequired",
  CURRENT_PASSWORD_INVALID: "toastCurrentPasswordInvalid",
  ACCOUNT_CONFIRMATION_REQUIRED: "toastConfirmationRequired",
  EMAIL_EXISTS: "toastEmailTaken",
};

export const isTooManyAttempts = (error: unknown): boolean =>
  ((error ?? {}) as Partial<HttpError>).statusCode === 429;

const LOGIN_NOTICES = {
  session_expired: "sessionExpired",
  too_many_attempts: "tooManyProviderAttempts",
} as const;

/** Message of the page to sign in, when the server is who sends the person there */
export const loginNoticeKey = (search: string) => {
  const error = new URLSearchParams(search).get("error") ?? "";
  return Object.hasOwn(LOGIN_NOTICES, error) ? LOGIN_NOTICES[error as keyof typeof LOGIN_NOTICES] : null;
};

/** Message of SettingsPage for what the server answers, if it has one of its own */
export const accountErrorKey = (error: unknown): string | null => {
  if (isTooManyAttempts(error)) return "toastTooManyAttempts";
  const { code } = (error ?? {}) as Partial<HttpError>;
  return (code && KEYS[code]) || null;
};

/** Only accounts that signed up with Google or GitHub and never set one */
export const needsProvider = (user: { hasPassword?: boolean } | null): boolean =>
  user?.hasPassword === false;

export const providerName = (provider?: string | null): string =>
  provider === "github" ? "GitHub" : "Google";

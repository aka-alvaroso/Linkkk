/** How long the server takes a confirmation with Google or GitHub for good */
export const CONFIRMATION_MS = 5 * 60 * 1000;

const KEYS: Record<string, string> = {
  CURRENT_PASSWORD_REQUIRED: "toastCurrentPasswordRequired",
  CURRENT_PASSWORD_INVALID: "toastCurrentPasswordInvalid",
  ACCOUNT_CONFIRMATION_REQUIRED: "toastConfirmationRequired",
  EMAIL_EXISTS: "toastEmailTaken",
};

/** Message of SettingsPage for what the server answers, if it has one of its own */
export const accountErrorKey = (error: unknown): string | null => {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  if (status === 429) return "toastTooManyAttempts";
  return (code && KEYS[code]) || null;
};

/** Only accounts that signed up with Google or GitHub and never set one */
export const needsProvider = (user: { hasPassword?: boolean } | null): boolean =>
  user?.hasPassword === false;

export const providerName = (provider?: string | null): string =>
  provider === "github" ? "GitHub" : "Google";

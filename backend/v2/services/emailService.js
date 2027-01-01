/**
 * Email Service — Resend
 *
 * Sends transactional emails: link rule notifications and password recovery.
 * All user-supplied values (query params, custom messages) are HTML-escaped
 * before being embedded in the template.
 */

const { Resend } = require("resend");
const config = require("../config/environment");
const logger = require("../utils/logger");
const { escapeParamsForHtml, escapeParamForHtml } = require("../utils/queryParamsSanitizer");

// ============================================
// CLIENT
// ============================================

// Lazily initialised so the app starts even without RESEND_API_KEY in dev.
let _client = null;
const getClient = () => {
  if (!_client) {
    if (!config.resend.apiKey) {
      return null;
    }
    _client = new Resend(config.resend.apiKey);
  }
  return _client;
};

// ============================================
// IN-MEMORY THROTTLE
// ============================================

// Prevents email floods when a link receives high traffic.
// Key: ruleId (number), Value: timestamp of last email sent (ms).
// NOTE: This is per-process. For multi-instance deployments a Redis-backed
// throttle would be needed. Acceptable for single-instance.
const _lastSentAt = new Map();
const THROTTLE_MS = 5 * 60 * 1000; // 5 minutes per rule

const isThrottled = (ruleId) => {
  const last = _lastSentAt.get(ruleId);
  if (!last) return false;
  return Date.now() - last < THROTTLE_MS;
};

const markSent = (ruleId) => {
  _lastSentAt.set(ruleId, Date.now());
};

// ============================================
// EMAIL TEMPLATE
// ============================================

/**
 * Builds the HTML body for a rule notification email.
 * Every user-controlled value is HTML-escaped before insertion.
 *
 * @param {object} opts
 * @param {string}  opts.shortUrl
 * @param {string}  opts.longUrl
 * @param {string}  opts.country
 * @param {string}  opts.device
 * @param {string}  opts.ip       - Shown partially masked for privacy
 * @param {boolean} opts.isBot
 * @param {boolean} opts.isVPN
 * @param {number}  opts.accessCount
 * @param {object}  opts.queryParams  - Already sanitized plain-text params
 * @param {string}  [opts.message]    - Optional custom message from rule config
 * @param {string}  opts.frontendUrl
 */
const buildEmailHtml = ({
  shortUrl,
  longUrl,
  country,
  device,
  ip,
  isBot,
  isVPN,
  accessCount,
  queryParams,
  message,
  frontendUrl,
}) => {
  // HTML-escape every user-influenced value
  const safeShortUrl = esc(shortUrl);
  const safeLongUrl = esc(longUrl);
  const safeCountry = esc(country || "Unknown");
  const safeDevice = esc(device || "Unknown");
  // Mask last octet of IP for privacy (e.g. 1.2.3.4 → 1.2.3.xxx)
  const maskedIp = esc(maskIp(ip));
  const safeMessage = message ? esc(message) : null;
  const safeParams = escapeParamsForHtml(queryParams || {});
  const paramEntries = Object.entries(safeParams);
  const hasParams = paramEntries.length > 0;
  const timestamp = new Date().toUTCString();

  const queryParamsSection = hasParams
    ? `
      <tr>
        <td style="padding: 0 32px 24px;">
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8f9fa;border-radius:8px;border:1px solid #e9ecef;">
            <tr>
              <td style="padding:16px 20px 8px;">
                <p style="margin:0 0 12px;font-size:12px;font-weight:600;color:#6c757d;text-transform:uppercase;letter-spacing:0.5px;">Query Parameters</p>
              </td>
            </tr>
            ${paramEntries.map(([k, v]) => `
            <tr>
              <td style="padding:4px 20px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="width:40%;padding:6px 0;font-size:13px;font-family:monospace;color:#495057;font-weight:600;">${k}</td>
                    <td style="padding:6px 0;font-size:13px;font-family:monospace;color:#212529;word-break:break-all;">${v}</td>
                  </tr>
                </table>
              </td>
            </tr>`).join("")}
            <tr><td style="height:8px;"></td></tr>
          </table>
        </td>
      </tr>`
    : "";

  const messageSection = safeMessage
    ? `
      <tr>
        <td style="padding: 0 32px 24px;">
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#fff3cd;border-radius:8px;border:1px solid #ffc107;border-left:4px solid #ffc107;">
            <tr>
              <td style="padding:14px 16px;">
                <p style="margin:0;font-size:13px;color:#856404;">${safeMessage}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Link accessed — Linkkk</title>
</head>
<body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">

          <!-- Header -->
          <tr>
            <td align="center" style="padding-bottom:24px;">
              <a href="${esc(frontendUrl)}" style="text-decoration:none;">
                <img src="${esc(frontendUrl)}/linkkk-logo-noBg.png" alt="linkkk" height="36" style="display:block;border:0;" />
              </a>
            </td>
          </tr>

          <!-- Card -->
          <tr>
            <td style="background:#ffffff;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,0.08);">
              <table width="100%" cellpadding="0" cellspacing="0">

                <!-- Card header -->
                <tr>
                  <td style="padding:28px 32px 20px;">
                    <p style="margin:0 0 4px;font-size:12px;font-weight:600;color:#6c757d;text-transform:uppercase;letter-spacing:0.5px;">Link notification</p>
                    <h1 style="margin:0;font-size:20px;font-weight:700;color:#1a1a2e;">Someone accessed your link</h1>
                  </td>
                </tr>

                <!-- Divider -->
                <tr><td style="padding:0 32px;"><div style="height:1px;background:#e9ecef;"></div></td></tr>

                <!-- Link info -->
                <tr>
                  <td style="padding:20px 32px 24px;">
                    <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#6c757d;text-transform:uppercase;letter-spacing:0.5px;">Link</p>
                    <p style="margin:0 0 4px;font-size:15px;font-weight:600;color:#1a1a2e;font-family:monospace;">/${safeShortUrl}</p>
                    <p style="margin:0;font-size:13px;color:#6c757d;word-break:break-all;">${safeLongUrl}</p>
                  </td>
                </tr>

                <!-- Access details -->
                <tr>
                  <td style="padding: 0 32px 24px;">
                    <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8f9fa;border-radius:8px;">
                      <tr>
                        <td style="padding:16px 20px 8px;">
                          <p style="margin:0 0 12px;font-size:12px;font-weight:600;color:#6c757d;text-transform:uppercase;letter-spacing:0.5px;">Access details</p>
                        </td>
                      </tr>
                      ${detailRow("Country", safeCountry)}
                      ${detailRow("Device", safeDevice)}
                      ${detailRow("IP", maskedIp)}
                      ${detailRow("Bot", isBot ? "Yes" : "No")}
                      ${detailRow("VPN", isVPN ? "Yes" : "No")}
                      ${detailRow("Total accesses", String(accessCount))}
                      ${detailRow("Time", timestamp)}
                      <tr><td style="height:8px;"></td></tr>
                    </table>
                  </td>
                </tr>

                <!-- Query params (conditional) -->
                ${queryParamsSection}

                <!-- Custom message (conditional) -->
                ${messageSection}

                <!-- Footer link -->
                <tr>
                  <td style="padding:0 32px 28px;" align="center">
                    <a href="${esc(frontendUrl)}/dashboard" style="display:inline-block;padding:10px 24px;background:#1a1a2e;color:#ffffff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600;">Manage your links</a>
                  </td>
                </tr>

              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding-top:20px;">
              <p style="margin:0;font-size:12px;color:#adb5bd;">You're receiving this because a rule on one of your links triggered an email notification.<br>To stop, disable or delete the rule in your dashboard.</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

// ============================================
// HELPERS
// ============================================

const esc = (str) => {
  if (typeof str !== "string") return String(str ?? "");
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
};

const maskIp = (ip) => {
  if (!ip) return "Unknown";
  // IPv4: mask last octet
  const v4 = ip.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.xxx`;
  // IPv6: mask last 4 groups
  if (ip.includes(":")) return ip.split(":").slice(0, 4).join(":") + ":xxxx:xxxx:xxxx:xxxx";
  return ip;
};

const detailRow = (label, value) => `
  <tr>
    <td style="padding:4px 20px;">
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="width:40%;padding:5px 0;font-size:13px;color:#6c757d;">${esc(label)}</td>
          <td style="padding:5px 0;font-size:13px;color:#212529;font-weight:500;">${esc(value)}</td>
        </tr>
      </table>
    </td>
  </tr>`;

// ============================================
// PUBLIC API
// ============================================

/**
 * Sends a rule notification email to the link owner.
 *
 * @param {object} opts
 * @param {number}  opts.ruleId       - For throttle tracking
 * @param {string}  opts.toEmail      - Verified owner email
 * @param {string}  opts.shortUrl
 * @param {string}  opts.longUrl
 * @param {string}  opts.country
 * @param {string}  opts.device
 * @param {string}  opts.ip
 * @param {boolean} opts.isBot
 * @param {boolean} opts.isVPN
 * @param {number}  opts.accessCount
 * @param {object}  [opts.queryParams] - Sanitized plain-text params
 * @param {string}  [opts.message]     - Optional custom rule message
 * @returns {Promise<boolean>} true if sent, false if throttled/skipped
 */
const sendRuleNotificationEmail = async (opts) => {
  const client = getClient();
  if (!client) {
    logger.warn("[EMAIL] Resend client not initialised — RESEND_API_KEY missing");
    return false;
  }

  if (isThrottled(opts.ruleId)) {
    logger.debug("[EMAIL] Throttled — skipping notification email", {
      ruleId: opts.ruleId,
    });
    return false;
  }

  const html = buildEmailHtml({
    shortUrl: opts.shortUrl,
    longUrl: opts.longUrl,
    country: opts.country,
    device: opts.device,
    ip: opts.ip,
    isBot: opts.isBot,
    isVPN: opts.isVPN,
    accessCount: opts.accessCount,
    queryParams: opts.queryParams,
    message: opts.message,
    frontendUrl: config.frontend.url,
  });

  try {
    const { error } = await client.emails.send({
      from: config.resend.fromEmail,
      to: opts.toEmail,
      subject: `Link /${opts.shortUrl} was accessed`,
      html,
    });

    if (error) {
      logger.warn("[EMAIL] Resend returned error", {
        ruleId: opts.ruleId,
        error: error.message,
      });
      return false;
    }

    markSent(opts.ruleId);
    logger.info("[EMAIL] Rule notification sent", { ruleId: opts.ruleId });
    return true;
  } catch (err) {
    logger.warn("[EMAIL] Failed to send rule notification email", {
      ruleId: opts.ruleId,
      error: err.message,
    });
    return false;
  }
};

// ============================================
// PASSWORD RESET
// ============================================

const RESET_COPY = {
  es: {
    subject: "Restablece tu contraseña de Linkkk",
    preheader: "El enlace caduca en 1 hora.",
    title: "Restablece tu contraseña",
    intro: "Hemos recibido una solicitud para cambiar la contraseña de tu cuenta de Linkkk.",
    button: "Elegir una contraseña nueva",
    expiry: "El enlace caduca en 1 hora y solo se puede usar una vez.",
    fallback: "Si el botón no funciona, copia esta dirección en tu navegador:",
    ignore: "Si no lo has pedido tú, puedes ignorar este correo: tu contraseña no cambiará.",
  },
  en: {
    subject: "Reset your Linkkk password",
    preheader: "The link expires in 1 hour.",
    title: "Reset your password",
    intro: "We received a request to change the password of your Linkkk account.",
    button: "Choose a new password",
    expiry: "The link expires in 1 hour and can only be used once.",
    fallback: "If the button does not work, copy this address into your browser:",
    ignore: "If you did not ask for this, you can ignore this email: your password will not change.",
  },
};

// Same palette as the product: light #F2F3F4, dark #1B1B1B, green #72d763.
const buildPasswordResetHtml = ({ resetUrl, locale }) => {
  const c = RESET_COPY[locale] || RESET_COPY.es;
  const safeUrl = esc(resetUrl);
  const font = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

  return `<!DOCTYPE html>
<html lang="${locale === "en" ? "en" : "es"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${c.subject}</title>
</head>
<body style="margin:0;padding:0;background:#F2F3F4;font-family:${font};color:#1B1B1B;">
<span style="display:none;max-height:0;overflow:hidden;opacity:0;">${c.preheader}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2F3F4;">
  <tr>
    <td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;">
        <tr>
          <td style="padding:0 4px 20px;font-size:24px;font-weight:900;font-style:italic;color:#1B1B1B;">Linkkk.</td>
        </tr>
        <tr>
          <td style="background:#FFFFFF;border:2px solid #1B1B1B;border-radius:16px;padding:32px 28px;">
            <h1 style="margin:0 0 16px;font-size:24px;line-height:1.2;font-weight:900;font-style:italic;color:#1B1B1B;">${c.title}</h1>
            <p style="margin:0 0 24px;font-size:16px;line-height:1.5;color:#1B1B1B;">${c.intro}</p>
            <table role="presentation" cellpadding="0" cellspacing="0">
              <tr>
                <td style="background:#72d763;border:2px solid #1B1B1B;border-radius:12px;">
                  <a href="${safeUrl}" style="display:inline-block;padding:14px 24px;font-size:16px;font-weight:800;font-style:italic;color:#1B1B1B;text-decoration:none;">${c.button}</a>
                </td>
              </tr>
            </table>
            <p style="margin:24px 0 0;font-size:14px;line-height:1.5;color:#1B1B1B;">${c.expiry}</p>
            <p style="margin:16px 0 4px;font-size:14px;line-height:1.5;color:#4a4a4a;">${c.fallback}</p>
            <p style="margin:0;font-size:13px;line-height:1.5;word-break:break-all;"><a href="${safeUrl}" style="color:#1B1B1B;">${safeUrl}</a></p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 4px 0;font-size:14px;line-height:1.5;color:#4a4a4a;">${c.ignore}</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
};

const buildPasswordResetText = ({ resetUrl, locale }) => {
  const c = RESET_COPY[locale] || RESET_COPY.es;
  return `${c.title}\n\n${c.intro}\n\n${resetUrl}\n\n${c.expiry}\n\n${c.ignore}`;
};

/**
 * Sends the password recovery email.
 *
 * @param {object} opts
 * @param {string} opts.toEmail
 * @param {string} opts.resetUrl - Contains the one-time token: never log it in production
 * @param {string} [opts.locale] - "es" (default) or "en"
 * @returns {Promise<boolean>} true if handed to the provider
 */
const sendPasswordResetEmail = async ({ toEmail, resetUrl, locale = "es" }) => {
  const client = getClient();
  if (!client) {
    if (config.env.isDevelopment && !config.env.isTest) {
      // Local development without an email provider: surface the link so the
      // flow can still be exercised.
      logger.info(`[EMAIL] RESEND_API_KEY missing. Password reset link (dev only): ${resetUrl}`);
    } else {
      logger.warn("[EMAIL] Resend client not initialised — password reset email not sent");
    }
    return false;
  }

  const copy = RESET_COPY[locale] || RESET_COPY.es;

  try {
    const { error } = await client.emails.send({
      from: config.resend.fromEmail,
      to: toEmail,
      subject: copy.subject,
      html: buildPasswordResetHtml({ resetUrl, locale }),
      text: buildPasswordResetText({ resetUrl, locale }),
    });

    if (error) {
      logger.warn("[EMAIL] Resend returned error for password reset", {
        error: error.message,
      });
      return false;
    }

    logger.info("[EMAIL] Password reset email sent");
    return true;
  } catch (err) {
    logger.warn("[EMAIL] Failed to send password reset email", {
      error: err.message,
    });
    return false;
  }
};

// ============================================================================
// NOTICES OF THE ACCOUNT
// ============================================================================

const HELP_EMAIL = "help@linkkk.dev";

/**
 * Enough for the owner to recognise an address, not for anybody else to learn it.
 */
const maskEmail = (email) => {
  const [name, domain = ""] = String(email).split("@");
  const ending = domain.includes(".") ? domain.slice(domain.lastIndexOf(".")) : "";
  return `${name.charAt(0)}***@${domain.charAt(0)}***${ending}`;
};

// In both languages: whoever makes the change doesn't choose the one the owner reads
const sendAccountNotice = async ({ toEmail, subject, texts, url }) => {
  const client = getClient();
  if (!client) {
    logger.warn("[EMAIL] Resend client not initialised — account notice not sent");
    return false;
  }

  const font = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const paragraph = (text) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;">${esc(text)}</p>`;
  const link = url
    ? `<p style="margin:0 0 16px;font-size:14px;word-break:break-all;"><a href="${esc(url)}" style="color:#1B1B1B;">${esc(url)}</a></p>`
    : "";
  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:32px 16px;background:#F2F3F4;font-family:${font};color:#1B1B1B;">
<div style="max-width:480px;margin:0 auto;">
<p style="margin:0 0 20px;font-size:24px;font-weight:900;font-style:italic;">Linkkk.</p>
<div style="background:#FFFFFF;border:2px solid #1B1B1B;border-radius:16px;padding:32px 28px 16px;">
<div lang="es">${texts.es.map(paragraph).join("")}${link}</div>
<hr style="border:0;border-top:1px solid #1B1B1B;margin:8px 0 24px;">
<div lang="en">${texts.en.map(paragraph).join("")}${link}</div>
</div>
</div>
</body>
</html>`;
  const text = [texts.es, texts.en]
    .map((lines) => [...lines, ...(url ? [url] : [])].join("\n\n"))
    .join("\n\n---\n\n");

  try {
    const { error } = await client.emails.send({
      from: config.resend.fromEmail,
      to: toEmail,
      subject,
      html,
      text,
    });
    if (error) {
      logger.warn("[EMAIL] Resend returned error for account notice", { error: error.message });
      return false;
    }
    return true;
  } catch (err) {
    logger.warn("[EMAIL] Failed to send account notice", { error: err.message });
    return false;
  }
};

/**
 * Tells the address that is leaving that the email of the account has changed.
 * @returns {Promise<boolean>} true if handed to the provider
 */
const sendEmailChangedNotice = ({ toEmail, newEmail }) => {
  const shown = maskEmail(newEmail);
  return sendAccountNotice({
    toEmail,
    subject: "Ha cambiado el correo de tu cuenta de Linkkk / Your Linkkk email has changed",
    texts: {
      es: [
        `El correo de tu cuenta de Linkkk ha cambiado a ${shown}. Hemos cerrado las demás sesiones.`,
        "Si has sido tú, no tienes que hacer nada.",
        `Si no has sido tú, escríbenos cuanto antes a ${HELP_EMAIL} desde esta dirección.`,
      ],
      en: [
        `The email of your Linkkk account has changed to ${shown}. We have closed the other sessions.`,
        "If it was you, there is nothing to do.",
        `If it was not you, write to ${HELP_EMAIL} from this address as soon as you can.`,
      ],
    },
  });
};

/**
 * Tells the owner that the password has been set or changed.
 * @returns {Promise<boolean>} true if handed to the provider
 */
const sendPasswordChangedNotice = ({ toEmail }) =>
  sendAccountNotice({
    toEmail,
    subject: "Ha cambiado la contraseña de tu cuenta de Linkkk / Your Linkkk password has changed",
    url: `${config.frontend.url}/auth/forgot-password`,
    texts: {
      es: [
        "La contraseña de tu cuenta de Linkkk ha cambiado. Hemos cerrado las demás sesiones.",
        "Si has sido tú, no tienes que hacer nada.",
        `Si no has sido tú, escríbenos a ${HELP_EMAIL} y pon una contraseña nueva cuanto antes desde aquí:`,
      ],
      en: [
        "The password of your Linkkk account has changed. We have closed the other sessions.",
        "If it was you, there is nothing to do.",
        `If it was not you, write to ${HELP_EMAIL} and choose a new password as soon as you can here:`,
      ],
    },
  });

module.exports = {
  sendRuleNotificationEmail,
  sendEmailChangedNotice,
  sendPasswordChangedNotice,
  maskEmail,
  sendPasswordResetEmail,
  buildPasswordResetHtml,
};

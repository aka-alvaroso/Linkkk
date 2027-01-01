const z = require("zod");
const validator = require("validator");

// ============================================
// ENUMS (matching Prisma schema)
// ============================================

const MatchTypeEnum = z.enum(["AND", "OR"]);

const FieldTypeEnum = z.enum([
  "country",
  "device",
  "ip",
  "is_bot",
  "is_vpn",
  "is_datacenter",
  "burst",
  "date",
  "access_count",
  "query_param",
]);

const OperatorTypeEnum = z.enum([
  "equals",
  "not_equals",
  "in",
  "not_in",
  "greater_than",
  "less_than",
  "before",
  "after",
  "contains",
  "not_contains",
]);

const ActionTypeEnum = z.enum([
  "redirect",
  "block_access",
  "notify",
  "password_gate",
]);

// ============================================
// VALUE SCHEMAS (based on field type)
// ============================================

// The same as the address of a link
const MAX_ADDRESS_LENGTH = 2048;
const TOO_LONG = { message: `The address is too long (${MAX_ADDRESS_LENGTH} characters at most)` };

const countryValueSchema = z.array(z.string().length(2).toUpperCase()).max(250);
const deviceValueSchema = z.enum(["mobile", "tablet", "desktop"]);
// Matches the patterns the rules engine understands: an exact IP (v4/v6),
// an IPv4 CIDR range (45.138.12.0/24) or an IPv4 wildcard (45.138.*.*)
const ipPatternSchema = z
  .string()
  .max(45)
  .refine(
    (val) => {
      if (z.string().ip().safeParse(val).success) return true;
      const cidr = val.match(/^(.+)\/(\d{1,2})$/);
      if (cidr) {
        return (
          z.string().ip({ version: "v4" }).safeParse(cidr[1]).success &&
          Number(cidr[2]) <= 32
        );
      }
      return /^(\d{1,3}|\*)(\.(\d{1,3}|\*)){3}$/.test(val) &&
        val.split(".").every((p) => p === "*" || Number(p) <= 255);
    },
    { message: "Must be an IP, a CIDR range (a.b.c.d/n) or a wildcard (a.b.*.*)" }
  );
const ipValueSchema = z.union([
  ipPatternSchema,
  z.array(ipPatternSchema).min(1).max(100),
]);
const burstValueSchema = z.object({
  links: z.number().int().min(2).max(50),
  seconds: z.number().int().min(1).max(300),
});
// Query param condition: which param to look at and what it should be (or contain).
// Keys use the charset the query-param sanitizer lets through; "src" is
// reserved by the platform and never reaches the rule context.
const queryParamKeySchema = z
  .string()
  .min(1)
  .max(50)
  .regex(/^[a-zA-Z0-9_-]+$/, "Only letters, digits, '_' and '-' are allowed")
  .refine((key) => key.toLowerCase() !== "src", { message: "'src' is reserved" });
const queryParamTextSchema = z.string().trim().min(1).max(500);
const queryParamValueSchema = z.object({
  key: queryParamKeySchema,
  value: z.union([queryParamTextSchema, z.array(queryParamTextSchema).min(1).max(50)]),
});
const booleanValueSchema = z.boolean();
const dateValueSchema = z.string().max(64).refine(
  (val) => !isNaN(new Date(val).getTime()),
  { message: "Invalid date format" }
);
const numberValueSchema = z.number().int().min(0);

// ============================================
// CONDITION SCHEMAS
// ============================================

const baseConditionSchema = z.object({
  field: FieldTypeEnum,
  operator: OperatorTypeEnum,
});

// Country condition
const countryConditionSchema = baseConditionSchema.extend({
  field: z.literal("country"),
  operator: z.enum(["in", "not_in"]),
  value: countryValueSchema,
});

// Device condition
const deviceConditionSchema = baseConditionSchema.extend({
  field: z.literal("device"),
  operator: z.enum(["equals", "not_equals"]),
  value: deviceValueSchema,
});

// IP condition
const ipConditionSchema = baseConditionSchema.extend({
  field: z.literal("ip"),
  operator: z.enum(["equals", "not_equals", "in", "not_in"]),
  value: ipValueSchema,
});

// Bot condition
const botConditionSchema = baseConditionSchema.extend({
  field: z.literal("is_bot"),
  operator: z.enum(["equals"]),
  value: booleanValueSchema,
});

// VPN condition
const vpnConditionSchema = baseConditionSchema.extend({
  field: z.literal("is_vpn"),
  operator: z.enum(["equals"]),
  value: booleanValueSchema,
});

// Datacenter condition
const datacenterConditionSchema = baseConditionSchema.extend({
  field: z.literal("is_datacenter"),
  operator: z.enum(["equals"]),
  value: booleanValueSchema,
});

// Burst condition: the same IP hit N distinct links of the owner within X seconds
const burstConditionSchema = baseConditionSchema.extend({
  field: z.literal("burst"),
  operator: z.enum(["equals"]),
  value: burstValueSchema,
});

// Date condition
const dateConditionSchema = baseConditionSchema.extend({
  field: z.literal("date"),
  operator: z.enum(["before", "after", "equals"]),
  value: dateValueSchema,
});

// Access count condition
const accessCountConditionSchema = baseConditionSchema.extend({
  field: z.literal("access_count"),
  operator: z.enum(["equals", "greater_than", "less_than"]),
  value: numberValueSchema,
});

// Query param condition (e.g. utm_source equals "instagram")
const queryParamConditionSchema = baseConditionSchema.extend({
  field: z.literal("query_param"),
  operator: z.enum(["equals", "not_equals", "in", "not_in", "contains", "not_contains"]),
  value: queryParamValueSchema,
});

// Union of all condition types
const ruleConditionSchema = z.discriminatedUnion("field", [
  countryConditionSchema,
  deviceConditionSchema,
  ipConditionSchema,
  botConditionSchema,
  vpnConditionSchema,
  datacenterConditionSchema,
  burstConditionSchema,
  dateConditionSchema,
  accessCountConditionSchema,
  queryParamConditionSchema,
]).superRefine((condition, ctx) => {
  // A list operator needs a list and a single-value operator needs a single value
  if (condition.field === "ip") {
    const isList = condition.operator === "in" || condition.operator === "not_in";
    if (isList !== Array.isArray(condition.value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: isList
          ? "Operators 'in'/'not_in' require a list of IPs"
          : "Operators 'equals'/'not_equals' require a single IP",
      });
    }
  }

  if (condition.field === "query_param") {
    const isList = condition.operator === "in" || condition.operator === "not_in";
    if (isList !== Array.isArray(condition.value.value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value", "value"],
        message: isList
          ? "Operators 'in'/'not_in' require a list of values"
          : "This operator requires a single value",
      });
    }
  }
});

// ============================================
// ACTION SETTINGS SCHEMAS
// ============================================

// Redirect action settings
// {{longUrl}} and {{shortUrl}} are filled in on each visit. Checked with sample
// values, read and written like replaceVariables() in linkRulesEngine.js, so a rule
// that could never lead anywhere ({{shortUrl}} alone, or https://{{longUrl}}) can't
// be saved.
const VARIABLE = /\{\{(.*?)\}\}/g;
const SAMPLES = new Map([["longUrl", "https://example.com/"], ["shortUrl", "abc123"]]);
const withSampleValues = (url) =>
  url.replace(VARIABLE, (_variable, name, position) =>
    name === "longUrl" && position === 0 ? SAMPLES.get(name) : encodeURIComponent(SAMPLES.get(name))
  );

const redirectSettingsSchema = z.object({
  url: z
    .string()
    .max(MAX_ADDRESS_LENGTH, TOO_LONG)
    .refine((url) => [...url.matchAll(VARIABLE)].every(([, name]) => SAMPLES.has(name)), {
      message: "Only {{longUrl}} and {{shortUrl}} can be used as variables",
    })
    .refine(
      (url) => {
        try {
          const sample = withSampleValues(url);
          return /^https?:\/\//i.test(sample) && Boolean(new URL(sample));
        } catch {
          return false;
        }
      },
      { message: "Must be a valid URL starting with http:// or https://, or {{longUrl}}" }
    ),
});

// Block access action settings
const blockAccessSettingsSchema = z.object({
  reason: z
    .string()
    .min(1)
    .max(500)
    .transform((text) => validator.escape(text)) // SECURITY: Sanitize to prevent XSS
    .optional(),
});

// Notify action settings
const notifySettingsSchema = z.object({
  webhookUrl: z
    .string()
    .max(MAX_ADDRESS_LENGTH, TOO_LONG)
    .url()
    .refine((url) => {
      // Only allow HTTPS for webhook URLs (security)
      return url.startsWith("https://");
    }, { message: "Webhook URL must use HTTPS" })
    .refine((url) => {
      const { isValidWebhookUrl } = require("../utils/webhookValidator");
      return isValidWebhookUrl(url);
    }, { message: "Webhook URL is not allowed (blocked for security reasons)" })
    .optional(),
  message: z
    .string()
    .min(1)
    .max(1000)
    .transform((text) => validator.escape(text)) // SECURITY: Sanitize to prevent XSS
    .optional(),
  // Send an email notification to the link owner when this rule triggers.
  // Only works for authenticated users (guests have no account email).
  sendEmail: z.boolean().optional(),
  // Visits from datacenter IPs don't notify unless the owner opts in.
  includeDatacenter: z.boolean().optional(),
});

// Password gate action settings
const passwordGateSettingsSchema = z.object({
  // The new password as typed, or the stored value when it was not changed
  passwordHash: z.string().min(1).max(128),
  hint: z
    .string()
    .max(200)
    .transform((text) => validator.escape(text)) // SECURITY: Sanitize to prevent XSS
    .optional(),
});

// ============================================
// ACTION SCHEMAS
// ============================================

const redirectActionSchema = z.object({
  type: z.literal("redirect"),
  settings: redirectSettingsSchema,
});

const blockAccessActionSchema = z.object({
  type: z.literal("block_access"),
  settings: blockAccessSettingsSchema.optional(),
});

const notifyActionSchema = z.object({
  type: z.literal("notify"),
  settings: notifySettingsSchema.optional(),
});

const passwordGateActionSchema = z.object({
  type: z.literal("password_gate"),
  settings: passwordGateSettingsSchema,
});

// Union of all action types
const actionSchema = z.discriminatedUnion("type", [
  redirectActionSchema,
  blockAccessActionSchema,
  notifyActionSchema,
  passwordGateActionSchema,
]);

// ============================================
// LINK RULE SCHEMA (for creation)
// ============================================

const createLinkRuleSchema = z.object({
  name: z.string().max(100).optional(),
  priority: z.number().int().min(0).max(999).default(0),
  enabled: z.boolean().default(true),
  match: MatchTypeEnum.default("AND"),

  conditions: z.array(ruleConditionSchema).min(0).max(10),

  action: actionSchema,
  elseAction: actionSchema.optional(),
});

// ============================================
// UPDATE SCHEMA (all fields optional)
// ============================================

const updateLinkRuleSchema = z.object({
  name: z.string().max(100).nullable().optional(),
  priority: z.number().int().min(0).max(999).optional(),
  enabled: z.boolean().optional(),
  match: MatchTypeEnum.optional(),
  conditions: z.array(ruleConditionSchema).min(0).max(10).optional(),
  action: actionSchema.optional(),
  elseAction: actionSchema.nullable().optional(), // Allow null to remove elseAction
});

// ============================================
// BATCH OPERATIONS
// ============================================

// Hashing a password is slow on purpose, so one request can only ask for a few
const MAX_PASSWORDS_PER_BATCH = 5;

const countPasswords = (rules) =>
  rules
    .flatMap((rule) => [rule.action, rule.elseAction])
    .filter((action) => action?.type === "password_gate").length;

const createMultipleLinkRulesSchema = z.object({
  rules: z
    .array(createLinkRuleSchema)
    .min(1)
    .max(20)
    .refine((rules) => countPasswords(rules) <= MAX_PASSWORDS_PER_BATCH, {
      message: `At most ${MAX_PASSWORDS_PER_BATCH} passwords can be set at once`,
    }),
});

// ============================================
// EXPORTS
// ============================================

module.exports = {
  // Enums
  MatchTypeEnum,
  FieldTypeEnum,
  OperatorTypeEnum,
  ActionTypeEnum,

  // Condition schemas
  ruleConditionSchema,
  countryConditionSchema,
  deviceConditionSchema,
  ipConditionSchema,
  botConditionSchema,
  vpnConditionSchema,
  datacenterConditionSchema,
  burstConditionSchema,
  dateConditionSchema,
  accessCountConditionSchema,
  queryParamConditionSchema,

  // Action schemas
  actionSchema,
  redirectActionSchema,
  blockAccessActionSchema,
  notifyActionSchema,
  passwordGateActionSchema,

  // Settings schemas
  redirectSettingsSchema,
  blockAccessSettingsSchema,
  notifySettingsSchema,
  passwordGateSettingsSchema,

  // Link Rule schemas
  createLinkRuleSchema,
  updateLinkRuleSchema,
  createMultipleLinkRulesSchema,
};

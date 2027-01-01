interface Issue {
  field: string;
  message: string;
}

/** Text of RulesManager for the reason the server gives when it rejects a rule, if it is about its data */
export const ruleErrorKey = (error: unknown) => {
  const { code, validation } = (error ?? {}) as { code?: string; validation?: Issue[] };
  if (code === "RULES_TOO_LARGE") return "errorRulesTooLarge";
  if (code !== "INVALID_DATA" || !Array.isArray(validation)) return null;

  const about = (setting: string) => validation.filter(({ field }) => field.endsWith(`.settings.${setting}`));
  const address = about("url");
  if ([...address, ...about("webhookUrl")].some(({ message }) => message.includes("too long"))) return "errorAddressTooLong";
  if (address.some(({ message }) => message.includes("as variables"))) return "errorRedirectVariables";
  if (address.length) return "errorRedirectInvalid";
  if (about("webhookUrl").length) return "errorWebhookInvalid";
  return "errorRuleData";
};

interface Issue {
  field: string;
  message: string;
}

/** Text of RulesManager for the reason the server gives when it rejects a rule, if it is about its data */
export const ruleErrorKey = (error: unknown) => {
  const { code, validation } = (error ?? {}) as { code?: string; validation?: Issue[] };
  if (code !== "INVALID_DATA" || !Array.isArray(validation)) return null;

  const about = (setting: string) => validation.filter(({ field }) => field.endsWith(`.settings.${setting}`));
  const address = about("url");
  if (address.some(({ message }) => message.includes("as variables"))) return "errorRedirectVariables";
  if (address.length) return "errorRedirectInvalid";
  if (about("webhookUrl").length) return "errorWebhookInvalid";
  return "errorRuleData";
};

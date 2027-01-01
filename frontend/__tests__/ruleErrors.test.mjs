import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ruleErrorKey } from '../app/utils/ruleErrors.ts';

const rejected = (field, message) => ({ code: 'INVALID_DATA', validation: [{ field, message }] });
// As the server writes them (backend/v2/validators/linkRules.js)
const VARIABLES = 'Only {{longUrl}} and {{shortUrl}} can be used as variables';
const ADDRESS = 'Must be a valid URL starting with http:// or https://, or {{longUrl}}';

test('the reason of the server has its own text in both languages', () => {
  const server = readFileSync(new URL('../../backend/v2/validators/linkRules.js', import.meta.url), 'utf8');
  for (const message of [VARIABLES, ADDRESS]) assert.ok(server.includes(message), message);

  const expected = {
    errorRedirectVariables: rejected('action.settings.url', VARIABLES),
    errorRedirectInvalid: rejected('elseAction.settings.url', ADDRESS),
    errorWebhookInvalid: rejected('action.settings.webhookUrl', 'Webhook URL must use HTTPS'),
    errorRuleData: rejected('conditions.0.value', 'Required'),
  };
  for (const [key, error] of Object.entries(expected)) {
    assert.equal(ruleErrorKey(error), key);
    for (const locale of ['es', 'en']) {
      const messages = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
      assert.ok(messages.RulesManager[key], `${locale} ${key}`);
    }
  }
});

test('says the variables first, and nothing about other errors', () => {
  const both = { code: 'INVALID_DATA', validation: [rejected('action.settings.url', ADDRESS).validation[0], rejected('action.settings.url', VARIABLES).validation[0]] };
  assert.equal(ruleErrorKey(both), 'errorRedirectVariables');
  for (const error of [null, new Error('x'), { code: 'RULE_LIMIT_EXCEEDED' }]) assert.equal(ruleErrorKey(error), null);
});

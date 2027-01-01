import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ruleErrorKey } from '../app/utils/ruleErrors.ts';

const rejected = (field, message) => ({ code: 'INVALID_DATA', validation: [{ field, message }] });
// As the server writes them (backend/v2/validators/linkRules.js)
const VARIABLES = 'Only {{longUrl}} and {{shortUrl}} can be used as variables';
const TOO_LONG = 'The address is too long (2048 characters at most)';
const ADDRESS = 'Must be a valid URL starting with http:// or https://, or {{longUrl}}';

test('the reason of the server has its own text in both languages', () => {
  const server = readFileSync(new URL('../../backend/v2/validators/linkRules.js', import.meta.url), 'utf8');
  for (const message of [VARIABLES, ADDRESS, TOO_LONG.replace('2048', '${MAX_ADDRESS_LENGTH}')]) assert.ok(server.includes(message), message);

  const expected = {
    errorRedirectVariables: rejected('action.settings.url', VARIABLES),
    errorRedirectInvalid: rejected('elseAction.settings.url', ADDRESS),
    errorAddressTooLong: rejected('action.settings.webhookUrl', TOO_LONG),
    errorWebhookInvalid: rejected('action.settings.webhookUrl', 'Webhook URL must use HTTPS'),
    errorRulesTooLarge: { code: 'RULES_TOO_LARGE' },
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

test('an address that is too long says so before anything else', () => {
  const validation = [rejected('action.settings.url', ADDRESS).validation[0], rejected('action.settings.url', TOO_LONG).validation[0]];
  assert.equal(ruleErrorKey({ code: 'INVALID_DATA', validation }), 'errorAddressTooLong');
});

test('the password of a link says when to come back in a moment', () => {
  for (const locale of ['es', 'en']) {
    const { Auth } = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
    assert.ok(Auth.Password.errorTryAgainSoon);
  }
  const server = readFileSync(new URL('../../backend/v2/constants/errorCodes.js', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../app/password/page.tsx', import.meta.url), 'utf8');
  for (const source of [server, page]) assert.ok(source.includes('TRY_AGAIN_SOON'));
});

test('says the variables first, and nothing about other errors', () => {
  const both = { code: 'INVALID_DATA', validation: [rejected('action.settings.url', ADDRESS).validation[0], rejected('action.settings.url', VARIABLES).validation[0]] };
  assert.equal(ruleErrorKey(both), 'errorRedirectVariables');
  for (const error of [null, new Error('x'), { code: 'RULE_LIMIT_EXCEEDED' }]) assert.equal(ruleErrorKey(error), null);
});

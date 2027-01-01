import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { accountErrorKey, needsProvider, providerName, readConfirmation, keepEmail, takeEmail, loginNoticeKey, isTooManyAttempts } from '../app/utils/accountOwner.ts';

const messages = (locale) =>
  JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8')).SettingsPage;

test('every refusal of the server has its own message in both languages', () => {
  const refusals = [
    { statusCode: 400, code: 'CURRENT_PASSWORD_REQUIRED' },
    { statusCode: 400, code: 'CURRENT_PASSWORD_INVALID' },
    { statusCode: 403, code: 'ACCOUNT_CONFIRMATION_REQUIRED' },
    { statusCode: 429, code: 'RATE_LIMIT_EXCEEDED' },
    { statusCode: 409, code: 'EMAIL_EXISTS' },
  ];
  const keys = refusals.map(accountErrorKey);
  assert.equal(new Set(keys).size, refusals.length);
  for (const locale of ['es', 'en']) for (const key of keys) assert.ok(messages(locale)[key], `${locale} ${key}`);
});

test('anything else has none', () => {
  for (const error of [null, new Error('x'), { statusCode: 500, code: 'INTERNAL_ERROR' }, { statusCode: 403 }]) {
    assert.equal(accountErrorKey(error), null);
  }
});

test('only an account known to have no password goes to its provider', () => {
  assert.equal(needsProvider({ hasPassword: false }), true);
  for (const user of [{ hasPassword: true }, {}, null]) assert.equal(needsProvider(user), false);
  assert.deepEqual(['github', 'google'].map(providerName), ['GitHub', 'Google']);
});

test('coming back from the provider says what was confirmed, and where', () => {
  assert.equal(readConfirmation('?tab=x'), null);
  assert.deepEqual(readConfirmation('?confirmed=1&action=password'), { action: 'password', tab: 'security', ok: true, message: 'toastConfirmed' });
  assert.deepEqual(readConfirmation('?confirmed=0&action=delete'), { action: 'delete', tab: 'danger', ok: false, message: 'toastNotConfirmed' });
  assert.equal(readConfirmation('?confirmed=canceled&action=email').message, 'toastConfirmCanceled');
  assert.equal(readConfirmation('?confirmed=expired').message, 'toastConfirmExpired');
  assert.equal(readConfirmation('?confirmed=limited&action=email').message, 'toastTooManyAttempts');
  for (const result of ['canceled', 'expired', 'limited', 'other', 'constructor']) {
    const { ok, message } = readConfirmation(`?confirmed=${result}&action=email`);
    assert.equal(ok, false);
    for (const locale of ['es', 'en']) assert.ok(messages(locale)[message], `${locale} ${message}`);
  }
  for (const search of ['?confirmed=1', '?confirmed=1&action=other', '?confirmed=1&action=constructor']) {
    assert.deepEqual(readConfirmation(search), { action: null, tab: null, ok: false, message: 'toastNotConfirmed' });
  }
});

test('the email being written survives the trip to the provider, once and only for its account', () => {
  const kept = new Map();
  const storage = {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, value),
    removeItem: (key) => kept.delete(key),
  };
  keepEmail(storage, 7, 'new@example.com', 1000);
  assert.equal(takeEmail(storage, 7, 2000), 'new@example.com');
  assert.equal(takeEmail(storage, 7, 2000), null);

  keepEmail(storage, 7, 'new@example.com', 1000);
  assert.equal(takeEmail(storage, 8, 2000), null);
  assert.equal(kept.size, 0);

  keepEmail(storage, 7, 'new@example.com', 1000);
  assert.equal(takeEmail(storage, 7, 1000 + 31 * 60 * 1000), null);

  storage.setItem('settings-email', '{broken');
  assert.equal(takeEmail(storage, 7, 2000), null);
  const closed = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  keepEmail(closed, 7, 'x', 1);
  assert.equal(takeEmail(closed, 7, 2), null);
});

test('signing in again after the session ends is explained in both languages', () => {
  for (const locale of ['es', 'en']) {
    const all = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
    assert.ok(all.Auth.Login.sessionExpired);
    assert.ok(all.SettingsPage.toastEmailSame);
    assert.ok(all.SettingsPage.toastSessionExpired);
  }
});

test('the page to sign in says why the server sent the person there', () => {
  assert.equal(loginNoticeKey('?error=session_expired'), 'sessionExpired');
  assert.equal(loginNoticeKey('?error=too_many_attempts'), 'tooManyProviderAttempts');
  for (const search of ['', '?error=oauth_failed', '?error=constructor']) assert.equal(loginNoticeKey(search), null);
});

test('too many passwords of a link are explained in both languages', () => {
  for (const locale of ['es', 'en']) {
    const { Auth } = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
    for (const text of [Auth.Login.sessionExpired, Auth.Login.tooManyProviderAttempts, Auth.Password.errorTooManyAttempts]) assert.ok(text);
  }
  assert.equal(isTooManyAttempts({ statusCode: 429 }), true);
  for (const error of [null, new Error('x'), { statusCode: 403 }]) assert.equal(isTooManyAttempts(error), false);
});

test('the settings say the same things in both languages', () => {
  assert.deepEqual(Object.keys(messages('es')).sort(), Object.keys(messages('en')).sort());
});

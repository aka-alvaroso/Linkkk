import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const es = JSON.parse(read('messages/es.json'));
const en = JSON.parse(read('messages/en.json'));
const terms = read('app/legal/terms-of-service/page.tsx');

const OLD = /\b34[,.](80|90)\b|\b2[,.]90\b/;

// Every text that shows the yearly price, as [where, es value, en value]
const keys = [
  ['Landing', 'Pricing', 'proPriceYearly'],
  ['SelectPlanModal', 'yearlyPrice'],
  ['Pricing', 'proAnnualNote'],
  ['Docs', 'plans', 'annualPrice'],
];

const lookup = (obj, path) => path.reduce((o, k) => o?.[k], obj);

test('the yearly price is 35 € in Spanish and €35 in English', () => {
  assert.equal(lookup(es, ['SelectPlanModal', 'yearlyPrice']), '35 €');
  assert.equal(lookup(en, ['SelectPlanModal', 'yearlyPrice']), '€35');
});

test('the monthly equivalent of the yearly plan is 2,92 € and €2.92', () => {
  assert.equal(lookup(es, ['Landing', 'Pricing', 'proPriceYearly']), '2,92 €');
  assert.equal(lookup(en, ['Landing', 'Pricing', 'proPriceYearly']), '€2.92');
  assert.equal(lookup(es, ['Docs', 'plans', 'annualPrice']), '2,92 €');
  assert.equal(lookup(en, ['Docs', 'plans', 'annualPrice']), '€2.92');
});

test('the annual billing notes say 35 € in both languages', () => {
  assert.equal(lookup(es, ['Docs', 'plans', 'annualBilled']), '35 € facturados anualmente');
  assert.equal(lookup(en, ['Docs', 'plans', 'annualBilled']), '€35 billed annually');
  assert.equal(lookup(es, ['Pricing', 'proAnnualNote']), '35 € facturado anualmente');
  assert.equal(lookup(en, ['Pricing', 'proAnnualNote']), '€35 billed annually');
});

test('the monthly price stays at 3,50 € and €3.50', () => {
  assert.equal(lookup(es, ['Landing', 'Pricing', 'proPriceMonthly']), '3,50 €');
  assert.equal(lookup(en, ['Landing', 'Pricing', 'proPriceMonthly']), '€3.50');
  assert.equal(lookup(es, ['SelectPlanModal', 'monthlyPrice']), '3,50 €');
  assert.equal(lookup(en, ['SelectPlanModal', 'monthlyPrice']), '€3.50');
});

test('no old yearly price is left in the messages of either language', () => {
  for (const file of ['messages/es.json', 'messages/en.json']) {
    const text = read(file);
    assert.doesNotMatch(text, OLD, `${file} still has an old yearly price`);
  }
});

test('no old yearly price is left in the terms, in either language', () => {
  assert.doesNotMatch(terms, OLD);
  assert.match(terms, /35€\/año \(equivalente a unos 2\.92€\/mes\)/);
  assert.match(terms, /€35\/year \(equivalent to about €2\.92\/month\)/);
});

test('no old yearly price is left in the web pages and components', () => {
  const dir = fileURLToPath(new URL('../app', import.meta.url));
  const files = readdirSync(dir, { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((f) => /\.(tsx|ts|jsx|js|mjs)$/.test(f) && statSync(f).isFile());
  assert.ok(files.length > 0, 'no source files found under app/');
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, OLD, `${file} still has an old yearly price`);
  }
  assert.doesNotMatch(read('public/llms.txt'), OLD);
});

test('each key that shows the yearly price has a matching value in both languages', () => {
  for (const path of keys) {
    const a = lookup(es, path).match(/[\d.,]+/)[0];
    const b = lookup(en, path).match(/[\d.,]+/)[0];
    assert.equal(a.replace(',', '.'), b, `${path.join('.')} differs between languages`);
  }
});

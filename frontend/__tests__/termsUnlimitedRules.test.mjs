import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../app/legal/terms-of-service/page.tsx', import.meta.url), 'utf8');

const SPANISH = 'Los planes con reglas ilimitadas no tienen un número máximo de reglas, pero el tamaño total de las reglas de cada enlace tiene un límite técnico, suficiente para unas 160 reglas normales; al llegar a él, la web avisa al guardar.';
const ENGLISH = 'Plans with unlimited rules have no maximum number of rules, but the total size of the rules on each link has a technical limit, enough for about 160 normal rules; when it is reached, the website warns you when you save.';

// The Spanish version is returned first, the English one starts at its title
const englishStart = page.indexOf('>Terms of Service</h1>');

test('the Spanish terms say unlimited rules have a technical size limit, once', () => {
  assert.ok(englishStart > 0, 'English block marker not found');
  const spanishBlock = page.slice(0, englishStart);
  assert.equal(spanishBlock.split(SPANISH).length - 1, 1);
});

test('the English terms say unlimited rules have a technical size limit, once', () => {
  assert.ok(englishStart > 0, 'English block marker not found');
  const englishBlock = page.slice(englishStart);
  assert.equal(englishBlock.split(ENGLISH).length - 1, 1);
});

test('the sentence sits in the plans and usage limits section of each language', () => {
  const spanishPlans = page.indexOf('Planes y Límites de Uso');
  const englishPlans = page.indexOf('Plans and Usage Limits');
  assert.ok(spanishPlans > 0 && spanishPlans < englishStart);
  assert.ok(englishPlans > englishStart);
  assert.ok(page.indexOf(SPANISH) > spanishPlans && page.indexOf(SPANISH) < page.indexOf('Precios del Plan PRO'));
  assert.ok(page.indexOf(ENGLISH) > englishPlans && page.indexOf(ENGLISH) < page.indexOf('PRO Plan Pricing'));
});

test('the last update date is set in both languages', () => {
  assert.match(page, /Última actualización: 1\/1\/2027/);
  assert.match(page, /Last updated: January 1, 2027/);
});

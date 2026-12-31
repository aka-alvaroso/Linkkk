// Halves of a character that lost their other half, and null characters:
// PostgreSQL refuses the whole row if any text carries one
const UNSTORABLE_RE = /[\p{Surrogate}\0]/gu;

/** Removes the characters the database can't store. */
const removeUnstorable = (text) => text.replace(UNSTORABLE_RE, "");

/** Text the database always accepts, with at most `maxLength` whole characters. */
const toStorableText = (text, maxLength) =>
  [...removeUnstorable(text)].slice(0, maxLength).join("");

module.exports = { removeUnstorable, toStorableText };

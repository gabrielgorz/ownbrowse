// Chromium spellchecker on the page sessions: interface language plus en-US, limited to the dictionaries that exist.
// Spec 002 (page context menu) can call suggestions() with the "context-menu" params of a page.
function languages(uiLang, available) {
  return [...new Set([uiLang, "en-US"])].filter(l => available.includes(l));
}
function apply(ses, enabled, uiLang) {
  ses.setSpellCheckerEnabled(!!enabled);
  if (enabled) ses.setSpellCheckerLanguages(languages(uiLang, ses.availableSpellCheckerLanguages));
}
const suggestions = params => (params && params.misspelledWord ? params.dictionarySuggestions || [] : []);
module.exports = { languages, apply, suggestions };

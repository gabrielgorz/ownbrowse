// Translations for texts the main process produces (notices, errors, review screens). English is the source language: a text is its own key.
// A key with placeholders uses {0}, {1}... in the order of the values passed to tr(). Without a catalog (English, and in every test) tr() returns the key.
const fs = require("node:fs");
const path = require("node:path");

const LANGUAGES = ["en", "pt-BR"];
let catalog = {}, language = "en";
const fill = (s, args) => args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (+i < args.length ? String(args[+i]) : m)) : s;
const tr = (key, ...args) => fill(Object.hasOwn(catalog, key) ? catalog[key] : key, args);
const catalogOf = code => { try { return code === "en" ? {} : JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "locales", code + ".json"), "utf8")); } catch { return {}; } };
// "auto" follows the system language; anything we do not have falls back to English.
function resolveLanguage(setting, systemLocale) {
  const want = setting === "auto" || !setting ? String(systemLocale || "en") : setting;
  return LANGUAGES.find(l => l.toLowerCase() === want.toLowerCase()) || (want.toLowerCase().startsWith("pt") ? "pt-BR" : "en");
}
function setLanguage(code) { language = LANGUAGES.includes(code) ? code : "en"; catalog = catalogOf(language); return language; }
// Runs fn with another language (for example the agent guide, which is always English), then goes back.
function withLanguage(code, fn) { const antes = language; setLanguage(code); try { return fn(); } finally { setLanguage(antes); } }
module.exports = { tr, fill, LANGUAGES, resolveLanguage, setLanguage, withLanguage, catalogOf, get language() { return language; } };

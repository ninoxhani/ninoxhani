// Bilingual strings (sq default, en). All UI text lives in /i18n/*.json.
let dict = {};
let lang = 'sq';
const listeners = new Set();

export const getLang = () => lang;

export async function setLang(next) {
  lang = next === 'en' ? 'en' : 'sq';
  const res = await fetch(`/i18n/${lang}.json`, { cache: 'no-cache' });
  dict = await res.json();
  document.documentElement.lang = lang;
  localStorage.setItem('kck.lang', lang);
  for (const fn of listeners) fn(lang);
}

export const initialLang = () => localStorage.getItem('kck.lang') || 'sq';
export const onLangChange = (fn) => (listeners.add(fn), () => listeners.delete(fn));

/** t('slip.placeMany', { n: 3 }) → "Vendos 3 baste" */
export function t(key, vars) {
  let s = dict[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/** Translate an API error (code + details) into a sentence. */
export function errorText(err) {
  const key = `err.${err?.code}`;
  return dict[key] ? t(key, err.details || {}) : err?.message && err.code !== 'INTERNAL' ? err.message : t('common.error');
}

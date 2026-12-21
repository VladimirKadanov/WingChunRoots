// The languages a work of the books and articles catalogue can be in (ADR 0099): language tags, the
// title is rendered with the tag as its lang attribute. Their names come from Intl.DisplayNames in
// the reader's language, so no list of names is kept here. Pure TypeScript, for the service and
// the forms.

export const BIBLIOGRAPHY_LANGS: readonly string[] = [
  'en',
  'zh-Hant',
  'zh-Hans',
  'yue',
  'bg',
  'de',
  'fr',
  'it',
  'es',
  'pt',
  'nl',
  'pl',
  'cs',
  'ru',
  'uk',
  'el',
  'tr',
  'sv',
  'fi',
  'hu',
  'ro',
  'ja',
  'ko',
  'vi',
];

/** The name of a language tag in `locale` ("Traditional Chinese", "традиционен китайски"); the tag itself when unknown. */
export function languageName(tag: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

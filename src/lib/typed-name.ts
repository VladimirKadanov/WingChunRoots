// The name typed in a search that found no one, on its way to the form that adds them (staging test
// 2026-12-29). Kept in this page's memory only and for ten minutes: a name never travels in an
// address (plan §6.4), and nothing is left in the browser's storage.

const KEPT_MS = 10 * 60_000;
let kept = { name: '', until: 0 };

export function keepTypedName(name: string): void {
  kept = { name, until: Date.now() + KEPT_MS };
}

/** Puts the kept name in its empty field (by its letters: the Latin one or the original one), then forgets it. */
export function fillTypedName(latinFieldId: string, originalFieldId: string): void {
  const { name, until } = kept;
  const field = name && document.getElementById(/\p{Script=Latin}/u.test(name) ? latinFieldId : originalFieldId);
  if (!(field instanceof HTMLInputElement)) return;
  if (!field.value && Date.now() < until) field.value = name.slice(0, field.maxLength);
  kept = { name: '', until: 0 };
}

// The paste handler of every biography field (ADR 0097). Kept tiny, because it is in the first
// JavaScript of the archive pages, which sit at their 170 kB budget: on a paste that carries HTML
// (Word, Google Docs, a web page) it loads bio-paste.ts, which converts and inserts the text; a
// plain-text paste is left to the browser.
import type { ClipboardEvent } from 'react';

export function pasteBio(event: ClipboardEvent<HTMLTextAreaElement>) {
  const data = event.clipboardData;
  const field = event.currentTarget;
  if (!data.types.includes('text/html') || field.readOnly) return;
  event.preventDefault();
  const html = data.getData('text/html');
  const plain = data.getData('text/plain');
  // Never blocks a paste (WCAG 3.3.8): if the converter cannot load, the plain text goes in.
  void import('./bio-paste').then(
    (m) => m.pasteInto(field, html, plain),
    () => {
      field.focus();
      document.execCommand('insertText', false, plain);
    },
  );
}

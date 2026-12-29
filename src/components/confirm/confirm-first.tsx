// "Are you sure?" for what cannot be taken back (ch0k0 2026-12-29; ADR 0108): deleting, ending,
// withdrawing, declining, and a change of plan or payment. The words are attributes on the form, its
// button or an element around it, so a Server Component gives them and the page's client code does
// not grow; the one listener is in the app shell (confirm-host.tsx).
//
// The form stays an ordinary form: without JavaScript its button posts at once, so what it does is
// also said on the page.

import type { ReactNode } from 'react';

export interface ConfirmWords {
  /** The question, naming the action: "Cancel Premium Student?". */
  title: string;
  /** What happens, when, and what stays. No urgency, no blame (CLAUDE.md §11). */
  text: string;
  /** The button that does it: the action's own words, never "OK" or "Yes". */
  yes: string;
  /** The button that does nothing; "Go back" by default. */
  no?: string;
}

/** The attributes of a form or a submit button that asks first. */
export const confirmFirst = ({ title, text, yes, no }: ConfirmWords) => ({
  'data-confirm': title,
  'data-confirm-text': text,
  'data-confirm-yes': yes,
  ...(no ? { 'data-confirm-no': no } : {}),
});

/** The same around a form that another component renders; it has no box of its own. */
export function ConfirmFirst({ children, ...words }: ConfirmWords & { children: ReactNode }) {
  return (
    <div className="contents" {...confirmFirst(words)}>
      {children}
    </div>
  );
}

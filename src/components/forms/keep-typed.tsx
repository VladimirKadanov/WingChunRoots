'use client';

// Keeps what was typed in the other forms of a page (walkthrough 2026-12-27). Every form of an
// archive record's page and of "Your profile" is saved on its own, and each answer opens the page
// anew: a biography typed but not saved yet went back to the saved one when the videos were saved.
//
// It watches the element it is put in. When one form there is sent, the edited fields of the others
// are kept in the tab's sessionStorage (never sent anywhere, for two minutes at most, read once), and
// the page that comes back fills them in again and says so. Files, passwords and hidden fields are
// not kept. A form is known by its `data-keep` or its id; a list of rows that grows with a button
// marked `data-keep-more` is grown until the rows are there. Without JavaScript it does nothing.
//
// It imports nothing but React: both pages are close to their JavaScript budget.

import { useEffect, useRef, useState } from 'react';

const TTL_MS = 120_000;
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** Form, field name, its place among the fields of that name, and what it held (a tick as a boolean). */
type Kept = [form: string, name: string, index: number, value: string | boolean];

const formKey = (form: HTMLFormElement | null) => form?.dataset.keep ?? form?.id ?? '';
const isTick = (field: Field): field is HTMLInputElement => field.type === 'checkbox' || field.type === 'radio';
const fieldsOf = (form: HTMLFormElement, name: string) => [...form.elements].filter((e) => (e as Field).name === name) as Field[];

/** Writes as a person would, so that a controlled field and its form's state follow. */
function write(field: Field, value: string | boolean) {
  if (isTick(field)) {
    if (field.checked !== value) field.click();
    return;
  }
  // The prototype's setter: React replaces the element's own one and would miss the change.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
  for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
}

export function KeepTyped({ stamp, note }: { stamp: string; note: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Kept across a page hidden by the router and shown again, whose effects run a second time.
  const editedRef = useRef<Set<Field> | null>(null);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    const page = ref.current!.parentElement!;
    const store = `wcr.typed:${location.pathname}`;
    const edited = (editedRef.current ??= new Set<Field>());
    let sent: HTMLFormElement | null = null;

    const forget = () => {
      try {
        sessionStorage.removeItem(store);
      } catch {
        // Nothing was kept either.
      }
    };
    const keep = () => {
      const kept: Kept[] = [];
      for (const field of edited) {
        const form = field.form;
        if (!form || form === sent || !formKey(form) || !field.isConnected) continue;
        kept.push([formKey(form), field.name, fieldsOf(form, field.name).indexOf(field), isTick(field) ? field.checked : field.value]);
      }
      try {
        if (kept.length > 0) sessionStorage.setItem(store, JSON.stringify([Date.now(), kept]));
        else sessionStorage.removeItem(store);
      } catch {
        // Storage is off or full: the page works as it did, without the typed text.
      }
    };
    const onEdit = (event: Event) => {
      const field = event.target as Field;
      if (!field.name || field.type === 'file' || field.type === 'password') return;
      edited.add(field);
      // Typed while the other form is on its way.
      if (sent) keep();
    };
    const onSubmit = (event: Event) => {
      sent = event.target as HTMLFormElement;
      keep();
    };
    page.addEventListener('input', onEdit);
    page.addEventListener('change', onEdit);
    page.addEventListener('submit', onSubmit, true);

    let kept: Kept[] = [];
    try {
      const [at, fields] = JSON.parse(sessionStorage.getItem(store) ?? '[0]') as [number, Kept[]];
      if (Date.now() - at < TTL_MS) kept = fields;
    } catch {
      // Nothing readable was kept.
    }
    let frame = 0;
    const fill = (tries: number) => {
      const missing: Kept[] = [];
      const grown = new Set<HTMLFormElement>();
      for (const entry of kept) {
        const [key, name, index, value] = entry;
        const form = [...page.querySelectorAll('form')].find((f) => formKey(f) === key);
        const field = form && fieldsOf(form, name)[index];
        if (!field) {
          const more = form?.querySelector<HTMLButtonElement>('button[data-keep-more]');
          if (more && !grown.has(form!)) {
            grown.add(form!);
            more.click();
          }
          missing.push(entry);
        } else if ((isTick(field) ? field.checked : field.value) !== value) {
          write(field, value);
          for (let el = field.closest('details'); el; el = el.parentElement?.closest('details') ?? null) el.open = true;
          setRestored(true);
        }
      }
      kept = missing;
      if (kept.length > 0 && tries > 0) frame = requestAnimationFrame(() => fill(tries - 1));
      else if (!sent) forget();
    };
    fill(20);

    return () => {
      cancelAnimationFrame(frame);
      page.removeEventListener('input', onEdit);
      page.removeEventListener('change', onEdit);
      page.removeEventListener('submit', onSubmit, true);
    };
  }, [stamp]);

  return (
    <div ref={ref} role="status">
      {restored ? (
        <p className="mt-3 text-sm text-fg-muted" data-testid="typed-kept">
          {note}
        </p>
      ) : null}
    </div>
  );
}

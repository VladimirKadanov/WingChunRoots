// Keeps what was typed in the other forms of a page (walkthrough 2026-12-27, ADR 0105). Every form of an
// archive record's page and of "Your profile" is saved on its own, and each answer opens the page
// anew: a biography typed but not saved yet went back to the saved one when the videos were saved.
//
// It watches the element that holds the note. When one form there is sent, the edited fields of the
// others are kept in the tab's sessionStorage (never sent anywhere, for two minutes at most, read
// once), and the page that comes back fills them in again and says so. Files, passwords and hidden
// fields are not kept. A form is known by its `data-keep` or its id; a list of rows that grows with a
// button marked `data-keep-more` is grown until the rows are there. DOM only, no React and no imports.

const TTL_MS = 120_000;
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
/** Form, field name, its place among the fields of that name, and what it held (a tick as a boolean). */
type Kept = [form: string, name: string, index: number, value: string | boolean];

/** The edited fields of each page, kept while the router hides it and shows it again. */
const editedOf = new WeakMap<Element, Set<Field>>();

const formKey = (form: HTMLFormElement | null) => form?.dataset.keep ?? form?.id ?? '';
const isTick = (field: Field): field is HTMLInputElement => field.type === 'checkbox' || field.type === 'radio';
const held = (field: Field) => (isTick(field) ? field.checked : field.value);
/** What the field was drawn with. */
const drawn = (field: Field) =>
  field instanceof HTMLSelectElement
    ? ([...field.options].find((option) => option.defaultSelected) ?? field.options[0])?.value
    : isTick(field)
      ? field.defaultChecked
      : field.defaultValue;
const fieldsOf = (form: HTMLFormElement, name: string) => [...form.elements].filter((e) => (e as Field).name === name) as Field[];

/** Writes as a person would, so that a controlled field and its form's state follow. */
function write(field: Field, value: string | boolean) {
  if (isTick(field)) {
    field.click();
    return;
  }
  // The prototype's setter: React replaces the element's own one and would miss the change.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
  for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Storage may be off or full: the page then works as it did, without the typed text. */
function attempt<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

/** Starts watching the element `status` is in; answers how to stop. */
export function keepTyped(status: HTMLElement, note: string): () => void {
  const page = status.parentElement!;
  const store = `wcr.typed:${location.pathname}`;
  const edited = editedOf.get(page) ?? new Set<Field>();
  editedOf.set(page, edited);
  let sent: HTMLFormElement | null = null;

  const keep = () => {
    const kept: Kept[] = [];
    for (const field of edited) {
      const form = field.form;
      if (form && form !== sent && formKey(form)) kept.push([formKey(form), field.name, fieldsOf(form, field.name).indexOf(field), held(field)]);
    }
    attempt(() => (kept.length > 0 ? sessionStorage.setItem(store, JSON.stringify([Date.now(), kept])) : sessionStorage.removeItem(store)));
  };
  const remember = (field: Field) => {
    if (field.name && !['file', 'password', 'hidden'].includes(field.type)) edited.add(field);
  };
  const onEdit = (event: Event) => {
    remember(event.target as Field);
    // Typed while the other form is on its way.
    if (sent) keep();
  };
  const onSubmit = (event: Event) => {
    sent = event.target as HTMLFormElement;
    keep();
  };
  // Typed before this module was there.
  for (const field of page.querySelectorAll<Field>('form input, form textarea, form select')) {
    if (held(field) !== drawn(field)) remember(field);
  }
  page.addEventListener('input', onEdit);
  page.addEventListener('change', onEdit);
  page.addEventListener('submit', onSubmit, true);

  const [at, fields] = attempt(() => JSON.parse(sessionStorage.getItem(store) ?? '[0,[]]') as [number, Kept[]]) ?? [0, []];
  let kept = Date.now() - at < TTL_MS ? fields : [];
  let frame = 0;
  const fill = (tries: number) => {
    const grown = new Set<HTMLFormElement>();
    kept = kept.filter(([key, name, index, value]) => {
      const form = [...page.querySelectorAll('form')].find((f) => formKey(f) === key);
      const field = form && fieldsOf(form, name)[index];
      if (!field) {
        const more = form?.querySelector<HTMLButtonElement>('button[data-keep-more]');
        if (more && !grown.has(form!)) {
          grown.add(form!);
          more.click();
        }
        return true;
      }
      if (held(field) !== value) {
        write(field, value);
        for (let el = field.closest('details'); el; el = el.parentElement?.closest('details') ?? null) el.open = true;
        status.textContent = note;
      }
      return false;
    });
    if (kept.length > 0 && tries > 0) frame = requestAnimationFrame(() => fill(tries - 1));
    else if (!sent) attempt(() => sessionStorage.removeItem(store));
  };
  fill(20);

  return () => {
    cancelAnimationFrame(frame);
    page.removeEventListener('input', onEdit);
    page.removeEventListener('change', onEdit);
    page.removeEventListener('submit', onSubmit, true);
  };
}

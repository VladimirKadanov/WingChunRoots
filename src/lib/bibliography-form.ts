// The fields of a books-and-articles form (ADR 0100), read from a post the same way on the archive's
// record page and on /dashboard/profile: the details of a work (`work.<field>`), how it concerns the
// person (`role`) and "It is a different work" (`allowDuplicate`); ADR 0101: the cover picture
// (`cover`, a file) and "Remove the cover picture" (`coverRemove`). Pure TypeScript.

export const WORK_FIELDS = ['kind', 'title', 'lang', 'titleEn', 'authors', 'year', 'container', 'isbn', 'url', 'note'] as const;
export type WorkField = (typeof WORK_FIELDS)[number];

/** The longest text read from each field (the service checks the real limits). */
const READ_MAX: Record<WorkField, number> = { kind: 20, title: 1200, lang: 40, titleEn: 1200, authors: 1200, year: 20, container: 800, isbn: 40, url: 2000, note: 4000 };

export interface PostedWork {
  work: Record<WorkField, string>;
  role: string;
  allowDuplicate: boolean;
  /** The values to show again after a refusal, by field name. */
  values: Record<string, string>;
}

const text = (form: FormData, name: string, max: number) => {
  const value = form.get(name);
  return typeof value === 'string' ? value.slice(0, max) : '';
};

export function postedWork(form: FormData): PostedWork {
  const work = Object.fromEntries(WORK_FIELDS.map((f) => [f, text(form, `work.${f}`, READ_MAX[f])])) as Record<WorkField, string>;
  const role = text(form, 'role', 20);
  const allowDuplicate = form.get('allowDuplicate') === 'on';
  const values: Record<string, string> = { role, ...Object.fromEntries(WORK_FIELDS.map((f) => [`work.${f}`, work[f]])) };
  if (allowDuplicate) values.allowDuplicate = 'on';
  return { work, role, allowDuplicate, values };
}

/** The details as the service takes them: an empty field is null. */
export function workInput(work: Record<WorkField, string>) {
  const orNull = (value: string) => (value.trim() === '' ? null : value);
  return {
    kind: work.kind,
    title: work.title,
    lang: orNull(work.lang),
    titleEn: orNull(work.titleEn),
    authors: orNull(work.authors),
    year: orNull(work.year),
    container: orNull(work.container),
    isbn: orNull(work.isbn),
    url: orNull(work.url),
    note: orNull(work.note),
  };
}

/** ADR 0101: the cover picture of a post: a chosen file (null when none was chosen) and "Remove the cover picture". */
export function postedCover(form: FormData): { file: File | null; remove: boolean } {
  const value = form.get('cover');
  const file = typeof value === 'object' && value !== null && value.size > 0 ? value : null;
  return { file, remove: form.get('coverRemove') === '1' };
}

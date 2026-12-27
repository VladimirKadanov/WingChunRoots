// Which profiles the authors of a book or article may be (tester feedback 2026-12-27, owner decision
// the same day, docs/adr/0104-library-authors-photo-details.md): the names of the "Authors" field,
// compared with every spelling of every record as the archive's own name fields compare them (case,
// diacritics and tone marks ignored for Latin letters). Only a suggestion for the archive's staff to
// confirm: two people can share a name, so nothing is ever tied by a name alone.

import { sql } from 'drizzle-orm';

import type { Executor } from '../entitlements/access';
import { foldLatin } from '../search/keys';
import { type ArchiveRecordRef, refsOf } from './archive-editor';

export interface AuthorMatch {
  person: ArchiveRecordRef;
  /** The name as the work prints it. */
  printed: string;
  /** A record the archive keeps. A member's own profile is theirs: only they add works to it. */
  canLink: boolean;
}

/** The most suggestions shown under one work. */
const MATCHES_MAX = 8;

/** "Demo A, Demo B and Demo C (ed.)" → the three names. */
export function authorNames(authors: string): string[] {
  const tidy = (name: string) => name.replace(/\s+/g, ' ').trim();
  const text = authors.replace(/\([^)]*\)/g, ' ');
  const between = (part: string) => part.split(/[;&；\n]|\s(?:and|with|и)\s/iu).map(tidy).filter(Boolean);
  const oneComma = (part: string) => /^[^,，、]{2,}, ?[^,，、]{2,}$/.test(part);
  // "Demo, Author" may be one name with the family name first: the whole is looked up too. So may
  // each part of "Demo, One; Demo, Two" and of "Demo, One and Demo, Two" (walkthrough 2026-12-27):
  // when every part has its comma, or when one word stands before it.
  const parts = between(text);
  const inverted = parts.filter((part) => oneComma(part) && (parts.every(oneComma) || !part.split(',')[0]!.includes(' ')));
  const names = [...inverted, ...parts.flatMap((part) => part.split(/[,、，]/u).map(tidy))].filter((name) => name.length > 1);
  return [...new Set(names)].slice(0, 12);
}

/**
 * The keys a printed name is looked up by: as written, and with the family name moved from the end
 * to the start or the other way ("Shun Leung Wong" and "Wong Shun Leung" are one name).
 */
export function authorKeys(name: string): string[] {
  const key = foldLatin(name);
  if (!key) return [];
  const words = key.split(' ');
  if (words.length < 2) return [key];
  return [...new Set([key, [words.at(-1)!, ...words.slice(0, -1)].join(' '), [...words.slice(1), words[0]!].join(' ')])];
}

/** For each work, the records its authors' names match and that it is not tied to yet. */
export async function matchAuthors(db: Executor, works: readonly { id: string; authors: string | null }[]): Promise<Map<string, AuthorMatch[]>> {
  const out = new Map<string, AuthorMatch[]>();
  const names = new Map(works.map((w) => [w.id, w.authors ? authorNames(w.authors) : []]));
  const printed = [...new Set([...names.values()].flat())];
  if (printed.length === 0) return out;
  const list = (values: string[]) =>
    sql.join(
      values.map((v) => sql`${v}`),
      sql`, `,
    );
  const lowered = printed.map((n) => n.toLowerCase());
  const keys = [...new Set(printed.flatMap(authorKeys))];
  const found = await db.execute<{ person_id: string; value: string; kept: boolean }>(sql`
    SELECT p.id AS person_id, m.value, (p.stewardship <> 'self' AND p.claimed_by_user_id IS NULL) AS kept
      FROM (SELECT n.person_id, lower(n.value) AS value FROM person_name n WHERE lower(n.value) IN (${list(lowered)})
            ${keys.length > 0 ? sql`UNION SELECT k.person_id, k.key AS value FROM person_name_key k WHERE k.key IN (${list(keys)})` : sql``}) m
      JOIN person p ON p.id = m.person_id AND p.deleted_at IS NULL
     ORDER BY p.slug`);
  if (found.rows.length === 0) return out;
  const tied = await db.execute<{ entry_id: string; person_id: string }>(sql`
    SELECT entry_id, person_id FROM bibliography_person WHERE entry_id IN (${sql.join(
      works.map((w) => sql`${w.id}::uuid`),
      sql`, `,
    )})`);
  const ties = new Set(tied.rows.map((t) => `${t.entry_id}|${t.person_id}`));
  const refs = await refsOf(
    db,
    found.rows.map((r) => r.person_id),
  );
  for (const work of works) {
    const matches = new Map<string, AuthorMatch>();
    for (const name of names.get(work.id) ?? []) {
      const values = new Set([name.toLowerCase(), ...authorKeys(name)]);
      for (const row of found.rows) {
        const ref = refs.get(row.person_id);
        if (ref && values.has(row.value) && !matches.has(ref.id) && !ties.has(`${work.id}|${ref.id}`)) matches.set(ref.id, { person: ref, printed: name, canLink: row.kept });
      }
    }
    if (matches.size > 0) out.set(work.id, [...matches.values()].slice(0, MATCHES_MAX));
  }
  return out;
}

// ADR 0100 (owner decision 2026-12-21): the books and articles catalogue. A work (a book, an article,
// a chapter, a thesis) is entered once, in `bibliography_entry`, and tied to every person it concerns in
// `bibliography_person`: the person wrote it, it is about them, or it mentions them. The archive's
// staff tie works to the records the archive keeps; a member ties works to their own profile, free.
// A member's entry is public at once; staff with a verified second factor take a work off the
// public pages with a reason (kept, never deleted; its creator is told). ADR 0101: a work may have
// a cover picture, stored like an organization's logo.

import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { authUser } from './auth';
import {
  idColumn,
  inList,
  PERSON_YEAR_MAX,
  BIBLIOGRAPHY_AUTHORS_MAX,
  BIBLIOGRAPHY_CONTAINER_MAX,
  BIBLIOGRAPHY_KINDS,
  BIBLIOGRAPHY_NOTE_MAX,
  BIBLIOGRAPHY_ROLES,
  BIBLIOGRAPHY_TITLE_MAX,
  BIBLIOGRAPHY_URL_MAX,
  BIBLIOGRAPHY_YEAR_MIN,
  timestamps,
} from './common';
import { person } from './persons';

const len = (column: unknown, max: number) => sql`${column} IS NULL OR char_length(${column}) BETWEEN 1 AND ${sql.raw(String(max))}`;

/** One work of the catalogue, as it would be cited. */
export const bibliographyEntry = pgTable(
  'bibliography_entry',
  {
    id: idColumn(),
    kind: text('kind', { enum: BIBLIOGRAPHY_KINDS }).notNull(),
    /** The title as printed, in any script. */
    title: text('title').notNull(),
    /** The language of the work (a language tag: en, zh-Hant, bg); the title is shown with it. */
    lang: text('lang'),
    /** The title in English, when the work has another language. */
    titleEn: text('title_en'),
    /** The authors as printed ("Demo Author, Demo Editor"). */
    authors: text('authors'),
    year: integer('year'),
    /** The publisher, the journal or magazine, or the book a chapter is in. */
    container: text('container'),
    /** An ISBN of 10 or 13 characters, without spaces or hyphens. */
    isbn: text('isbn'),
    url: text('url'),
    note: text('note'),
    createdByUserId: uuid('created_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedByUserId: uuid('removed_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    removedReason: text('removed_reason'),
    /**
     * ADR 0101: the cover picture, if any: where its WebP renditions (96 and 512, the whole cover on
     * a transparent square) are kept in the photo store, the hash of the 512 one (its address), and
     * the side of that square. Never the original file or its name.
     */
    coverStorageKey: text('cover_storage_key'),
    coverSha256: text('cover_sha256'),
    coverSide: integer('cover_side'),
    /** ADR 0104: the archive entered it in the Library itself: listed there without a public profile too. */
    libraryListed: boolean('library_listed').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    check('bibliography_entry_kind_check', inList(t.kind.name, BIBLIOGRAPHY_KINDS)),
    check('bibliography_entry_title_length', sql`char_length(${t.title}) BETWEEN 1 AND ${sql.raw(String(BIBLIOGRAPHY_TITLE_MAX))}`),
    check('bibliography_entry_lang_format', sql`${t.lang} IS NULL OR ${t.lang} ~ '^[a-z]{2,3}(-[A-Za-z0-9]{1,8})*$'`),
    check('bibliography_entry_title_en_length', len(t.titleEn, BIBLIOGRAPHY_TITLE_MAX)),
    check('bibliography_entry_authors_length', len(t.authors, BIBLIOGRAPHY_AUTHORS_MAX)),
    check('bibliography_entry_year_range', sql`${t.year} IS NULL OR ${t.year} BETWEEN ${sql.raw(String(BIBLIOGRAPHY_YEAR_MIN))} AND ${sql.raw(String(PERSON_YEAR_MAX))}`),
    check('bibliography_entry_container_length', len(t.container, BIBLIOGRAPHY_CONTAINER_MAX)),
    check('bibliography_entry_isbn_format', sql`${t.isbn} IS NULL OR ${t.isbn} ~ '^([0-9]{9}[0-9X]|97[89][0-9]{10})$'`),
    check('bibliography_entry_url_https', sql`${t.url} IS NULL OR (${t.url} ~ '^https://' AND char_length(${t.url}) <= ${sql.raw(String(BIBLIOGRAPHY_URL_MAX))})`),
    check('bibliography_entry_note_length', len(t.note, BIBLIOGRAPHY_NOTE_MAX)),
    check('bibliography_entry_removed', sql`(${t.removedAt} IS NULL) = (${t.removedReason} IS NULL)`),
    check('bibliography_entry_removed_reason_length', len(t.removedReason, 1000)),
    check('bibliography_entry_cover', sql`(${t.coverStorageKey} IS NULL) = (${t.coverSha256} IS NULL) AND (${t.coverSha256} IS NULL) = (${t.coverSide} IS NULL)`),
    index('bibliography_entry_created_by_user_id_idx').on(t.createdByUserId),
    index('bibliography_entry_removed_by_user_id_idx').on(t.removedByUserId),
  ],
);

/** A work tied to a person: they wrote it (`author`), it is about them (`about`), or it mentions them (`mentioned`). */
export const bibliographyPerson = pgTable(
  'bibliography_person',
  {
    id: idColumn(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => bibliographyEntry.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => person.id, { onDelete: 'cascade' }),
    role: text('role', { enum: BIBLIOGRAPHY_ROLES }).notNull(),
    addedByUserId: uuid('added_by_user_id').references(() => authUser.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (t) => [
    check('bibliography_person_role_check', inList(t.role.name, BIBLIOGRAPHY_ROLES)),
    uniqueIndex('bibliography_person_key').on(t.entryId, t.personId),
    index('bibliography_person_person_id_idx').on(t.personId),
    index('bibliography_person_added_by_user_id_idx').on(t.addedByUserId),
  ],
);

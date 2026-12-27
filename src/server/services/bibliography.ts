// Books and articles (owner decision 2026-12-21, docs/adr/0100-bibliography.md): one catalogue of
// works (a book, an article, a chapter, a thesis), each entered once and tied to every person it
// concerns: the person wrote it (`author`), it is about them (`about`), or it mentions them
// (`mentioned`). The same work then shows on each of those profiles.
//
//   people.bibliography           public: the works tied to a public person, with the other public people of each
//   archiveEditor.work            one work with everyone it is tied to and the profiles its authors' names match (ADR 0104)
//   profile.bibliography          the account's own profile: its works, and which of them it may edit
//   archiveEditor.bibliography    the same for a record the archive keeps
//   bibliography.search          the catalogue, for the "Add from the catalogue" search of both
//   bibliography.add             a new work, tied to one profile
//   bibliography.update          a work's details: the account that entered it, or the archive's staff
//   bibliography.tie             tie a work of the catalogue to a profile, or change how it is tied
//   bibliography.untie           take a work off one profile (it stays in the catalogue)
//   bibliography.remove          staff with a verified second factor take a work off every public page,
//                                with a reason sent to the account that entered it
//
// Who ties a work to a profile: the profile's own account, free (owner decision 2026-12-21), or an
// archivist or an administrator with a verified second factor for a record no account owns (the
// archive's rule, archive-ranks.ts). A member's entry is public at once (owner decision 2026-12-21);
// the moderators take one down with a reason, as a link of a profile (ADR 0047). Audit rows carry
// ids and counts, never a title or a note.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { cacheLife } from 'next/cache';
import * as z from 'zod';

import { writeAudit } from '../audit';
import { hasStaff2FA, requireStaff2FA, requireUser } from '../auth/guards';
import type { Principal } from '../auth/principal';
import { invalidatePublic, LIBRARY_TAG, personTag, tagCacheEntry } from '../cache';
import { getDb } from '../db';
import { person, bibliographyEntry, bibliographyPerson } from '../db/schema';
import {
  PERSON_YEAR_MAX,
  BIBLIOGRAPHY_AUTHORS_MAX,
  BIBLIOGRAPHY_CONTAINER_MAX,
  BIBLIOGRAPHY_KINDS,
  BIBLIOGRAPHY_NOTE_MAX,
  BIBLIOGRAPHY_ROLES,
  BIBLIOGRAPHY_TITLE_MAX,
  BIBLIOGRAPHY_URL_MAX,
  BIBLIOGRAPHY_YEAR_MIN,
  BIBLIOGRAPHY_PER_PERSON_MAX,
} from '../db/schema/common';
import { SLUG_PATTERN } from '../db/schema/persons';
import { LIBRARY_PAGE_SIZE, type LibraryDto, type ProfileBibliographyDto, toPublicLibrary, toPublicProfileBibliography } from '../dto/public';
import type { Executor } from '../entitlements/access';
import { BIBLIOGRAPHY_LANGS } from '../../lib/bibliography-langs';
import { ARCHIVE_EDITOR_ROLES, type ArchiveRecordRef, refsOf, requireArchiveEditor } from './archive-editor';
import { type AuthorMatch, matchAuthors } from './bibliography-authors';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';
import { cleanLinkUrl } from './featured-profile';
import { PHOTO_HASH_LENGTH } from './photo-refs';
import { notify } from './notify';

/** The value sets and limits the forms show (src/components/bibliography). */
export { BIBLIOGRAPHY_AUTHORS_MAX, BIBLIOGRAPHY_CONTAINER_MAX, BIBLIOGRAPHY_KINDS, BIBLIOGRAPHY_NOTE_MAX, BIBLIOGRAPHY_ROLES, BIBLIOGRAPHY_TITLE_MAX, BIBLIOGRAPHY_URL_MAX };

export type BibliographyKind = (typeof BIBLIOGRAPHY_KINDS)[number];

/** ADR 0101: a work's cover picture, two renditions (the whole cover on a transparent square). */
export interface BibliographyCover {
  small: string;
  large: string;
}

/** The app's own addresses of a cover: GET /api/bibliography-covers/<work id>/<hash>/<size>.webp. */
export function bibliographyCoverOf(entryId: string, sha: string | null): BibliographyCover | null {
  if (!sha) return null;
  const at = (size: 96 | 512) => `/api/bibliography-covers/${entryId}/${sha.slice(0, PHOTO_HASH_LENGTH)}/${size}.webp`;
  return { small: at(96), large: at(512) };
}
export type BibliographyRole = (typeof BIBLIOGRAPHY_ROLES)[number];

const NO_PROFILE = 'No such profile.';
export const NO_WORK = 'That work is no longer in the catalogue. Reload the page.';
const NOT_YOURS = 'You can add books and articles only to your own profile, or, for the archive, to a record no account owns.';
export const NOT_EDITABLE = 'Only the account that entered this work, while it is on its own profile, or the archive, changes its details.';
export const REMOVED = 'The moderators took this work off the public pages. It can no longer be changed or added.';
const CHECK = 'Check the highlighted fields.';
const TITLE_MESSAGE = `Enter the title, at most ${BIBLIOGRAPHY_TITLE_MAX} characters.`;
const TITLE_EN_MESSAGE = `At most ${BIBLIOGRAPHY_TITLE_MAX} characters.`;
const AUTHORS_MESSAGE = `At most ${BIBLIOGRAPHY_AUTHORS_MAX} characters.`;
const CONTAINER_MESSAGE = `At most ${BIBLIOGRAPHY_CONTAINER_MAX} characters.`;
const NOTE_MESSAGE = `At most ${BIBLIOGRAPHY_NOTE_MAX} characters.`;
const URL_MESSAGE = 'Enter a full address that starts with https://, or leave it empty.';
const ISBN_MESSAGE = 'Enter an ISBN of 10 or 13 digits (the last of 10 may be X), or leave it empty.';
const LANG_MESSAGE = 'Choose a language from the list, or leave it empty.';
const KIND_MESSAGE = 'Choose what kind of work it is.';
const ROLE_MESSAGE = 'Choose how the work concerns this person.';
const TOO_MANY = `A profile lists at most ${BIBLIOGRAPHY_PER_PERSON_MAX} books and articles.`;
const DUPLICATE = 'A work with this title and year is already in the catalogue. Add it from the catalogue search instead, or tick “It is a different work” to enter it again.';
const REASON_MESSAGE = 'Say why the work is removed: the reason is kept in the audit log and sent to the account that entered it.';

const YEAR_MESSAGE = `Enter a year from ${BIBLIOGRAPHY_YEAR_MIN} up to next year, or leave it empty.`;

const slug = z.string().min(1).max(120).regex(new RegExp(SLUG_PATTERN), { error: NO_PROFILE });

/** The details of a work as a form sends them: every field text, checked and cleaned here. */
const workInput = z.object({
  kind: z.string().max(20),
  title: z.string().max(BIBLIOGRAPHY_TITLE_MAX * 4),
  lang: z.string().max(40).nullish(),
  titleEn: z.string().max(BIBLIOGRAPHY_TITLE_MAX * 4).nullish(),
  authors: z.string().max(BIBLIOGRAPHY_AUTHORS_MAX * 4).nullish(),
  year: z.union([z.string().max(20), z.number()]).nullish(),
  container: z.string().max(BIBLIOGRAPHY_CONTAINER_MAX * 4).nullish(),
  isbn: z.string().max(40).nullish(),
  url: z.string().max(2000).nullish(),
  note: z.string().max(BIBLIOGRAPHY_NOTE_MAX * 4).nullish(),
});

export const profileBibliographyInput = z.object({ slug: z.string().min(1).max(120) });
export const libraryInput = z.object({
  q: z.string().max(200).optional(),
  kind: z.string().max(20).optional(),
  lang: z.string().max(20).optional(),
  page: z.coerce.number().int().optional(),
});
export const archiveBibliographyInput = z.object({ slug });
export const searchBibliographyInput = z.object({
  q: z.string().max(200),
  /** The profile the search is for: works already tied to it say so. */
  personId: z.uuid().nullish(),
});
export const addBibliographyInput = z.object({
  /** The profile it is tied to. The archive's staff may leave it out: the work is entered in the Library itself (ADR 0104). */
  personId: z.uuid({ error: NO_PROFILE }).nullish(),
  role: z.string().max(20).optional(),
  work: workInput,
  /** Enter it although a work with the same title and year is in the catalogue (another edition). */
  allowDuplicate: z.boolean().optional(),
});
export const updateBibliographyInput = z.object({
  entryId: z.uuid({ error: NO_WORK }),
  work: workInput,
  /** The archive's staff only: listed in the Library without a public profile too (ADR 0104). */
  libraryListed: z.boolean().optional(),
});
export const archiveWorkInput = z.object({ entryId: z.uuid({ error: NO_WORK }) });
export const tieBibliographyInput = z.object({ personId: z.uuid({ error: NO_PROFILE }), entryId: z.uuid({ error: NO_WORK }), role: z.string().max(20) });
export const untieBibliographyInput = z.object({ personId: z.uuid({ error: NO_PROFILE }), entryId: z.uuid({ error: NO_WORK }) });
export const removeBibliographyInput = z.object({ entryId: z.uuid({ error: NO_WORK }), reason: z.string().max(4000) });

/** A work as it is cited. */
export interface BibliographyDetails {
  kind: BibliographyKind;
  title: string;
  lang: string | null;
  titleEn: string | null;
  authors: string | null;
  year: number | null;
  container: string | null;
  isbn: string | null;
  url: string | null;
  note: string | null;
}

export interface BibliographyEditorEntry extends BibliographyDetails {
  cover: BibliographyCover | null;
  id: string;
  role: BibliographyRole;
  /** Whether this account may change the details (it entered the work, or it keeps the archive). */
  canEdit: boolean;
  /** How many other profiles the work is tied to: a change of its details shows there too. */
  otherProfiles: number;
  /** Taken off the public pages by the moderators, with their reason; null while shown. */
  removed: { reason: string } | null;
  /** The archive's staff only: profiles whose name one of the authors matches, not tied yet, to confirm (ADR 0104). */
  authorMatches: AuthorMatch[];
}

/** ADR 0104: a work with everyone it is tied to, for the archive's staff. */
export interface ArchiveWorkView extends BibliographyDetails {
  id: string;
  cover: BibliographyCover | null;
  removed: { reason: string } | null;
  libraryListed: boolean;
  people: { person: ArchiveRecordRef; role: BibliographyRole; /** A record the archive keeps; a member's own profile is theirs to change. */ canChange: boolean }[];
  authorMatches: AuthorMatch[];
}

export interface BibliographyView {
  personId: string;
  slug: string;
  /** Whether this account may add, tie and untie works here. */
  editable: boolean;
  works: BibliographyEditorEntry[];
  max: number;
}

export interface CatalogueHit extends BibliographyDetails {
  cover: BibliographyCover | null;
  id: string;
  /** Already tied to the profile the search is for. */
  tied: boolean;
}

// --- Cleaning ----------------------------------------------------------------------------------

const oneLine = (value: string | null | undefined) => (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
/** A note keeps its line breaks (at most one empty line), not its outer spaces. */
const paragraphs = (value: string | null | undefined) =>
  (value ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** An ISBN without spaces and hyphens, the check character upper case; null when it is no ISBN shape. */
export function cleanIsbn(raw: string): string | null {
  const value = raw.replace(/^isbn(-1[03])?:?/i, '').replace(/[\s-]/g, '').toUpperCase();
  return /^([0-9]{9}[0-9X]|97[89][0-9]{10})$/.test(value) ? value : null;
}

const KINDS = BIBLIOGRAPHY_KINDS as readonly string[];
const ROLES = BIBLIOGRAPHY_ROLES as readonly string[];
const LANGS = new Set(BIBLIOGRAPHY_LANGS);

function cleanRole(raw: string, fields: Record<string, string>): BibliographyRole {
  if (!ROLES.includes(raw)) fields.role = ROLE_MESSAGE;
  return raw as BibliographyRole;
}

/** The details checked and cleaned, or the field errors (`work.<field>` names the field). */
function cleanWork(raw: z.infer<typeof workInput>, fields: Record<string, string>): BibliographyDetails {
  const kind = raw.kind as BibliographyKind;
  if (!KINDS.includes(raw.kind)) fields['work.kind'] = KIND_MESSAGE;
  const title = oneLine(raw.title);
  if (title.length === 0 || title.length > BIBLIOGRAPHY_TITLE_MAX) fields['work.title'] = TITLE_MESSAGE;
  const lang = oneLine(raw.lang) || null;
  if (lang && !LANGS.has(lang)) fields['work.lang'] = LANG_MESSAGE;
  const titleEn = oneLine(raw.titleEn) || null;
  if (titleEn && titleEn.length > BIBLIOGRAPHY_TITLE_MAX) fields['work.titleEn'] = TITLE_EN_MESSAGE;
  const authors = oneLine(raw.authors) || null;
  if (authors && authors.length > BIBLIOGRAPHY_AUTHORS_MAX) fields['work.authors'] = AUTHORS_MESSAGE;
  let year: number | null = null;
  const rawYear = typeof raw.year === 'number' ? String(raw.year) : oneLine(raw.year);
  if (rawYear) {
    year = /^[0-9]{4}$/.test(rawYear) ? Number(rawYear) : NaN;
    if (!(year >= BIBLIOGRAPHY_YEAR_MIN && year <= Math.min(PERSON_YEAR_MAX, new Date().getUTCFullYear() + 1))) fields['work.year'] = YEAR_MESSAGE;
  }
  const container = oneLine(raw.container) || null;
  if (container && container.length > BIBLIOGRAPHY_CONTAINER_MAX) fields['work.container'] = CONTAINER_MESSAGE;
  const rawIsbn = oneLine(raw.isbn);
  const isbn = rawIsbn ? cleanIsbn(rawIsbn) : null;
  if (rawIsbn && !isbn) fields['work.isbn'] = ISBN_MESSAGE;
  const rawUrl = oneLine(raw.url);
  const url = rawUrl ? cleanLinkUrl(rawUrl) : null;
  if (rawUrl && !url) fields['work.url'] = URL_MESSAGE;
  const note = paragraphs(raw.note) || null;
  if (note && note.length > BIBLIOGRAPHY_NOTE_MAX) fields['work.note'] = NOTE_MESSAGE;
  return { kind, title, lang, titleEn, authors, year, container, isbn, url, note };
}

// --- Who may do what ---------------------------------------------------------------------------

const kept = (row: { stewardship: string; claimedBy: string | null }) => row.stewardship !== 'self' && row.claimedBy === null;

export function isArchiveEditor(principal: Principal | null): boolean {
  return hasStaff2FA(principal, ARCHIVE_EDITOR_ROLES);
}

/** The profile, if this account may add and remove works on it: its own, or one the archive keeps. */
async function profileFor(db: Executor, principal: Principal, personId: string, lock = false): Promise<{ id: string; slug: string }> {
  const query = db
    .select({ id: person.id, slug: person.slug, stewardship: person.stewardship, claimedBy: person.claimedByUserId })
    .from(person)
    .where(and(eq(person.id, personId), isNull(person.deletedAt)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new ServiceError('NOT_FOUND', NO_PROFILE);
  if (row.claimedBy === principal.user.id) return row;
  if (kept(row) && (ARCHIVE_EDITOR_ROLES as readonly string[]).includes(principal.user.role)) {
    // An archivist or an administrator: the session must have proved the second factor.
    requireArchiveEditor(principal);
    return row;
  }
  throw new ServiceError('FORBIDDEN', NOT_YOURS);
}

/**
 * Whether this account may change a work's details: the archive's staff always; the account that
 * entered it only while the work is on its own profile (once it takes the work off, a work tied to
 * other profiles is the archive's to correct). `onOwnProfile` is that check, made by the caller.
 */
export const canEditWork = (principal: Principal, createdBy: string | null, onOwnProfile: boolean) => (createdBy === principal.user.id && onOwnProfile) || isArchiveEditor(principal);

/** Whether the work is tied to the profile this account owns. */
export async function onOwnProfile(db: Executor, principal: Principal, entryId: string): Promise<boolean> {
  const rows = await db.execute<{ ok: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM bibliography_person t JOIN person p ON p.id = t.person_id AND p.deleted_at IS NULL
       WHERE t.entry_id = ${entryId}::uuid AND p.claimed_by_user_id = ${principal.user.id}::uuid) AS ok`);
  return rows.rows[0]?.ok === true;
}

// --- Reads -------------------------------------------------------------------------------------

const DETAILS = {
  kind: bibliographyEntry.kind,
  title: bibliographyEntry.title,
  lang: bibliographyEntry.lang,
  titleEn: bibliographyEntry.titleEn,
  authors: bibliographyEntry.authors,
  year: bibliographyEntry.year,
  container: bibliographyEntry.container,
  isbn: bibliographyEntry.isbn,
  url: bibliographyEntry.url,
  note: bibliographyEntry.note,
} as const;

async function editorWorks(db: Executor, principal: Principal, personId: string): Promise<BibliographyEditorEntry[]> {
  const rows = await db
    .select({
      id: bibliographyEntry.id,
      ...DETAILS,
      role: bibliographyPerson.role,
      createdBy: bibliographyEntry.createdByUserId,
      removedReason: bibliographyEntry.removedReason,
      coverSha: bibliographyEntry.coverSha256,
      otherProfiles: sql<number>`(SELECT count(*)::int FROM bibliography_person o WHERE o.entry_id = bibliography_entry.id AND o.person_id <> ${personId}::uuid)`,
    })
    .from(bibliographyPerson)
    .innerJoin(bibliographyEntry, eq(bibliographyEntry.id, bibliographyPerson.entryId))
    .where(eq(bibliographyPerson.personId, personId))
    .orderBy(sql`${bibliographyEntry.year} DESC NULLS LAST`, asc(sql`lower(${bibliographyEntry.title})`), asc(bibliographyEntry.id));
  // On the account's own profile every work is on its own profile; on a record of the archive only
  // the archive's staff edit (canEditWork lets them whatever the second argument).
  const own = await db.select({ id: person.id }).from(person).where(and(eq(person.id, personId), eq(person.claimedByUserId, principal.user.id)));
  const matches = isArchiveEditor(principal) ? await matchAuthors(db, rows.filter((r) => r.removedReason === null)) : null;
  return rows.map(({ createdBy, removedReason, coverSha, ...r }) => ({
    ...r,
    authorMatches: matches?.get(r.id) ?? [],
    cover: bibliographyCoverOf(r.id, coverSha),
    removed: removedReason === null ? null : { reason: removedReason },
    canEdit: removedReason === null && canEditWork(principal, createdBy, own.length > 0),
  }));
}

/** profile.bibliography: the works on the account's own profile. */
export async function myBibliography(principal: Principal | null): Promise<BibliographyView> {
  const p = requireUser(principal);
  const db = getDb();
  const [own] = await db
    .select({ id: person.id, slug: person.slug })
    .from(person)
    .where(and(eq(person.claimedByUserId, p.user.id), isNull(person.deletedAt)));
  if (!own) throw new ServiceError('NOT_FOUND', 'You have no profile yet. Finish setting up your profile first.');
  return { personId: own.id, slug: own.slug, editable: true, works: await editorWorks(db, p, own.id), max: BIBLIOGRAPHY_PER_PERSON_MAX };
}

/** archiveEditor.bibliography: the works of a record, for the staff who keep the archive. */
export async function archiveBibliography(principal: Principal | null, raw: z.input<typeof archiveBibliographyInput>): Promise<BibliographyView> {
  const p = requireArchiveEditor(principal);
  const parsed = archiveBibliographyInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_PROFILE);
  const db = getDb();
  const [row] = await db
    .select({ id: person.id, slug: person.slug, stewardship: person.stewardship, claimedBy: person.claimedByUserId })
    .from(person)
    .where(and(eq(person.slug, parsed.data.slug), isNull(person.deletedAt)));
  if (!row) throw new ServiceError('NOT_FOUND', NO_PROFILE);
  return { personId: row.id, slug: row.slug, editable: kept(row), works: await editorWorks(db, p, row.id), max: BIBLIOGRAPHY_PER_PERSON_MAX };
}

/** archiveEditor.work: one work of the catalogue, for the staff who keep the archive (ADR 0104). */
export async function archiveWork(principal: Principal | null, raw: z.input<typeof archiveWorkInput>): Promise<ArchiveWorkView> {
  requireArchiveEditor(principal);
  const parsed = archiveWorkInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_WORK);
  const db = getDb();
  const [row] = await db
    .select({ id: bibliographyEntry.id, ...DETAILS, removedReason: bibliographyEntry.removedReason, coverSha: bibliographyEntry.coverSha256, libraryListed: bibliographyEntry.libraryListed })
    .from(bibliographyEntry)
    .where(eq(bibliographyEntry.id, parsed.data.entryId));
  if (!row) throw new ServiceError('NOT_FOUND', NO_WORK);
  const { removedReason, coverSha, ...details } = row;
  const ties = await db
    .select({ personId: bibliographyPerson.personId, role: bibliographyPerson.role, stewardship: person.stewardship, claimedBy: person.claimedByUserId })
    .from(bibliographyPerson)
    .innerJoin(person, and(eq(person.id, bibliographyPerson.personId), isNull(person.deletedAt)))
    .where(eq(bibliographyPerson.entryId, row.id))
    .orderBy(asc(bibliographyPerson.createdAt), asc(bibliographyPerson.id));
  const refs = await refsOf(
    db,
    ties.map((t) => t.personId),
  );
  return {
    ...details,
    cover: bibliographyCoverOf(row.id, coverSha),
    removed: removedReason === null ? null : { reason: removedReason },
    people: ties.flatMap((t) => {
      const ref = refs.get(t.personId);
      return ref ? [{ person: ref, role: t.role, canChange: kept(t) }] : [];
    }),
    authorMatches: removedReason === null ? ((await matchAuthors(db, [row])).get(row.id) ?? []) : [],
  };
}

/** bibliography.search: works of the catalogue whose title, English title or authors hold the words (10 at most, not removed). */
export async function searchBibliography(principal: Principal | null, raw: z.input<typeof searchBibliographyInput>): Promise<{ hits: CatalogueHit[] }> {
  const p = requireUser(principal);
  const parsed = searchBibliographyInput.safeParse(raw);
  if (!parsed.success) return { hits: [] };
  const words = oneLine(parsed.data.q)
    .toLowerCase()
    .split(' ')
    .filter((w) => w.length > 0)
    .slice(0, 6);
  if (words.join('').length < 2) return { hits: [] };
  const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const each = words.map((w) => sql`(lower(${bibliographyEntry.title}) LIKE ${like(w)} OR lower(coalesce(${bibliographyEntry.titleEn}, '')) LIKE ${like(w)} OR lower(coalesce(${bibliographyEntry.authors}, '')) LIKE ${like(w)} OR coalesce(${bibliographyEntry.isbn}, '') = ${w.replace(/[\s-]/g, '').toUpperCase()})`);
  const db = getDb();
  // `tied` answers only for a profile this account may change (its own, or for the archive a record no account owns).
  let personId: string | null = null;
  if (parsed.data.personId) {
    try {
      personId = (await profileFor(db, p, parsed.data.personId)).id;
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
    }
  }
  // The archive's staff see the whole catalogue; anyone else a work only while it is on a public
  // profile or on the account's own (a work only on hidden profiles stays out of sight).
  const visible = isArchiveEditor(p)
    ? sql`true`
    : sql`(bibliography_entry.library_listed OR EXISTS (SELECT 1 FROM bibliography_person v
                   WHERE v.entry_id = bibliography_entry.id
                     AND (v.person_id IN (SELECT id FROM v_public_person)
                          OR v.person_id IN (SELECT id FROM person WHERE claimed_by_user_id = ${p.user.id}::uuid AND deleted_at IS NULL))))`;
  const rows = await db
    .select({
      id: bibliographyEntry.id,
      ...DETAILS,
      tied: personId
        ? sql<boolean>`EXISTS (SELECT 1 FROM bibliography_person t WHERE t.entry_id = bibliography_entry.id AND t.person_id = ${personId}::uuid)`
        : sql<boolean>`false`,
      coverSha: bibliographyEntry.coverSha256,
    })
    .from(bibliographyEntry)
    .where(and(isNull(bibliographyEntry.removedAt), visible, ...each))
    .orderBy(asc(sql`lower(${bibliographyEntry.title})`), sql`${bibliographyEntry.year} DESC NULLS LAST`, asc(bibliographyEntry.id))
    .limit(10);
  return { hits: rows.map(({ coverSha, ...r }) => ({ ...r, cover: bibliographyCoverOf(r.id, coverSha) })) };
}

async function cachedProfileBibliography(slugValue: string): Promise<ProfileBibliographyDto | null> {
  'use cache';
  cacheLife('minutes');
  const db = getDb();
  const found = await db.execute<{ id: string }>(sql`SELECT id FROM v_public_person WHERE slug = ${slugValue} LIMIT 1`);
  const me = found.rows[0];
  if (!me) return null;
  const rows = await db.execute<{
    id: string;
    role: BibliographyRole;
    kind: BibliographyKind;
    title: string;
    lang: string | null;
    title_en: string | null;
    authors: string | null;
    year: number | null;
    container: string | null;
    isbn: string | null;
    url: string | null;
    note: string | null;
    cover_sha256: string | null;
  }>(sql`
    SELECT w.id, t.role, w.kind, w.title, w.lang, w.title_en, w.authors, w.year, w.container, w.isbn, w.url, w.note, w.cover_sha256
      FROM bibliography_person t
      JOIN bibliography_entry w ON w.id = t.entry_id AND w.removed_at IS NULL
     WHERE t.person_id = ${me.id}::uuid
     ORDER BY w.year DESC NULLS LAST, lower(w.title), w.id`);
  const ids = rows.rows.map((r) => r.id);
  // The other public people of each work (v_public_person: shown, not taken down).
  const others = ids.length
    ? await db.execute<{ entry_id: string; id: string; slug: string; display_name: string; role: BibliographyRole }>(sql`
        SELECT t.entry_id, o.id, o.slug, o.display_name, t.role
          FROM bibliography_person t
          JOIN v_public_person o ON o.id = t.person_id
         WHERE t.entry_id IN (${sql.join(
           ids.map((id) => sql`${id}::uuid`),
           sql`, `,
         )}) AND t.person_id <> ${me.id}::uuid
         ORDER BY o.display_name, o.slug`)
    : { rows: [] };
  tagCacheEntry([personTag(me.id), ...others.rows.map((r) => personTag(r.id))]);
  const byWork = new Map<string, { slug: string; displayName: string; role: BibliographyRole }[]>();
  for (const o of others.rows) {
    const list = byWork.get(o.entry_id) ?? [];
    list.push({ slug: o.slug, displayName: o.display_name, role: o.role });
    byWork.set(o.entry_id, list);
  }
  return toPublicProfileBibliography({
    works: rows.rows.map((r) => ({
      id: r.id,
      role: r.role,
      kind: r.kind,
      title: r.title,
      lang: r.lang,
      titleEn: r.title_en,
      authors: r.authors,
      year: r.year,
      container: r.container,
      isbn: r.isbn,
      url: r.url,
      note: r.note,
      cover: bibliographyCoverOf(r.id, r.cover_sha256),
      people: byWork.get(r.id) ?? [],
    })),
  });
}

/** people.bibliography: the books and articles tied to a public person; NOT_FOUND for anyone not public. */
export async function profileBibliography(_principal: Principal | null, raw: z.input<typeof profileBibliographyInput>): Promise<ProfileBibliographyDto> {
  const parsed = profileBibliographyInput.safeParse(raw);
  if (!parsed.success || !new RegExp(SLUG_PATTERN).test(parsed.data.slug)) throw new ServiceError('NOT_FOUND', 'No such person.');
  const answer = await cachedProfileBibliography(parsed.data.slug);
  if (!answer) throw new ServiceError('NOT_FOUND', 'No such person.');
  return answer;
}

/** The words of a search: lower case, at most six, empty when they hold fewer than two letters. */
function searchWords(q: string): string[] {
  const words = oneLine(q)
    .toLowerCase()
    .split(' ')
    .filter((w) => w.length > 0)
    .slice(0, 6);
  return words.join('').length < 2 ? [] : words;
}

const likeOf = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

async function cachedLibrary(words: string[], kind: BibliographyKind | null, lang: string | null, page: number): Promise<LibraryDto> {
  'use cache';
  cacheLife('minutes');
  const db = getDb();
  // A work is in the library while it is not removed and at least one public person is tied to it, or
  // the archive entered it in the library itself (ADR 0104).
  const conditions = [
    sql`w.removed_at IS NULL`,
    sql`(w.library_listed OR EXISTS (SELECT 1 FROM bibliography_person t JOIN v_public_person v ON v.id = t.person_id WHERE t.entry_id = w.id))`,
    ...words.map(
      (word) =>
        sql`(lower(w.title) LIKE ${likeOf(word)} OR lower(coalesce(w.title_en, '')) LIKE ${likeOf(word)} OR lower(coalesce(w.authors, '')) LIKE ${likeOf(word)} OR lower(coalesce(w.container, '')) LIKE ${likeOf(word)} OR coalesce(w.isbn, '') = ${word.replace(/[\s-]/g, '').toUpperCase()} OR coalesce(w.year::text, '') = ${word})`,
    ),
  ];
  const filtered = [...conditions, ...(kind ? [sql`w.kind = ${kind}`] : []), ...(lang ? [sql`w.lang = ${lang}`] : [])];
  const where = sql.join(filtered, sql` AND `);
  const [counted, rows, langs] = await Promise.all([
    db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM bibliography_entry w WHERE ${where}`),
    db.execute<{
      id: string;
      kind: BibliographyKind;
      title: string;
      lang: string | null;
      title_en: string | null;
      authors: string | null;
      year: number | null;
      container: string | null;
      isbn: string | null;
      url: string | null;
      note: string | null;
      cover_sha256: string | null;
    }>(sql`
      SELECT w.id, w.kind, w.title, w.lang, w.title_en, w.authors, w.year, w.container, w.isbn, w.url, w.note, w.cover_sha256
        FROM bibliography_entry w
       WHERE ${where}
       ORDER BY w.year DESC NULLS LAST, lower(w.title), w.id
       LIMIT ${LIBRARY_PAGE_SIZE} OFFSET ${(page - 1) * LIBRARY_PAGE_SIZE}`),
    db.execute<{ lang: string }>(sql`SELECT DISTINCT w.lang FROM bibliography_entry w WHERE ${sql.join(conditions.slice(0, 2), sql` AND `)} AND w.lang IS NOT NULL ORDER BY w.lang`),
  ]);
  const ids = rows.rows.map((r) => r.id);
  const people = ids.length
    ? await db.execute<{ entry_id: string; id: string; slug: string; display_name: string; role: BibliographyRole }>(sql`
        SELECT t.entry_id, o.id, o.slug, o.display_name, t.role
          FROM bibliography_person t
          JOIN v_public_person o ON o.id = t.person_id
         WHERE t.entry_id IN (${sql.join(
           ids.map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
         ORDER BY t.role, o.display_name, o.slug`)
    : { rows: [] };
  tagCacheEntry([LIBRARY_TAG, ...people.rows.map((r) => personTag(r.id))]);
  const byWork = new Map<string, { slug: string; displayName: string; role: BibliographyRole }[]>();
  for (const o of people.rows) {
    const list = byWork.get(o.entry_id) ?? [];
    list.push({ slug: o.slug, displayName: o.display_name, role: o.role });
    byWork.set(o.entry_id, list);
  }
  return toPublicLibrary({
    works: rows.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      lang: r.lang,
      titleEn: r.title_en,
      authors: r.authors,
      year: r.year,
      container: r.container,
      isbn: r.isbn,
      url: r.url,
      note: r.note,
      cover: bibliographyCoverOf(r.id, r.cover_sha256),
      people: byWork.get(r.id) ?? [],
    })),
    total: counted.rows[0]?.n ?? 0,
    page,
    pageSize: LIBRARY_PAGE_SIZE,
    langs: langs.rows.map((r) => r.lang),
  });
}

/**
 * library.list: one page of the public library, every work of the catalogue on a public profile,
 * the newest first; words search the title, English title, authors, publisher or journal, ISBN
 * and year; a kind or a language narrows it. An unknown kind or language, or a page past the end,
 * is read as none (all works, the first page).
 */
export async function libraryCatalogue(_principal: Principal | null, raw: z.input<typeof libraryInput>): Promise<LibraryDto> {
  const parsed = libraryInput.safeParse(raw ?? {});
  const input = parsed.success ? parsed.data : {};
  const kind = (BIBLIOGRAPHY_KINDS as readonly string[]).includes(input.kind ?? '') ? (input.kind as BibliographyKind) : null;
  const lang = BIBLIOGRAPHY_LANGS.includes(input.lang ?? '') ? input.lang! : null;
  const page = input.page && input.page >= 1 && input.page <= 1000 ? input.page : 1;
  return cachedLibrary(searchWords(input.q ?? ''), kind, lang, page);
}

// --- Changes -----------------------------------------------------------------------------------

/** The people a work is tied to, for the cache tags of their profiles. */
async function tiedPeople(db: Executor, entryId: string): Promise<string[]> {
  const rows = await db.select({ personId: bibliographyPerson.personId }).from(bibliographyPerson).where(eq(bibliographyPerson.entryId, entryId));
  return rows.map((r) => r.personId);
}

async function countOn(db: Executor, personId: string): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(bibliographyPerson).where(eq(bibliographyPerson.personId, personId));
  return row?.n ?? 0;
}

/** bibliography.add: a new work of the catalogue, tied to one profile, or (the archive's staff) entered in the Library itself. */
export async function addBibliographyEntry(principal: Principal | null, raw: z.input<typeof addBibliographyInput>, meta: RequestMeta): Promise<{ id: string }> {
  const p = requireUser(principal);
  const parsed = addBibliographyInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'personId')) throw new ServiceError('NOT_FOUND', NO_PROFILE);
    throw new ServiceError('BAD_REQUEST', CHECK, { form: CHECK });
  }
  const personId = parsed.data.personId ?? null;
  if (personId === null) requireArchiveEditor(p);
  const fields: Record<string, string> = {};
  const role = personId === null ? null : cleanRole(parsed.data.role ?? '', fields);
  const work = cleanWork(parsed.data.work, fields);
  if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const profile = personId === null ? null : await profileFor(tx, p, personId, true);
    if (profile && (await countOn(tx, profile.id)) >= BIBLIOGRAPHY_PER_PERSON_MAX) throw new ServiceError('CONFLICT', TOO_MANY, { form: TOO_MANY });
    if (!parsed.data.allowDuplicate) {
      const [same] = await tx
        .select({ id: bibliographyEntry.id })
        .from(bibliographyEntry)
        .where(and(isNull(bibliographyEntry.removedAt), sql`lower(${bibliographyEntry.title}) = lower(${work.title})`, work.year === null ? isNull(bibliographyEntry.year) : eq(bibliographyEntry.year, work.year)))
        .limit(1);
      if (same) throw new ServiceError('CONFLICT', DUPLICATE, { 'work.title': DUPLICATE });
    }
    const [created] = await tx
      .insert(bibliographyEntry)
      .values({ ...work, createdByUserId: p.user.id, libraryListed: profile === null })
      .returning({ id: bibliographyEntry.id });
    if (profile && role) await tx.insert(bibliographyPerson).values({ entryId: created!.id, personId: profile.id, role, addedByUserId: p.user.id });
    await writeAudit(tx, {
      action: 'bibliography.add',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
      subjectType: 'bibliography_entry',
      subjectId: created!.id,
      before: null,
      after: { personId: profile?.id ?? null, role, kind: work.kind },
    });
    return { id: created!.id, personId: profile?.id ?? null };
  });
  invalidatePublic([LIBRARY_TAG, ...(result.personId ? [personTag(result.personId)] : [])], 'procedure');
  return { id: result.id };
}

/** bibliography.update: a work's details, for the account that entered it or the archive's staff. */
export async function updateBibliographyEntry(principal: Principal | null, raw: z.input<typeof updateBibliographyInput>, meta: RequestMeta): Promise<{ id: string; changed: boolean }> {
  const p = requireUser(principal);
  const parsed = updateBibliographyInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'entryId')) throw new ServiceError('NOT_FOUND', NO_WORK);
    throw new ServiceError('BAD_REQUEST', CHECK, { form: CHECK });
  }
  const listed = parsed.data.libraryListed;
  if (listed !== undefined) requireArchiveEditor(p);
  const fields: Record<string, string> = {};
  const work = cleanWork(parsed.data.work, fields);
  if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: bibliographyEntry.id, ...DETAILS, createdBy: bibliographyEntry.createdByUserId, removedAt: bibliographyEntry.removedAt, libraryListed: bibliographyEntry.libraryListed })
      .from(bibliographyEntry)
      .where(eq(bibliographyEntry.id, parsed.data.entryId))
      .for('update');
    if (!row) throw new ServiceError('NOT_FOUND', NO_WORK);
    if (row.removedAt) throw new ServiceError('CONFLICT', REMOVED, { form: REMOVED });
    if (!canEditWork(p, row.createdBy, row.createdBy === p.user.id && (await onOwnProfile(tx, p, row.id)))) throw new ServiceError('FORBIDDEN', NOT_EDITABLE);
    const changedFields: string[] = (Object.keys(work) as (keyof BibliographyDetails)[]).filter((k) => row[k] !== work[k]);
    if (listed !== undefined && listed !== row.libraryListed) changedFields.push('libraryListed');
    if (changedFields.length === 0) return { changed: false, people: [] as string[] };
    await tx.update(bibliographyEntry).set({ ...work, ...(listed === undefined ? {} : { libraryListed: listed }), updatedAt: new Date() }).where(eq(bibliographyEntry.id, row.id));
    await writeAudit(tx, {
      action: 'bibliography.update',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
      subjectType: 'bibliography_entry',
      subjectId: row.id,
      before: null,
      after: { fields: changedFields },
    });
    return { changed: true, people: await tiedPeople(tx, row.id) };
  });
  if (outcome.changed) invalidatePublic([LIBRARY_TAG, ...outcome.people.map(personTag)], 'procedure');
  return { id: parsed.data.entryId, changed: outcome.changed };
}

/** bibliography.tie: a work of the catalogue on a profile, or a new role for one already there. */
export async function tieBibliographyEntry(principal: Principal | null, raw: z.input<typeof tieBibliographyInput>, meta: RequestMeta): Promise<{ id: string; changed: boolean }> {
  const p = requireUser(principal);
  const parsed = tieBibliographyInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'personId')) throw new ServiceError('NOT_FOUND', NO_PROFILE);
    throw new ServiceError('NOT_FOUND', NO_WORK);
  }
  const fields: Record<string, string> = {};
  const role = cleanRole(parsed.data.role, fields);
  if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', ROLE_MESSAGE, fields);
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const profile = await profileFor(tx, p, parsed.data.personId, true);
    const [work] = await tx.select({ id: bibliographyEntry.id, removedAt: bibliographyEntry.removedAt }).from(bibliographyEntry).where(eq(bibliographyEntry.id, parsed.data.entryId));
    if (!work) throw new ServiceError('NOT_FOUND', NO_WORK);
    const [tie] = await tx
      .select({ id: bibliographyPerson.id, role: bibliographyPerson.role })
      .from(bibliographyPerson)
      .where(and(eq(bibliographyPerson.entryId, work.id), eq(bibliographyPerson.personId, profile.id)));
    if (tie?.role === role) return { changed: false, people: [] as string[] };
    if (work.removedAt) throw new ServiceError('CONFLICT', REMOVED, { form: REMOVED });
    if (tie) {
      await tx.update(bibliographyPerson).set({ role, updatedAt: new Date() }).where(eq(bibliographyPerson.id, tie.id));
    } else {
      if ((await countOn(tx, profile.id)) >= BIBLIOGRAPHY_PER_PERSON_MAX) throw new ServiceError('CONFLICT', TOO_MANY, { form: TOO_MANY });
      await tx.insert(bibliographyPerson).values({ entryId: work.id, personId: profile.id, role, addedByUserId: p.user.id });
    }
    await writeAudit(tx, {
      action: 'bibliography.tie',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
      subjectType: 'bibliography_entry',
      subjectId: work.id,
      before: tie ? { personId: profile.id, role: tie.role } : null,
      after: { personId: profile.id, role },
    });
    // Every profile of the work lists the others ("Also on the profiles of"): all of them change.
    return { changed: true, people: [profile.id, ...(await tiedPeople(tx, work.id))] };
  });
  if (outcome.changed) invalidatePublic([LIBRARY_TAG, ...outcome.people.map(personTag)], 'procedure');
  return { id: parsed.data.entryId, changed: outcome.changed };
}

/** bibliography.untie: a work off one profile; the work stays in the catalogue. */
export async function untieBibliographyEntry(principal: Principal | null, raw: z.input<typeof untieBibliographyInput>, meta: RequestMeta): Promise<{ id: string; changed: boolean }> {
  const p = requireUser(principal);
  const parsed = untieBibliographyInput.safeParse(raw);
  if (!parsed.success) {
    if (parsed.error.issues.some((i) => i.path[0] === 'personId')) throw new ServiceError('NOT_FOUND', NO_PROFILE);
    throw new ServiceError('NOT_FOUND', NO_WORK);
  }
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const profile = await profileFor(tx, p, parsed.data.personId, true);
    const gone = await tx
      .delete(bibliographyPerson)
      .where(and(eq(bibliographyPerson.entryId, parsed.data.entryId), eq(bibliographyPerson.personId, profile.id)))
      .returning({ role: bibliographyPerson.role });
    if (gone.length === 0) return { changed: false, people: [] as string[] };
    await writeAudit(tx, {
      action: 'bibliography.untie',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
      subjectType: 'bibliography_entry',
      subjectId: parsed.data.entryId,
      before: { personId: profile.id, role: gone[0]!.role },
      after: null,
    });
    return { changed: true, people: [profile.id, ...(await tiedPeople(tx, parsed.data.entryId))] };
  });
  if (outcome.changed) invalidatePublic([LIBRARY_TAG, ...outcome.people.map(personTag)], 'procedure');
  return { id: parsed.data.entryId, changed: outcome.changed };
}

/** bibliography.remove: staff with a verified second factor take a work off every public page, with a reason. */
export async function removeBibliographyEntry(principal: Principal | null, raw: z.input<typeof removeBibliographyInput>, meta: RequestMeta): Promise<{ id: string; removed: boolean }> {
  const p = requireStaff2FA(principal);
  const parsed = removeBibliographyInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_WORK);
  const reason = parsed.data.reason.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (reason.length === 0 || reason.length > 1000) throw new ServiceError('BAD_REQUEST', REASON_MESSAGE, { reason: REASON_MESSAGE });
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: bibliographyEntry.id, createdBy: bibliographyEntry.createdByUserId, removedAt: bibliographyEntry.removedAt })
      .from(bibliographyEntry)
      .where(eq(bibliographyEntry.id, parsed.data.entryId))
      .for('update');
    if (!row) throw new ServiceError('NOT_FOUND', NO_WORK);
    if (row.removedAt) return { removed: false, people: [] as string[] };
    const now = new Date();
    await tx.update(bibliographyEntry).set({ removedAt: now, removedByUserId: p.user.id, removedReason: reason, updatedAt: now }).where(eq(bibliographyEntry.id, row.id));
    await writeAudit(tx, {
      action: 'bibliography.remove',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
      subjectType: 'bibliography_entry',
      subjectId: row.id,
      before: { removed: false },
      after: { removed: true },
      reason,
    });
    if (row.createdBy && row.createdBy !== p.user.id) await notify(tx, row.createdBy, 'content.removed', { content: 'bibliography_entry', reason }, { key: `content.removed:bibliography_entry:${row.id}` });
    return { removed: true, people: await tiedPeople(tx, row.id) };
  });
  if (outcome.removed) invalidatePublic([LIBRARY_TAG, ...outcome.people.map(personTag)], 'procedure');
  return { id: parsed.data.entryId, removed: outcome.removed };
}

/** For a merge of two archive records (archive-merge.ts): the works of `fromId` move to `intoId`; one both have stays once. */
export async function moveBibliographyTies(tx: Executor, fromId: string, intoId: string): Promise<number> {
  const both = await tx
    .select({ entryId: bibliographyPerson.entryId })
    .from(bibliographyPerson)
    .where(and(eq(bibliographyPerson.personId, intoId), inArray(bibliographyPerson.entryId, tx.select({ id: bibliographyPerson.entryId }).from(bibliographyPerson).where(eq(bibliographyPerson.personId, fromId)))));
  if (both.length > 0) {
    await tx.delete(bibliographyPerson).where(
      and(
        eq(bibliographyPerson.personId, fromId),
        inArray(
          bibliographyPerson.entryId,
          both.map((b) => b.entryId),
        ),
      ),
    );
  }
  const moved = await tx.update(bibliographyPerson).set({ personId: intoId, updatedAt: new Date() }).where(eq(bibliographyPerson.personId, fromId)).returning({ id: bibliographyPerson.id });
  return moved.length;
}

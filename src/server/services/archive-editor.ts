// The archive editor (milestone M26, docs/adr/0034-archive-editor.md; plan §6.6, §6.7): staff who
// keep the archive create the lineages, the records of historical teachers and the verified links
// between them, each with its source. Before M26 a lineage existed only in the demo data and a
// historical record only through a student's claim (historical.ts), so a clean database could not
// be given its roots.
//
//   archiveEditor.lineages       every lineage, with its root and how many links it has
//   archiveEditor.lineage        one lineage with all its links entered or confirmed
//   archiveEditor.createLineage  a new lineage: a name in Latin letters, a description, a root
//   archiveEditor.updateLineage  rename it, change the description or the root
//   archiveEditor.search         records by any spelling of a name, public or not (for the pickers)
//   archiveEditor.createRecord   a historical record: names in every script, life status, biography
//   archiveEditor.addLink        teacher → student in a lineage, verified on the archivist's source
//   archiveEditor.endLink        end a link entered here by mistake (revoked, with a reason)
//   archiveEditor.editLink       correct a link's years or source in place, with a reason
//
// Who: an archivist or an administrator whose session proved the second factor (ARCHIVE_EDITOR_ROLES;
// the owner's decision for M26, which also opens the archival edit of review.ts to administrators).
//
// The rules a link keeps (the same as a verified historical claim, review.ts):
//   - both ends are records kept by the platform or unclaimed: a member's own links are confirmed by
//     their teacher (M09) or by a claim with evidence (M10a), never entered for them here;
//   - verification_path committee_review, status verified, confirmed by this staff member; the
//     source is required (teaching_relationship.source_note, staff only) and evidence is optional;
//   - the global verify lock, the cycle check and the duplicate check of an approval (plan §6.3);
//   - both people are published where publication.ts allows it: a record whose life status is
//     unknown is treated as living and stays hidden (DEFAULT D03 and the owner's decision of
//     2026-11-14), so the link is public only once both ends are;
//   - relationship_event (null → verified) with the idempotency key, an audit row with the evidence
//     ids, lineage.recompute queued, and the public cache of both people dropped.
//
// Logs and audit rows carry ids, codes and lengths, never a name, a biography or a source text
// (plan §6.4). The reason of a lineage or record change is kept in the audit row, as for the
// archival edit.

import { eraLine } from '@/lib/era-line';
import { randomBytes } from 'node:crypto';

import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import { requireStaff2FA } from '../auth/guards';
import type { Principal, StaffRole } from '../auth/principal';
import { EXPLORE_START_TAG, invalidatePublic, lineageTag, personTag } from '../cache';
import { getDb } from '../db';
import { uuidv7 } from '../db/ids';
import { evidenceLink, lineage, livingRecordConsent, partTeaching, person, personBio, personName, teachingRelationship, trainingPeriod, unknownTeacher } from '../db/schema';
import { EVIDENCE_MAX_FILES_PER_CASE, LINK_CERTAINTIES, LIVING_CONSENT_GIVERS, LIVING_CONSENT_NOTE_MAX, PART_TAUGHT_MAX, PERSON_ERA_MAX, PUBLIC_RELATIONSHIP_STATUSES, PUBLIC_SOURCE_MAX } from '../db/schema/common';
import type { Executor } from '../entitlements/access';
import { enqueue, type Transaction } from '../jobs/outbox';
import { QUEUE } from '../jobs/queues';
import { foldLatin } from '../search/keys';
import { writePersonKeys } from '../search/store';
import type { RequestMeta } from './context';
import { ARCHIVAL_EVIDENCE_MESSAGE, CLAIM_EVIDENCE_MESSAGE } from './evidence';
import { ServiceError } from './errors';
import { cleanName, isJyutping, isLatinName, isPinyin, matchesScript, NAME_MAX_LENGTH, ORIGINAL_SCRIPTS, originalScript, slugFromName } from './names';
import { ARCHIVE_BIO_MAX_LENGTH } from './profile';
import { queueRecomputeForPerson } from './lineage-membership';
import { bothPublic, publishPeople } from './publication';
import { closesCycle, idempotencyKey, isKeyConflict, keyReused, markVerified, publicTags, recordEvent, replayOf, rowById, VERIFY_LOCK, writePeriods } from './relationships';

/** M26 (owner decision): the roles that keep the archive: create, link and edit records. */
export const ARCHIVE_EDITOR_ROLES: readonly StaffRole[] = ['archivist', 'admin'];
export const ARCHIVE_EDITOR_ONLY = 'Only an archivist or an administrator keeps the archive.';

export const LINEAGE_NAME_MAX = 120;
export const LINEAGE_DESCRIPTION_MAX = 2000;
export const SOURCE_MAX = 2000;
export const ARCHIVE_REASON_MAX = 2000;
/** The earliest year of a training period entered here (Wing Chun's recorded history is older than 1900). */
export const ARCHIVE_EARLIEST_YEAR = 1600;
/** ADR 0093: the audit reason of a record created without one. */
export const CREATED_REASON = 'New archive record.';
/** ADR 0098: the refusal of a living person's record without a recorded consent. */
export const LIVING_CONSENT_REQUIRED = 'A living person is recorded with their consent, their family’s, or at an administrator’s discretion. Choose the basis.';
/** ADR 0099: the basis "at an administrator's discretion" is an administrator's alone. */
export const ADMIN_DISCRETION_ONLY = 'Only an administrator records a living person at their own discretion. Choose who agreed.';
/** ADR 0099: the refusal of the administrator-only basis for anyone else, or null. */
export function livingBasisRefusal(p: Principal, consentBy: string | null): string | null {
  return consentBy === 'admin' && p.user.role !== 'admin' ? ADMIN_DISCRETION_ONLY : null;
}
const CREATED_WITH_LINK_REASON = 'New archive record, created with its first link.';
const SEARCH_LIMIT = 20;
const LINKS_LIMIT = 500;

/** editLink on a link that is not the archive's own (see archiveKeepsLink). */
export const MEMBER_LINK_EDIT =
  'This link belongs to a member: it involves a member’s own record or was approved by their teacher. Members’ own links change through their review flow (the member edits the request and their teacher confirms it, or they send a claim with evidence); they are not edited here.';
export const NOT_VERIFIED_EDIT = 'Only a verified link is edited here. A link in arbitration is decided there first, and an ended link keeps its record as it was.';

const MEMBER_LINK = 'This is a member’s own record. Their teachers confirm their links, or they send a claim with evidence; links are not entered for them here.';
const NO_LINEAGE = 'No such lineage.';
const NO_RECORD = 'No record has this name or address. Check the spelling, or create the record first.';
/** The same for the link form, which can create the record itself (ADR 0093). */
const NO_RECORD_LINK = 'No record has this name or address. Check the spelling; for a new name, tick “Create the record when a name is not in the archive yet” below.';
const NOT_DECEASED_PUBLISH = 'Only the record of a person who has died, or of a living person whose consent is recorded, is shown on the public pages before a link. A record whose life status is not known is treated as living and stays hidden.';
export const DUPLICATE_NAME = 'A record with this name exists already, at the address {address}. Open it from People & records, or tick “This is another person with the same name” to create a second record.';
const NO_RECORD_ADDRESS = 'This reads as a record address, and no record has it. Check the address, or write the name as it should appear on the record.';
const NEW_NAME_NOT_LATIN = 'A new record is created from a name in Latin letters. Write the name in Latin letters here, or create the record first.';
/** The cycle refusal in the editor's words (relationships.ts words it for a member, as "you"). */
export const ARCHIVE_CYCLE_MESSAGE =
  'This would create a cycle: the teacher is already recorded below the student in this lineage, as their student or their student’s student. If they taught only a part, such as the long pole, name it in Part taught.';
/** ADR 0095: a part of the system is recorded on a source alone; files stay with whole-system links. */
export const PART_NO_EVIDENCE = 'A part of the system is recorded with its source only. Remove the files, or leave Part taught empty.';
export const PART_DUPLICATE = 'This part is already recorded for these two people.';
const SAME_NAME = 'More than one record has this name. Enter the address of the one you mean: People & records shows it under the name.';
const CHECK = 'Check the highlighted fields.';
export const COMMON_ROOTS_LINK = 'This link is kept in the common roots already. Every lineage shares it from there; it is not recorded twice.';

// --- Input -------------------------------------------------------------------------------------

const text = (max: number) =>
  z
    .string()
    .max(max * 2, { error: `Use at most ${max} characters.` })
    .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
    .nullish()
    .transform((s) => (s ? s : null));

const oneLine = (max: number) =>
  z
    .string()
    .max(max * 2, { error: `Use at most ${max} characters.` })
    .transform((s) => cleanName(s))
    .nullish()
    .transform((s) => (s ? s : null));

/**
 * A record named in a form: its address (slug, or a pasted /people/<slug> link) or its name in any
 * spelling (owner feedback 2026-12-11: typed names were refused). resolveRecord finds it.
 */
const slugRef = z
  .string()
  .max(400)
  .transform((s) => s.normalize('NFC').replace(/\s+/g, ' ').trim())
  .nullish()
  .transform((s) => (s ? s : null));

const year = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => (v === null || v === undefined || v === '' ? null : Number(v)));

/** Walkthrough 2026-12-11 (ADR 0093): other Latin spellings of a record's name ("Also known as"). */
export const ARCHIVE_ALIASES_MAX = 6;
const cleanAliases = (list: string[]) => [...new Set(list.map((s) => cleanName(s)).filter((s) => s.length > 0))];
const aliasList = z.array(z.string().max(NAME_MAX_LENGTH * 2)).max(60);
export const aliasesField = aliasList.default([]).transform(cleanAliases);
/** For an edit: a list that is left out stays undefined ("leave the spellings as they are"). */
export const keptAliasesField = aliasList.transform(cleanAliases).optional();
export const recordYearField = year;

/** The fields a record's create and edit forms share (ADR 0093): other spellings and the years. */
export function checkRecordExtras(
  input: { primaryName: string | null; aliases: string[]; birthYear: number | null; deathYear: number | null; lifeStatus: string },
  issue: (path: string, message: string) => void,
  aliasesMax = ARCHIVE_ALIASES_MAX,
) {
  if (input.aliases.length > aliasesMax) issue('aliases', `Write at most ${ARCHIVE_ALIASES_MAX} other spellings.`);
  else if (input.aliases.some((a) => a.length > NAME_MAX_LENGTH || !isLatinName(a))) issue('aliases', 'Write the other spellings in Latin letters, one on each line.');
  else if (input.primaryName && input.aliases.some((a) => a.toLowerCase() === input.primaryName!.toLowerCase())) issue('aliases', 'One of the other spellings is the same as the name above.');
  const thisYear = new Date().getUTCFullYear();
  for (const field of ['birthYear', 'deathYear'] as const) {
    const value = input[field];
    if (value !== null && (!Number.isInteger(value) || value < ARCHIVE_EARLIEST_YEAR || value > thisYear)) issue(field, `Write a year from ${ARCHIVE_EARLIEST_YEAR} to ${thisYear}, or leave it empty.`);
  }
  if (input.birthYear !== null && input.deathYear !== null && input.deathYear < input.birthYear) issue('deathYear', 'The year of death can’t be before the year of birth.');
  if (input.deathYear !== null && input.lifeStatus !== 'deceased') issue('lifeStatus', 'A year of death means the person has died: choose “Deceased”.');
}

/**
 * Walkthrough 2026-12-11 (ADR 0093): the years alone show that the person has died, so a record
 * whose status is not known becomes "Deceased" on the editor's reason, without a file: born at
 * least OLD_BIRTH_YEARS ago, or died at least OLD_DEATH_YEARS ago.
 */
export const OLD_BIRTH_YEARS = 110;
export const OLD_DEATH_YEARS = 30;
export function yearsShowDeath(birthYear: number | null, deathYear: number | null, thisYear = new Date().getUTCFullYear()): boolean {
  return (birthYear !== null && thisYear - birthYear >= OLD_BIRTH_YEARS) || (deathYear !== null && thisYear - deathYear >= OLD_DEATH_YEARS);
}

function issues(ctx: z.RefinementCtx) {
  return (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
}

function checkReason(reason: string | null, issue: (path: string, message: string) => void) {
  if (!reason) issue('reason', 'Write the reason for this change.');
  else if (reason.length > ARCHIVE_REASON_MAX) issue('reason', `Use at most ${ARCHIVE_REASON_MAX} characters.`);
}

function checkLineageFields(input: { name: string | null; description: string | null }, issue: (path: string, message: string) => void) {
  if (!input.name) issue('name', 'Enter the lineage’s name in Latin letters.');
  else if (input.name.length > LINEAGE_NAME_MAX) issue('name', `Use at most ${LINEAGE_NAME_MAX} characters.`);
  // Latin letters, with the digits and the punctuation a lineage's name may carry ("Line 2", "A & B").
  else if (!isLatinName(input.name.replace(/[0-9(),&]/g, ' ').trim() || input.name)) issue('name', 'Use Latin letters here.');
  if (input.description && input.description.length > LINEAGE_DESCRIPTION_MAX) issue('description', `Use at most ${LINEAGE_DESCRIPTION_MAX} characters.`);
}

export const archiveLineageInput = z.object({ slug: z.string().trim().max(200) });

export const createLineageInput = z
  .object({
    name: oneLine(LINEAGE_NAME_MAX),
    description: text(LINEAGE_DESCRIPTION_MAX),
    /** The address (slug) of the record at the lineage's root; empty when it is not known (DEFAULT D22). */
    rootSlug: slugRef,
    reason: text(ARCHIVE_REASON_MAX),
  })
  .superRefine((input, ctx) => {
    const issue = issues(ctx);
    checkLineageFields(input, issue);
    checkReason(input.reason, issue);
  });
export type CreateLineageInput = z.input<typeof createLineageInput>;

export const updateLineageInput = z
  .object({
    lineageId: z.uuid({ error: NO_LINEAGE }),
    name: oneLine(LINEAGE_NAME_MAX),
    description: text(LINEAGE_DESCRIPTION_MAX),
    rootSlug: slugRef,
    /** Journey review 2026-11-26 (P1-4, ADR 0078): draw this lineage on the home page (at most one). Absent: unchanged. */
    featuredOnHome: z.boolean().optional(),
    /** Journey review P2-10 (ADR 0086): this lineage holds the common roots (at most one). Absent: unchanged. */
    commonRoots: z.boolean().optional(),
    reason: text(ARCHIVE_REASON_MAX),
  })
  .superRefine((input, ctx) => {
    const issue = issues(ctx);
    checkLineageFields(input, issue);
    checkReason(input.reason, issue);
  });
export type UpdateLineageInput = z.input<typeof updateLineageInput>;

export const archiveSearchInput = z.object({ q: z.string().trim().max(200).default('') });

export const createRecordInput = z
  .object({
    primaryName: oneLine(NAME_MAX_LENGTH),
    originalName: oneLine(NAME_MAX_LENGTH),
    originalLang: z
      .string()
      .max(16)
      .nullish()
      .transform((s) => (s ? s : null)),
    jyutping: oneLine(NAME_MAX_LENGTH),
    pinyin: oneLine(NAME_MAX_LENGTH),
    /**
     * Deceased, not known (treated as living and kept hidden until a death is established), or
     * (ADR 0098) living: an elder who will not register, entered with their or their family's consent.
     */
    lifeStatus: z.enum(['deceased', 'unknown', 'living'], { error: 'Choose whether the person has died, is living, or it is not known.' }),
    /** ADR 0098: who agreed that a living person's record is kept and shown, and how (staff only); ADR 0099: or an administrator's discretion. */
    consentBy: z.enum(LIVING_CONSENT_GIVERS).nullish().transform((v) => v ?? null),
    consentNote: text(LIVING_CONSENT_NOTE_MAX),
    bio: text(ARCHIVE_BIO_MAX_LENGTH),
    /** Journey review 2026-11-26 (P1-3, ADR 0077): the era as the public pages say it ("d. 1901"). Optional. */
    era: text(PERSON_ERA_MAX),
    /** ADR 0093: other Latin spellings, and the years of birth and death, each optional. */
    aliases: aliasesField,
    birthYear: recordYearField,
    deathYear: recordYearField,
    /** ADR 0093: optional when a record is created (every later change needs its reason). */
    reason: text(ARCHIVE_REASON_MAX),
    /** Optional: files this staff member uploaded for the record, linked to it. */
    evidenceIds: z.array(z.uuid({ error: ARCHIVAL_EVIDENCE_MESSAGE })).max(EVIDENCE_MAX_FILES_PER_CASE).default([]),
    /**
     * Owner feedback 2026-12-11 (ADR 0092): show the record on the public pages at once, before any
     * of its links. Only a record whose death is recorded is shown; "not known" stays hidden (D03)
     * whatever this says, and the outcome tells the editor so.
     */
    showPublicly: z.boolean().default(false),
    /**
     * Walkthrough 2026-12-11 (ADR 0093): a record with this name exists already, and the editor says
     * this is another person. Without it the create is refused with the existing record's address.
     */
    allowDuplicate: z.boolean().default(false),
  })
  .superRefine((input, ctx) => {
    const issue = issues(ctx);
    if (!input.primaryName) issue('primaryName', 'Enter the name in Latin letters.');
    else if (input.primaryName.length > NAME_MAX_LENGTH) issue('primaryName', `Use at most ${NAME_MAX_LENGTH} characters.`);
    else if (!isLatinName(input.primaryName)) issue('primaryName', 'Use Latin letters here. Add the name in its own script below.');
    if (input.originalName) {
      const script = input.originalLang ? originalScript(input.originalLang) : undefined;
      if (!script) issue('originalLang', 'Choose the script of this name.');
      else if (input.originalName.length > NAME_MAX_LENGTH) issue('originalName', `Use at most ${NAME_MAX_LENGTH} characters.`);
      else if (!matchesScript(input.originalName, script.lang)) issue('originalName', `This name is not written in ${script.label}.`);
    }
    if (input.jyutping && (input.jyutping.length > NAME_MAX_LENGTH || !isJyutping(input.jyutping))) issue('jyutping', 'Write Jyutping in lower case, with optional tone numbers: sou1 zuk1 cing4.');
    if (input.pinyin && (input.pinyin.length > NAME_MAX_LENGTH || !isPinyin(input.pinyin))) issue('pinyin', 'Write pinyin in Latin letters, with tone marks or tone numbers.');
    if (input.bio && input.bio.length > ARCHIVE_BIO_MAX_LENGTH) issue('bio', `Use at most ${ARCHIVE_BIO_MAX_LENGTH} characters.`);
    if (input.era && input.era.length > PERSON_ERA_MAX) issue('era', `Use at most ${PERSON_ERA_MAX} characters.`);
    checkRecordExtras(input, issue);
    if (input.reason && input.reason.length > ARCHIVE_REASON_MAX) issue('reason', `Use at most ${ARCHIVE_REASON_MAX} characters.`);
    // ADR 0098: a living person's record is kept only with their or their family's consent, and
    // without the years or the era of a historical record.
    if (input.lifeStatus === 'living') {
      if (!input.consentBy) issue('consentBy', LIVING_CONSENT_REQUIRED);
      if (!input.consentNote) issue('consentNote', 'Write how and when the consent was given.');
      else if (input.consentNote.length > LIVING_CONSENT_NOTE_MAX) issue('consentNote', `Use at most ${LIVING_CONSENT_NOTE_MAX} characters.`);
      if (input.birthYear !== null) issue('birthYear', 'Leave the years empty for a living person.');
      if (input.era) issue('era', 'Leave the era empty for a living person.');
    }
  });
export type CreateRecordInput = z.input<typeof createRecordInput>;

export const addLinkInput = z
  .object({
    lineageId: z.uuid({ error: 'Choose the lineage.' }),
    teacherSlug: slugRef,
    studentSlug: slugRef,
    /** The years of the training, when known; both empty: the dates are not known. */
    fromYear: year,
    toYear: year,
    /** Required: where the link comes from (a book and page, an interview, a certificate). Staff only. */
    source: text(SOURCE_MAX),
    /** Journey review 2026-11-26 (P1-3, ADR 0077): how sure the record is; shown in words and as the line. */
    certainty: z.enum(LINK_CERTAINTIES, { error: 'Choose how sure the record is.' }).default('documented'),
    /** P1-3: a short public source line ("According to …"); optional. The source above stays staff-only. */
    publicSource: text(PUBLIC_SOURCE_MAX),
    evidenceIds: z.array(z.uuid({ error: ARCHIVAL_EVIDENCE_MESSAGE })).max(EVIDENCE_MAX_FILES_PER_CASE).default([]),
    /**
     * Walkthrough 2026-12-11 (ADR 0093): a teacher or a student named here who has no record yet gets
     * one, in the same step: a historical record of a person who has died, with this name in Latin
     * letters. The editor adds the other details on its record page.
     */
    createMissing: z.boolean().default(false),
    /**
     * Owner decision 2026-12-12 (ADR 0095): what was taught, when it was one part of the system only
     * ("Long pole"). Empty: the whole system, a link of the lineage. A part is kept apart from the
     * lineage (part_teaching): shown on both profiles, never in the tree, so it never closes a cycle.
     */
    taughtPart: oneLine(PART_TAUGHT_MAX),
    idempotencyKey,
  })
  .superRefine((input, ctx) => {
    const issue = issues(ctx);
    if (input.taughtPart && input.taughtPart.length > PART_TAUGHT_MAX) issue('taughtPart', `Use at most ${PART_TAUGHT_MAX} characters.`);
    if (!input.teacherSlug) issue('teacherSlug', 'Choose the teacher.');
    if (!input.studentSlug) issue('studentSlug', 'Choose the student.');
    if (input.teacherSlug && input.teacherSlug === input.studentSlug) issue('studentSlug', 'A person can’t be their own teacher.');
    checkYearsAndSource(input, issue);
  });
export type AddLinkInput = z.input<typeof addLinkInput>;

/** The years and the source of a link, as addLink and editLink take them. */
function checkYearsAndSource(input: { fromYear: number | null; toYear: number | null; source: string | null; publicSource?: string | null }, issue: (path: string, message: string) => void) {
  const thisYear = new Date().getUTCFullYear();
  for (const [field, value] of [
    ['fromYear', input.fromYear],
    ['toYear', input.toYear],
  ] as const) {
    if (value === null) continue;
    if (!Number.isInteger(value) || value < ARCHIVE_EARLIEST_YEAR || value > thisYear) issue(field, `Write a year from ${ARCHIVE_EARLIEST_YEAR} to ${thisYear}, or leave it empty.`);
  }
  if (input.fromYear === null && input.toYear !== null) issue('fromYear', 'Give the year the training started, or leave both years empty.');
  if (input.fromYear !== null && input.toYear !== null && input.toYear < input.fromYear) issue('toYear', 'The end can’t be before the start.');
  if (!input.source) issue('source', 'Write the source: where this training is recorded.');
  else if (input.source.length > SOURCE_MAX) issue('source', `Use at most ${SOURCE_MAX} characters.`);
  if (input.publicSource && input.publicSource.length > PUBLIC_SOURCE_MAX) issue('publicSource', `Use at most ${PUBLIC_SOURCE_MAX} characters.`);
}

export const editLinkInput = z
  .object({
    relationshipId: z.uuid({ error: 'Choose a link.' }),
    /** The years of the training, when known; both empty: the dates are not known. */
    fromYear: year,
    toYear: year,
    /** Required, as for a new link. Staff only. */
    source: text(SOURCE_MAX),
    /** Journey review 2026-11-26 (P1-3, ADR 0077): how sure the record is; shown in words and as the line. */
    certainty: z.enum(LINK_CERTAINTIES, { error: 'Choose how sure the record is.' }).default('documented'),
    /** P1-3: a short public source line ("According to …"); optional. The source above stays staff-only. */
    publicSource: text(PUBLIC_SOURCE_MAX),
    reason: text(ARCHIVE_REASON_MAX),
  })
  .superRefine((input, ctx) => {
    const issue = issues(ctx);
    checkYearsAndSource(input, issue);
    checkReason(input.reason, issue);
  });
export type EditLinkInput = z.input<typeof editLinkInput>;

export const endLinkInput = z
  .object({
    relationshipId: z.uuid({ error: 'Choose a link.' }),
    reason: text(ARCHIVE_REASON_MAX),
    idempotencyKey,
  })
  .superRefine((input, ctx) => checkReason(input.reason, issues(ctx)));
export type EndLinkInput = z.input<typeof endLinkInput>;

// --- Views -------------------------------------------------------------------------------------

export interface ArchiveRecordRef {
  id: string;
  slug: string;
  name: { value: string; lang: string };
  original: { value: string; lang: string } | null;
  kind: 'living' | 'historical';
  lifeStatus: 'living' | 'deceased' | 'unknown';
  stewardship: 'self' | 'platform' | 'unclaimed';
  /** Shown on the public pages now (public and not taken down). */
  shown: boolean;
  /** ADR 0093: the years and the era of a historical record ("1820–1890 · …"), to tell namesakes apart; null without any. */
  dates: string | null;
}

export interface ArchiveLineageSummary {
  id: string;
  slug: string;
  name: string;
  root: ArchiveRecordRef | null;
  /** Links verified or in arbitration. */
  links: number;
  /** Whether the explorer offers it now (a public root with a public link, explore-start.ts). */
  listed: boolean;
}

export interface ArchiveLinkView {
  id: string;
  teacher: ArchiveRecordRef;
  student: ArchiveRecordRef;
  status: 'verified' | 'in_arbitration' | 'revoked';
  /** Public now: verified or in arbitration, and both ends shown. */
  shown: boolean;
  fromYear: number | null;
  toYear: number | null;
  source: string | null;
  /** P1-3 (ADR 0077): how sure the record is (null: a link a teacher confirmed), and the public source line. */
  certainty: 'documented' | 'traditional' | 'disputed' | null;
  publicSource: string | null;
  /** How it was established: entered or confirmed by staff, or approved by the teacher. */
  path: 'committee_review' | 'teacher_approval';
  /** This staff member may end it here (a verified link between two records kept by the platform). */
  endable: boolean;
}

/**
 * Whether the archive editor may end or edit a link: verified, established by staff, and neither end
 * a member's own record. Any other link changes through its own flow (the member's request and their
 * teacher's approval, a claim with evidence, or arbitration).
 */
export function archiveKeepsLink(link: { status: string; path: string; teacher: { stewardship: string }; student: { stewardship: string } }): boolean {
  return link.status === 'verified' && link.path === 'committee_review' && link.teacher.stewardship !== 'self' && link.student.stewardship !== 'self';
}

export interface ArchiveLineageView {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  root: ArchiveRecordRef | null;
  listed: boolean;
  /** P1-4 (ADR 0078): the lineage the home page draws. */
  featuredOnHome: boolean;
  /** P2-10 (ADR 0086): the shared teachers before the branches split. */
  commonRoots: boolean;
  links: ArchiveLinkView[];
}

export interface ArchiveEditorOptions {
  scripts: { lang: string; label: string }[];
  earliestYear: number;
}

/** The scripts of the name forms and the earliest year, for the pages. */
export function archiveEditorOptions(): ArchiveEditorOptions {
  return { scripts: ORIGINAL_SCRIPTS.map((s) => ({ lang: s.lang, label: s.label })), earliestYear: ARCHIVE_EARLIEST_YEAR };
}

// --- Helpers -----------------------------------------------------------------------------------

function editor(principal: Principal | null) {
  const p = requireStaff2FA(principal);
  if (!(ARCHIVE_EDITOR_ROLES as readonly string[]).includes(p.user.role)) throw new ServiceError('FORBIDDEN', ARCHIVE_EDITOR_ONLY);
  return p;
}

/** The same guard for the archive grids service (archive-grids.ts). */
export function requireArchiveEditor(principal: Principal | null) {
  return editor(principal);
}

function fieldErrors(error: z.ZodError): ServiceError {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[String(issue.path[0] ?? 'form')] ??= issue.message;
  return new ServiceError('BAD_REQUEST', CHECK, fields);
}

export async function refsOf(db: Executor, ids: readonly string[]): Promise<Map<string, ArchiveRecordRef>> {
  const out = new Map<string, ArchiveRecordRef>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const people = await db
    .select({
      id: person.id,
      slug: person.slug,
      kind: person.kind,
      lifeStatus: person.lifeStatus,
      stewardship: person.stewardship,
      visibility: person.visibility,
      takenDownAt: person.takenDownAt,
      eraText: person.eraText,
      birthYear: person.birthYear,
      deathYear: person.deathYear,
    })
    .from(person)
    .where(and(inArray(person.id, unique), isNull(person.deletedAt)));
  if (people.length === 0) return out;
  const names = await db
    .select({ personId: personName.personId, value: personName.value, lang: personName.lang, kind: personName.kind, isPrimary: personName.isPrimary })
    .from(personName)
    .where(inArray(personName.personId, people.map((p) => p.id)))
    .orderBy(asc(personName.sortOrder), asc(personName.id));
  for (const p of people) {
    const own = names.filter((n) => n.personId === p.id);
    const primary = own.find((n) => n.isPrimary);
    const original = own.find((n) => !n.isPrimary && n.kind === 'name');
    out.set(p.id, {
      id: p.id,
      slug: p.slug,
      name: primary ? { value: primary.value, lang: primary.lang } : { value: p.slug, lang: 'und-Latn' },
      original: original ? { value: original.value, lang: original.lang } : null,
      kind: p.kind,
      lifeStatus: p.lifeStatus,
      stewardship: p.stewardship,
      shown: p.visibility === 'public' && p.takenDownAt === null,
      dates: p.kind === 'historical' ? eraLine(p.birthYear, p.deathYear, p.eraText) : null,
    });
  }
  return out;
}

/**
 * The record a form names: by its address first (a slug, or the part after /people/ of a pasted
 * link), then by a name in any of its spellings, compared as the search keys compare them (case,
 * diacritics and tone marks ignored for Latin letters; Chinese and Cyrillic as written). Two or
 * more records with that name: the field error lists their addresses, so the editor picks one.
 */
export async function resolveRecord(db: Executor, ref: string, lock = false): Promise<{ record: Awaited<ReturnType<typeof recordBySlug>>; error: string | null }> {
  const pasted = /\/people\/([a-z0-9-]+)/i.exec(ref)?.[1];
  const asSlug = (pasted ?? ref).toLowerCase();
  if (/^[a-z0-9-]+$/.test(asSlug)) {
    const bySlug = await recordBySlug(db, asSlug, lock);
    if (bySlug) return { record: bySlug, error: null };
  }
  const folded = foldLatin(ref);
  const matches = await db.execute<{ slug: string }>(sql`
    SELECT DISTINCT p.slug FROM person p
     WHERE p.deleted_at IS NULL
       AND (EXISTS (SELECT 1 FROM person_name n WHERE n.person_id = p.id AND lower(n.value) = lower(${ref}))
            OR (${folded} <> '' AND EXISTS (SELECT 1 FROM person_name_key k WHERE k.person_id = p.id AND k.key = ${folded})))
     ORDER BY p.slug
     LIMIT 2`);
  const slugs = matches.rows.map((r) => r.slug);
  if (slugs.length === 0) return { record: null, error: NO_RECORD };
  if (slugs.length > 1) return { record: null, error: SAME_NAME };
  return { record: await recordBySlug(db, slugs[0]!, lock), error: null };
}

async function recordBySlug(db: Executor, slug: string, lock = false) {
  const query = db
    .select({ id: person.id, slug: person.slug, stewardship: person.stewardship })
    .from(person)
    .where(and(eq(person.slug, slug), isNull(person.deletedAt)));
  const [row] = lock ? await query.for('update') : await query;
  return row ?? null;
}

/** Whether the explorer offers the lineage (explore-start.ts): a public root with a public link. */
export async function listedLineages(db: Executor, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const result = await db.execute<{ id: string }>(sql`
    SELECT DISTINCT e.lineage_id::text AS id FROM v_public_edge e
      JOIN v_public_person p ON p.id = e.lineage_root_person_id
     WHERE e.lineage_id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})`);
  return new Set(result.rows.map((r) => r.id));
}

/** A lineage slug from its name: lowercase ASCII words, with a number when the name is taken. */
async function lineageSlug(db: Executor, name: string): Promise<string> {
  const base = slugFromName(name, 'x').replace(/-x$/, '').slice(0, 60).replace(/-+$/g, '') || 'lineage';
  const taken = new Set(
    (await db.select({ slug: lineage.slug }).from(lineage).where(or(eq(lineage.slug, base), ilike(lineage.slug, `${base}-%`)))).map((r) => r.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  return `${base}-${randomBytes(4).toString('hex')}`;
}

async function nameTaken(db: Executor, name: string, except?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: lineage.id })
    .from(lineage)
    .where(and(sql`lower(${lineage.name}) = lower(${name})`, isNull(lineage.deletedAt), except ? ne(lineage.id, except) : undefined));
  return Boolean(row);
}

/**
 * The earliest teacher above `personId` in this lineage, following its established links upwards
 * (the first teacher by address where there are several), or `personId` itself when it has none.
 */
async function topTeacher(db: Executor, lineageId: string, personId: string): Promise<string> {
  const result = await db.execute<{ id: string }>(sql`
    WITH RECURSIVE up(id, depth) AS (
      SELECT ${personId}::uuid, 0
      UNION ALL
      SELECT (SELECT r.teacher_person_id FROM teaching_relationship r JOIN person t ON t.id = r.teacher_person_id
               WHERE r.student_person_id = up.id AND r.lineage_id = ${lineageId}::uuid
                 AND r.status IN (${sql.join(PUBLIC_RELATIONSHIP_STATUSES.map((status) => sql`${status}`), sql`, `)})
               ORDER BY t.slug LIMIT 1), up.depth + 1
        FROM up WHERE up.id IS NOT NULL AND up.depth < 60)
    SELECT id::text AS id FROM up WHERE id IS NOT NULL ORDER BY depth DESC LIMIT 1`);
  return result.rows[0]?.id ?? personId;
}

/** The root of a lineage form: a record that exists and is not a member's own. Field error or id. */
async function rootOf(db: Executor, slug: string | null): Promise<{ id: string | null; error: string | null }> {
  if (!slug) return { id: null, error: null };
  const { record, error } = await resolveRecord(db, slug);
  if (!record) return { id: null, error: error ?? NO_RECORD };
  if (record.stewardship === 'self') return { id: null, error: 'A member’s own record is not set as a lineage’s root here. Choose a record kept by the platform.' };
  return { id: record.id, error: null };
}

/** Links the given files (the staff member's own uploads, not part of a claim) to a record or a link. */
async function linkFiles(tx: Transaction, p: Principal, subject: { personId: string } | { relationshipId: string }, fileIds: readonly string[], note: string): Promise<string | null> {
  const ids = [...new Set(fileIds)];
  if (ids.length === 0) return null;
  const own = await tx.execute<{ id: string }>(sql`
    SELECT f.id::text AS id FROM evidence_file f
     WHERE f.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )}) AND f.uploaded_by_user_id = ${p.user.id}::uuid AND f.deleted_at IS NULL
     FOR UPDATE`);
  if (own.rows.length !== ids.length) return ARCHIVAL_EVIDENCE_MESSAGE;
  const claimed = await tx.execute<{ id: string }>(sql`
    SELECT l.id::text AS id FROM evidence_link l
     WHERE l.evidence_file_id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )}) AND l.review_case_id IS NOT NULL LIMIT 1`);
  if (claimed.rows.length > 0) return CLAIM_EVIDENCE_MESSAGE;
  await tx.insert(evidenceLink).values(ids.map((id) => ({ evidenceFileId: id, ...subject, createdByUserId: p.user.id, note })));
  return null;
}

const yearOf = (d: string | null) => (d ? Number(d.slice(0, 4)) : null);

// --- Reads -------------------------------------------------------------------------------------

/** archiveEditor.lineages: every lineage, by name. */
export async function listArchiveLineages(principal: Principal | null): Promise<{ lineages: ArchiveLineageSummary[]; options: ArchiveEditorOptions }> {
  editor(principal);
  const db = getDb();
  const rows = await db
    .select({
      id: lineage.id,
      slug: lineage.slug,
      name: lineage.name,
      rootPersonId: lineage.rootPersonId,
      links: sql<number>`(SELECT count(*)::int FROM teaching_relationship r WHERE r.lineage_id = lineage.id AND r.status IN ('verified', 'in_arbitration'))`,
    })
    .from(lineage)
    .where(isNull(lineage.deletedAt))
    .orderBy(asc(sql`lower(${lineage.name})`), asc(lineage.id))
    .limit(500);
  const refs = await refsOf(db, rows.map((r) => r.rootPersonId).filter((id): id is string => id !== null));
  const listed = await listedLineages(db, rows.map((r) => r.id));
  return {
    lineages: rows.map((r) => ({ id: r.id, slug: r.slug, name: r.name, root: r.rootPersonId ? (refs.get(r.rootPersonId) ?? null) : null, links: r.links, listed: listed.has(r.id) })),
    options: archiveEditorOptions(),
  };
}

/** archiveEditor.lineage: one lineage with its links (established and ended), oldest first. */
export async function getArchiveLineage(principal: Principal | null, raw: z.input<typeof archiveLineageInput>): Promise<ArchiveLineageView & { options: ArchiveEditorOptions }> {
  editor(principal);
  const parsed = archiveLineageInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('NOT_FOUND', NO_LINEAGE);
  const db = getDb();
  const [row] = await db
    .select({ id: lineage.id, slug: lineage.slug, name: lineage.name, description: lineage.description, rootPersonId: lineage.rootPersonId, featuredOnHome: lineage.featuredOnHome, commonRoots: lineage.commonRoots })
    .from(lineage)
    .where(and(eq(lineage.slug, parsed.data.slug), isNull(lineage.deletedAt)));
  if (!row) throw new ServiceError('NOT_FOUND', NO_LINEAGE);
  const links = await db
    .select({
      id: teachingRelationship.id,
      teacher: teachingRelationship.teacherPersonId,
      student: teachingRelationship.studentPersonId,
      status: teachingRelationship.status,
      path: teachingRelationship.verificationPath,
      source: teachingRelationship.sourceNote,
      certainty: teachingRelationship.certainty,
      publicSource: teachingRelationship.publicSource,
      startsOn: sql<string | null>`(SELECT min(tp.starts_on)::text FROM training_period tp WHERE tp.relationship_id = teaching_relationship.id)`,
      endsOn: sql<string | null>`(SELECT max(tp.ends_on)::text FROM training_period tp WHERE tp.relationship_id = teaching_relationship.id)`,
    })
    .from(teachingRelationship)
    .where(and(eq(teachingRelationship.lineageId, row.id), inArray(teachingRelationship.status, ['verified', 'in_arbitration', 'revoked'])))
    .orderBy(asc(teachingRelationship.createdAt), asc(teachingRelationship.id))
    .limit(LINKS_LIMIT);
  const refs = await refsOf(db, [...links.flatMap((l) => [l.teacher, l.student]), ...(row.rootPersonId ? [row.rootPersonId] : [])]);
  const listed = await listedLineages(db, [row.id]);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    root: row.rootPersonId ? (refs.get(row.rootPersonId) ?? null) : null,
    listed: listed.has(row.id),
    featuredOnHome: row.featuredOnHome,
    commonRoots: row.commonRoots,
    links: links
      .filter((l) => refs.has(l.teacher) && refs.has(l.student))
      .map((l) => {
        const teacher = refs.get(l.teacher)!;
        const student = refs.get(l.student)!;
        const status = l.status as ArchiveLinkView['status'];
        return {
          id: l.id,
          teacher,
          student,
          status,
          shown: status !== 'revoked' && teacher.shown && student.shown,
          fromYear: yearOf(l.startsOn),
          toYear: yearOf(l.endsOn),
          source: l.source,
          certainty: l.certainty,
          publicSource: l.publicSource,
          path: l.path,
          endable: archiveKeepsLink({ status, path: l.path, teacher, student }),
        };
      }),
    options: archiveEditorOptions(),
  };
}

/** archiveEditor.search: records by any spelling of a name, or by their address; public or not. */
export async function searchArchiveRecords(principal: Principal | null, raw: z.input<typeof archiveSearchInput>): Promise<{ records: ArchiveRecordRef[] }> {
  editor(principal);
  const parsed = archiveSearchInput.safeParse(raw);
  const q = parsed.success ? cleanName(parsed.data.q) : '';
  if (q.length < 2) return { records: [] };
  const db = getDb();
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await db
    .selectDistinct({ id: person.id, slug: person.slug })
    .from(person)
    .leftJoin(personName, eq(personName.personId, person.id))
    .where(and(isNull(person.deletedAt), or(ilike(personName.value, pattern), eq(person.slug, q.toLowerCase()))))
    .orderBy(asc(person.slug))
    .limit(SEARCH_LIMIT);
  const refs = await refsOf(db, rows.map((r) => r.id));
  return { records: rows.map((r) => refs.get(r.id)).filter((r): r is ArchiveRecordRef => Boolean(r)) };
}

// --- Lineages ----------------------------------------------------------------------------------

/** archiveEditor.createLineage: a new lineage (not shown anywhere until it has a public link). */
export async function createArchiveLineage(principal: Principal | null, raw: CreateLineageInput, meta: RequestMeta): Promise<{ id: string; slug: string }> {
  const p = editor(principal);
  const parsed = createLineageInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  return getDb().transaction(async (tx) => {
    // One lineage created at a time, so two forms sent at once cannot take the same name or slug.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('lineage.create'))`);
    const root = await rootOf(tx, input.rootSlug);
    const fields: Record<string, string> = {};
    if (root.error) fields.rootSlug = root.error;
    if (await nameTaken(tx, input.name!)) fields.name = 'A lineage with this name exists already. Open it from the list.';
    if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
    const id = uuidv7();
    const slug = await lineageSlug(tx, input.name!);
    await tx.insert(lineage).values({ id, slug, name: input.name!, description: input.description, rootPersonId: root.id });
    await writeAudit(tx, {
      action: 'lineage.create',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'lineage',
      subjectId: id,
      after: { slug, rootPersonId: root.id, description: input.description ? { length: input.description.length } : null },
      reason: input.reason,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { id, slug };
  });
}

/** archiveEditor.updateLineage: the name, the description and the root. Nothing changed: nothing written. */
export async function updateArchiveLineage(principal: Principal | null, raw: UpdateLineageInput, meta: RequestMeta): Promise<{ slug: string; changed: boolean }> {
  const p = editor(principal);
  const parsed = updateLineageInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const outcome = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('lineage.create'))`);
    const [row] = await tx
      .select({ id: lineage.id, slug: lineage.slug, name: lineage.name, description: lineage.description, rootPersonId: lineage.rootPersonId, featuredOnHome: lineage.featuredOnHome, commonRoots: lineage.commonRoots })
      .from(lineage)
      .where(and(eq(lineage.id, input.lineageId), isNull(lineage.deletedAt)))
      .for('update');
    if (!row) throw new ServiceError('NOT_FOUND', NO_LINEAGE);
    const root = await rootOf(tx, input.rootSlug);
    const fields: Record<string, string> = {};
    if (root.error) fields.rootSlug = root.error;
    if (await nameTaken(tx, input.name!, row.id)) fields.name = 'Another lineage has this name.';
    if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', CHECK, fields);
    const featured = input.featuredOnHome ?? row.featuredOnHome;
    const common = input.commonRoots ?? row.commonRoots;
    const changed = {
      name: row.name !== input.name,
      description: row.description !== input.description,
      root: row.rootPersonId !== root.id,
      featuredOnHome: row.featuredOnHome !== featured,
      commonRoots: row.commonRoots !== common,
    };
    if (!changed.name && !changed.description && !changed.root && !changed.featuredOnHome && !changed.commonRoots) return { slug: row.slug, changed: false, tags: [] as string[] };
    // P1-4 (ADR 0078): one lineage on the home page; choosing this one takes it from any other.
    if (changed.featuredOnHome && featured) await tx.update(lineage).set({ featuredOnHome: false }).where(eq(lineage.featuredOnHome, true));
    // P2-10 (ADR 0086): one lineage holds the common roots; choosing this one takes it from any other.
    const previousCommon = changed.commonRoots && common ? await tx.update(lineage).set({ commonRoots: false }).where(eq(lineage.commonRoots, true)).returning({ id: lineage.id }) : [];
    await tx.update(lineage).set({ name: input.name!, description: input.description, rootPersonId: root.id, featuredOnHome: featured, commonRoots: common, updatedAt: new Date() }).where(eq(lineage.id, row.id));
    await writeAudit(tx, {
      action: 'lineage.update',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'lineage',
      subjectId: row.id,
      before: { rootPersonId: row.rootPersonId, featuredOnHome: row.featuredOnHome, commonRoots: row.commonRoots },
      after: { changed, rootPersonId: root.id, featuredOnHome: featured, commonRoots: common, description: input.description ? { length: input.description.length } : null },
      reason: input.reason,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    // The depth below the root and the explorer's list of lineages follow the root (lineage_membership).
    if (changed.root) await enqueue(tx, QUEUE.lineageRecompute, { lineageIds: [row.id] });
    const tags = [lineageTag(row.id), EXPLORE_START_TAG, ...previousCommon.map((l) => lineageTag(l.id))];
    if (row.rootPersonId) tags.push(personTag(row.rootPersonId), lineageTag(row.rootPersonId));
    if (root.id) tags.push(personTag(root.id), lineageTag(root.id));
    if (changed.name || changed.commonRoots) {
      // Every profile that names the lineage on one of its links.
      const members = await tx
        .select({ t: teachingRelationship.teacherPersonId, s: teachingRelationship.studentPersonId })
        .from(teachingRelationship)
        .where(and(eq(teachingRelationship.lineageId, row.id), inArray(teachingRelationship.status, [...PUBLIC_RELATIONSHIP_STATUSES])))
        .limit(5000);
      for (const m of members) tags.push(personTag(m.t), personTag(m.s));
    }
    return { slug: row.slug, changed: true, tags: [...new Set(tags)] };
  });
  if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
  return { slug: outcome.slug, changed: outcome.changed };
}

// --- Records -----------------------------------------------------------------------------------

/** Records that carry this name as written (any case), for the duplicate warning: their addresses. */
async function sameNameSlugs(tx: Executor, name: string): Promise<string[]> {
  const found = await tx.execute<{ slug: string }>(sql`
    SELECT DISTINCT p.slug FROM person p
      JOIN person_name n ON n.person_id = p.id AND n.is_primary
     WHERE p.deleted_at IS NULL AND lower(n.value) = lower(${name})
     ORDER BY p.slug LIMIT 3`);
  return found.rows.map((r) => r.slug);
}

type RecordFieldsInput = Pick<z.output<typeof createRecordInput>, 'primaryName' | 'originalName' | 'originalLang' | 'jyutping' | 'pinyin' | 'lifeStatus' | 'bio' | 'era' | 'aliases' | 'birthYear' | 'deathYear' | 'reason' | 'evidenceIds' | 'showPublicly'> &
  Partial<Pick<z.output<typeof createRecordInput>, 'consentBy' | 'consentNote'>>;

/** Writes a new archive record and its audit row in the caller's transaction (createRecord, and addLink for a new name). */
async function insertRecord(tx: Transaction, p: Principal, input: RecordFieldsInput, meta: RequestMeta, via: 'record' | 'link'): Promise<{ id: string; slug: string; shown: boolean }> {
    const id = uuidv7();
    const slug = slugFromName(input.primaryName!, randomBytes(4).toString('hex'));
    // DEFAULT D03: involved_only until a link is verified, or (ADR 0092) until staff show it; publication.ts decides.
    // ADR 0098: a living person's record is an unclaimed living record (they may claim it later),
    // kept with the consent row; a historical record is the archive's own.
    const living = input.lifeStatus === 'living';
    if (living && (!input.consentBy || !input.consentNote)) throw new ServiceError('BAD_REQUEST', CHECK, { consentBy: LIVING_CONSENT_REQUIRED });
    const basisRefusal = living ? livingBasisRefusal(p, input.consentBy ?? null) : null;
    if (basisRefusal) throw new ServiceError('BAD_REQUEST', CHECK, { consentBy: basisRefusal });
    const kind = living ? ('living' as const) : ('historical' as const);
    const stewardship = living ? ('unclaimed' as const) : ('platform' as const);
    await tx.insert(person).values({ id, slug, kind, lifeStatus: input.lifeStatus, stewardship, visibility: 'involved_only', createdByUserId: p.user.id, eraText: living ? null : input.era, birthYear: living ? null : input.birthYear, deathYear: living ? null : input.deathYear });
    if (living) await tx.insert(livingRecordConsent).values({ personId: id, consentFrom: input.consentBy!, note: input.consentNote!, recordedByUserId: p.user.id });
    const script = input.originalName && input.originalLang ? originalScript(input.originalLang)! : null;
    const names: (typeof personName.$inferInsert)[] = [{ personId: id, kind: 'name', value: input.primaryName!, script: 'Latn', lang: 'und-Latn', isPrimary: true, sortOrder: 0 }];
    if (script && input.originalName) names.push({ personId: id, kind: 'name', value: input.originalName, script: script.script, lang: script.lang, sortOrder: 1 });
    if (input.jyutping) names.push({ personId: id, kind: 'romanization', value: input.jyutping.toLowerCase(), script: 'Latn', lang: 'yue-Latn', romanization: 'jyutping', sortOrder: 2 });
    if (input.pinyin) names.push({ personId: id, kind: 'romanization', value: input.pinyin, script: 'Latn', lang: 'zh-Latn-pinyin', romanization: 'pinyin', sortOrder: 3 });
    input.aliases.forEach((value, i) => names.push({ personId: id, kind: 'alias', value, script: 'Latn', lang: 'und-Latn', sortOrder: 4 + i }));
    await tx.insert(personName).values(names);
    if (input.bio) await tx.insert(personBio).values({ personId: id, lang: 'en', body: input.bio });
    const keys = await writePersonKeys(tx, id);
    const evidenceError = await linkFiles(tx, p, { personId: id }, input.evidenceIds, 'archive editor: record');
    if (evidenceError) throw new ServiceError('BAD_REQUEST', CHECK, { evidenceIds: evidenceError });
    const shown = input.showPublicly && input.lifeStatus !== 'unknown' ? (await publishPeople(tx, [id])).length > 0 : false;
    await writeAudit(tx, {
      action: 'person.create',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: id,
      after: {
        archiveEditor: true,
        ...(via === 'link' ? { withLink: true } : {}),
        kind,
        lifeStatus: input.lifeStatus,
        stewardship,
        ...(living ? { consent: { consentFrom: input.consentBy, note: { length: input.consentNote!.length } } } : {}),
        visibility: shown ? 'public' : 'involved_only',
        names: names.map((n) => ({ kind: n.kind, script: n.script, lang: n.lang })),
        bio: input.bio ? { lang: 'en', length: input.bio.length } : null,
        years: { birth: input.birthYear !== null, death: input.deathYear !== null },
        searchKeys: keys,
        evidence_ids: [...new Set(input.evidenceIds)],
      },
      reason: input.reason ?? (via === 'link' ? CREATED_WITH_LINK_REASON : CREATED_REASON),
      evidenceIds: input.evidenceIds,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    return { id, slug, shown };
}

/**
 * archiveEditor.createRecord: a historical record kept by the platform, private until one of its
 * links is verified (DEFAULT D03). Names in Latin letters (required), in their own script, Jyutping
 * and pinyin; the search keys are written for every spelling (M07).
 */
export async function createArchiveRecord(principal: Principal | null, raw: CreateRecordInput, meta: RequestMeta): Promise<{ id: string; slug: string; shown: boolean }> {
  const p = editor(principal);
  const parsed = createRecordInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const created = await getDb().transaction(async (tx) => {
    if (!input.allowDuplicate) {
      const [existing] = await sameNameSlugs(tx, input.primaryName!);
      if (existing) throw new ServiceError('CONFLICT', CHECK, { allowDuplicate: DUPLICATE_NAME.replace('{address}', existing) });
    }
    return insertRecord(tx, p, input, meta, 'record');
  });
  if (created.shown) invalidatePublic([personTag(created.id), EXPLORE_START_TAG], 'procedure');
  return created;
}

/**
 * archiveEditor.publishRecord (owner feedback 2026-12-11, ADR 0092): shows a record kept by the
 * archive on the public pages before any of its links is entered, so a historical teacher is not
 * hidden until the lineage under them is recorded. Only a record without an owner whose death is
 * recorded: "not known" is treated as living (D03) and a living person's record follows its links;
 * a record staff took down is restored through the take-down, not here. Already public: nothing.
 */
export const publishRecordInput = z.object({
  personId: z.uuid({ error: 'No such record.' }),
  reason: text(ARCHIVE_REASON_MAX),
});
export type PublishRecordInput = z.input<typeof publishRecordInput>;

export async function publishArchiveRecord(principal: Principal | null, raw: PublishRecordInput, meta: RequestMeta): Promise<{ slug: string; shown: boolean; changed: boolean }> {
  const p = editor(principal);
  const parsed = publishRecordInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const outcome = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ id: person.id, slug: person.slug, stewardship: person.stewardship, claimedBy: person.claimedByUserId, lifeStatus: person.lifeStatus, visibility: person.visibility, takenDownAt: person.takenDownAt })
      .from(person)
      .where(and(eq(person.id, input.personId), isNull(person.deletedAt)))
      .for('update');
    if (!row) throw new ServiceError('NOT_FOUND', 'No such record.');
    if (row.stewardship === 'self' || row.claimedBy) throw new ServiceError('FORBIDDEN', 'This is a member’s own record. Only its owner chooses whether it is public.');
    if (row.takenDownAt) throw new ServiceError('CONFLICT', 'Staff took this record off the public pages. Restore it from its record page instead.');
    // ADR 0098: a living person's record is shown only with the consent recorded when it was entered.
    const consented =
      row.lifeStatus === 'living' && (await tx.select({ id: livingRecordConsent.personId }).from(livingRecordConsent).where(eq(livingRecordConsent.personId, row.id))).length > 0;
    if (row.lifeStatus !== 'deceased' && !consented) throw new ServiceError('BAD_REQUEST', NOT_DECEASED_PUBLISH);
    if (row.visibility === 'public') return { slug: row.slug, id: row.id, changed: false };
    const published = await publishPeople(tx, [row.id]);
    if (published.length === 0) return { slug: row.slug, id: row.id, changed: false };
    await writeAudit(tx, {
      action: 'person.publish',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: row.id,
      before: { visibility: row.visibility },
      after: { visibility: 'public', archiveEditor: true },
      reason: input.reason,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    // Its established links whose other end is public become public edges: the counters follow.
    await queueRecomputeForPerson(tx, row.id);
    return { slug: row.slug, id: row.id, changed: true };
  });
  if (outcome.changed) invalidatePublic([personTag(outcome.id), EXPLORE_START_TAG], 'procedure');
  return { slug: outcome.slug, shown: true, changed: outcome.changed };
}


// --- Links -------------------------------------------------------------------------------------

/**
 * archiveEditor.addLink: teacher → student in a lineage, verified on the staff member's source (see
 * the top of this file). A second call with the same key returns the first link and writes nothing.
 */
export async function addArchiveLink(
  principal: Principal | null,
  raw: AddLinkInput,
  meta: RequestMeta,
): Promise<{ relationshipId: string; shown: boolean; replayed: boolean; created: string[]; part: boolean; alsoInOtherLineage: boolean }> {
  const p = editor(principal);
  const parsed = addLinkInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  try {
    const outcome = await db.transaction(async (tx) => {
      // One verification at a time, everywhere (plan §6.3), as for an approval or a verified claim.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${VERIFY_LOCK}))`);
      const replay = await replayOf(tx, p.user.id, input.idempotencyKey);
      if (replay) {
        if (input.taughtPart || replay.fromStatus !== null || replay.toStatus !== 'verified' || replay.reason !== 'archive') throw keyReused();
        return { id: replay.relationshipId, shown: false, replayed: true, tags: [] as string[], created: [] as string[], part: false };
      }
      // ADR 0095: a part this key added already.
      const [again] = await tx
        .select({ id: partTeaching.id })
        .from(partTeaching)
        .where(and(eq(partTeaching.createdByUserId, p.user.id), eq(partTeaching.idempotencyKey, input.idempotencyKey)));
      if (again) {
        if (!input.taughtPart) throw keyReused();
        return { id: again.id, shown: false, replayed: true, tags: [] as string[], created: [] as string[], part: true };
      }
      const [line] = await tx
        .select({ id: lineage.id, rootPersonId: lineage.rootPersonId })
        .from(lineage)
        .where(and(eq(lineage.id, input.lineageId), isNull(lineage.deletedAt)))
        .for('update');
      const teacherRef = await resolveRecord(tx, input.teacherSlug!, true);
      const studentRef = await resolveRecord(tx, input.studentSlug!, true);
      let teacher = teacherRef.record;
      let student = studentRef.record;
      const fields: Record<string, string> = {};
      // ADR 0093: a name with no record yet becomes one here, when the editor asked for it. Only a
      // name nobody has: two records with it, or an address, are never guessed.
      const fresh = { teacher: null as string | null, student: null as string | null };
      for (const [role, ref, typed] of [
        ['teacher', teacherRef, input.teacherSlug!],
        ['student', studentRef, input.studentSlug!],
      ] as const) {
        if (ref.record || ref.error !== NO_RECORD || !input.createMissing) continue;
        const name = cleanName(typed);
        // What reads as an address (demo-some-name, a pasted link) is a mistyped address, never a new name.
        if (/\/people\//.test(name) || /^[a-z0-9]+(-[a-z0-9]+)+$/.test(name)) fields[`${role}Slug`] = NO_RECORD_ADDRESS;
        else if (name.length > NAME_MAX_LENGTH || !isLatinName(name)) fields[`${role}Slug`] = NEW_NAME_NOT_LATIN;
        else fresh[role] = name;
      }
      if (fresh.teacher && fresh.student && fresh.teacher.toLowerCase() === fresh.student.toLowerCase()) fields.studentSlug = 'A person can’t be their own teacher.';
      if (line && Object.keys(fields).length === 0) {
        const blank = { originalName: null, originalLang: null, jyutping: null, pinyin: null, lifeStatus: 'deceased' as const, bio: null, era: null, aliases: [], birthYear: null, deathYear: null, reason: null, evidenceIds: [], showPublicly: false };
        if (fresh.teacher) teacher = { ...(await insertRecord(tx, p, { ...blank, primaryName: fresh.teacher }, meta, 'link')), stewardship: 'platform' };
        if (fresh.student) student = { ...(await insertRecord(tx, p, { ...blank, primaryName: fresh.student }, meta, 'link')), stewardship: 'platform' };
      }
      if (!line) fields.lineageId = 'Choose the lineage.';
      // A name that would have become a record here (another field stopped the save) is not an error.
      if (!teacher) {
        if (!fresh.teacher) fields.teacherSlug ??= teacherRef.error === NO_RECORD && !input.createMissing ? NO_RECORD_LINK : (teacherRef.error ?? NO_RECORD);
      } else if (teacher.stewardship === 'self') fields.teacherSlug = MEMBER_LINK;
      if (!student) {
        if (!fresh.student) fields.studentSlug ??= studentRef.error === NO_RECORD && !input.createMissing ? NO_RECORD_LINK : (studentRef.error ?? NO_RECORD);
      } else if (student.stewardship === 'self') fields.studentSlug = MEMBER_LINK;
      if (Object.keys(fields).length > 0 || !teacher || !student || !line) throw new ServiceError('BAD_REQUEST', CHECK, fields);
      if (teacher.id === student.id) throw new ServiceError('BAD_REQUEST', CHECK, { studentSlug: 'A person can’t be their own teacher.' });
      // ADR 0093: the addresses of the records this step created, for the outcome note.
      const created = [fresh.teacher ? teacher.slug : null, fresh.student ? student.slug : null].filter((s): s is string => s !== null);
      if (input.taughtPart) {
        const part = await addPart(tx, p, { teacherId: teacher.id, studentId: student.id, part: input.taughtPart, input, meta });
        return { ...part, replayed: false, created, part: true };
      }
      const [duplicate] = await tx
        .select({ id: teachingRelationship.id })
        .from(teachingRelationship)
        .where(
          and(
            eq(teachingRelationship.teacherPersonId, teacher.id),
            eq(teachingRelationship.studentPersonId, student.id),
            eq(teachingRelationship.lineageId, line.id),
            inArray(teachingRelationship.status, ['pending_teacher', 'awaiting_claim', 'under_review', 'verified', 'in_arbitration']),
          ),
        );
      if (duplicate) throw new ServiceError('CONFLICT', 'This link is already recorded in this lineage.', { studentSlug: 'This link is already recorded in this lineage.' });
      // Journey review P2-10 (ADR 0086): a link of the common roots is kept once, there.
      const [shared] = await tx
        .select({ id: teachingRelationship.id })
        .from(teachingRelationship)
        .innerJoin(lineage, and(eq(lineage.id, teachingRelationship.lineageId), eq(lineage.commonRoots, true), isNull(lineage.deletedAt), ne(lineage.id, line.id)))
        .where(
          and(
            eq(teachingRelationship.teacherPersonId, teacher.id),
            eq(teachingRelationship.studentPersonId, student.id),
            inArray(teachingRelationship.status, ['pending_teacher', 'awaiting_claim', 'under_review', 'verified', 'in_arbitration']),
          ),
        );
      if (shared) throw new ServiceError('CONFLICT', COMMON_ROOTS_LINK, { studentSlug: COMMON_ROOTS_LINK });
      if (await closesCycle(tx, teacher.id, student.id)) throw new ServiceError('CONFLICT', ARCHIVE_CYCLE_MESSAGE, { studentSlug: ARCHIVE_CYCLE_MESSAGE });
      // Tester feedback 2026-12-16 (ADR 0098): the same two people linked in another lineage too.
      // Allowed (each lineage keeps its own record), but the editor is told: the connected tree and
      // the routes of descent show the pair once, so a second copy is rarely needed.
      const [elsewhere] = await tx
        .select({ id: teachingRelationship.id })
        .from(teachingRelationship)
        .where(
          and(
            eq(teachingRelationship.teacherPersonId, teacher.id),
            eq(teachingRelationship.studentPersonId, student.id),
            ne(teachingRelationship.lineageId, line.id),
            inArray(teachingRelationship.status, ['pending_teacher', 'awaiting_claim', 'under_review', 'verified', 'in_arbitration']),
          ),
        )
        .limit(1);

      const id = uuidv7();
      await tx.insert(teachingRelationship).values({
        id,
        teacherPersonId: teacher.id,
        studentPersonId: student.id,
        lineageId: line.id,
        status: 'under_review',
        visibility: 'involved_only',
        verificationPath: 'committee_review',
        requestedByUserId: p.user.id,
        sourceNote: input.source,
        certainty: input.certainty,
        publicSource: input.publicSource,
      });
      const fromYear = input.fromYear;
      const toYear = input.toYear;
      await tx.insert(trainingPeriod).values(
        fromYear === null
          ? { relationshipId: id, precision: 'unknown', sortOrder: 0 }
          : { relationshipId: id, startsOn: `${fromYear}-01-01`, endsOn: toYear === null ? null : `${toYear}-01-01`, precision: 'year', ongoing: false, sortOrder: 0 },
      );
      // ADR 0098: the student's teacher is known now, so a "teacher not known" mark goes.
      const [clearedMark] = await tx.delete(unknownTeacher).where(eq(unknownTeacher.personId, student.id)).returning({ lineageId: unknownTeacher.lineageId });
      if (clearedMark) {
        await writeAudit(tx, {
          action: 'person.teacher_unknown',
          actorUserId: p.user.id,
          actorRole: p.user.role,
          requestId: meta.requestId,
          ipHmac: meta.ipHmac,
          subjectType: 'person',
          subjectId: student.id,
          before: { unknown: true, lineage: clearedMark.lineageId !== null },
          after: { unknown: false, archiveEditor: true, relationshipId: id },
          reason: 'A teacher was linked.',
        });
      }
      const evidenceError = await linkFiles(tx, p, { relationshipId: id }, input.evidenceIds, 'archive editor: link');
      if (evidenceError) throw new ServiceError('BAD_REQUEST', CHECK, { evidenceIds: evidenceError });
      const row = await rowById(tx, id, true);
      if (!row) throw new ServiceError('CONFLICT', 'The link could not be saved. Try again.');
      const now = new Date();
      const verified = await markVerified(tx, row, p.user.id, now);
      const shown = await bothPublic(tx, teacher.id, student.id);
      await recordEvent(tx, { relationshipId: id, from: null, to: 'verified', actor: p, role: p.user.role, reason: 'archive', key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.verify',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: id,
        after: {
          archiveEditor: true,
          status: 'verified',
          verificationPath: 'committee_review',
          teacherPersonId: teacher.id,
          studentPersonId: student.id,
          lineageId: line.id,
          years: { from: fromYear, to: toYear },
          certainty: input.certainty,
          publicSource: input.publicSource ? { length: input.publicSource.length } : null,
          source: { length: input.source!.length },
          ...verified,
          shown,
          evidence_ids: [...new Set(input.evidenceIds)],
        },
        evidenceIds: input.evidenceIds,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      // The derived lineage_membership, from the worker (plan §6.3, §6.4), as for an approval.
      // Owner feedback 2026-12-11 (ADR 0092): a lineage without a root takes the teacher of its first
      // link, and a teacher entered above the root becomes the new root, so the explorer offers the
      // lineage (explore-start.ts lists only lineages with a public root) without a second form.
      const newRoot = line.rootPersonId === student.id ? teacher.id : line.rootPersonId === null ? await topTeacher(tx, line.id, teacher.id) : null;
      if (newRoot) {
        await tx.update(lineage).set({ rootPersonId: newRoot, updatedAt: new Date() }).where(eq(lineage.id, line.id));
        await writeAudit(tx, {
          action: 'lineage.update',
          actorUserId: p.user.id,
          actorRole: p.user.role,
          subjectType: 'lineage',
          subjectId: line.id,
          before: { rootPersonId: line.rootPersonId },
          after: { rootPersonId: newRoot, automatic: true, relationshipId: id },
          reason: line.rootPersonId === null ? 'The lineage had no root: the earliest teacher of its links is its root.' : 'The new teacher is above the root.',
          requestId: meta.requestId,
          ipHmac: meta.ipHmac,
        });
      }
      await enqueue(tx, QUEUE.lineageRecompute, { lineageIds: [line.id] });
      const rootTags = newRoot ? [personTag(newRoot), ...(line.rootPersonId ? [personTag(line.rootPersonId)] : [])] : [];
      const markTags = clearedMark?.lineageId ? [lineageTag(clearedMark.lineageId)] : [];
      return { id, shown, replayed: false, tags: [...(await publicTags(tx, row)), lineageTag(line.id), EXPLORE_START_TAG, ...rootTags, ...markTags], created, part: false, alsoInOtherLineage: Boolean(elsewhere) };
    });
    if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
    return { relationshipId: outcome.id, shown: outcome.shown, replayed: outcome.replayed, created: outcome.created, part: outcome.part, alsoInOtherLineage: 'alsoInOtherLineage' in outcome ? outcome.alsoInOtherLineage === true : false };
  } catch (error) {
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}

/**
 * ADR 0095: one part of the system (the long pole) teacher → student, kept apart from the lineage:
 * no lineage edge, no cycle check (the tree never reads it), no evidence files. Shown on both
 * profiles while both records are public.
 */
async function addPart(
  tx: Transaction,
  p: ReturnType<typeof editor>,
  { teacherId, studentId, part, input, meta }: { teacherId: string; studentId: string; part: string; input: z.output<typeof addLinkInput>; meta: RequestMeta },
): Promise<{ id: string; shown: boolean; tags: string[] }> {
  if (input.evidenceIds.length > 0) throw new ServiceError('BAD_REQUEST', CHECK, { evidenceIds: PART_NO_EVIDENCE });
  const [same] = await tx
    .select({ id: partTeaching.id })
    .from(partTeaching)
    .where(
      and(
        eq(partTeaching.teacherPersonId, teacherId),
        eq(partTeaching.studentPersonId, studentId),
        sql`lower(${partTeaching.part}) = lower(${part})`,
        isNull(partTeaching.endedAt),
      ),
    );
  if (same) throw new ServiceError('CONFLICT', PART_DUPLICATE, { taughtPart: PART_DUPLICATE });
  const id = uuidv7();
  await tx.insert(partTeaching).values({
    id,
    teacherPersonId: teacherId,
    studentPersonId: studentId,
    part,
    fromYear: input.fromYear,
    toYear: input.toYear,
    certainty: input.certainty,
    publicSource: input.publicSource,
    sourceNote: input.source!,
    createdByUserId: p.user.id,
    idempotencyKey: input.idempotencyKey,
  });
  const shown = await bothPublic(tx, teacherId, studentId);
  await writeAudit(tx, {
    action: 'person.part_add',
    actorUserId: p.user.id,
    actorRole: p.user.role,
    subjectType: 'part_teaching',
    subjectId: id,
    after: {
      archiveEditor: true,
      teacherPersonId: teacherId,
      studentPersonId: studentId,
      part: { length: part.length },
      years: { from: input.fromYear, to: input.toYear },
      certainty: input.certainty,
      publicSource: input.publicSource ? { length: input.publicSource.length } : null,
      source: { length: input.source!.length },
      shown,
    },
    requestId: meta.requestId,
    ipHmac: meta.ipHmac,
  });
  return { id, shown, tags: [personTag(teacherId), personTag(studentId)] };
}

/**
 * archiveEditor.endLink: a link entered in the archive by mistake is ended (revoked, with the
 * reason), never deleted (plan §6.7: relationships end). Only a verified link between two records
 * kept by the platform or unclaimed, established by staff; any other link is disputed through
 * arbitration (M10b).
 */
export async function endArchiveLink(principal: Principal | null, raw: EndLinkInput, meta: RequestMeta): Promise<{ replayed: boolean }> {
  const p = editor(principal);
  const parsed = endLinkInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const db = getDb();
  try {
    const outcome = await db.transaction(async (tx) => {
      const row = await rowById(tx, input.relationshipId, true);
      if (!row) throw new ServiceError('NOT_FOUND', 'No such link.');
      const replay = await replayOf(tx, p.user.id, input.idempotencyKey);
      if (replay) {
        if (replay.relationshipId !== row.id || replay.toStatus !== 'revoked') throw keyReused();
        return { replayed: true, tags: [] as string[] };
      }
      const ends = await tx
        .select({ id: person.id, stewardship: person.stewardship })
        .from(person)
        .where(inArray(person.id, [row.teacherPersonId, row.studentPersonId]));
      if (row.status !== 'verified' || row.verificationPath !== 'committee_review' || ends.some((e) => e.stewardship === 'self')) {
        throw new ServiceError('CONFLICT', 'Only a verified link between two records kept by the platform is ended here. Set any other link in arbitration from the record’s page.');
      }
      const now = new Date();
      await tx
        .update(teachingRelationship)
        .set({ status: 'revoked', isDisplayPrimary: false, statusReason: 'archive', updatedAt: now })
        .where(eq(teachingRelationship.id, row.id));
      await recordEvent(tx, { relationshipId: row.id, from: 'verified', to: 'revoked', actor: p, role: p.user.role, reason: 'archive', key: input.idempotencyKey });
      await writeAudit(tx, {
        action: 'relationship.revoke',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'teaching_relationship',
        subjectId: row.id,
        before: { status: 'verified', isDisplayPrimary: row.isDisplayPrimary },
        after: { archiveEditor: true, status: 'revoked', lineageId: row.lineageId },
        reason: input.reason,
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
      await enqueue(tx, QUEUE.lineageRecompute, { lineageIds: [row.lineageId] });
      return { replayed: false, tags: [...(await publicTags(tx, row)), lineageTag(row.lineageId), EXPLORE_START_TAG] };
    });
    if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
    return { replayed: outcome.replayed };
  } catch (error) {
    if (isKeyConflict(error)) throw keyReused();
    throw error;
  }
}

/**
 * archiveEditor.editLink: the years or the source of a link the archive keeps (archiveKeepsLink),
 * corrected in place with a reason instead of ending the link and adding it again. The status, the
 * confirmation and the history stay; no relationship_event is written, since those record changes
 * of status. Changed years replace the link's training periods with one period in years (keeping
 * the school of the first one); unchanged years leave the periods as they are. Nothing changed:
 * nothing written. A member's link is refused (MEMBER_LINK_EDIT), never edited silently.
 */
export async function editArchiveLink(principal: Principal | null, raw: EditLinkInput, meta: RequestMeta): Promise<{ changed: boolean }> {
  const p = editor(principal);
  const parsed = editLinkInput.safeParse(raw);
  if (!parsed.success) throw fieldErrors(parsed.error);
  const input = parsed.data;
  const outcome = await getDb().transaction(async (tx) => {
    const row = await rowById(tx, input.relationshipId, true);
    if (!row) throw new ServiceError('NOT_FOUND', 'No such link.');
    const ends = await tx
      .select({ id: person.id, stewardship: person.stewardship })
      .from(person)
      .where(inArray(person.id, [row.teacherPersonId, row.studentPersonId]));
    const stewardship = (id: string) => ends.find((e) => e.id === id)?.stewardship ?? 'self';
    const link = { status: row.status, path: row.verificationPath, teacher: { stewardship: stewardship(row.teacherPersonId) }, student: { stewardship: stewardship(row.studentPersonId) } };
    if (link.path !== 'committee_review' || link.teacher.stewardship === 'self' || link.student.stewardship === 'self') throw new ServiceError('CONFLICT', MEMBER_LINK_EDIT);
    if (!archiveKeepsLink(link)) throw new ServiceError('CONFLICT', NOT_VERIFIED_EDIT);
    const [{ sourceNote, certainty, publicSource } = { sourceNote: null, certainty: null, publicSource: null }] = await tx
      .select({ sourceNote: teachingRelationship.sourceNote, certainty: teachingRelationship.certainty, publicSource: teachingRelationship.publicSource })
      .from(teachingRelationship)
      .where(eq(teachingRelationship.id, row.id));

    const periods = await tx
      .select({ startsOn: trainingPeriod.startsOn, endsOn: trainingPeriod.endsOn, schoolId: trainingPeriod.schoolId })
      .from(trainingPeriod)
      .where(eq(trainingPeriod.relationshipId, row.id))
      .orderBy(asc(trainingPeriod.sortOrder), asc(trainingPeriod.id));
    const starts = periods.map((x) => x.startsOn).filter((d): d is string => d !== null).sort();
    const endsOn = periods.map((x) => x.endsOn).filter((d): d is string => d !== null).sort();
    const before = { from: yearOf(starts[0] ?? null), to: yearOf(endsOn.at(-1) ?? null) };
    const after = { from: input.fromYear, to: input.toYear };
    const changed = {
      years: before.from !== after.from || before.to !== after.to,
      source: sourceNote !== input.source,
      certainty: (certainty ?? 'documented') !== input.certainty,
      publicSource: publicSource !== input.publicSource,
    };
    if (!changed.years && !changed.source && !changed.certainty && !changed.publicSource) return { changed: false, tags: [] as string[] };

    const now = new Date();
    if (changed.years) {
      const schoolId = periods.find((x) => x.schoolId !== null)?.schoolId ?? null;
      await writePeriods(tx, row.id, [
        after.from === null
          ? { startsOn: null, endsOn: null, precision: 'unknown', ongoing: false, schoolId, sortOrder: 0 }
          : { startsOn: `${after.from}-01-01`, endsOn: after.to === null ? null : `${after.to}-01-01`, precision: 'year', ongoing: false, schoolId, sortOrder: 0 },
      ]);
    }
    await tx.update(teachingRelationship).set({ sourceNote: input.source, certainty: input.certainty, publicSource: input.publicSource, updatedAt: now }).where(eq(teachingRelationship.id, row.id));
    // Only the lengths of the source go to the audit row, never its text.
    const sourceLength = input.source?.length ?? 0;
    await writeAudit(tx, {
      action: 'relationship.edit',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'teaching_relationship',
      subjectId: row.id,
      before: { years: before, periods: periods.length, source: sourceNote ? { length: sourceNote.length } : null },
      after: { archiveEditor: true, status: row.status, lineageId: row.lineageId, changed, years: after, source: { length: sourceLength }, certainty: input.certainty },
      reason: input.reason,
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    // The years show on the public profiles and in the lineage's outline; the source is staff only,
    // but the same tags as addLink and endLink are dropped so every view reads the link afresh.
    return { changed: true, tags: [...(await publicTags(tx, row)), lineageTag(row.lineageId), EXPLORE_START_TAG] };
  });
  if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
  return { changed: outcome.changed };
}

// The profile editor (milestone M07, In scope 1; plan §5.3, §6.2): the signed-in account edits its
// own person only: names in any script (a Latin-script primary display name is required), a short
// biography with its language, country, city, the year training started, and whether the profile
// is public. Records kept by the archive (stewardship platform or unclaimed) are edited in the
// review queue (M10a), never here.
//
// Every save is one transaction: the names are replaced and their search keys rewritten
// (src/server/search/store.ts), the change is audited as person.update (ids, kinds, scripts and
// choices, never a name or the biography; plan §6.4), and a change of "Show my profile publicly"
// grants or withdraws the `publication` consent. After the commit the public cache of the person
// and of the people and lineages next to it is dropped (invalidatePublic, plan §6.4).

import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import * as z from 'zod';

import { writeAudit } from '../audit';
import { requireUser } from '../auth/guards';
import type { Principal } from '../auth/principal';
import { EXPLORE_START_TAG, invalidatePublic, lineageTag, personTag, SCHOOLS_TAG } from '../cache';
import { getDb } from '../db';
import { lineage, person, personBio, personName, place, teachingRelationship } from '../db/schema';
import { ROMANIZATIONS } from '../db/schema/common';
import type { Executor } from '../entitlements/access';
import { listedPlaces } from '../geo/places';
import type { Transaction } from '../jobs/outbox';
import { writePersonKeys } from '../search/store';
import { type Country, COUNTRIES, fieldErrors, isCountryCode, type PlaceOption } from './account';
import { currentConsents, grantConsents, withdrawConsents } from './consent';
import { refuseWhileHeld } from './identity-hold';
import type { RequestMeta } from './context';
import { ServiceError } from './errors';
import { accountFeatured } from './featured-profile';
import { queueRecomputeForPerson } from './lineage-membership';
import { cleanName, displayNameRefusal, LANG_TAG, latinNameRefusal, NAME_MAX_LENGTH, NAME_WRITINGS, nameFitsWriting, type NameWriting } from './names';

export const MAX_NAMES = 10;
/** Owner decision 2026-12-11 (ADR 0092): 5,000 characters (was 1,000). */
export const BIO_MAX_LENGTH = 5000;
/**
 * The biography of a featured profile (Premium Student, Professional Sifu; docs/adr/0047-featured-profile.md):
 * 10,000 characters since the owner's decision of 2026-12-11 (ADR 0092; was 2,000).
 * On a lower plan a longer one is kept as written and may stay as long as it is, never longer.
 */
export const BIO_FEATURED_MAX_LENGTH = 10000;
/**
 * The biography of a record kept by the archive (a historical teacher), written by staff: 20,000
 * characters (owner decision 2026-12-11, ADR 0092). No plan applies to it.
 */
export const ARCHIVE_BIO_MAX_LENGTH = 20000;

/** How long the account's biography may be: 10,000 on a featured plan, else 5,000 or the saved length. */
export function bioLimit(featured: boolean, savedLength: number): number {
  return featured ? BIO_FEATURED_MAX_LENGTH : Math.min(BIO_FEATURED_MAX_LENGTH, Math.max(BIO_MAX_LENGTH, savedLength));
}

/**
 * The languages the biography may be written in: English for now (milestone M07, In scope 1). The
 * field and person_bio.lang stay, so more languages can come once the public profile renders the
 * biography with its `lang` (plan §5.3); until then a biography in another language would be read
 * out with English pronunciation.
 */
export const BIO_LANGUAGES: readonly { lang: string; label: string }[] = [{ lang: 'en', label: 'English' }];

export const MISSING_PRIMARY_MESSAGE = 'Add your name in Latin letters and choose it as your display name.';
const NOT_YOURS_MESSAGE = 'You can edit only your own profile. Records kept by the archive are corrected by the archivists.';

// --- Input ---------------------------------------------------------------------------------------

const nameInput = z.object({
  kind: z.enum(['name', 'alias', 'romanization']).default('name'),
  value: z.string().max(NAME_MAX_LENGTH * 2),
  script: z.string().max(8),
  lang: z.string().max(35),
  romanization: z.enum(ROMANIZATIONS).nullable().default(null),
  isPrimary: z.boolean().default(false),
});
export type ProfileNameInput = z.input<typeof nameInput>;

/** The shape of profile.update; the rules (one Latin primary name, scripts, places) are checked by the service. */
export const profileUpdateInput = z.object({
  /** The person to edit; only the account's own person is accepted (403 otherwise). Defaults to it. */
  personId: z.uuid().optional(),
  names: z.array(nameInput).min(1, { error: MISSING_PRIMARY_MESSAGE }).max(MAX_NAMES, { error: `Add at most ${MAX_NAMES} names.` }),
  /** The biography; null removes it, and leaving it out keeps the one saved (an API client that sends only names). */
  bio: z.object({ body: z.string().max(BIO_FEATURED_MAX_LENGTH * 2), lang: z.string().max(35) }).nullable().optional(),
  // Country, city and year: left out keeps the saved value; null (or '') clears it.
  countryCode: z
    .string()
    .max(2)
    .nullable()
    .optional()
    .transform((s) => (s === undefined ? undefined : s ? s.toUpperCase() : null)),
  placeId: z.union([z.uuid(), z.literal('').transform(() => null), z.null()]).optional(),
  // '' and null first: z.coerce.number() would read them as 0.
  trainingStartYear: z
    .union([z.literal('').transform(() => null), z.null(), z.coerce.number().int()], { error: 'Enter the year as four digits, for example 2009.' })
    .optional(),
  // Required: an API client that leaves it out must not unpublish the profile by accident.
  showPublicly: z.boolean({ error: 'Say whether your profile is public.' }),
  /** ADR 0044: "List me on my school's page" (off by default); left out keeps the saved choice. */
  listOnSchoolPage: z.boolean().optional(),
});
export type ProfileUpdateInput = z.input<typeof profileUpdateInput>;

interface CleanName {
  kind: 'name' | 'alias' | 'romanization';
  value: string;
  script: string;
  lang: string;
  romanization: (typeof ROMANIZATIONS)[number] | null;
  isPrimary: boolean;
}

/**
 * The rules of plan §5.3 on parsed input: exactly one primary name, in Latin letters and of kind
 * `name`; each name fits how it says it is written; a romanization is of kind `romanization`.
 * Returns the cleaned names (NFC, spaces collapsed) or throws the field errors (`names.<i>.value`,
 * `names` for the whole list).
 */
export function checkNames(names: readonly z.output<typeof nameInput>[]): CleanName[] {
  const fields: Record<string, string> = {};
  const clean = names.map((n, i): CleanName => {
    const value = cleanName(n.value);
    const at = `names.${i}`;
    const romanization = n.script === 'Latn' ? n.romanization : null;
    const kind = romanization === 'jyutping' || romanization === 'pinyin' ? 'romanization' : n.kind === 'romanization' ? 'name' : n.kind;
    if (!value) fields[`${at}.value`] = 'Enter the name, or remove this row.';
    else if (value.length > NAME_MAX_LENGTH) fields[`${at}.value`] = `Use at most ${NAME_MAX_LENGTH} characters.`;
    else if (!/^[A-Z][a-z]{3}$/.test(n.script) || !LANG_TAG.test(n.lang)) fields[`${at}.script`] = 'Choose how this name is written.';
    else if (n.romanization !== null && n.script !== 'Latn') fields[`${at}.script`] = 'Only a name in Latin letters can be a romanization.';
    else if (!nameFitsWriting(value, n.script, n.lang, romanization)) fields[`${at}.value`] = fitMessage(value, n.script, n.lang, romanization);
    return { kind, value, script: n.script, lang: n.lang, romanization, isPrimary: n.isPrimary };
  });
  const primaries = clean.filter((n) => n.isPrimary);
  if (primaries.length === 0) fields.names = MISSING_PRIMARY_MESSAGE;
  else if (primaries.length > 1) fields.names = 'Choose one display name.';
  else {
    const i = clean.indexOf(primaries[0]!);
    // Latin script, of kind `name`, not Jyutping or pinyin; the error says what to change.
    const refusal = displayNameRefusal(primaries[0]!);
    if (refusal) {
      fields.names = MISSING_PRIMARY_MESSAGE;
      fields[`names.${i}.isPrimary`] = refusal;
    }
  }
  const seen = new Map<string, number>();
  clean.forEach((n, i) => {
    const id = `${n.script}\u0000${n.lang}\u0000${n.romanization}\u0000${n.value.toLowerCase()}`;
    if (seen.has(id) && !fields[`names.${i}.value`]) fields[`names.${i}.value`] = 'This name is already in the list.';
    seen.set(id, i);
  });
  if (Object.keys(fields).length > 0) {
    throw new ServiceError('BAD_REQUEST', fields.names ?? 'Check the highlighted fields.', fields);
  }
  return clean;
}

function fitMessage(value: string, script: string, lang: string, romanization: string | null): string {
  if (romanization === 'jyutping') return 'Write Jyutping in Latin letters with tone numbers, for example “sou1 zuk1 cing4”.';
  if (romanization === 'pinyin') return 'Write pinyin in Latin letters, for example “Sū Zhúqíng”.';
  if (script === 'Latn') return latinNameRefusal(value, 'Use Latin letters here (for example “So Chuk-ching”), or choose the script this name is written in.');
  const writing = NAME_WRITINGS.find((w) => w.lang === lang && w.script === script);
  return writing ? `This name is not written in ${writing.label}. Type it in that script, or choose how it is written under “Written in”.` : 'Choose how this name is written.';
}

// --- Reads ---------------------------------------------------------------------------------------

export interface ProfileName {
  kind: 'name' | 'alias' | 'romanization';
  value: string;
  script: string;
  lang: string;
  romanization: string | null;
  isPrimary: boolean;
}

export interface OwnProfile {
  personId: string;
  slug: string;
  visibility: 'public' | 'involved_only';
  /** Review 2026-11: staff hold the profile off the public pages (takedown.ts); the owner may still edit it. */
  takenDown: boolean;
  /** What the owner chose: the box "Show my profile publicly". While the profile is held, the choice kept for the restore. */
  wantsPublic: boolean;
  names: ProfileName[];
  bio: { body: string; lang: string } | null;
  countryCode: string | null;
  placeId: string | null;
  trainingStartYear: number | null;
  /** ADR 0044: the box "List me on my school's page" (off by default). */
  listOnSchoolPage: boolean;
}

export interface ProfileOptions {
  countries: readonly Country[];
  places: PlaceOption[];
  writings: readonly NameWriting[];
  bioLanguages: readonly { lang: string; label: string }[];
  latestStartYear: number;
  maxNames: number;
  bioMaxLength: number;
}

export interface ProfileView {
  /** Null until onboarding has created the account's own person. */
  profile: OwnProfile | null;
  options: ProfileOptions;
}

async function ownProfile(db: Executor, userId: string): Promise<OwnProfile | null> {
  const [row] = await db
    .select({
      id: person.id,
      slug: person.slug,
      visibility: person.visibility,
      takenDownAt: person.takenDownAt,
      takenDownVisibility: person.takenDownVisibility,
      countryCode: person.countryCode,
      placeId: person.placeId,
      trainingStartYear: person.trainingStartYear,
      schoolListing: person.schoolListing,
    })
    .from(person)
    .where(and(eq(person.claimedByUserId, userId), isNull(person.deletedAt)));
  if (!row) return null;
  const names = await db
    .select({ kind: personName.kind, value: personName.value, script: personName.script, lang: personName.lang, romanization: personName.romanization, isPrimary: personName.isPrimary })
    .from(personName)
    .where(eq(personName.personId, row.id))
    .orderBy(asc(personName.sortOrder), asc(personName.id));
  const bios = await db.select({ body: personBio.body, lang: personBio.lang }).from(personBio).where(eq(personBio.personId, row.id)).orderBy(asc(personBio.lang));
  const bio = bios.find((b) => b.lang === 'en') ?? bios[0] ?? null;
  return {
    personId: row.id,
    slug: row.slug,
    visibility: row.visibility,
    takenDown: row.takenDownAt !== null,
    wantsPublic: row.takenDownAt !== null ? row.takenDownVisibility === 'public' : row.visibility === 'public',
    names,
    bio,
    countryCode: row.countryCode,
    placeId: row.placeId,
    trainingStartYear: row.trainingStartYear,
    listOnSchoolPage: row.schoolListing,
  };
}

/** The form's choices; the city list holds the large cities and the person's own (`currentPlaceId`). */
export async function profileOptions(db: Executor = getDb(), currentPlaceId: string | null = null): Promise<ProfileOptions> {
  return {
    countries: COUNTRIES,
    places: await listedPlaces(db, currentPlaceId),
    writings: NAME_WRITINGS,
    bioLanguages: BIO_LANGUAGES,
    latestStartYear: new Date().getUTCFullYear(),
    maxNames: MAX_NAMES,
    bioMaxLength: BIO_MAX_LENGTH,
  };
}

/** profile.get: the account's own profile for the editor, and what the editor offers. */
export async function profileGet(principal: Principal | null): Promise<ProfileView> {
  const p = requireUser(principal);
  const db = getDb();
  const profile = await ownProfile(db, p.user.id);
  const options = await profileOptions(db, profile?.placeId ?? null);
  // ADR 0047: a featured profile has the longer biography.
  if (profile) options.bioMaxLength = bioLimit(await accountFeatured(db, p.user.id), profile.bio?.body.length ?? 0);
  return { profile, options };
}

// --- Update --------------------------------------------------------------------------------------

export interface ProfileUpdateResult {
  profile: OwnProfile;
  /** True when the save changed whether the profile is public. */
  visibilityChanged: boolean;
}

/**
 * A bound on the teachers above one person that neighbourTags walks: far more generations than
 * any lineage has, so it only stops a cycle the data should never hold from running on.
 */
export const ANCESTORS_CAP = 1_000;

/**
 * The cache tags a change to this person can affect: the person, its direct teachers and students,
 * and their lineages. With `ancestors` (a change to whether the person is public) also
 * lineage:<id> of every teacher above, in any lineage: their cached profiles and subtrees count
 * the public descendants across lineages (personCounts) and are tagged lineage:<their id> for it
 * (src/server/cache.ts). The walk takes every relationship, whatever its status, so the edges as
 * they were before the change are among them. With `ancestors` also explore-start (M05): the
 * explorer's start list counts each lineage's public people and lists a lineage only once its root
 * is public, so a lineage this change makes eligible is in none of the tags the cached list carries.
 * A name change needs none of this: every cached graph that shows the person is tagged person:<id>.
 */
export async function neighbourTags(db: Executor, personId: string, options: { ancestors?: boolean } = {}): Promise<string[]> {
  const rows = await db
    .select({ teacher: teachingRelationship.teacherPersonId, student: teachingRelationship.studentPersonId, lineageId: teachingRelationship.lineageId, rootId: lineage.rootPersonId })
    .from(teachingRelationship)
    .leftJoin(lineage, eq(lineage.id, teachingRelationship.lineageId))
    .where(or(eq(teachingRelationship.teacherPersonId, personId), eq(teachingRelationship.studentPersonId, personId)));
  const tags = [personTag(personId)];
  for (const r of rows) {
    tags.push(personTag(r.teacher), personTag(r.student), lineageTag(r.lineageId));
    if (r.rootId) tags.push(lineageTag(r.rootId));
  }
  if (options.ancestors) {
    const up = await db.execute<{ id: string }>(sql`
WITH RECURSIVE a(id) AS (
  SELECT ${personId}::uuid
  UNION
  -- One index lookup by student per person reached (as personCounts walks down).
  SELECT x.teacher_person_id
    FROM a
    CROSS JOIN LATERAL (SELECT tr.teacher_person_id FROM teaching_relationship tr WHERE tr.student_person_id = a.id OFFSET 0) x
)
SELECT id::text AS id FROM (SELECT id FROM a LIMIT ${ANCESTORS_CAP + 1}) x`);
    for (const r of up.rows) tags.push(lineageTag(r.id));
    tags.push(EXPLORE_START_TAG);
  }
  return [...new Set(tags)];
}

/**
 * Sets whether the own person is public, inside `tx`, and records the publication consent that
 * goes with it: granted when it becomes public, withdrawn when it stops being public. Only a
 * self-stewarded record follows its owner's choice (plan §6.2). Returns whether it changed.
 *
 * Hiding a public profile always leaves a `withdrawn` publication record, also when no grant was
 * ever on record (a profile that an approval made public, plan §6.2): an approval keeps a
 * self-stewarded profile hidden only while that record is the latest (relationships.ts
 * applyApproval), so the owner's choice survives every later approval (M09 review, code-1).
 */
export async function setOwnVisibility(
  tx: Transaction,
  p: Principal,
  own: { id: string; visibility: 'public' | 'involved_only'; takenDownAt?: Date | null; takenDownVisibility?: 'public' | 'involved_only' | null },
  showPublicly: boolean,
  meta: RequestMeta,
): Promise<boolean> {
  const visibility = showPublicly ? ('public' as const) : ('involved_only' as const);
  // Review 2026-11: while staff hold the profile (takedown.ts) it stays hidden whatever the box says;
  // the owner's choice is kept for the restore, in taken_down_visibility, and the consent records
  // it as always. `chosen` is what the owner had chosen before this save.
  const held = own.takenDownAt != null;
  const chosen = held ? (own.takenDownVisibility ?? 'involved_only') : own.visibility;
  const consents = await currentConsents(tx, p.user.id);
  if (showPublicly && !consents.has('publication')) await grantConsents(tx, p.user.id, p.user.role, ['publication'], meta);
  // Withdraws a grant of any version (withdrawConsents records only what is still granted), and
  // records the refusal of a public profile that was never granted (DEFAULT D03: the owner's choice
  // wins over a later approval).
  if (!showPublicly) {
    await withdrawConsents(tx, p.user.id, p.user.role, ['publication'], meta, chosen === 'public' ? { evenIfNotGiven: ['publication'] } : {});
  }
  if (held) {
    if (chosen !== visibility) await tx.update(person).set({ takenDownVisibility: visibility }).where(and(eq(person.id, own.id), eq(person.stewardship, 'self')));
    // Nothing public changes: the record stays hidden until staff restore it.
    return false;
  }
  if (own.visibility === visibility) return false;
  // DEFAULT D03: a self-stewarded record is public only while its owner keeps it so; unticking hides
  // it even when it has verified relationships (docs/plan/questions/M07.md, question 2).
  await tx.update(person).set({ visibility }).where(and(eq(person.id, own.id), eq(person.stewardship, 'self')));
  // Every public edge of the person appears or goes: lineage_membership follows (M11 review, code-2).
  await queueRecomputeForPerson(tx, own.id);
  return true;
}

/**
 * profile.publish (role replay 2026-11-25, P2-2, ADR 0060): "Show my profile publicly" in one tap,
 * from a confirmed link that is not public yet. The same consent record and the same visibility
 * change as the box in the profile editor (setOwnVisibility); nothing else of the profile changes.
 * Calling it on a public profile changes nothing.
 */
export async function profilePublish(principal: Principal | null, meta: RequestMeta): Promise<{ visibilityChanged: boolean }> {
  const p = requireUser(principal);
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const [own] = await tx
      .select({ id: person.id, visibility: person.visibility, takenDownAt: person.takenDownAt, takenDownVisibility: person.takenDownVisibility, schoolListing: person.schoolListing })
      .from(person)
      .where(and(eq(person.claimedByUserId, p.user.id), eq(person.stewardship, 'self'), isNull(person.deletedAt)))
      .for('update');
    if (!own) throw new ServiceError('NOT_FOUND', 'Create your profile first: finish setting up your account.');
    await refuseWhileHeld(tx, own.id);
    const visibilityChanged = await setOwnVisibility(tx, p, own, true, meta);
    if (visibilityChanged) {
      await writeAudit(tx, {
        action: 'person.publish',
        actorUserId: p.user.id,
        actorRole: p.user.role,
        subjectType: 'person',
        subjectId: own.id,
        before: { visibility: own.visibility },
        after: { visibility: 'public' },
        requestId: meta.requestId,
        ipHmac: meta.ipHmac,
      });
    }
    const tags = visibilityChanged ? await neighbourTags(tx, own.id, { ancestors: true }) : [];
    if (visibilityChanged && own.schoolListing) tags.push(SCHOOLS_TAG);
    return { visibilityChanged, tags };
  });
  if (outcome.tags.length > 0) invalidatePublic(outcome.tags, 'procedure');
  return { visibilityChanged: outcome.visibilityChanged };
}

/**
 * profile.update: saves the account's own profile. Refused without a session (401), for another
 * person (403), before onboarding (404) and with field errors (400), for example without a
 * Latin-script primary name.
 */
export async function profileUpdate(principal: Principal | null, raw: unknown, meta: RequestMeta): Promise<ProfileUpdateResult> {
  const p = requireUser(principal);
  const parsed = profileUpdateInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fieldErrors(parsed.error));
  const input = parsed.data;
  const db = getDb();
  // Whose profile first: a request for another person is refused before its content is judged.
  if (input.personId) {
    const [own] = await db
      .select({ id: person.id })
      .from(person)
      .where(and(eq(person.claimedByUserId, p.user.id), eq(person.stewardship, 'self'), isNull(person.deletedAt)));
    if (own?.id !== input.personId) throw new ServiceError('FORBIDDEN', NOT_YOURS_MESSAGE);
  }
  const names = checkNames(input.names);

  const fields: Record<string, string> = {};
  const bioBody = input.bio ? input.bio.body.normalize('NFC').replace(/\r\n?/g, '\n').trim() : '';
  const bioLang = input.bio?.lang ?? 'en';
  if (bioBody.length > BIO_MAX_LENGTH) {
    // ADR 0047: longer only on a featured plan, or as long as the biography already saved.
    const saved = await db
      .select({ length: sql<number>`max(char_length(${personBio.body}))::int` })
      .from(personBio)
      .innerJoin(person, eq(person.id, personBio.personId))
      .where(and(eq(person.claimedByUserId, p.user.id), isNull(person.deletedAt)));
    const limit = bioLimit(await accountFeatured(db, p.user.id), saved[0]?.length ?? 0);
    if (bioBody.length > limit) fields['bio.body'] = `Use at most ${limit} characters.`;
  }
  if (bioBody && !BIO_LANGUAGES.some((l) => l.lang === bioLang)) fields['bio.lang'] = 'Choose the language of your biography.';
  if (input.countryCode && !isCountryCode(input.countryCode)) fields.countryCode = 'Choose a country from the list.';
  const thisYear = new Date().getUTCFullYear();
  const year = input.trainingStartYear ?? undefined;
  if (year !== undefined && year < 1900) fields.trainingStartYear = `${year} is before 1900. Enter a year from 1900 to ${thisYear}.`;
  else if (year !== undefined && year > thisYear) fields.trainingStartYear = `${year} is after this year. Enter a year from 1900 to ${thisYear}.`;
  if (Object.keys(fields).length > 0) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', fields);

  const outcome = await db.transaction(async (tx) => {
    // The own person, locked for the save: two saves at once apply one after the other.
    const [own] = await tx
      .select({
        id: person.id,
        visibility: person.visibility,
        takenDownAt: person.takenDownAt,
        takenDownVisibility: person.takenDownVisibility,
        stewardship: person.stewardship,
        countryCode: person.countryCode,
        placeId: person.placeId,
        trainingStartYear: person.trainingStartYear,
        schoolListing: person.schoolListing,
      })
      .from(person)
      // Only a self-stewarded record: one kept by the archive is corrected in the review queue (M10a).
      .where(and(eq(person.claimedByUserId, p.user.id), eq(person.stewardship, 'self'), isNull(person.deletedAt)))
      .for('update');
    if (input.personId && input.personId !== own?.id) throw new ServiceError('FORBIDDEN', NOT_YOURS_MESSAGE);
    if (!own) throw new ServiceError('NOT_FOUND', 'Create your profile first: finish setting up your account.');
    // ADR 0089: no renames or other changes while an impersonation report holds the profile.
    await refuseWhileHeld(tx, own.id);

    let countryCode = input.countryCode === undefined ? own.countryCode : input.countryCode;
    const placeId = input.placeId === undefined ? own.placeId : input.placeId;
    const trainingStartYear = input.trainingStartYear === undefined ? own.trainingStartYear : input.trainingStartYear;
    // The city and the country must agree, whichever of them this save changes.
    if (placeId) {
      const [city] = await tx.select({ countryCode: place.countryCode }).from(place).where(eq(place.id, placeId));
      if (!city) throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { placeId: 'Choose a city from the list.' });
      if (countryCode && city.countryCode !== countryCode) {
        throw new ServiceError('BAD_REQUEST', 'Check the highlighted fields.', { placeId: 'This city is not in the chosen country.' });
      }
      countryCode = city.countryCode;
    }

    const before = await tx
      .select({ kind: personName.kind, script: personName.script, lang: personName.lang, romanization: personName.romanization, isPrimary: personName.isPrimary })
      .from(personName)
      .where(eq(personName.personId, own.id))
      .orderBy(asc(personName.sortOrder), asc(personName.id));
    const [bioBefore] = await tx.select({ lang: personBio.lang }).from(personBio).where(eq(personBio.personId, own.id)).limit(1);

    await tx.delete(personName).where(eq(personName.personId, own.id));
    await tx.insert(personName).values(names.map((n, i) => ({ personId: own.id, ...n, sortOrder: i })));
    const keys = await writePersonKeys(tx, own.id);

    if (input.bio !== undefined) {
      await tx.delete(personBio).where(eq(personBio.personId, own.id));
      if (bioBody) await tx.insert(personBio).values({ personId: own.id, lang: bioLang, body: bioBody });
    }

    const schoolListing = input.listOnSchoolPage ?? own.schoolListing;
    await tx
      .update(person)
      .set({ countryCode, placeId, trainingStartYear, schoolListing })
      .where(eq(person.id, own.id));
    const visibilityChanged = await setOwnVisibility(tx, p, own, input.showPublicly, meta);

    // Ids, kinds, scripts and choices only: never a name or the biography (plan §6.4).
    const shape = (list: readonly { kind: string; script: string; lang: string; romanization: string | null; isPrimary: boolean }[]) =>
      list.map((n) => ({ kind: n.kind, script: n.script, lang: n.lang, romanization: n.romanization, isPrimary: n.isPrimary }));
    await writeAudit(tx, {
      action: 'person.update',
      actorUserId: p.user.id,
      actorRole: p.user.role,
      subjectType: 'person',
      subjectId: own.id,
      before: {
        names: shape(before),
        bio: bioBefore ? { lang: bioBefore.lang } : null,
        countryCode: own.countryCode,
        placeId: own.placeId,
        trainingStartYear: own.trainingStartYear,
        visibility: own.visibility,
        schoolListing: own.schoolListing,
      },
      after: {
        names: shape(names),
        searchKeys: keys,
        bio: input.bio === undefined ? (bioBefore ? { lang: bioBefore.lang, unchanged: true } : null) : bioBody ? { lang: bioLang, length: bioBody.length } : null,
        countryCode,
        placeId,
        trainingStartYear,
        visibility: visibilityChanged ? (input.showPublicly ? 'public' : 'involved_only') : own.visibility,
        schoolListing,
      },
      requestId: meta.requestId,
      ipHmac: meta.ipHmac,
    });
    const tags = await neighbourTags(tx, own.id, { ancestors: visibilityChanged });
    // A new member of a school's page is not on that page's tags yet (ADR 0044): drop the schools
    // when the choice changes, or the profile's publicity changes while it is chosen.
    if (schoolListing !== own.schoolListing || (visibilityChanged && schoolListing)) tags.push(SCHOOLS_TAG);
    return { personId: own.id, visibilityChanged, tags };
  });

  invalidatePublic(outcome.tags, 'procedure');
  const profile = await ownProfile(db, p.user.id);
  return { profile: profile!, visibilityChanged: outcome.visibilityChanged };
}

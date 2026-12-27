// Public DTOs of the lineage API (plan §6.3, §6.4; milestone M04). Every answer of lineage.* and
// people.* has one of these shapes, and only a value that went through one of the `toPublic…`
// functions below may enter a 'use cache' function: z.object() drops every key the schema does
// not name, so a private column added to a query later cannot reach the cache or a response.
//
// The graph shape is that of plan §6.3 and src/lib/lineage-layout/types.ts (LineageGraph), plus
// `slug` and `visibility` on nodes and a `lineages` list, which the list view and the explorer
// need to link people and name lineages.

import * as z from 'zod';

export const nameSchema = z.object({
  value: z.string(),
  /** ISO 15924 script code: Latn, Hant, Hans, Cyrl, … */
  script: z.string(),
  /** BCP 47 language tag, for the `lang` attribute. */
  lang: z.string(),
  /** name, alias or romanization. */
  kind: z.string(),
  /** jyutping, pinyin, … for a romanization. */
  romanization: z.string().nullable(),
});
export type PublicNameDto = z.infer<typeof nameSchema>;

export const visibilitySchema = z.enum(['public', 'involved_only']);

/**
 * M14 (docs/adr/0016-profile-photos.md): a person's current profile photo, as the app's own
 * addresses (GET /api/photos/<id>/<content hash>/<size>.webp), never a storage key: `small` is the
 * 96 px card thumbnail, `large` the 512 px profile image (both square, WebP, without metadata). Given
 * only for a public person, or to the account whose own person it is; null when there is none. The
 * services always set it; absent (an older client's fixture) reads as null.
 */
export const photoSchema = z.object({ small: z.string(), large: z.string() });
export type PhotoDto = z.infer<typeof photoSchema>;
const photoField = photoSchema.nullable().optional();

/**
 * 'claimed' (the person's own account), 'platform' (kept by the archive) or 'unclaimed'; 'unknown'
 * for a record shown with its names only (`limited`, plan §6.4).
 */
export const claimStateSchema = z.enum(['claimed', 'platform', 'unclaimed', 'unknown']);
export type ClaimState = z.infer<typeof claimStateSchema>;

export const periodSchema = z.object({
  /** ISO 8601 prefix by precision: YYYY, YYYY-MM or YYYY-MM-DD; null when unknown. */
  from: z.string().nullable(),
  to: z.string().nullable(),
  ongoing: z.boolean(),
  precision: z.enum(['year', 'month', 'day', 'unknown']),
});
export type PeriodDto = z.infer<typeof periodSchema>;

export const relationshipStatusSchema = z.enum([
  'pending_teacher',
  'awaiting_claim',
  'under_review',
  'verified',
  'rejected',
  'withdrawn',
  'in_arbitration',
  'revoked',
]);
export type RelationshipStatusDto = z.infer<typeof relationshipStatusSchema>;

export const lineageNodeSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  displayName: z.string(),
  altNames: z.array(nameSchema),
  lifeStatus: z.string(),
  /** Journey review 2026-11-26 (P1-3): a historical record of the archive (person.kind). */
  historical: z.boolean().optional(),
  /** ADR 0098: the sources show this person practised, but no teacher is recorded. */
  teacherUnknown: z.boolean().optional(),
  claimState: claimStateSchema,
  lineageIds: z.array(z.uuid()),
  /** Students along public relationships (v_public_edge only). */
  childCount: z.number().int(),
  /** True when some of those students are not in this answer. */
  hasMoreChildren: z.boolean(),
  /** involved_only: shown only to the signed-in participant (DEFAULT D03). */
  visibility: visibilitySchema,
  /** M14: the profile photo (public people and the viewer's own person only). */
  photo: photoField,
});
export type LineageNodeDto = z.infer<typeof lineageNodeSchema>;

export const lineageEdgeSchema = z.object({
  id: z.uuid(),
  teacherId: z.uuid(),
  studentId: z.uuid(),
  lineageId: z.uuid(),
  /** DEFAULT D05: primary is the student's display-primary teacher (or the earliest); never hides the others. */
  kind: z.enum(['primary', 'converging', 'crossLineage']),
  status: relationshipStatusSchema,
  isDisplayPrimary: z.boolean(),
  /** involved_only: the signed-in participant's own relationship, not public (DEFAULT D03). */
  visibility: visibilitySchema,
  periods: z.array(periodSchema),
  /**
   * M10b (DEFAULT D04/D13): the teacher approved this link while their instructor evidence was not
   * verified; the relationship panel says "Approved by an unverified instructor". The services
   * always set it; absent (an older client's fixture) reads as false.
   */
  approvedByUnverifiedInstructor: z.boolean().optional(),
  /**
   * Journey review 2026-11-26 (P1-3, ADR 0077): for a link the archive entered, how sure the record
   * is: documented, a traditional account, or disputed by historians; null for a link a teacher
   * confirmed. Absent (an older client's fixture) reads as null.
   */
  certainty: z.enum(['documented', 'traditional', 'disputed']).nullable().optional(),
  /** P1-3: the archive's public source line ("According to …"); never the staff-only note. */
  publicSource: z.string().nullable().optional(),
});
export type LineageEdgeDto = z.infer<typeof lineageEdgeSchema>;

export const hiddenCountSchema = z.object({ teachers: z.number().int(), students: z.number().int() });

export const lineageRefSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  /** DEFAULT D22: null when the root is unknown or not public. */
  rootPersonId: z.uuid().nullable(),
});
export type LineageRefDto = z.infer<typeof lineageRefSchema>;

export const lineageGraphSchema = z.object({
  focusId: z.uuid().nullable(),
  /** Changes whenever the nodes or edges of this answer change. */
  dataVersion: z.string(),
  nodes: z.array(lineageNodeSchema),
  edges: z.array(lineageEdgeSchema),
  /** Public teachers and students of a node that are not in this answer (v_public_edge only). */
  hiddenCounts: z.record(z.string(), hiddenCountSchema),
  lineages: z.array(lineageRefSchema),
  /** True when the node cap (about 500) cut the answer. */
  truncated: z.boolean(),
});
export type LineageGraphDto = z.infer<typeof lineageGraphSchema>;

export const lineagePathSchema = z.object({
  /** From the earliest known teacher down to the focus. */
  personIds: z.array(z.uuid()),
  /** personIds[i] taught personIds[i + 1] through edgeIds[i]. */
  edgeIds: z.array(z.uuid()),
});
export type LineagePathDto = z.infer<typeof lineagePathSchema>;

export const lineagePathsSchema = lineageGraphSchema.extend({
  paths: z.array(lineagePathSchema),
  /** Complete routes found, counted up to PATHS_COUNT_CAP. */
  totalPaths: z.number().int(),
  /** True when there are more routes than totalPaths. */
  totalPathsCapped: z.boolean(),
});
export type LineagePathsDto = z.infer<typeof lineagePathsSchema>;

/**
 * ADR 0045: the lineage card of a public person whose account's plan includes it: their public
 * routes of descent (the same answer as lineage.paths, public views only), from the earliest
 * known teacher down to them.
 */
export const lineageCardSchema = z.object({
  personId: z.uuid(),
  slug: z.string(),
  paths: lineagePathsSchema,
});
export type LineageCardDto = z.infer<typeof lineageCardSchema>;

export const personCountsSchema = z.object({
  teachers: z.number().int(),
  students: z.number().int(),
  /** Distinct descendants along public relationships, counted up to DESCENDANTS_CAP. */
  descendants: z.number().int(),
  descendantsCapped: z.boolean(),
});

export const personProfileSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  displayName: z.string(),
  altNames: z.array(nameSchema),
  kind: z.string(),
  lifeStatus: z.string(),
  claimState: claimStateSchema,
  countryCode: z.string().nullable(),
  /** City level only, never a point (plan §6.4). */
  cityName: z.string().nullable(),
  bio: z.string().nullable(),
  /** Journey review 2026-11-26 (P1-3, ADR 0077): the era of a historical record ("d. 1901"); null otherwise. */
  era: z.string().nullable().optional(),
  /** ADR 0093: the year of death of a historical record; null otherwise. */
  deathYear: z.number().int().nullable().optional(),
  birthYear: z.number().int().nullable().optional(),
  /**
   * M10b (DEFAULT D04/D13): a Sifu account's record is an instructor, "verified" once an archivist
   * approved their evidence and "unverified" until then; null for anyone else.
   */
  instructor: z.enum(['verified', 'unverified']).nullable(),
  /**
   * ADR 0089: an impersonation report holds the profile while the administrators check who it
   * belongs to. The profile says "Identity under review" and shows no instructor mark meanwhile.
   */
  identityHold: z.boolean().optional(),
  /**
   * ADR 0098: the sources show the person practised, but no teacher is recorded: the lineage they
   * are known in (one of `lineages`, or null) and the public source line. Null when a teacher is
   * on the record or nothing was said.
   */
  teacherUnknown: z.object({ lineageId: z.uuid().nullable(), source: z.string().nullable() }).nullable().optional(),
  visibility: visibilitySchema,
  /** The signed-in account's own person. */
  isOwn: z.boolean(),
  /** M14: the profile photo (a public person, or the viewer's own); null for a `limited` record. */
  photo: photoField,
  /**
   * Only the names are given (no bio, place, life status, kind or claim state): a record that is not
   * public, shown to the viewer because of their own request, which its person has not answered yet
   * (plan §6.4).
   */
  limited: z.boolean(),
  counts: personCountsSchema,
  lineages: z.array(lineageRefSchema),
});
export type PersonProfileDto = z.infer<typeof personProfileSchema>;

const personRefSchema = lineageNodeSchema.pick({
  id: true,
  slug: true,
  displayName: true,
  altNames: true,
  lifeStatus: true,
  claimState: true,
  visibility: true,
  photo: true,
});

export const studentEntrySchema = z.object({
  person: personRefSchema,
  edges: z.array(lineageEdgeSchema.omit({ kind: true, teacherId: true, studentId: true })),
  /** Every period of every relationship has ended. */
  historical: z.boolean(),
  /** This student's own public students (v_public_edge only). */
  studentCount: z.number().int(),
  /** The student's other public teachers, at most 3: the display-primary one first, then the earliest. */
  otherTeachers: z.array(z.object({ person: personRefSchema, lineageId: z.uuid() })),
  /** How many other public teachers the student has. */
  otherTeachersTotal: z.number().int(),
});
export type StudentEntryDto = z.infer<typeof studentEntrySchema>;

export const studentsPageSchema = z.object({
  personId: z.uuid(),
  page: z.number().int(),
  pageSize: z.number().int(),
  /** 'name' (alphabetical) or 'seniority' (earliest dated training first, undated last). */
  order: z.enum(['name', 'seniority']),
  /** Public students with a current relationship, and those whose training has ended. */
  activeTotal: z.number().int(),
  historicalTotal: z.number().int(),
  pageCount: z.number().int(),
  active: z.array(studentEntrySchema),
  historical: z.array(studentEntrySchema),
  /** The signed-in teacher's own requests (involved_only, DEFAULT D03), on page 1 only, never counted above. */
  own: z.array(studentEntrySchema),
  lineages: z.array(lineageRefSchema),
});
export type StudentsPageDto = z.infer<typeof studentsPageSchema>;

/** Strips everything the public graph schema does not name. */
export function toPublicGraph(value: LineageGraphDto): LineageGraphDto {
  return lineageGraphSchema.parse(value);
}

/**
 * ADR 0047: the links of a featured profile, as people.links answers: the label and the https
 * address the owner gave, in their order; nothing else of the row (no dates, no person id).
 */
export const profileLinksSchema = z.object({
  links: z.array(z.object({ id: z.uuid(), label: z.string(), url: z.string() })),
});
export type ProfileLinksDto = z.infer<typeof profileLinksSchema>;

export function toPublicProfileLinks(value: ProfileLinksDto): ProfileLinksDto {
  return profileLinksSchema.parse(value);
}

/** ADR 0050: the videos of a public person, as many as their plan includes; the provider and id only. */
export const profileVideosSchema = z.object({
  videos: z.array(z.object({ id: z.uuid(), title: z.string(), provider: z.enum(['youtube', 'vimeo']), videoId: z.string(), thumbnail: z.string().nullable() })),
});
export type ProfileVideosDto = z.infer<typeof profileVideosSchema>;

export function toPublicProfileVideos(value: ProfileVideosDto): ProfileVideosDto {
  return profileVideosSchema.parse(value);
}

/**
 * ADR 0095: the parts of the system a public person learned from or taught to another public person
 * (the long pole), kept apart from the lineage. The other person by address and Latin name only;
 * never the staff source, who entered it or why a part ended.
 */
const partRowSchema = z.object({
  id: z.uuid(),
  part: z.string(),
  person: z.object({ slug: z.string(), displayName: z.string() }),
  fromYear: z.number().int().nullable(),
  toYear: z.number().int().nullable(),
  certainty: z.enum(['documented', 'traditional', 'disputed']),
  publicSource: z.string().nullable(),
});
export const profilePartsSchema = z.object({ learned: z.array(partRowSchema), taught: z.array(partRowSchema) });
export type ProfilePartsDto = z.infer<typeof profilePartsSchema>;

export function toPublicProfileParts(value: ProfilePartsDto): ProfilePartsDto {
  return profilePartsSchema.parse(value);
}

/**
 * ADR 0100: the books and articles tied to a public person, as cited, with the other public people
 * each work is tied to (address and Latin name only). Never who entered a work, a removed work or
 * the moderators' reason.
 */
const bibliographyRole = z.enum(['author', 'about', 'mentioned']);
const bibliographyRowSchema = z.object({
  id: z.uuid(),
  role: bibliographyRole,
  kind: z.enum(['book', 'article', 'chapter', 'thesis', 'other']),
  title: z.string(),
  lang: z.string().nullable(),
  titleEn: z.string().nullable(),
  authors: z.string().nullable(),
  year: z.number().int().nullable(),
  container: z.string().nullable(),
  isbn: z.string().nullable(),
  url: z.string().nullable(),
  note: z.string().nullable(),
  /** ADR 0101: the cover picture's two renditions, or null. */
  cover: z.object({ small: z.string(), large: z.string() }).nullable(),
  people: z.array(z.object({ slug: z.string(), displayName: z.string(), role: bibliographyRole })),
});
export const profileBibliographySchema = z.object({ works: z.array(bibliographyRowSchema) });
export type ProfileBibliographyDto = z.infer<typeof profileBibliographySchema>;

export function toPublicProfileBibliography(value: ProfileBibliographyDto): ProfileBibliographyDto {
  return profileBibliographySchema.parse(value);
}

/**
 * ADR 0100: one page of the public library: the works of the catalogue tied to at least one public
 * person (never a removed work or who entered it), each with its public people, and the languages
 * the library holds, for the filter.
 */
export const LIBRARY_PAGE_SIZE = 30;
export const librarySchema = z.object({
  works: z.array(bibliographyRowSchema.omit({ role: true })),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  langs: z.array(z.string()),
});
export type LibraryDto = z.infer<typeof librarySchema>;

export function toPublicLibrary(value: LibraryDto): LibraryDto {
  return librarySchema.parse(value);
}

/** ADR 0049: whether a public person shows the Supporter badge. */
export const supporterSchema = z.object({ supporter: z.boolean() });
export type SupporterDto = z.infer<typeof supporterSchema>;

export function toPublicSupporter(value: SupporterDto): SupporterDto {
  return supporterSchema.parse(value);
}

export function toPublicLineageCard(value: LineageCardDto): LineageCardDto {
  return lineageCardSchema.parse(value);
}

export function toPublicPaths(value: LineagePathsDto): LineagePathsDto {
  return lineagePathsSchema.parse(value);
}

export function toPublicProfile(value: PersonProfileDto): PersonProfileDto {
  return personProfileSchema.parse(value);
}

export function toPublicStudents(value: StudentsPageDto): StudentsPageDto {
  return studentsPageSchema.parse(value);
}

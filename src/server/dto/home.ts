// The public DTOs of the home page's panel (ADR 0107): lineage.home, one line of the lineage of the
// day from its recorded root down (journey review 2026-11-26, P1-4; ADR 0078), and home.picks, the
// Sifu and the student of the day. Only what the public views already show (plan §6.4): names,
// photos, city, life status, the year training began and the link's public state.

import * as z from 'zod';

import { photoSchema } from './public';

export const homeLineSchema = z.object({
  lineage: z
    .object({
      id: z.uuid(),
      slug: z.string(),
      name: z.string(),
      /** Everyone on the public record of the lineage, their cities and the generations from the root. */
      people: z.number().int(),
      cities: z.number().int(),
      generations: z.number().int(),
    })
    .nullable(),
  /** From the root down; empty when no lineage has a public root with public students. */
  people: z.array(
    z.object({
      id: z.uuid(),
      slug: z.string(),
      displayName: z.string(),
      /** The first name in another script, with its language tag. */
      original: z.object({ text: z.string(), lang: z.string() }).nullable(),
      city: z.string().nullable(),
      /** The year this person began training with the one above (null for the root, or not recorded). */
      startYear: z.number().int().nullable(),
      living: z.boolean(),
      /** Public students in this lineage. */
      students: z.number().int(),
      photo: photoSchema.nullable(),
    }),
  ),
  /** The link from each person to the next: its public state and, for an archive link, its certainty. */
  links: z.array(
    z.object({
      status: z.enum(['verified', 'in_arbitration']),
      certainty: z.enum(['documented', 'traditional', 'disputed']).nullable(),
    }),
  ),
});
export type HomeLineDto = z.infer<typeof homeLineSchema>;

/** The only way the answer leaves the service: through the schema, which strips anything else. */
export function toPublicHomeLine(value: HomeLineDto): HomeLineDto {
  return homeLineSchema.parse(value);
}

const pathPersonSchema = z.object({ id: z.uuid(), slug: z.string(), displayName: z.string(), photo: photoSchema.nullable() });

/** ADR 0107: the Sifu or the student of the day, from the public record only. */
export const homePersonSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  displayName: z.string(),
  original: z.object({ text: z.string(), lang: z.string() }).nullable(),
  photo: photoSchema.nullable(),
  city: z.string().nullable(),
  /** False for a master of the archive, shown on a day without a Sifu. */
  living: z.boolean(),
  /** The recorded years or era of a historical person. */
  years: z.string().nullable(),
  /** The rank and school, only on a plan with the featured profile (ADR 0047). */
  rank: z.string().nullable(),
  school: z.object({ slug: z.string(), name: z.string() }).nullable(),
  /** The first recorded year of teaching and of training. */
  teachingSince: z.number().int().nullable(),
  trainingSince: z.number().int().nullable(),
  /** Public students, and how many of them teach now. */
  students: z.number().int(),
  teachingStudents: z.number().int(),
  /** The lineage of the display-primary link, or of the students of a founder. */
  lineage: z.object({ name: z.string() }).nullable(),
  /** Whether the first person of `path` is the recorded root of that lineage. */
  fromFounder: z.boolean(),
  /** From the earliest teacher down to this person; only this person when no teacher is public. */
  path: z.array(pathPersonSchema),
  /** The link from each person of `path` to the next. */
  links: homeLineSchema.shape.links,
});
export type HomePersonDto = z.infer<typeof homePersonSchema>;

export const homePicksSchema = z.object({
  sifu: homePersonSchema.nullable(),
  student: homePersonSchema.nullable(),
  /** Who was picked on the days before, newest first. */
  earlier: z.array(
    z.object({
      day: z.iso.date(),
      slot: z.enum(['sifu', 'student']),
      person: pathPersonSchema,
    }),
  ),
});
export type HomePicksDto = z.infer<typeof homePicksSchema>;

/** The only way the picks leave the service: through the schema, which strips anything else. */
export function toPublicHomePicks(value: HomePicksDto): HomePicksDto {
  return homePicksSchema.parse(value);
}

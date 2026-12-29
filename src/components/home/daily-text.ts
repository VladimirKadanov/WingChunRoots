// The words of the home page's daily panel (ADR 0107), apart from its markup so they are tested on
// their own: only what the public record says, and nothing where it says nothing.

import type { LinkKind } from '@/components/ink/link-stroke';
import { relationStatus } from '@/components/lineage/status';
import type { HomePersonDto } from '@/server/dto/home';

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

export const countWord = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** The line under the name: the city, and where the person stands. `name` is set apart, untranslated. */
export function personMeta(person: HomePersonDto, slot: 'sifu' | 'student'): { text: string; name?: string }[] {
  const parts: { text: string; name?: string }[] = [];
  if (person.years) parts.push({ text: person.years });
  if (person.city) parts.push({ text: person.city });
  const teacher = person.path.at(-2);
  if (slot === 'sifu' && person.school) parts.push({ text: 'Teaches at ', name: person.school.name });
  else if (teacher) parts.push({ text: 'Student of ', name: teacher.displayName });
  else if (person.fromFounder && person.lineage) parts.push({ text: 'Founder (as recorded) of ', name: person.lineage.name });
  return parts;
}

/** One or two sentences of facts, or an empty string. */
export function personFacts(person: HomePersonDto, slot: 'sifu' | 'student'): string {
  const out: string[] = [];
  if (!person.living) out.push('A master from the archive.');
  if (person.rank) out.push(`${person.rank}.`);
  if (person.students > 0) {
    if (slot === 'sifu' && person.living && person.teachingSince) out.push(`Teaching since ${person.teachingSince}.`);
    if (slot === 'student' && person.living && person.trainingSince) out.push(`Training since ${person.trainingSince}.`);
    const teaching =
      person.teachingStudents === 0 ? '' : person.teachingStudents === person.students ? (person.students === 1 ? ', who now teaches' : ', all of whom teach') : `, ${person.teachingStudents} of whom ${person.teachingStudents === 1 ? 'teaches' : 'teach'}`;
    out.push(`${person.students} confirmed ${countWord(person.students, 'student', 'students')}${teaching}.`);
  } else if (person.living && person.trainingSince) out.push(`Training since ${person.trainingSince}.`);
  return out.join(' ');
}

/** "Two links from the founder, both verified". */
export function chainLabel(person: HomePersonDto): string {
  const n = person.links.length;
  const verified = person.links.filter((l) => relationStatus(l.status, l.certainty).label === 'Verified').length;
  const from = person.fromFounder ? 'the founder' : 'the earliest teacher on record';
  const state = verified === 0 ? '' : verified === n ? (n === 1 ? ', verified' : n === 2 ? ', both verified' : ', all verified') : `, ${verified} verified`;
  return `${WORDS[n] ?? n} ${countWord(n, 'link', 'links')} from ${from}${state}`;
}

export type PathStep = { link: LinkKind } & ({ kind: 'person'; person: HomePersonDto['path'][number] } | { kind: 'more'; count: number });

/** At most five places: the whole path, or its first person, how many are between, and the last three. */
export function shortPath(person: HomePersonDto): PathStep[] {
  const kinds = person.links.map((l) => relationStatus(l.status, l.certainty).kind);
  // `link` is the link above the step; the first step has none and never draws it.
  const all: PathStep[] = person.path.map((p, i) => ({ kind: 'person', person: p, link: kinds[i - 1] ?? 'verified' }));
  if (all.length <= 5) return all;
  return [all[0]!, { kind: 'more', count: all.length - 4, link: kinds[0]! }, ...all.slice(-3)];
}

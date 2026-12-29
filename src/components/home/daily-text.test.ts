// The words of the home page's daily panel (ADR 0107): only what the record says.

import { describe, expect, it } from 'vitest';

import type { HomePersonDto } from '@/server/dto/home';
import { chainLabel, personFacts, personMeta, shortPath } from './daily-text';

const verified = { status: 'verified', certainty: null } as const;
const step = (n: number) => ({ id: `id-${n}`, slug: `demo-${n}`, displayName: `Demo Person ${n}`, photo: null });
function person(over: Partial<HomePersonDto> = {}, steps = 3): HomePersonDto {
  return {
    id: 'id', slug: 'demo-x', displayName: 'Demo X', original: null, photo: null, city: 'Sofia', living: true, years: null, rank: null, school: null,
    teachingSince: null, trainingSince: 2011, students: 0, teachingStudents: 0, lineage: { name: 'Demo Lineage' }, fromFounder: true,
    path: Array.from({ length: steps }, (_, i) => step(i)), links: Array.from({ length: steps - 1 }, () => verified), ...over,
  };
}
const flat = (parts: { text: string; name?: string }[]) => parts.map((p) => p.text + (p.name ?? '')).join(' · ');

describe('the daily panel in words', () => {
  it('names the school a Sifu teaches at, else the teacher, else the lineage of a founder', () => {
    const school = { slug: 'demo-hall', name: 'Demo Hall' };
    expect(flat(personMeta(person({ school }), 'sifu'))).toBe('Sofia · Teaches at Demo Hall');
    expect(flat(personMeta(person({ school }), 'student'))).toBe('Sofia · Student of Demo Person 1');
    expect(flat(personMeta(person({ city: null, years: '1893–1972' }, 1), 'sifu'))).toBe('1893–1972 · Founder (as recorded) of Demo Lineage');
  });

  it('counts students and those who teach, and says nothing where the record says nothing', () => {
    expect(personFacts(person({ students: 14, teachingStudents: 3, teachingSince: 1998 }), 'sifu')).toBe('Teaching since 1998. 14 confirmed students, 3 of whom teach.');
    expect(personFacts(person({ students: 1, teachingStudents: 1 }), 'student')).toBe('Training since 2011. 1 confirmed student, who now teaches.');
    expect(personFacts(person(), 'student')).toBe('Training since 2011.');
    expect(personFacts(person({ trainingSince: null }), 'student')).toBe('');
    expect(personFacts(person({ living: false, students: 2 }), 'sifu')).toBe('A master from the archive. 2 confirmed students.');
  });

  it('calls only confirmed links verified', () => {
    expect(chainLabel(person())).toBe('Two links from the founder, both verified');
    expect(chainLabel(person({}, 2))).toBe('One link from the founder, verified');
    expect(chainLabel(person({ fromFounder: false, links: [{ status: 'verified', certainty: 'traditional' }, verified, verified] }, 4))).toBe('Three links from the earliest teacher on record, 2 verified');
    expect(chainLabel(person({ links: [{ status: 'in_arbitration', certainty: null }] }, 2))).toBe('One link from the founder');
  });

  it('shortens a long path to its first person, a count and the last three', () => {
    expect(shortPath(person({}, 5)).map((s) => s.kind)).toEqual(['person', 'person', 'person', 'person', 'person']);
    const long = shortPath(person({}, 12));
    expect(long.map((s) => (s.kind === 'person' ? s.person.id : `+${s.count}`))).toEqual(['id-0', '+8', 'id-9', 'id-10', 'id-11']);
  });
});

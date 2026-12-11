// "I trained with <name>" on a person's profile: where it leads, from the public profile alone
// (the rules of relationships.request and relationships.requestHistorical), so the page offers it
// only where the form can take it.

import type { PersonProfileDto } from '@/server/dto/public';

/**
 * Where "I trained with <name>" leads, or null when a student cannot name this person: a living
 * person with their own account is asked through relationships.request (/dashboard/teachers/new);
 * a historical or deceased one is confirmed by the reviewers from evidence
 * (/dashboard/teachers/historical). A living record without its own account cannot be asked yet
 * (relationships.request refuses it), nor can a record that is not public or one's own. A visitor
 * goes to sign-in first, with the form as `next`, so the chosen teacher survives the sign-in (the
 * dashboard guard alone would drop the query).
 */
/** ADR 0093: the link is offered for this many years after a recorded year of death. */
export const TRAINED_WITH_YEARS = 90;
/** The same without a year of death: this many years after the year of birth. */
export const TRAINED_WITH_BIRTH_YEARS = 150;

export function trainedWithHref(
  profile: Pick<PersonProfileDto, 'slug' | 'visibility' | 'limited' | 'isOwn' | 'kind' | 'lifeStatus' | 'claimState' | 'deathYear' | 'birthYear'>,
  signedIn: boolean,
  thisYear: number = new Date().getFullYear(),
): string | null {
  if (profile.visibility !== 'public' || profile.limited || profile.isOwn) return null;
  // ADR 0093: nobody alive trained with a person who died that long ago.
  if (typeof profile.deathYear === 'number' && thisYear - profile.deathYear > TRAINED_WITH_YEARS) return null;
  if (typeof profile.deathYear !== 'number' && typeof profile.birthYear === 'number' && thisYear - profile.birthYear > TRAINED_WITH_BIRTH_YEARS) return null;
  const teacher = `?teacher=${encodeURIComponent(profile.slug)}`;
  let path: string;
  if (profile.kind === 'historical' || profile.lifeStatus === 'deceased') path = `/dashboard/teachers/historical${teacher}`;
  else if (profile.kind === 'living' && profile.claimState === 'claimed') path = `/dashboard/teachers/new${teacher}`;
  else return null;
  return signedIn ? path : `/sign-in?next=${encodeURIComponent(path)}`;
}

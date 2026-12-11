// Walkthrough 2026-12-11 (docs/adr/0093-archive-walkthrough.md): the years of a historical record
// in words, before the era as the archive words it.

/** ADR 0093: "1820–1890", "b. 1820" or "d. 1890" first, then the era as the archive words it. */
export function eraLine(birthYear: number | null, deathYear: number | null, era: string | null): string | null {
  const years = birthYear !== null && deathYear !== null ? `${birthYear}–${deathYear}` : birthYear !== null ? `b. ${birthYear}` : deathYear !== null ? `d. ${deathYear}` : null;
  const parts = [years, era].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(' · ') : null;
}

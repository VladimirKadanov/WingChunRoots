// Where a person is, as the pages write it (M09 review, screens-8): the English name of an ISO
// 3166-1 region code ("United Kingdom" for "GB") through Intl.DisplayNames, or the code itself
// where the runtime knows no name for it. Pure, so a server page and a client island describe the
// same teacher the same way (the request form's palette choice, its ?teacher= start and the search
// results of its form without JavaScript).

const regions = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region', fallback: 'code' }) : null;

/**
 * Walkthrough 2026-12-04: the names whose CLDR data differs between Node ("Hong Kong SAR China")
 * and the browsers ("Hong Kong"), so a server page and a client island wrote different text and
 * React stopped hydrating /schools (error 418). The short CLDR forms, fixed here for both.
 */
const SAME_EVERYWHERE: Readonly<Record<string, string>> = { HK: 'Hong Kong', MO: 'Macao', PS: 'Palestine' };

/** The country's English name; null without a code. */
export function countryName(code: string | null | undefined): string | null {
  if (!code) return null;
  const fixed = SAME_EVERYWHERE[code.toUpperCase()];
  if (fixed) return fixed;
  try {
    return regions?.of(code) ?? code;
  } catch {
    // Not a region code at all (a RangeError): shown as it is.
    return code;
  }
}

/** "Sofia · Bulgaria · Demo Lineage A": the city, the country and the lineage that are known. */
export function placeLine({ city, countryCode, lineage }: { city?: string | null; countryCode?: string | null; lineage?: string | null }): string {
  return [city, countryName(countryCode), lineage].filter(Boolean).join(' · ');
}

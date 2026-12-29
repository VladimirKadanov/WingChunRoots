// The school finder's list (milestone M11; plan §5.3, §5.6): one row per school with its name (the
// link to its page), its city, its distance from the search centre in whole kilometres, its
// instructors and how its location is shown. Shared by the server page (the list view, and the
// fallback without WebGL2) and the client island (the side list and the phone's sheet), so both
// show the same rows. No hooks: it renders on the server and in the client alike.
//
// Location is never told by colour alone (CLAUDE.md §10): an exact location has a solid pin and
// the words "Exact location"; a city-only school a hollow ring and "Private club, by invitation".
//
// ADR 0052: each row also shows the school's logo (or its monogram seal), the days it trains and
// "First lesson free" when the school says so, in words.

import Link from 'next/link';

import { NameText } from '@/components/account/person-names';
import { Emblem } from '@/components/ink/ink-art';
import { cx } from '@/lib/cx';
import type { SchoolPinDto } from '@/server/dto/schools';
import { CityRingMark, ExactPinMark } from './marks';
import { countryName } from '@/lib/regions';

export const EXACT_LABEL = 'Exact location';
export const CITY_ONLY_LABEL = 'Private club, by invitation';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_NAMES_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** ADR 0052: "Trains Mon · Wed · Sat", with the whole names for a screen reader. */
function TrainingDays({ days }: { days: readonly number[] }) {
  if (days.length === 0) return null;
  return (
    <p className="text-sm" data-testid="school-days">
      <span className="text-fg-muted">Trains </span>
      <span aria-hidden="true">{days.map((d) => DAY_NAMES[d - 1]).join(' · ')}</span>
      <span className="sr-only">{days.map((d) => DAY_NAMES_LONG[d - 1]).join(', ')}</span>
    </p>
  );
}

/** The words of a school's location: exact, or city only. */
export function locationText(school: Pick<SchoolPinDto, 'precision' | 'city'>): string {
  return school.precision === 'exact' ? EXACT_LABEL : `${CITY_ONLY_LABEL} · ${school.city} (city only)`;
}

/** `label` replaces the words, for the control panel in Bulgarian. */
export function LocationTag({ precision, className, label }: { precision: SchoolPinDto['precision']; className?: string; label?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-sm', className)} data-precision={precision}>
      {precision === 'exact' ? <ExactPinMark size={18} /> : <CityRingMark size={18} />}
      {label ?? (precision === 'exact' ? EXACT_LABEL : CITY_ONLY_LABEL)}
    </span>
  );
}

/** "23 schools within 50 km · Demo Lineage A": the finder's summary line (plan M11, In scope 6). */
export function summaryText(count: number, radiusKm: number | null, near: string | null, lineage: string | null): string {
  const schools = `${count.toLocaleString('en')} ${count === 1 ? 'school' : 'schools'}`;
  const where = radiusKm === null ? '' : ` within ${radiusKm} km${near ? ` of ${near}` : ''}`;
  return `${schools}${where}${lineage ? ` · ${lineage}` : ' · all lineages'}`;
}

export interface SchoolListProps {
  schools: readonly SchoolPinDto[];
  /** The selected school (the map's pin), marked and scrolled to by the island. */
  selectedId?: string | null;
  /** With the map: "Show on the map" for each school. */
  onShow?: (id: string) => void;
  className?: string;
}

export function SchoolList({ schools, selectedId = null, onShow, className }: SchoolListProps) {
  return (
    <ul className={cx('grid', className)} data-testid="school-list">
      {schools.map((school) => {
        const selected = school.id === selectedId;
        return (
          <li
            key={school.id}
            data-id={school.id}
            data-testid="school-row"
            data-slug={school.slug}
            data-selected={selected ? 'true' : undefined}
            className={cx(
              'grid gap-1 border-b border-border-subtle py-3',
              // The selected row: a solid ink bar and bold name, never colour alone. Only that row has
              // a left border (the others are padded by its width instead): forced colours draw every
              // border, a transparent one too, in CanvasText (review screens-11).
              selected ? 'border-l-4 border-l-fg pl-3' : 'pl-4',
            )}
          >
            <div className="flex items-center gap-3">
              <Emblem logo={school.logo ? { large: school.logo } : null} name={school.name} shape="seal" className="size-11" />
              <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <Link href={`/schools/${school.slug}`} className={cx('link inline-flex min-h-11 items-center font-display text-lg [overflow-wrap:anywhere]', selected && 'font-bold')}>
                {school.name}
              </Link>
              {school.distanceKm !== null ? (
                <span className="text-sm text-fg-muted" data-testid="school-distance">
                  {school.distanceKm.toLocaleString('en')} km
                </span>
              ) : null}
              </div>
            </div>
            <p className="text-sm text-fg-muted">
              {school.city}, {countryName(school.countryCode) ?? school.countryCode}
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <LocationTag precision={school.precision} />
              {school.firstTrialFree ? (
                <span className="rounded-xs border border-border-strong px-2 py-0.5 text-label uppercase" data-testid="school-first-free">
                  First lesson free
                </span>
              ) : null}
            </div>
            <TrainingDays days={school.days} />
            {school.instructors.length > 0 ? (
              <p className="text-sm">
                <span className="text-fg-muted">{school.instructors.length === 1 ? 'Instructor ' : 'Instructors '}</span>
                {school.instructors.map((instructor, i) => (
                  <span key={instructor.id}>
                    {i > 0 ? ', ' : null}
                    <NameText name={instructor.displayName} />
                  </span>
                ))}
              </p>
            ) : null}
            {/* M21: every school of the finder is public (v_public_school), so it takes trial lesson
                requests; the form asks a visitor without a session to sign in and comes back. */}
            <p className="flex flex-wrap gap-x-5">
              <Link href={`/schools/${school.slug}/trial`} className="link inline-flex min-h-11 items-center text-sm" data-testid="school-trial-link">
                {/* Role replay 2026-11-25 (P3-7): a private club is asked for a visit. */}
                {school.precision === 'exact' ? 'Request a trial lesson' : 'Ask to visit'}
                <span className="sr-only">: {school.name}</span>
              </Link>
            </p>
            {onShow ? (
              <p>
                <button
                  type="button"
                  className="link inline-flex min-h-11 items-center text-sm"
                  aria-pressed={selected}
                  onClick={() => onShow(school.id)}
                  data-testid="show-on-map"
                >
                  Show on the map<span className="sr-only">: {school.name}</span>
                </button>
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

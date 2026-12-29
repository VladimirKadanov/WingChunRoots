// The school finder's "no results" (milestone M11), with the next step for an instructor: list a
// school. Shared by the list without JavaScript (/schools?view=list) and the map view's island.

import Link from 'next/link';

/** `searched`: false when nothing was searched for, and so no school is public yet (staging test 2026-12-29). */
export function SchoolEmpty({ searched }: { searched: boolean }) {
  return (
    <div className="grid gap-1 py-4" data-testid="school-empty">
      <p className="text-fg-muted">{searched ? 'No public school matches this search. Try a larger radius, another place or all lineages.' : 'No school is listed yet.'}</p>
      <p className="text-sm text-fg-muted">
        Teach Wing Chun?{' '}
        <Link href="/dashboard/schools/new" prefetch={false} className="link inline-flex min-h-11 items-center">
          List your school
        </Link>
      </p>
    </div>
  );
}

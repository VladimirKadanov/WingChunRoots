// Tester feedback 2026-12-16 (docs/adr/0098-tester-feedback-1216.md): the sources show the person
// practised Wing Chun, but no teacher is recorded anywhere. Said in words where the teachers would
// be listed, with the lineage they are known in and the public source line, when the archive gave them.

import type { LineageRefDto, PersonProfileDto } from '@/server/dto/public';
import { LineageName } from './person-name';
import { EmptyState } from './states';

export function TeacherUnknown({ mark, lineages }: { mark: NonNullable<PersonProfileDto['teacherUnknown']>; lineages: ReadonlyMap<string, LineageRefDto> }) {
  const lineage = mark.lineageId ? lineages.get(mark.lineageId) : undefined;
  return (
    <EmptyState>
      <span data-testid="teacher-unknown">
        Practised Wing Chun{lineage ? (
          <>
            {' '}
            in <LineageName name={lineage.name} />
          </>
        ) : null}
        ; the teacher is not known, as recorded.
        {mark.source ? <span className="mt-1 block text-sm text-fg-muted">According to {mark.source}</span> : null}
      </span>
    </EmptyState>
  );
}

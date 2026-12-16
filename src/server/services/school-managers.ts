// Co-managers of a school listing (tester feedback 2026-12-16, docs/adr/0098-tester-feedback-1216.md).
// The listing account (school.created_by_user_id) may let other instructors of the school manage the
// listing with it: edit it and its schedule, answer its trial lessons and confirm it. The plan that
// allows the public pin stays the listing account's.

import { type AnyColumn, type SQL, sql } from 'drizzle-orm';

/**
 * The SQL condition "this account is a co-manager of the school `schoolId`": an instructor of it
 * (listed or accepted) whose own record belongs to the account, given can_manage by the listing account.
 */
export function coManagerOf(schoolId: SQL | AnyColumn, userId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM school_instructor si JOIN person cp ON cp.id = si.person_id
                      WHERE si.school_id = ${schoolId} AND si.can_manage AND si.status IN ('listed', 'accepted')
                        AND cp.claimed_by_user_id = ${userId}::uuid AND cp.deleted_at IS NULL)`;
}

// Schools and the map (milestone M11, Done when 3; plan §6.4) against PostGIS, on the seeded demo
// data: a school 49 km away is returned and one 51 km away is not; EXPLAIN of the service's own
// radius query shows the GiST index on the geography column; app_public_ro cannot read
// school_private_location; distances are whole kilometres from the public point (the city centre
// for a city-only school); last_activity_at does not move on sign-in (D17); the lineage filter;
// and the pin rule (Professional Sifu to publish, revoking it hides the pin and keeps the school).
// Fictional data only (D20): demo- slugs and example.test addresses.

import { randomBytes } from 'node:crypto';

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { generateFixtures } from '../../fixtures/generate';
import { createAccount, signIn, setTestAuthEnv, stopAuthTestDatabase } from '../auth/test-support';
import { getDb } from '../db';
import { withClient } from '../db/admin';
import { auditLog, authUser, entitlementGrant, lineage, person, personName, reviewCase, reviewEvent, school, schoolInstructor, schoolPrivateLocation, teachingRelationship } from '../db/schema';
import { PG, pgError } from '../db/test-support';
import { createTestDatabase, type TestDatabase } from '../db/testing';
import { lineageRecomputeHandler, recomputeLineageMembership } from '../jobs/lineage-recompute';
import { dashboardOverview } from './dashboard';
import { dashboardNav } from './dashboard-nav';
import { revokeGrant } from './grants';
import { carryOutDeletionFromCommandLine, consentWithdraw, requestAccountDeletion } from './privacy';
import { profileUpdate } from './profile';
import { key, member, meta, newLineage, principalOf, staff } from './relationships.test-support';
import { assignReviewCase, decideReviewCase, getReviewCase } from './review';
import { answerInstructorInvitation, CO_MANAGER_NOT_ELIGIBLE, confirmSchool, createSchool, INVITE_NOT_FOUND, mySchools, setSchoolCoManager, radiusQuery, schoolEditor, schoolGet, schoolsInViewport, schoolsSearch, submitSchool, updateSchool } from './schools';

const cache = vi.hoisted(() => ({ revalidated: [] as string[] }));
vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: (tag: string) => {
    cache.revalidated.push(tag);
  },
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;
const fixtures = generateFixtures();

beforeAll(async () => {
  setTestAuthEnv();
  testDb = await createTestDatabase({ seed: true });
  process.env.DATABASE_URL = testDb.url;
  delete (globalThis as { __wcrAuth?: unknown }).__wcrAuth;
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

async function cityOf(name: string, countryCode: string) {
  const result = await getDb().execute<{ id: string; lat: number; lng: number }>(sql`
    SELECT id, ST_Y(centroid::geometry) AS lat, ST_X(centroid::geometry) AS lng FROM place WHERE name = ${name} AND country_code = ${countryCode}
     ORDER BY population DESC NULLS LAST LIMIT 1`);
  return result.rows[0]!;
}

/** A listed platform school (no listing account) at `distanceM` north of `center`. */
async function schoolNorthOf(label: string, placeId: string, center: { lat: number; lng: number }, distanceM: number): Promise<string> {
  const slug = `demo-m11-${label}-${randomBytes(3).toString('hex')}`;
  await getDb().execute(sql`
    INSERT INTO school (slug, name, place_id, location_privacy, public_point, status)
    VALUES (${slug}, ${`Demo ${label} Hall`}, ${placeId}::uuid, 'exact',
            ST_Project(ST_SetSRID(ST_MakePoint(${center.lng}::float8, ${center.lat}::float8), 4326)::geography, ${distanceM}::float8, 0)::geography, 'active')`);
  return slug;
}

describe('the radius search (plan §6.4)', () => {
  // A centre in the sea east of Varna: no demo school within 100 km of it.
  const center = { lat: 43.2, lng: 28.2 };

  it('returns a school 49 km away and not one 51 km away, with whole kilometres', async () => {
    const varna = await cityOf('Varna', 'BG');
    const near = await schoolNorthOf('49km', varna.id, center, 49_000);
    const far = await schoolNorthOf('51km', varna.id, center, 51_000);
    const answer = await schoolsSearch(null, { center, radiusKm: 50 });
    const slugs = answer.schools.map((s) => s.slug);
    expect(slugs).toContain(near);
    expect(slugs).not.toContain(far);
    expect(answer.schools.find((s) => s.slug === near)).toMatchObject({ distanceKm: 49, precision: 'exact' });
    expect(answer).toMatchObject({ radiusKm: 50, center, total: answer.schools.length });
    const wider = await schoolsSearch(null, { center, radiusKm: 52 });
    expect(wider.schools.map((s) => [s.slug, s.distanceKm])).toEqual(expect.arrayContaining([[near, 49], [far, 51]]));
  });

  it('rounds every distance to a whole kilometre', async () => {
    const varna = await cityOf('Varna', 'BG');
    const slug = await schoolNorthOf('rounding', varna.id, center, 12_620);
    const answer = await schoolsSearch(null, { center, radiusKm: 20 });
    const hit = answer.schools.find((s) => s.slug === slug)!;
    expect(hit.distanceKm).toBe(13);
    for (const s of answer.schools) expect(Number.isInteger(s.distanceKm)).toBe(true);
  });

  it("EXPLAIN of the service's radius query uses the GiST index on school.public_point (geography)", async () => {
    const plan = await getDb().transaction(async (tx) => {
      // A handful of rows: tell the planner a sequential scan is not an option, as at scale.
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const result = await tx.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN ${radiusQuery(center, 50, null)}`);
      return result.rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toContain('school_public_point_gist_idx');
    expect(plan).not.toMatch(/public_point\)?::geometry/);
    const type = await getDb().execute<{ t: string }>(sql`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'school'::regclass AND attname = 'public_point'`);
    expect(type.rows[0]!.t).toBe('geography(Point,4326)');
  });

  it('answers a city-only school at its city centre: precision "city", the distance from the centre, never the exact point', async () => {
    const plovdiv = await cityOf('Plovdiv', 'BG');
    const cityOnly = fixtures.schools.find((s) => s.slug === 'demo-school-city-only')!;
    const exact = fixtures.schoolPrivateLocations.find((l) => l.schoolId === cityOnly.id)!.exactPoint;
    const answer = await schoolsSearch(null, { center: exact, radiusKm: 10 });
    const hit = answer.schools.find((s) => s.slug === 'demo-school-city-only')!;
    const centroid = { lat: Math.round(plovdiv.lat * 1e5) / 1e5, lng: Math.round(plovdiv.lng * 1e5) / 1e5 };
    expect(hit).toMatchObject({ precision: 'city', point: centroid });
    const fromCentre = await getDb().execute<{ km: number }>(sql`
      SELECT round(ST_Distance(centroid, ST_SetSRID(ST_MakePoint(${exact.lng}::float8, ${exact.lat}::float8), 4326)::geography) / 1000)::int AS km FROM place WHERE id = ${plovdiv.id}::uuid`);
    expect(hit.distanceKm).toBe(fromCentre.rows[0]!.km);
    // The answer echoes its centre (the caller's own input, here the exact point on purpose); the schools never carry it.
    const json = JSON.stringify([answer.schools, await schoolGet(null, { slug: 'demo-school-city-only' }), await schoolsSearch(null, {})]);
    expect(json).not.toContain(String(exact.lat));
    expect(json).not.toContain(String(exact.lng));
    const inView = await schoolsInViewport(null, { west: exact.lng - 0.5, south: exact.lat - 0.5, east: exact.lng + 0.5, north: exact.lat + 0.5 });
    expect(inView.schools.find((s) => s.slug === 'demo-school-city-only')).toMatchObject({ precision: 'city', point: centroid });
    expect(JSON.stringify(inView)).not.toContain(String(exact.lat));
  });
});

describe('the public role', () => {
  it('cannot read school_private_location', async () => {
    await withClient(testDb!.roleUrl('app_public_ro'), async (c) => {
      const error = await pgError(c.query('SELECT exact_point FROM school_private_location LIMIT 1'));
      expect(error.code).toBe(PG.insufficientPrivilege);
    });
  });
});

describe('the lineage filter (lineage_membership from v_public_edge)', () => {
  const rootOf = (slug: string) => fixtures.persons.find((p) => p.slug === slug)!.id;

  it('returns only schools whose instructors descend from the chosen fictional root', async () => {
    const a = await schoolsSearch(null, { lineageRootId: rootOf('demo-root-a') });
    const b = await schoolsSearch(null, { lineageRootId: rootOf('demo-root-b') });
    expect(a.schools.map((s) => s.slug).sort()).toEqual(['demo-school-new-york', 'demo-school-sofia', 'demo-school-two-lineages']);
    expect(b.schools.map((s) => s.slug).sort()).toEqual(['demo-school-athens', 'demo-school-awaiting-birmingham', 'demo-school-kowloon', 'demo-school-london', 'demo-school-two-lineages']);
    // M20: the awaiting demo school stays public; the hidden one (demo-school-hidden-munich, same lineage) does not appear.
    expect(a.lineage).toMatchObject({ rootSlug: 'demo-root-a' });
    const sofia = await cityOf('Sofia', 'BG');
    const near = await schoolsSearch(null, { center: sofia, radiusKm: 50, lineageRootId: rootOf('demo-root-b') });
    expect(near.schools).toEqual([]);
  });
});

describe('listing a school', () => {
  async function asSifu(label: string, plan: 'free_sifu' | 'pro_sifu') {
    const m = await member(label, { sifu: true });
    if (plan === 'pro_sifu') {
      await getDb()
        .insert(entitlementGrant)
        .values({ subjectUserId: m.account.id, planCode: 'pro_sifu', source: 'test_grant', startsAt: new Date(Date.now() - 60_000), reason: 'Demo: M11 test plan' });
    }
    return m;
  }

  const fields = async () => {
    const sofia = await cityOf('Sofia', 'BG');
    return { name: 'Demo M11 Kwoon', placeId: sofia.id, locationPrivacy: 'city_only' as const, point: { lat: sofia.lat + 0.01, lng: sofia.lng + 0.01 } };
  };

  it('a Free Sifu keeps a draft: submit is refused with ENTITLEMENT_REQUIRED and the refusal', async () => {
    const free = await asSifu('m11-free', 'free_sifu');
    const created = await createSchool(free.principal, { ...(await fields()), idempotencyKey: key() }, meta);
    expect(created.status).toBe('draft');
    await expect(submitSchool(free.principal, { id: created.id }, meta)).rejects.toMatchObject({
      code: 'ENTITLEMENT_REQUIRED',
      details: { entitlement: { ok: false, code: 'plan', plan: 'free_sifu', grantedBy: 'pro_sifu' } },
    });
    const [row] = await getDb().select({ status: school.status }).from(school).where(eq(school.id, created.id));
    expect(row!.status).toBe('draft');
  });

  it('the same create key twice makes one school', async () => {
    const pro = await asSifu('m11-key', 'pro_sifu');
    const k = key();
    const first = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: k }, meta);
    const again = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: k }, meta);
    expect(again).toMatchObject({ id: first.id, replayed: true });
    expect((await mySchools(pro.principal)).schools).toHaveLength(1);
  });

  it('a Pro Sifu publishes after the listing review; revoking the grant hides the pin and keeps the school', async () => {
    const pro = await asSifu('m11-pro', 'pro_sifu');
    const created = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: key() }, meta);
    const submitted = await submitSchool(pro.principal, { id: created.id }, meta);
    expect(submitted.status).toBe('pending_review');
    expect(await schoolsSearch(null, {})).not.toMatchObject({ schools: expect.arrayContaining([expect.objectContaining({ id: created.id })]) });

    const moderator = await staff('m11-mod', 'moderator');
    await assignReviewCase(moderator.principal, { caseId: submitted.caseId, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
    const schoolVersion = (await getReviewCase(moderator.principal, { id: submitted.caseId })).school!.version;
    const decided = await decideReviewCase(moderator.principal, { caseId: submitted.caseId, decision: 'verify', reason: null, idempotencyKey: key(), schoolVersion }, meta);
    expect(decided.case).toMatchObject({ status: 'resolved', resolution: 'approved', school: { id: created.id, status: 'active', point: null } });
    expect(cache.revalidated).toContain('schools');
    const listed = (await schoolsSearch(null, {})).schools.find((s) => s.id === created.id);
    expect(listed).toMatchObject({ precision: 'city', instructors: [expect.objectContaining({ slug: pro.slug })] });

    const admin = await staff('m11-admin', 'admin');
    const [grant] = await getDb().select({ id: entitlementGrant.id }).from(entitlementGrant).where(eq(entitlementGrant.subjectUserId, pro.account.id));
    await revokeGrant(admin.principal, { grantId: grant!.id, reason: 'Demo: end of the M11 test' }, meta);
    expect((await schoolsSearch(null, {})).schools.find((s) => s.id === created.id)).toBeUndefined();
    await expect(schoolGet(null, { slug: created.slug })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const own = (await mySchools(pro.principal)).schools.find((s) => s.id === created.id);
    expect(own).toMatchObject({ status: 'active', pin: 'needs_plan' });
    const [kept] = await getDb().select({ deletedAt: school.deletedAt }).from(school).where(eq(school.id, created.id));
    expect(kept).toEqual({ deletedAt: null });
  });

  it('the address line is public only with the exact pin, and a city-only school keeps none (P2-7, ADR 0083)', async () => {
    const pro = await asSifu('p27-address', 'pro_sifu');
    const base = await fields();
    const address = '1 Demo Street, second floor';
    const created = await createSchool(pro.principal, { ...base, locationPrivacy: 'exact', addressLine: address, idempotencyKey: key() }, meta);
    const [kept] = await getDb().select({ addressLine: school.addressLine }).from(school).where(eq(school.id, created.id));
    expect(kept!.addressLine).toBe(address);
    await getDb().update(school).set({ status: 'active' }).where(eq(school.id, created.id));
    expect((await schoolGet(null, { slug: created.slug })).streetAddress).toBe(address);
    // Switched to city only: the line is dropped, never kept for a later switch back.
    await updateSchool(pro.principal, { ...base, id: created.id, locationPrivacy: 'city_only', addressLine: address }, meta);
    await getDb().update(school).set({ status: 'active' }).where(eq(school.id, created.id));
    const [after] = await getDb().select({ addressLine: school.addressLine }).from(school).where(eq(school.id, created.id));
    expect(after!.addressLine).toBeNull();
    expect((await schoolGet(null, { slug: created.slug })).streetAddress).toBeNull();
    // And the view never shows a line a city-only school holds.
    await getDb().update(school).set({ addressLine: address }).where(eq(school.id, created.id));
    const view = await getDb().execute<{ address_line: string | null }>(sql`SELECT address_line FROM v_public_school WHERE id = ${created.id}::uuid`);
    expect(view.rows[0]?.address_line ?? null).toBeNull();
  });

  it('invites any member with a public profile as an instructor; shown only once they accept (P3-10, ADR 0087)', async () => {
    const pro = await asSifu('p310-owner', 'pro_sifu');
    const base = await fields();
    const guest = await member('p310-guest');
    const created = await createSchool(pro.principal, { ...base, inviteSlug: `https://example.test/people/${guest.slug}`, idempotencyKey: key() }, meta);
    const [row] = await getDb().select({ status: schoolInstructor.status }).from(schoolInstructor).where(and(eq(schoolInstructor.schoolId, created.id), eq(schoolInstructor.personId, guest.personId)));
    expect(row!.status).toBe('invited');
    const notices = await getDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM notification WHERE user_id = ${guest.account.id} AND template = 'school.instructor-invited'`);
    expect(notices.rows[0]?.n).toBe(1);
    await getDb().update(school).set({ status: 'active' }).where(eq(school.id, created.id));
    const shownBefore = await getDb().execute<{ ids: string[] }>(sql`SELECT instructor_person_ids::text[] AS ids FROM v_public_school WHERE id = ${created.id}::uuid`);
    expect(shownBefore.rows[0]?.ids ?? []).not.toContain(guest.personId);
    const mine = await mySchools(guest.principal);
    expect(mine.invitations.map((i) => i.id)).toEqual([created.id]);
    expect(mine.teachingAt).toEqual([]);
    // An unknown address, or a record without its own account, is refused.
    await expect(updateSchool(pro.principal, { ...base, id: created.id, instructorIds: [guest.personId], inviteSlug: 'demo-no-such-person' }, meta)).rejects.toMatchObject({ fields: { inviteSlug: INVITE_NOT_FOUND } });

    expect((await answerInstructorInvitation(guest.principal, { schoolId: created.id, accept: true }, meta)).status).toBe('accepted');
    const shownAfter = await getDb().execute<{ ids: string[] }>(sql`SELECT instructor_person_ids::text[] AS ids FROM v_public_school WHERE id = ${created.id}::uuid`);
    expect(shownAfter.rows[0]?.ids).toContain(guest.personId);
    // An edit keeps the acceptance.
    await updateSchool(pro.principal, { ...base, id: created.id, instructorIds: [guest.personId], description: 'Changed (fictional).' }, meta);
    const [kept] = await getDb().select({ status: schoolInstructor.status }).from(schoolInstructor).where(and(eq(schoolInstructor.schoolId, created.id), eq(schoolInstructor.personId, guest.personId)));
    expect(kept!.status).toBe('accepted');
    // Someone else has no invitation to answer.
    const other = await member('p310-other');
    await expect(answerInstructorInvitation(other.principal, { schoolId: created.id, accept: true }, meta)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // A second invitation is declined: the row goes.
    const second = await member('p310-second');
    await updateSchool(pro.principal, { ...base, id: created.id, instructorIds: [guest.personId], inviteSlug: second.slug, description: 'Again (fictional).' }, meta);
    expect((await answerInstructorInvitation(second.principal, { schoolId: created.id, accept: false }, meta)).status).toBe('declined');
    const gone = await getDb().select().from(schoolInstructor).where(and(eq(schoolInstructor.schoolId, created.id), eq(schoolInstructor.personId, second.personId)));
    expect(gone).toEqual([]);
  });

  it('the listing account lets an instructor who accepted manage the listing with it (ADR 0098)', async () => {
    const pro = await asSifu('co-owner', 'pro_sifu');
    const base = await fields();
    const colleague = await member('co-colleague', { sifu: true });
    const created = await createSchool(pro.principal, { ...base, inviteSlug: colleague.slug, idempotencyKey: key() }, meta);
    // Invited, not accepted: not offered and refused.
    expect((await schoolEditor(pro.principal, { id: created.id })).coManagers).toEqual([]);
    await expect(setSchoolCoManager(pro.principal, { schoolId: created.id, personId: colleague.personId, canManage: true }, meta)).rejects.toMatchObject({ fields: { personId: CO_MANAGER_NOT_ELIGIBLE } });
    await expect(updateSchool(colleague.principal, { ...base, id: created.id, instructorIds: [colleague.personId], description: 'Not theirs (fictional).' }, meta)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await answerInstructorInvitation(colleague.principal, { schoolId: created.id, accept: true }, meta);
    expect((await schoolEditor(pro.principal, { id: created.id })).coManagers).toMatchObject([{ personId: colleague.personId, canManage: false }]);
    // Only the listing account gives it; the colleague cannot give it to themselves.
    await expect(setSchoolCoManager(colleague.principal, { schoolId: created.id, personId: colleague.personId, canManage: true }, meta)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await setSchoolCoManager(pro.principal, { schoolId: created.id, personId: colleague.personId, canManage: true }, meta)).changed).toBe(true);
    expect((await setSchoolCoManager(pro.principal, { schoolId: created.id, personId: colleague.personId, canManage: true }, meta)).changed).toBe(false);

    // The co-manager edits on the listing account's behalf: the head instructor stays the owner's record.
    const editor = await schoolEditor(colleague.principal, { id: created.id });
    expect(editor.coManaging).toBe(true);
    expect(editor.school!.instructorIds).toEqual([colleague.personId]);
    await updateSchool(colleague.principal, { ...base, id: created.id, instructorIds: [colleague.personId], description: 'Edited by the co-manager (fictional).' }, meta);
    const rows = await getDb().select({ personId: schoolInstructor.personId, role: schoolInstructor.role, canManage: schoolInstructor.canManage }).from(schoolInstructor).where(eq(schoolInstructor.schoolId, created.id));
    expect(rows).toEqual(expect.arrayContaining([
      { personId: pro.personId, role: 'head_instructor', canManage: false },
      { personId: colleague.personId, role: 'instructor', canManage: true },
    ]));
    const [saved] = await getDb().select({ description: school.description }).from(school).where(eq(school.id, created.id));
    expect(saved!.description).toBe('Edited by the co-manager (fictional).');
    // The instructor list stays the listing account's: a co-manager's save cannot change it.
    await updateSchool(colleague.principal, { ...base, id: created.id, instructorIds: [], description: 'Edited again (fictional).' }, meta);
    const kept = await getDb().select({ personId: schoolInstructor.personId, canManage: schoolInstructor.canManage }).from(schoolInstructor).where(eq(schoolInstructor.schoolId, created.id));
    expect(kept).toEqual(expect.arrayContaining([{ personId: colleague.personId, canManage: true }]));
    expect((await mySchools(colleague.principal)).schools.find((x) => x.id === created.id)).toMatchObject({ coManaged: true });
    expect((await mySchools(colleague.principal)).teachingAt.map((x) => x.id)).not.toContain(created.id);
    const audits = await getDb().select({ after: auditLog.after }).from(auditLog).where(and(eq(auditLog.subjectId, created.id), eq(auditLog.action, 'school.co_manager')));
    expect(audits).toHaveLength(1);

    // Taken back: the listing is the owner's alone again.
    await setSchoolCoManager(pro.principal, { schoolId: created.id, personId: colleague.personId, canManage: false }, meta);
    await expect(schoolEditor(colleague.principal, { id: created.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a reviewer cannot decide their own listing, and a returned listing is a draft with the reason', async () => {
    const pro = await asSifu('m11-own', 'pro_sifu');
    await getDb().update(authUser).set({ role: 'moderator', twoFactorEnabled: true }).where(eq(authUser.id, pro.account.id));
    const created = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: key() }, meta);
    const { caseId } = await submitSchool(pro.principal, { id: created.id }, meta);
    const self = principalOf(pro.account, 'moderator');
    await expect(decideReviewCase(self, { caseId, decision: 'verify', reason: null, idempotencyKey: key() }, meta)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const moderator = await staff('m11-mod2', 'moderator');
    await assignReviewCase(moderator.principal, { caseId, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
    const k = key();
    await decideReviewCase(moderator.principal, { caseId, decision: 'reject', reason: 'Add the training hall details (fictional).', idempotencyKey: k }, meta);
    const replay = await decideReviewCase(moderator.principal, { caseId, decision: 'reject', reason: 'Add the training hall details (fictional).', idempotencyKey: k }, meta);
    expect(replay.replayed).toBe(true);
    const [row] = await getDb().select({ status: school.status }).from(school).where(eq(school.id, created.id));
    expect(row!.status).toBe('draft');
    const [c] = await getDb().select({ resolution: reviewCase.resolution, reason: reviewCase.resolutionReason }).from(reviewCase).where(eq(reviewCase.id, caseId));
    expect(c).toEqual({ resolution: 'rejected', reason: 'Add the training hall details (fictional).' });
  });

  const historyOf = (caseId: string) =>
    getDb()
      .select({ action: reviewEvent.action, from: reviewEvent.fromStatus, to: reviewEvent.toStatus, actor: reviewEvent.actorUserId })
      .from(reviewEvent)
      .where(eq(reviewEvent.reviewCaseId, caseId))
      .orderBy(asc(reviewEvent.createdAt), asc(reviewEvent.id));

  it('a listing case keeps its history (review_event) like every other kind: open, assign, the question, the answer, the decision', async () => {
    const pro = await asSifu('m11-history', 'pro_sifu');
    const created = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: key() }, meta);
    const { caseId } = await submitSchool(pro.principal, { id: created.id }, meta);
    const moderator = await staff('m11-history-mod', 'moderator');
    const assignKey = key();
    await assignReviewCase(moderator.principal, { caseId, assigneeId: moderator.account.id, idempotencyKey: assignKey }, meta);
    // The assign's key again on a decision of the same case is refused (M10b: one key, one change).
    await expect(decideReviewCase(moderator.principal, { caseId, decision: 'needs_info', reason: 'Demo question (fictional).', idempotencyKey: assignKey }, meta)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const askKey = key();
    await decideReviewCase(moderator.principal, { caseId, decision: 'needs_info', reason: 'Demo question (fictional).', idempotencyKey: askKey }, meta);
    expect((await decideReviewCase(moderator.principal, { caseId, decision: 'needs_info', reason: 'Demo question (fictional).', idempotencyKey: askKey }, meta)).replayed).toBe(true);
    // The question's key on another decision is refused, not replayed.
    await expect(decideReviewCase(moderator.principal, { caseId, decision: 'reject', reason: 'Demo reason (fictional).', idempotencyKey: askKey }, meta)).rejects.toMatchObject({ code: 'CONFLICT' });
    await submitSchool(pro.principal, { id: created.id }, meta);
    const schoolVersion = (await getReviewCase(moderator.principal, { id: caseId })).school!.version;
    const approveKey = key();
    await decideReviewCase(moderator.principal, { caseId, decision: 'verify', reason: null, idempotencyKey: approveKey, schoolVersion }, meta);
    expect((await decideReviewCase(moderator.principal, { caseId, decision: 'verify', reason: null, idempotencyKey: approveKey, schoolVersion }, meta)).replayed).toBe(true);
    // The decision's key on an assign is refused too.
    await expect(assignReviewCase(moderator.principal, { caseId, assigneeId: null, idempotencyKey: approveKey }, meta)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await historyOf(caseId)).toEqual([
      { action: 'open', from: null, to: 'open', actor: pro.account.id },
      { action: 'assign', from: 'open', to: 'in_review', actor: moderator.account.id },
      { action: 'needs_info', from: 'in_review', to: 'needs_info', actor: moderator.account.id },
      { action: 'evidence', from: 'needs_info', to: 'in_review', actor: pro.account.id },
      { action: 'approve', from: 'in_review', to: 'resolved', actor: moderator.account.id },
    ]);
    const keys = await getDb().select({ key: reviewEvent.idempotencyKey }).from(reviewEvent).where(eq(reviewEvent.reviewCaseId, caseId));
    expect(keys.map((k) => k.key).filter(Boolean).sort()).toEqual([assignKey, askKey, approveKey].sort());
  });

  it('a returned edit ends its history with reject; the edit of a listed school opens its case with open', async () => {
    const pro = await asSifu('m11-history-edit', 'pro_sifu');
    const moderator = await staff('m11-history-edit-mod', 'moderator');
    const created = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: key() }, meta);
    const first = await submitSchool(pro.principal, { id: created.id }, meta);
    await assignReviewCase(moderator.principal, { caseId: first.caseId, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
    const v1 = (await getReviewCase(moderator.principal, { id: first.caseId })).school!.version;
    await decideReviewCase(moderator.principal, { caseId: first.caseId, decision: 'verify', reason: null, idempotencyKey: key(), schoolVersion: v1 }, meta);
    await updateSchool(pro.principal, { ...(await fields()), id: created.id, websiteUrl: 'https://example.test/m11-history' }, meta);
    const [edit] = await getDb()
      .select({ id: reviewCase.id })
      .from(reviewCase)
      .where(and(eq(reviewCase.schoolId, created.id), eq(reviewCase.status, 'open')));
    expect(edit).toBeDefined();
    await assignReviewCase(moderator.principal, { caseId: edit!.id, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
    const v2 = (await getReviewCase(moderator.principal, { id: edit!.id })).school!.version;
    await decideReviewCase(moderator.principal, { caseId: edit!.id, decision: 'reject', reason: 'Demo: not this school (fictional).', idempotencyKey: key(), schoolVersion: v2 }, meta);
    expect((await historyOf(edit!.id)).map((e) => [e.action, e.from, e.to, e.actor])).toEqual([
      ['open', null, 'open', pro.account.id],
      ['assign', 'open', 'in_review', moderator.account.id],
      ['reject', 'in_review', 'resolved', moderator.account.id],
    ]);
  });

  it('an archivist may take a listing and ask the Sifu, but not approve or return it (DECIDERS.school_listing)', async () => {
    const pro = await asSifu('m11-archivist-sifu', 'pro_sifu');
    const created = await createSchool(pro.principal, { ...(await fields()), idempotencyKey: key() }, meta);
    const { caseId } = await submitSchool(pro.principal, { id: created.id }, meta);
    const archivist = await staff('m11-archivist', 'archivist');
    const taken = await assignReviewCase(archivist.principal, { caseId, assigneeId: archivist.account.id, idempotencyKey: key() }, meta);
    expect(taken.case).toMatchObject({ status: 'in_review' });
    const schoolVersion = (await getReviewCase(archivist.principal, { id: caseId })).school!.version;
    await expect(decideReviewCase(archivist.principal, { caseId, decision: 'verify', reason: null, idempotencyKey: key(), schoolVersion }, meta)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(decideReviewCase(archivist.principal, { caseId, decision: 'reject', reason: 'Demo reason (fictional).', idempotencyKey: key(), schoolVersion }, meta)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await decideReviewCase(archivist.principal, { caseId, decision: 'needs_info', reason: 'Demo question (fictional).', idempotencyKey: key() }, meta);
    const [row] = await getDb().select({ status: school.status }).from(school).where(eq(school.id, created.id));
    expect(row!.status).toBe('pending_review');
    expect((await historyOf(caseId)).map((e) => [e.action, e.actor])).toEqual([
      ['open', pro.account.id],
      ['assign', archivist.account.id],
      ['needs_info', archivist.account.id],
    ]);
  });
});

describe('last_activity_at (D17)', () => {
  it('does not change on sign-in; an edit and a confirmation move it', async () => {
    const account = await createAccount({ label: 'm11-signin' });
    const db = getDb();
    await db.update(authUser).set({ accountType: 'sifu' }).where(eq(authUser.id, account.id));
    const personId = (await db.insert(person).values({ slug: `demo-m11-signin-${randomBytes(3).toString('hex')}`, kind: 'living', lifeStatus: 'living', stewardship: 'self', claimedByUserId: account.id, visibility: 'public' }).returning({ id: person.id }))[0]!.id;
    await db.insert(personName).values({ personId, value: 'Demo Signin Sifu', script: 'Latn', lang: 'en', isPrimary: true });
    await db.insert(entitlementGrant).values({ subjectUserId: account.id, planCode: 'pro_sifu', source: 'test_grant', startsAt: new Date(Date.now() - 60_000), reason: 'Demo: M11 test plan' });
    const principal = principalOf({ id: account.id, email: account.email });
    const sofia = await cityOf('Sofia', 'BG');
    const created = await createSchool(principal, { name: 'Demo Signin Hall', placeId: sofia.id, locationPrivacy: 'exact', point: { lat: sofia.lat, lng: sofia.lng }, idempotencyKey: key() }, meta);
    const at = async () => (await db.select({ at: school.lastActivityAt }).from(school).where(eq(school.id, created.id)))[0]!.at.getTime();
    const before = await at();

    await signIn(account);
    await signIn(account);
    expect(await at()).toBe(before);

    await updateSchool(principal, { id: created.id, name: 'Demo Signin Hall Two', placeId: sofia.id, locationPrivacy: 'exact', point: { lat: sofia.lat, lng: sofia.lng } }, meta);
    const edited = await at();
    expect(edited).toBeGreaterThan(before);
    // Saving the same details again is no edit.
    await updateSchool(principal, { id: created.id, name: 'Demo Signin Hall Two', placeId: sofia.id, locationPrivacy: 'exact', point: { lat: sofia.lat, lng: sofia.lng } }, meta);
    expect(await at()).toBe(edited);

    await db.update(school).set({ status: 'active' }).where(and(eq(school.id, created.id)));
    await confirmSchool(principal, { id: created.id }, meta);
    expect(await at()).toBeGreaterThan(edited);
  });
});

// --- M11 review fixes ----------------------------------------------------------------------------

/** A Sifu with their own public person, holding a Professional Sifu test plan when `pro`. */
async function sifuWithPlan(label: string, pro = true) {
  const m = await member(label, { sifu: true });
  if (pro) {
    await getDb()
      .insert(entitlementGrant)
      .values({ subjectUserId: m.account.id, planCode: 'pro_sifu', source: 'test_grant', startsAt: new Date(Date.now() - 60_000), reason: 'Demo: M11 test plan' });
  }
  return m;
}

/** A moderator takes the case and approves the listing as the case card shows it (its version). */
async function approveAsModerator(caseId: string, label: string) {
  const moderator = await staff(label, 'moderator');
  await assignReviewCase(moderator.principal, { caseId, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
  const schoolVersion = (await getReviewCase(moderator.principal, { id: caseId })).school!.version;
  await decideReviewCase(moderator.principal, { caseId, decision: 'verify', reason: null, idempotencyKey: key(), schoolVersion }, meta);
  return moderator;
}

/** A listed (active, public) school of a Pro Sifu, approved through the review. */
async function listedSchool(sifu: Awaited<ReturnType<typeof sifuWithPlan>>, fields: Record<string, unknown>, label: string) {
  const created = await createSchool(sifu.principal, { ...fields, idempotencyKey: key() } as never, meta);
  const { caseId } = await submitSchool(sifu.principal, { id: created.id }, meta);
  await approveAsModerator(caseId, `${label}-mod`);
  return created;
}

/** A platform school (no listing account), listed, at an exact point (`place` only names its city). */
async function platformSchoolAt(label: string, placeId: string, point: { lat: number; lng: number }): Promise<string> {
  const slug = `demo-m11-${label}-${randomBytes(3).toString('hex')}`;
  await getDb().execute(sql`
    INSERT INTO school (slug, name, place_id, location_privacy, public_point, status)
    VALUES (${slug}, ${`Demo ${label} Hall`}, ${placeId}::uuid, 'exact', ST_SetSRID(ST_MakePoint(${point.lng}::float8, ${point.lat}::float8), 4326)::geography, 'active')`);
  return slug;
}

const viewSlugs = async (box: { west: number; south: number; east: number; north: number }) => (await schoolsInViewport(null, box)).schools.map((s) => s.slug);

describe('schools.inViewport: a box of parallels and meridians (M11 review, code-1)', () => {
  it('a whole-world box returns every public school, also with MapLibre longitudes beyond ±180', async () => {
    const all = (await schoolsSearch(null, {})).schools.map((s) => s.slug).sort();
    expect(all.length).toBeGreaterThanOrEqual(7);
    expect((await viewSlugs({ west: -180, south: -85, east: 180, north: 85 })).sort()).toEqual(all);
    // World copies on both sides (getBounds() of a zoomed-out map), and a box shifted by a full turn.
    expect((await viewSlugs({ west: -540, south: -85, east: 540, north: 85 })).sort()).toEqual(all);
    expect((await viewSlugs({ west: -200, south: -85, east: 160, north: 85 })).sort()).toEqual(all);
    // Wider than 180°: Sofia, Athens, London and New York are all inside -100..100, 20..70.
    expect(await viewSlugs({ west: -100, south: 20, east: 100, north: 70 })).toEqual(
      expect.arrayContaining(['demo-school-sofia', 'demo-school-athens', 'demo-school-london', 'demo-school-new-york', 'demo-school-two-lineages']),
    );
  });

  it('a continental box follows its parallels: a school just inside the southern edge is in, one just north of the box is out', async () => {
    const sofia = await cityOf('Sofia', 'BG');
    const south = await platformSchoolAt('south-edge', sofia.id, { lat: 35.3, lng: 10 });
    const north = await platformSchoolAt('north-out', sofia.id, { lat: 60.4, lng: 10 });
    const europe = await viewSlugs({ west: -10, south: 35, east: 30, north: 60 });
    expect(europe).toContain(south);
    expect(europe).not.toContain(north);
    expect(europe).toEqual(expect.arrayContaining(['demo-school-sofia', 'demo-school-athens', 'demo-school-two-lineages']));
    expect(europe).not.toContain('demo-school-new-york');
    // The same edges with the box shifted by a whole turn (a world copy east of the first).
    expect((await viewSlugs({ west: 350, south: 35, east: 390, north: 60 })).sort()).toEqual([...europe].sort());
  });

  it('a box across the antimeridian, in either form, holds the schools on both sides of 180° and nothing else', async () => {
    const kowloon = await cityOf('Kowloon', 'HK');
    const west = await platformSchoolAt('antimeridian-w', kowloon.id, { lat: -17.5, lng: 179.5 });
    const east = await platformSchoolAt('antimeridian-e', kowloon.id, { lat: -17.5, lng: -179.5 });
    for (const box of [
      { west: 170, south: -25, east: -170, north: -10 },
      { west: 170, south: -25, east: 190, north: -10 },
      { west: -190, south: -25, east: -170, north: -10 },
    ]) {
      expect((await viewSlugs(box)).sort(), JSON.stringify(box)).toEqual([west, east].sort());
    }
  });
});

describe('coordinates are JSON numbers (M11 review, code-5)', () => {
  it('refuses null, empty or boolean coordinates with 400 instead of reading them as 0 or 1', async () => {
    for (const center of [{ lat: null, lng: null }, { lat: '', lng: '' }, { lat: true, lng: false }, { lat: '42.1', lng: '24.7' }]) {
      await expect(schoolsSearch(null, { center } as never), JSON.stringify(center)).rejects.toMatchObject({ code: 'BAD_REQUEST', fields: { center: expect.any(String) } });
    }
    await expect(schoolsSearch(null, { radiusKm: true } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(schoolsInViewport(null, { west: null, south: '', east: true, north: 1 } as never)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const sifu = await sifuWithPlan('m11-coerce', false);
    const sofia = await cityOf('Sofia', 'BG');
    await expect(
      createSchool(sifu.principal, { name: 'Demo Coerce Hall', placeId: sofia.id, locationPrivacy: 'exact', point: { lat: true, lng: true }, idempotencyKey: key() } as never, meta),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', fields: { point: expect.any(String) } });
    expect((await mySchools(sifu.principal)).schools).toEqual([]);
  });
});

describe('the lineage filter follows a person who is hidden or shown again (M11 review, code-2)', () => {
  it('hiding the middle person queues lineage.recompute; after the job the school leaves the root filter, and showing them again brings it back', async () => {
    const root = await member('m11-stale-root');
    const middle = await member('m11-stale-middle');
    const instructor = await sifuWithPlan('m11-stale-instructor');
    const lineageId = await newLineage('m11stale');
    await getDb().update(lineage).set({ rootPersonId: root.personId }).where(eq(lineage.id, lineageId));
    await getDb()
      .insert(teachingRelationship)
      .values([
        { teacherPersonId: root.personId, studentPersonId: middle.personId, lineageId, status: 'verified', visibility: 'public', confirmedAt: new Date() },
        { teacherPersonId: middle.personId, studentPersonId: instructor.personId, lineageId, status: 'verified', visibility: 'public', confirmedAt: new Date() },
      ]);
    await recomputeLineageMembership(getDb(), lineageId);
    const sofia = await cityOf('Sofia', 'BG');
    const listed = await listedSchool(instructor, { name: 'Demo Stale Lineage Hall', placeId: sofia.id, locationPrivacy: 'city_only' }, 'm11-stale');
    const inFilter = async () => (await schoolsSearch(null, { lineageRootId: root.personId })).schools.some((s) => s.id === listed.id);
    expect(await inFilter()).toBe(true);

    const jobs = async () =>
      (await getDb().execute<{ id: string; data: { lineageIds: string[] } }>(sql`
        SELECT id::text AS id, data FROM pgboss.job WHERE name = 'lineage.recompute' AND data -> 'lineageIds' ? ${lineageId} ORDER BY created_on`)).rows;
    const runJobs = async (rows: { id: string; data: { lineageIds: string[] } }[]) =>
      lineageRecomputeHandler(getDb(), () => undefined, async () => undefined)(rows.map((r) => ({ id: r.id, data: r.data, retryCount: 0, retryLimit: 5 })) as never);

    // The middle person withdraws the publication consent: their profile is hidden in the same transaction.
    expect(await jobs()).toEqual([]);
    expect(await consentWithdraw(middle.principal, { kinds: ['publication'] }, meta)).toMatchObject({ profileHidden: true });
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.data.lineageIds).toContain(lineageId);
    await runJobs(queued);
    expect(await inFilter()).toBe(false);

    // Shown again (the profile form's "Show my profile publicly"): queued again, and back in the filter.
    await profileUpdate(middle.principal, { names: [{ kind: 'name', value: 'Demo Stale Middle', script: 'Latn', lang: 'en', romanization: null, isPrimary: true }], showPublicly: true }, meta);
    const again = await jobs();
    expect(again).toHaveLength(2);
    await runJobs(again.slice(1));
    expect(await inFilter()).toBe(true);
  });
});

describe('the listing review cannot be bypassed (M11 review, code-4)', () => {
  const exactFields = async (name: string) => {
    const sofia = await cityOf('Sofia', 'BG');
    return { name, placeId: sofia.id, locationPrivacy: 'exact' as const, point: { lat: sofia.lat + 0.01, lng: sofia.lng + 0.01 } };
  };

  it('a decision on a listing changed after the reviewer opened it is refused; an approval needs the version it was made from', async () => {
    const sifu = await sifuWithPlan('m11-version');
    const fields = await exactFields('Demo Version Hall');
    const created = await createSchool(sifu.principal, { ...fields, idempotencyKey: key() }, meta);
    const { caseId } = await submitSchool(sifu.principal, { id: created.id }, meta);
    const moderator = await staff('m11-version-mod', 'moderator');
    await assignReviewCase(moderator.principal, { caseId, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
    const seen = (await getReviewCase(moderator.principal, { id: caseId })).school!;
    expect(seen).toMatchObject({ name: 'Demo Version Hall', version: expect.stringMatching(/^\d+$/) });

    // The Sifu changes the listing while the reviewer reads it: a new version.
    await updateSchool(sifu.principal, { ...fields, id: created.id, name: 'Demo Version Hall Changed', websiteUrl: 'https://example.test/changed' }, meta);
    for (const decision of ['verify', 'reject', 'needs_info'] as const) {
      await expect(
        decideReviewCase(moderator.principal, { caseId, decision, reason: decision === 'verify' ? null : 'Demo reason (fictional).', idempotencyKey: key(), schoolVersion: seen.version }, meta),
      ).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('changed this listing after you opened it') });
    }
    await expect(decideReviewCase(moderator.principal, { caseId, decision: 'verify', reason: null, idempotencyKey: key() }, meta)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect((await getDb().select({ status: school.status }).from(school).where(eq(school.id, created.id)))[0]!.status).toBe('pending_review');
    await expect(schoolGet(null, { slug: created.slug })).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // Opened again: the card shows the new details and their version, which the approval carries.
    const fresh = (await getReviewCase(moderator.principal, { id: caseId })).school!;
    expect(fresh).toMatchObject({ name: 'Demo Version Hall Changed', websiteUrl: 'https://example.test/changed' });
    expect(fresh.version).not.toBe(seen.version);
    await decideReviewCase(moderator.principal, { caseId, decision: 'verify', reason: null, idempotencyKey: key(), schoolVersion: fresh.version }, meta);
    expect(await schoolGet(null, { slug: created.slug })).toMatchObject({ name: 'Demo Version Hall Changed' });
  });

  it('a listed school edited in what it is, where, its website or instructors stays listed and opens a review; returning it to draft takes it off the map', async () => {
    const sifu = await sifuWithPlan('m11-edit');
    const fields = await exactFields('Demo Edited Hall');
    const listed = await listedSchool(sifu, fields, 'm11-edit');
    const openCases = async () =>
      getDb()
        .select({ id: reviewCase.id, status: reviewCase.status })
        .from(reviewCase)
        .where(and(eq(reviewCase.schoolId, listed.id), eq(reviewCase.kind, 'school_listing'), inArray(reviewCase.status, ['open', 'in_review', 'needs_info'])));

    // Contacts, the description and the forms: the school stays listed with them, no review.
    await updateSchool(sifu.principal, { ...fields, id: listed.id, contactEmail: 'edited@example.test', description: 'A fictional description.', formsTaught: ['chum_kiu'] }, meta);
    expect(await openCases()).toEqual([]);
    expect(await schoolGet(null, { slug: listed.slug })).toMatchObject({ contactEmail: 'edited@example.test' });

    // A new name, city, pin and website: public at once, and one review case for the edit.
    const london = await cityOf('London', 'GB');
    const moved = { name: 'Demo Totally Different Hall', placeId: london.id, locationPrivacy: 'exact' as const, point: { lat: london.lat + 0.01, lng: london.lng }, websiteUrl: 'https://example.test/anything' };
    cache.revalidated.length = 0;
    await updateSchool(sifu.principal, { ...moved, id: listed.id, contactEmail: 'edited@example.test', description: 'A fictional description.', formsTaught: ['chum_kiu'] }, meta);
    expect(cache.revalidated).toContain('schools');
    const [edit] = await openCases();
    expect(edit).toMatchObject({ status: 'open' });
    expect(await schoolGet(null, { slug: listed.slug })).toMatchObject({ name: 'Demo Totally Different Hall', city: 'London' });
    const [row] = await getDb().select({ status: school.status }).from(school).where(eq(school.id, listed.id));
    expect(row!.status).toBe('active');
    // A second edit joins the open case.
    await updateSchool(sifu.principal, { ...moved, name: 'Demo Totally Different Hall Two', id: listed.id }, meta);
    expect(await openCases()).toEqual([edit]);
    expect((await mySchools(sifu.principal)).schools[0]).toMatchObject({ status: 'active', pin: 'shown' });

    // The reviewer declines the edit: the listing is a draft, off the public map, with the reason.
    const moderator = await staff('m11-edit-mod2', 'moderator');
    await assignReviewCase(moderator.principal, { caseId: edit!.id, assigneeId: moderator.account.id, idempotencyKey: key() }, meta);
    const card = (await getReviewCase(moderator.principal, { id: edit!.id }));
    expect(card).toMatchObject({ can: { verify: true, reject: true, needsInfo: true }, school: { status: 'active', name: 'Demo Totally Different Hall Two' } });
    cache.revalidated.length = 0;
    await decideReviewCase(moderator.principal, { caseId: edit!.id, decision: 'reject', reason: 'Demo: the new website is not this school (fictional).', idempotencyKey: key(), schoolVersion: card.school!.version }, meta);
    expect(cache.revalidated).toContain('schools');
    expect((await getDb().select({ status: school.status }).from(school).where(eq(school.id, listed.id)))[0]!.status).toBe('draft');
    await expect(schoolGet(null, { slug: listed.slug })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await schoolsSearch(null, {})).schools.map((s) => s.id)).not.toContain(listed.id);
    const view = await schoolEditor(sifu.principal, { id: listed.id });
    expect(view).toMatchObject({ school: { status: 'draft' }, review: { statusLabel: 'Returned to draft', reason: 'Demo: the new website is not this school (fictional).' } });
  });

  it('approving the edit of a listed school keeps it listed with the edit', async () => {
    const sifu = await sifuWithPlan('m11-edit-ok');
    const fields = await exactFields('Demo Approved Edit Hall');
    const listed = await listedSchool(sifu, fields, 'm11-edit-ok');
    await updateSchool(sifu.principal, { ...fields, id: listed.id, name: 'Demo Approved Edit Hall Renamed' }, meta);
    const [edit] = await getDb()
      .select({ id: reviewCase.id })
      .from(reviewCase)
      .where(and(eq(reviewCase.schoolId, listed.id), eq(reviewCase.status, 'open')));
    expect(edit).toBeDefined();
    await approveAsModerator(edit!.id, 'm11-edit-ok-mod2');
    const [c] = await getDb().select({ status: reviewCase.status, resolution: reviewCase.resolution }).from(reviewCase).where(eq(reviewCase.id, edit!.id));
    expect(c).toEqual({ status: 'resolved', resolution: 'approved' });
    expect((await getDb().select({ status: school.status }).from(school).where(eq(school.id, listed.id)))[0]!.status).toBe('active');
    expect(await schoolGet(null, { slug: listed.slug })).toMatchObject({ name: 'Demo Approved Edit Hall Renamed' });
  });
});

describe('a deleted Sifu account and its schools (M11 review, security-1)', () => {
  it('pnpm account:delete carries out the request of a Sifu with a draft and a listed school: both archived, nothing public or private left on them', async () => {
    const sifu = await sifuWithPlan('m11-leaving');
    const sofia = await cityOf('Sofia', 'BG');
    const draft = await createSchool(
      sifu.principal,
      { name: 'Demo Leaving Draft Hall', placeId: sofia.id, locationPrivacy: 'exact', point: { lat: sofia.lat + 0.01, lng: sofia.lng + 0.01 }, contactEmail: 'draft@example.test', idempotencyKey: key() },
      meta,
    );
    const listed = await listedSchool(
      sifu,
      { name: 'Demo Leaving Listed Hall', placeId: sofia.id, locationPrivacy: 'city_only', point: { lat: sofia.lat + 0.02, lng: sofia.lng }, contactEmail: 'listed@example.test', contactPhone: '+359 2 000 000' },
      'm11-leaving',
    );
    const pending = await createSchool(sifu.principal, { name: 'Demo Leaving Pending Hall', placeId: sofia.id, locationPrivacy: 'city_only', idempotencyKey: key() }, meta);
    const { caseId: pendingCase } = await submitSchool(sifu.principal, { id: pending.id }, meta);
    expect(await schoolGet(null, { slug: listed.slug })).toMatchObject({ contactEmail: 'listed@example.test' });

    const { request } = await requestAccountDeletion(sifu.principal, { confirm: true }, meta);
    expect(await carryOutDeletionFromCommandLine(request.id)).toMatchObject({ personId: sifu.personId });
    expect(await getDb().select({ id: authUser.id }).from(authUser).where(eq(authUser.id, sifu.account.id))).toEqual([]);

    const ids = [draft.id, listed.id, pending.id];
    const rows = await getDb()
      .select({ status: school.status, deletedAt: school.deletedAt, createdBy: school.createdByUserId, email: school.contactEmail, phone: school.contactPhone, privacy: school.locationPrivacy })
      .from(school)
      .where(inArray(school.id, ids));
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).toMatchObject({ status: 'archived', deletedAt: expect.any(Date), createdBy: null, email: null, phone: null, privacy: 'city_only' });
    expect(await getDb().select().from(schoolPrivateLocation).where(inArray(schoolPrivateLocation.schoolId, ids))).toEqual([]);
    expect(await getDb().select().from(schoolInstructor).where(inArray(schoolInstructor.schoolId, ids))).toEqual([]);
    await expect(schoolGet(null, { slug: listed.slug })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await schoolsSearch(null, {})).schools.map((s) => s.id)).not.toContain(listed.id);
    const visible = await getDb().execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM v_public_school WHERE id = ANY (${sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]`})`);
    expect(visible.rows[0]!.n).toBe(0);
    // The draft's exact pin was never published: public_point is the city centre now.
    const point = await getDb().execute<{ same: boolean }>(sql`SELECT ST_Equals(s.public_point::geometry, p.centroid::geometry) AS same FROM school s JOIN place p ON p.id = s.place_id WHERE s.id = ${draft.id}::uuid`);
    expect(point.rows[0]!.same).toBe(true);
    const [c] = await getDb().select({ status: reviewCase.status, openedBy: reviewCase.openedByUserId }).from(reviewCase).where(eq(reviewCase.id, pendingCase));
    expect(c).toEqual({ status: 'dismissed', openedBy: null });
  });
});

describe('an instructor whose teaching link ends (M11 review, security-3)', () => {
  it('leaves the public school page and the lineage filter when the link is revoked or withdrawn, and comes back while it is confirmed', async () => {
    const sifu = await sifuWithPlan('m11-instructors');
    const revoked = await member('m11-instructor-revoked');
    const withdrawn = await member('m11-instructor-withdrawn');
    const lineageId = await newLineage('m11instructors');
    await getDb().update(lineage).set({ rootPersonId: sifu.personId }).where(eq(lineage.id, lineageId));
    const links = await getDb()
      .insert(teachingRelationship)
      .values([revoked, withdrawn].map((m) => ({ teacherPersonId: sifu.personId, studentPersonId: m.personId, lineageId, status: 'verified' as const, visibility: 'public' as const, confirmedAt: new Date() })))
      .returning({ id: teachingRelationship.id, student: teachingRelationship.studentPersonId });
    await recomputeLineageMembership(getDb(), lineageId);
    // The student also descends from another root, in a lineage the Sifu is not in: the school is
    // in that root's filter only through the student.
    const otherRoot = await member('m11-instructor-other-root');
    const otherLineage = await newLineage('m11instructors2');
    await getDb().update(lineage).set({ rootPersonId: otherRoot.personId }).where(eq(lineage.id, otherLineage));
    await getDb()
      .insert(teachingRelationship)
      .values({ teacherPersonId: otherRoot.personId, studentPersonId: revoked.personId, lineageId: otherLineage, status: 'verified', visibility: 'public', confirmedAt: new Date() });
    await recomputeLineageMembership(getDb(), otherLineage);
    const inOtherFilter = async () => (await schoolsSearch(null, { lineageRootId: otherRoot.personId })).schools.some((s) => s.slug === listed.slug);
    const sofia = await cityOf('Sofia', 'BG');
    const listed = await listedSchool(
      sifu,
      { name: 'Demo Instructors Hall', placeId: sofia.id, locationPrivacy: 'city_only', instructorIds: [revoked.personId, withdrawn.personId] },
      'm11-instructors',
    );
    const pageSlugs = async () => (await schoolGet(null, { slug: listed.slug })).instructors.map((i) => i.slug).sort();
    const pinSlugs = async () => ((await schoolsSearch(null, {})).schools.find((s) => s.id === listed.id)?.instructors ?? []).map((i) => i.slug).sort();
    const viewIds = async () => (await getDb().execute<{ ids: string[] }>(sql`SELECT instructor_person_ids::text[] AS ids FROM v_public_school WHERE id = ${listed.id}::uuid`)).rows[0]!.ids.sort();
    expect(await pageSlugs()).toEqual([sifu.slug, revoked.slug, withdrawn.slug].sort());
    expect(await viewIds()).toEqual([sifu.personId, revoked.personId, withdrawn.personId].sort());
    expect(await inOtherFilter()).toBe(true);

    // A moderator's arbitration revokes one link (plan §6.7); the other is withdrawn.
    const linkOf = (personId: string) => links.find((l) => l.student === personId)!.id;
    await getDb().update(teachingRelationship).set({ status: 'revoked' }).where(eq(teachingRelationship.id, linkOf(revoked.personId)));
    await getDb().update(teachingRelationship).set({ status: 'withdrawn', visibility: 'involved_only' }).where(eq(teachingRelationship.id, linkOf(withdrawn.personId)));
    expect(await pageSlugs()).toEqual([sifu.slug]);
    expect(await pinSlugs()).toEqual([sifu.slug]);
    expect(await viewIds()).toEqual([sifu.personId]);
    expect(await inOtherFilter()).toBe(false);

    // While a link is in arbitration it is still confirmed (plan §6.7: it stays public).
    await getDb().update(teachingRelationship).set({ status: 'in_arbitration' }).where(eq(teachingRelationship.id, linkOf(revoked.personId)));
    expect(await pageSlugs()).toEqual([sifu.slug, revoked.slug].sort());
    expect(await viewIds()).toEqual([sifu.personId, revoked.personId].sort());
    expect(await inOtherFilter()).toBe(true);
  });
});

describe('the members of a school page (ADR 0044)', () => {
  it('lists only members who chose it and are public, through a confirmed link; the plan decides the photo and rank', async () => {
    const sifu = await sifuWithPlan('premium-members');
    const premiumMember = await member('premium-members-premium');
    const freeMember = await member('premium-members-free');
    const notChosen = await member('premium-members-not-chosen');
    const hiddenMember = await member('premium-members-hidden', { hidden: true });
    const pendingMember = await member('premium-members-pending');
    const lineageId = await newLineage('premiummembers');
    const confirmed = [premiumMember, freeMember, notChosen, hiddenMember];
    await getDb()
      .insert(teachingRelationship)
      .values([
        ...confirmed.map((m) => ({ teacherPersonId: sifu.personId, studentPersonId: m.personId, lineageId, status: 'verified' as const, visibility: 'public' as const, confirmedAt: new Date() })),
        { teacherPersonId: sifu.personId, studentPersonId: pendingMember.personId, lineageId, status: 'pending_teacher' as const, visibility: 'involved_only' as const },
      ]);
    await getDb()
      .insert(entitlementGrant)
      .values({ subjectUserId: premiumMember.account.id, planCode: 'premium_student', source: 'test_grant', startsAt: new Date(Date.now() - 60_000), reason: 'Demo: ADR 0044 test plan' });
    const sofia = await cityOf('Sofia', 'BG');
    const listed = await listedSchool(sifu, { name: 'Demo Members Hall', placeId: sofia.id, locationPrivacy: 'city_only' }, 'premium-members');
    const members = async () => (await schoolGet(null, { slug: listed.slug })).members;
    expect(await members()).toEqual([]);

    // The member's own choice, through profile.update (off by default, kept when left out).
    const choose = async (m: Awaited<ReturnType<typeof member>>) =>
      profileUpdate(m.principal, { names: [{ value: 'Demo Member Name', script: 'Latn', lang: 'en', isPrimary: true }], showPublicly: m !== hiddenMember, listOnSchoolPage: true }, meta);
    cache.revalidated.length = 0;
    await choose(premiumMember);
    expect(cache.revalidated).toContain('schools');
    await choose(freeMember);
    await choose(hiddenMember);
    await getDb().update(person).set({ schoolListing: true }).where(eq(person.id, pendingMember.personId));

    const listedNow = await members();
    expect(listedNow.map((m) => [m.slug, m.full])).toEqual([
      [premiumMember.slug, true],
      [freeMember.slug, false],
    ]);
    // Name only on Free Student: no photo and no rank leave the server.
    expect(listedNow[1]).toMatchObject({ photo: null, rank: null });
    // The instructor is listed above, never as a member, even after choosing it.
    await getDb().update(person).set({ schoolListing: true }).where(eq(person.id, sifu.personId));
    expect((await members()).map((m) => m.slug)).not.toContain(sifu.slug);

    // A saved profile that leaves the choice out keeps it.
    await profileUpdate(freeMember.principal, { names: [{ value: 'Demo Member Name', script: 'Latn', lang: 'en', isPrimary: true }], showPublicly: true }, meta);
    expect((await members()).map((m) => m.slug)).toContain(freeMember.slug);
    // Unticking it takes the member off; the plan ending turns the full listing into the name.
    await profileUpdate(freeMember.principal, { names: [{ value: 'Demo Member Name', script: 'Latn', lang: 'en', isPrimary: true }], showPublicly: true, listOnSchoolPage: false }, meta);
    await getDb().update(entitlementGrant).set({ revokedAt: new Date(), revokeReason: 'Demo: ended' }).where(eq(entitlementGrant.subjectUserId, premiumMember.account.id));
    expect((await members()).map((m) => [m.slug, m.full])).toEqual([[premiumMember.slug, false]]);
  });
});

describe('a teacher with a Student account (journey review 2026-11-26, P1-1, ADR 0076)', () => {
  it('sees the school that lists them, the requests that wait for them, and both in the menu', async () => {
    // demo-hub-a: a Student account in the demo data, head instructor of a demo school, with a request waiting.
    const [row] = (
      await getDb().execute<{ id: string; email: string }>(sql`SELECT u.id, u.email FROM person p JOIN auth_user u ON u.id = p.claimed_by_user_id WHERE p.slug = 'demo-hub-a'`)
    ).rows;
    const hub = principalOf({ id: row!.id, email: row!.email } as Parameters<typeof principalOf>[0]);
    const mine = await mySchools(hub);
    expect(mine.accountType).toBe('student');
    expect(mine.teachingAt.length).toBeGreaterThan(0);
    expect(mine.teachingAt[0]!.roleLabel).toMatch(/instructor|Assistant/i);
    const overview = await dashboardOverview(hub);
    expect(overview.student!.waitingStudentRequests).toBeGreaterThan(0);
    expect(overview.student!.schools.map((s) => s.id)).toEqual(expect.arrayContaining(mine.teachingAt.map((s) => s.id)));
    const nav = await dashboardNav(hub);
    expect(nav).toMatchObject({ accountType: 'student', waitingStudentRequests: overview.student!.waitingStudentRequests, instructorSchools: mine.teachingAt.length });
  });
});

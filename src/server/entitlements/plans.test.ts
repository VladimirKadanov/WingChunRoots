// The plan matrix matches specification §3.1 for the five plans (M08, Done when 2): every cell of
// the English table in docs/WingChunRoots_Project_Specification.en.md, word for word, and the
// shape and numbers of the Bulgarian table. A change of the specification fails here until the
// matrix (and PLAN_MATRIX_VERSION) follows it.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PLAN_CODES } from '../db/schema/common';
import {
  DOWNGRADE_RULES,
  FEATURE_KEYS,
  FEATURES,
  FEDERATION_EXTRAS,
  formatPrice,
  FREE_SIFU_STUDENT_LIMIT,
  freePlanFor,
  GRANTABLE_PLANS,
  PLAN_MATRIX_VERSION,
  passportLevel,
  PLAN_ORDER,
  PLANS,
  PLANS_WITHOUT_PILOT_BENEFITS,
  plansFor,
  upgradeBenefits,
  valueMark,
} from './plans';

/** The rows of the first Markdown table after `heading`, split into trimmed cells. */
function tableAfter(file: string, heading: RegExp): string[][] {
  const lines = readFileSync(resolve(file), 'utf8').split('\n');
  const start = lines.findIndex((line) => heading.test(line));
  expect(start, `${file}: heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('|')) rows.push(line.slice(1, -1).split('|').map((cell) => cell.trim()));
    else if (rows.length > 0) break;
  }
  // Drop the | --- | separator.
  return rows.filter((row) => !row.every((cell) => /^-+$/.test(cell)));
}

const en = tableAfter('docs/WingChunRoots_Project_Specification.en.md', /^### 3\.1 /);
const bg = tableAfter('docs/WingChunRoots_Project_Specification.bg.md', /^### 3\.1 /);

describe('the plan matrix against specification §3.1 (English)', () => {
  it('has the five plans in the order and with the tiers of the specification', () => {
    const header = en[0]!.slice(1);
    expect(header).toHaveLength(5);
    expect(PLAN_ORDER).toEqual([...PLAN_CODES]);
    PLAN_ORDER.forEach((code, i) => expect(header[i]).toBe(`${PLANS[code].tier} ${PLANS[code].name}`));
  });

  it('has the proposed monthly prices of the specification (DEFAULT D09)', () => {
    const row = en.find((r) => r[0] === 'Proposed monthly price')!;
    expect(row.slice(1)).toEqual(PLAN_ORDER.map((code) => `$${PLANS[code].price.monthlyUsd}`));
    for (const code of PLAN_ORDER) expect(PLANS[code].price.status).toBe('working proposal');
    expect(PLANS.federation.price.yearlyUsd).toBe(900);
    // Owner decision 2026-11-27: a year costs 10 monthly prices (two months free).
    expect(PLANS.pro_sifu.price.yearlyUsd).toBe(190);
    expect(PLANS.premium_student.price.yearlyUsd).toBe(40);
    expect(PLANS.free_sifu.price.yearlyUsd).toBeNull();
  });

  it('has one feature for every other row, in the same order, with every cell word for word', () => {
    const rows = en.slice(1).filter((r) => r[0] !== 'Proposed monthly price');
    expect(FEATURES.map((f) => f.source)).toEqual(rows.map((r) => r[0]));
    expect(FEATURES.map((f) => f.key)).toEqual([...FEATURE_KEYS]);
    for (const [i, f] of FEATURES.entries()) {
      expect(PLAN_ORDER.map((code) => f.values[code].source), f.key).toEqual(rows[i]!.slice(1));
    }
  });

  it('lists the Tier 4 extras named below the table', () => {
    const text = readFileSync(resolve('docs/WingChunRoots_Project_Specification.en.md'), 'utf8');
    expect(text).toContain('Tier 4 includes bulk CSV/Excel import, digital certificate issuance, organization analytics by country and city, and administration of affiliated schools.');
    expect(FEDERATION_EXTRAS).toHaveLength(4);
  });
});

describe('the plan matrix against specification §3.1 (Bulgarian)', () => {
  it('has the same shape: a header, the price row and one row per feature', () => {
    expect(bg).toHaveLength(en.length);
    for (const row of bg) expect(row).toHaveLength(6);
  });

  it('has the same prices and numbers, and Yes/No where the English table has them', () => {
    const numbers = (cell: string) => cell.match(/\d+/g)?.join(',') ?? '';
    for (let r = 1; r < en.length; r++) {
      for (let c = 1; c < 6; c++) {
        const english = en[r]![c]!;
        const bulgarian = bg[r]![c]!;
        expect(numbers(bulgarian), `row ${r}, column ${c}`).toBe(numbers(english));
        if (english === 'Yes') expect(bulgarian, `row ${r}, column ${c}`).toBe('Да');
        if (english === 'No') expect(bulgarian, `row ${r}, column ${c}`).toBe('Не');
      }
    }
  });
});

describe('availability, quotas and enforcement (plan §6.5)', () => {
  it('marks the features that do not exist in the pilot as planned', () => {
    // Plan §6.5: video, events, listings, the digital successor, posters and almanacs. M16 (owner
    // decision 2026-11-03): the gallery is part of the pilot, so photos are available now. M17
    // (owner's choice 2026-11-04): the event calendar too. M19 (owner's pick 2026-11-07): the training passport.
    // M21 (Phase 2, trial lessons and basic school analytics): the school schedule and statistics.
    // M25 (Phase 3, governance): the digital successor.
    // ADR 0050 (owner decisions 2026-11-18): videos are embedded YouTube or Vimeo links, available now.
    for (const key of ['marketplace', 'poster', 'almanac'] as const) {
      expect(FEATURES.find((f) => f.key === key)!.availability, key).toBe('planned');
    }
    expect(FEATURES.find((f) => f.key === 'photos')).toMatchObject({ availability: 'now', phase: null, enforced: true });
    expect(FEATURES.find((f) => f.key === 'videos')).toMatchObject({ availability: 'now', phase: null, enforced: true });
    expect(FEATURES.find((f) => f.key === 'events')).toMatchObject({ availability: 'now', phase: null, enforced: true });
    expect(FEATURES.find((f) => f.key === 'passport')).toMatchObject({ availability: 'now', phase: null, enforced: true });
    expect(FEATURES.find((f) => f.key === 'school_business')).toMatchObject({ availability: 'now', phase: null, enforced: true });
    expect(FEATURES.find((f) => f.key === 'successor')).toMatchObject({ availability: 'now', phase: null, enforced: true });
    for (const f of FEATURES) {
      if (f.availability === 'now') expect(f.phase, f.key).toBeNull();
      else expect(f.phase, f.key).toBeGreaterThanOrEqual(2);
    }
  });

  it('enforces exactly the rules of Phase 1: the photo allowance (D07, M16), approved students (D06), the school pin, the school members page (ADR 0044), the school statistics (M21), the events a month (M17), the passport (M19) and the digital successor (M25)', () => {
    expect(FEATURES.filter((f) => f.enforced).map((f) => f.key)).toEqual(['photos', 'videos', 'approve_students', 'school_map', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'school_business', 'passport', 'successor', 'events']);
    for (const f of FEATURES.filter((x) => x.enforced)) expect(f.availability).toBe('now');
  });

  it('records the approval quota of D06 and the media quotas of D07', () => {
    const limits = (key: string) => PLAN_ORDER.map((code) => FEATURES.find((f) => f.key === key)!.values[code].limit);
    expect(limits('approve_students')).toEqual([0, 0, 5, null, null]);
    // The screens name the limit through FREE_SIFU_STUDENT_LIMIT (final check, code-3): the same number.
    expect(FREE_SIFU_STUDENT_LIMIT).toBe(FEATURES.find((f) => f.key === 'approve_students')!.values.free_sifu.limit);
    // ADR 0044 (owner decision 2026-11-18): the profile photo never counts; Free Student has no gallery.
    expect(limits('photos')).toEqual([0, 10, 2, 100, null]);
    expect(limits('videos')).toEqual([0, 2, 0, 20, null]);
    // M17: Professional Sifu publishes up to 3 events a month (owner decision 2026-11-05); Federation has no limit (DEFAULT D25).
    expect(limits('events')).toEqual([undefined, undefined, undefined, 3, undefined]);
    expect(PLAN_ORDER.map((code) => FEATURES.find((f) => f.key === 'events')!.values[code].included)).toEqual([false, false, false, true, true]);
    expect(DOWNGRADE_RULES.enforcedInPhase1).toBe(false);
  });

  it('takes the free plan from the account type', () => {
    expect(freePlanFor('student')).toBe('free_student');
    expect(freePlanFor('sifu')).toBe('free_sifu');
    expect(plansFor('sifu').map((p) => p.code)).toEqual(['free_sifu', 'pro_sifu']);
    expect(plansFor('student').map((p) => p.code)).toEqual(['free_student', 'premium_student']);
  });

  it('lets an admin grant only plans that exist in the pilot', () => {
    for (const code of GRANTABLE_PLANS) {
      expect(PLANS[code].availability).toBe('now');
      expect(PLANS[code].rank).toBeGreaterThan(0);
    }
    expect(GRANTABLE_PLANS).not.toContain('federation');
  });

  it('formats a proposed price: monthly, the yearly proposal where there is one, and "Free" (review round 1, code-5, design-10)', () => {
    expect(formatPrice(PLANS.pro_sifu.price)).toBe('$19 a month or $190 a year (two months free)');
    expect(formatPrice(PLANS.premium_student.price)).toBe('$4 a month or $40 a year (two months free)');
    expect(formatPrice(PLANS.federation.price)).toBe('$99 a month or $900 a year (save $288)');
    expect(formatPrice(PLANS.free_sifu.price)).toBe('Free');
    expect(formatPrice(PLANS.free_student.price)).toBe('Free');
  });

  it('versions the matrix', () => {
    expect(PLAN_MATRIX_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
  });

  // Review round 1, code-7: any change of a plan, a price, a label, a limit or an availability
  // changes this digest. When it fails: bump PLAN_MATRIX_VERSION, say what changed in
  // docs/entitlements.md ("Версии на матрицата"), then pin the new version and digest here.
  it('pins the version to the content of the matrix', () => {
    const digest = createHash('sha256')
      .update(JSON.stringify({ PLANS, FEATURES, GRANTABLE_PLANS, FEDERATION_EXTRAS, DOWNGRADE_RULES }))
      .digest('hex');
    expect({ version: PLAN_MATRIX_VERSION, digest }).toEqual({ version: '2026-12-29.1', digest: '2bec60da462f31c389e2b7b8fe51fbb257b5c8ac89295e3c2275fb48f4465229' });
  });
});

describe('how /plans marks a value (review round 1, design-4)', () => {
  it('"Ads shown" is a lack and "No ads" the benefit: a check never sits next to ads', () => {
    const advertising = FEATURES.find((f) => f.key === 'advertising')!;
    for (const code of PLAN_ORDER) {
      const value = advertising.values[code];
      expect(valueMark(value), `${code}: ${value.label}`).toBe(value.label === 'Ads shown' ? 'not_included' : 'included');
    }
  });

  it('"Browse only" is a plain fact, neither a check nor a dash; a missing school pin is a lack', () => {
    const map = FEATURES.find((f) => f.key === 'school_map')!;
    expect(valueMark(map.values.free_student)).toBe('neutral');
    expect(valueMark(map.values.premium_student)).toBe('neutral');
    expect(valueMark(map.values.free_sifu)).toBe('not_included');
    expect(valueMark(map.values.pro_sifu)).toBe('included');
  });
});

describe('features of the pilot that are not built yet (review round 1, requirements-1, design-1)', () => {
  it('say when they open, and only features of the pilot do', () => {
    const opening = FEATURES.filter((f) => f.opens !== undefined);
    // M09 built teacher requests: naming teachers and approving students work now. M11 built the
    // school map, so no feature of the pilot waits for its screens any more.
    expect(opening.map((f) => [f.key, f.opens])).toEqual([]);
    for (const f of opening) expect(f.availability, f.key).toBe('now');
  });

  it('every benefit of an upgrade carries its opening note', () => {
    expect(upgradeBenefits('free_sifu', 'pro_sifu').map((b) => b.opens)).toEqual([null, null, null, null, null, null, null, null, null, null, null, null, null, null]);
  });

  it('Premium Student gives the school members page (ADR 0044), the photo gallery (M16) and the full passport (M19) of the pilot over Free Student, and only those', () => {
    expect(upgradeBenefits('free_student', 'premium_student')).toEqual([
      { feature: 'school_members', label: 'Your school’s members page', from: 'Your name', to: 'Your name, photo and rank', opens: null },
      { feature: 'lineage_card', label: 'Your lineage card', from: 'Lineage view only', to: 'Card, share image, print and PDF', opens: null },
      { feature: 'featured_profile', label: 'Your featured profile', from: 'Biography up to 5,000 characters', to: 'Longer biography, links, training timeline and search card', opens: null },
      { feature: 'kung_fu_family', label: 'Your kung fu family', from: 'Classmates on the lineage graph', to: 'Family page, follows and weekly digest', opens: null },
      { feature: 'supporter_badge', label: 'Supporter badge', from: 'Not included', to: 'Optional badge on your profile', opens: null },
      { feature: 'home_picks', label: 'Sifu and student of the day', from: 'One chance in the daily draw', to: 'Three chances in the daily draw', opens: null },
      { feature: 'photos', label: 'Photos', from: 'Profile photo only', to: '10 gallery photos', opens: null },
      { feature: 'videos', label: 'Videos', from: 'No videos', to: '2 videos', opens: null },
      { feature: 'passport', label: 'Training passport', from: 'Basic: rank, teachers and start year', to: 'Full timeline, event confirmations, rank photos and PDF', opens: null },
    ]);
    expect(PLANS_WITHOUT_PILOT_BENEFITS).toEqual([]);
  });
});

describe('upgradeBenefits() lists only real benefits (plan §5.6)', () => {
  it('Free Sifu to Professional Sifu: more photos (M16), events (M17), the full passport (M19), school statistics (M21), no student limit, a school pin and the digital successor (M25), nothing planned', () => {
    const benefits = upgradeBenefits('free_sifu', 'pro_sifu');
    // The benefits the pilot had before M16 first, in the matrix's order; the photos, school statistics, events and passport after them.
    // ADR 0044: the school members page sits with the benefits of the pilot before M16, in the matrix's order.
    expect(benefits.map((b) => b.feature)).toEqual(['approve_students', 'school_map', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'photos', 'videos', 'school_business', 'passport', 'events', 'successor']);
    expect(benefits[0]).toMatchObject({ from: 'Up to 5 students', to: 'No limit', opens: null });
    expect(benefits[2]).toMatchObject({ from: 'Your name', to: 'Your name, photo and rank', opens: null });
    expect(benefits[3]).toMatchObject({ feature: 'lineage_card', from: 'Lineage view only', to: 'Card, share image, print and PDF', opens: null });
    expect(benefits[4]).toMatchObject({ feature: 'featured_profile', from: 'Biography up to 5,000 characters', to: 'Longer biography, links, training timeline and search card', opens: null });
    expect(benefits[5]).toMatchObject({ feature: 'kung_fu_family', from: 'Classmates on the lineage graph', to: 'Family page, follows and weekly digest', opens: null });
    expect(benefits[6]).toMatchObject({ feature: 'supporter_badge', from: 'Not included', to: 'Optional badge on your profile', opens: null });
    expect(benefits[7]).toMatchObject({ feature: 'home_picks', from: 'One chance in the daily draw', to: 'Three chances in the daily draw', opens: null });
    expect(benefits[8]).toMatchObject({ from: '2 gallery photos', to: '100 gallery photos', opens: null });
    expect(benefits[9]).toMatchObject({ feature: 'videos', from: 'No videos', to: '20 videos', opens: null });
    expect(benefits[10]).toMatchObject({ from: 'Schedule and fees, no statistics', to: 'Schedule, fees and weekly statistics', opens: null });
    expect(benefits[11]).toMatchObject({ from: 'Basic, and you record for your students', to: 'Full timeline with confirmations, photos and PDF, and you record for your students', opens: null });
    expect(benefits[12]).toMatchObject({ from: 'No publishing', to: 'Up to 3 events a month', opens: null });
  });

  it('leads with the benefit of the limit that was hit, the rest in the same order', () => {
    expect(upgradeBenefits('free_sifu', 'pro_sifu', 'approve_students').map((b) => b.feature)).toEqual(['approve_students', 'school_map', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'photos', 'videos', 'school_business', 'passport', 'events', 'successor']);
    expect(upgradeBenefits('free_sifu', 'pro_sifu', 'school_map').map((b) => b.feature)).toEqual(['school_map', 'approve_students', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'photos', 'videos', 'school_business', 'passport', 'events', 'successor']);
    expect(upgradeBenefits('free_sifu', 'pro_sifu', 'photos').map((b) => b.feature)).toEqual(['photos', 'approve_students', 'school_map', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'videos', 'school_business', 'passport', 'events', 'successor']);
    expect(upgradeBenefits('free_sifu', 'pro_sifu', 'events').map((b) => b.feature)).toEqual(['events', 'approve_students', 'school_map', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'photos', 'videos', 'school_business', 'passport', 'successor']);
    // M21: at the statistics' real limit (a Free Sifu's school), its benefit comes first.
    expect(upgradeBenefits('free_sifu', 'pro_sifu', 'school_business').map((b) => b.feature)).toEqual(['school_business', 'approve_students', 'school_map', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'photos', 'videos', 'passport', 'events', 'successor']);
    expect(upgradeBenefits('free_student', 'premium_student', 'photos').map((b) => b.feature)).toEqual(['photos', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'videos', 'passport']);
    // M19: at the passport's real limit (entries kept but hidden), its benefit comes first.
    expect(upgradeBenefits('free_student', 'premium_student', 'passport').map((b) => b.feature)).toEqual(['passport', 'school_members', 'lineage_card', 'featured_profile', 'kung_fu_family', 'supporter_badge', 'home_picks', 'photos', 'videos']);
  });

  it('never lists a planned feature, for any pair of plans', () => {
    const planned = new Set(FEATURES.filter((f) => f.availability === 'planned').map((f) => f.key));
    for (const from of PLAN_ORDER) {
      for (const to of PLAN_ORDER) {
        for (const benefit of upgradeBenefits(from, to)) expect(planned.has(benefit.feature), `${from} → ${to}: ${benefit.feature}`).toBe(false);
      }
    }
  });

  it('M19: the passport shows the basic record on the free plans and the full timeline on Premium Student and Professional Sifu (DEFAULT M19, question 3)', () => {
    expect(PLAN_ORDER.map((code) => passportLevel(code))).toEqual(['basic', 'full', 'basic', 'full', 'full']);
  });

  it('lists nothing for a move to the same or a lower plan', () => {
    expect(upgradeBenefits('pro_sifu', 'free_sifu')).toEqual([]);
    expect(upgradeBenefits('free_sifu', 'free_sifu')).toEqual([]);
  });
});

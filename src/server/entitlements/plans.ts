// The plan matrix (milestone M08; plan §6.5): the five plans of specification §3.1 as versioned
// constants in code, not a database table. Every feature carries `availability`: 'now' when it is
// part of the Phase 1 pilot release, 'planned' when a later phase brings it. An upgrade prompt
// lists only 'now' features (plan §5.6); /plans marks the others "Planned — not available yet".
//
// Pure data and pure functions: no database, no React. Routes and components may import this file
// (ESLint allows only this one from src/server/entitlements); decisions about a person's rights go
// through requireEntitlement() in src/server/entitlements/access.ts, inside a service.
//
// `source` keeps each cell of specification §3.1 word for word (plans.test.ts compares them with
// docs/WingChunRoots_Project_Specification.en.md); `label` is the English text the app shows.

import type { PLAN_CODES } from '../db/schema/common';

export type PlanCode = (typeof PLAN_CODES)[number];
export type Availability = 'now' | 'planned';
export type AccountType = 'student' | 'sifu';

/**
 * Bump on every change of a plan, a price, a value or an availability, and say what changed in
 * docs/entitlements.md. Returned by the API (plans.catalog.version); /plans does not show it.
 */
export const PLAN_MATRIX_VERSION = '2026-12-29.2';
export const PLAN_MATRIX_SOURCE = 'Project specification §3.1, consolidated source matrix';

export interface PlanPrice {
  /** Proposed monthly price in US dollars. DEFAULT D09: a working proposal, never charged in the pilot. */
  monthlyUsd: number;
  /** Proposed yearly price in US dollars, where the proposal names one (Federation). */
  yearlyUsd: number | null;
  /**
   * Shown with the label "Proposed price (not final)" (plan §5.6); a plan without a price reads
   * "Free", with no label (review round 1, design-10).
   */
  status: 'working proposal';
}

export interface PlanDefinition {
  code: PlanCode;
  /** The tier of specification §3.1. */
  tier: 'Tier 1' | 'Tier 2' | 'Tier 1-B' | 'Tier 3' | 'Tier 4';
  name: string;
  /** Who holds the plan: a Student account, a Sifu account, or an organization (Phase 3). */
  audience: AccountType | 'organization';
  /** Order within the audience: the free plan is 0. */
  rank: number;
  /** Whether the plan itself exists in the pilot; Federation arrives in Phase 3 (D12). */
  availability: Availability;
  price: PlanPrice;
  summary: string;
}

/**
 * DEFAULT D06: how many approved students Free Sifu counts (the approve_students quota below). The
 * plan summaries below and the screens that name the limit in a sentence read it from here (M08
 * final check, code-3; polish, note 2), so a new value of D06 changes them with the matrix. Defined
 * before PLANS, whose summaries use it.
 */
export const FREE_SIFU_STUDENT_LIMIT = 5;

// DEFAULT D09: $4 / $19 / $99 a month, as working proposals only.
/**
 * Owner decision 2026-11-27 (matrix 2026-11-27.1): a year of a paid plan costs 10 monthly prices,
 * two months free. Tester feedback of 2026-12-04 (matrix 2026-12-04.1, ADR 0091): Federation is
 * $900 a year, not $990; the student and Sifu plans stay at 10 monthly prices ($40, $190).
 */
export const YEARLY_MONTHS_CHARGED = 10;
const proposal = (monthlyUsd: number, yearlyUsd: number | null = monthlyUsd > 0 ? monthlyUsd * YEARLY_MONTHS_CHARGED : null): PlanPrice => ({ monthlyUsd, yearlyUsd, status: 'working proposal' });

export const PLANS: Readonly<Record<PlanCode, PlanDefinition>> = {
  free_student: {
    code: 'free_student',
    tier: 'Tier 1',
    name: 'Free Student',
    audience: 'student',
    rank: 0,
    availability: 'now',
    price: proposal(0),
    summary: 'Your profile, your teachers and your place in the lineage network.',
  },
  premium_student: {
    code: 'premium_student',
    tier: 'Tier 2',
    name: 'Premium Student',
    audience: 'student',
    rank: 1,
    availability: 'now',
    price: proposal(4),
    summary: 'A full training passport, a photo gallery and notices of your teachers’ events.',
  },
  free_sifu: {
    code: 'free_sifu',
    tier: 'Tier 1-B',
    name: 'Free Sifu',
    audience: 'sifu',
    rank: 0,
    availability: 'now',
    price: proposal(0),
    // DEFAULT D06: the Free Sifu limit, from FREE_SIFU_STUDENT_LIMIT (polish, note 2).
    summary: `Your identity and lineage as an instructor, with up to ${FREE_SIFU_STUDENT_LIMIT} approved students.`,
  },
  pro_sifu: {
    code: 'pro_sifu',
    tier: 'Tier 3',
    name: 'Professional Sifu',
    audience: 'sifu',
    rank: 1,
    availability: 'now',
    price: proposal(19),
    // DEFAULT D06: the limit Professional Sifu lifts, from FREE_SIFU_STUDENT_LIMIT (polish, note 2).
    summary: `Student administration without the ${FREE_SIFU_STUDENT_LIMIT}-student limit and a public pin for your school.`,
  },
  federation: {
    code: 'federation',
    tier: 'Tier 4',
    name: 'Federation',
    audience: 'organization',
    rank: 0,
    availability: 'planned',
    price: proposal(99, 900),
    summary: 'Branch administration, bulk import, certification and analytics for an organization.',
  },
};

/** The order of the columns of specification §3.1. */
export const PLAN_ORDER: readonly PlanCode[] = ['free_student', 'premium_student', 'free_sifu', 'pro_sifu', 'federation'];

export const FEATURE_KEYS = [
  'advertising',
  'identity',
  'training_start',
  'photos',
  'videos',
  'claim_teachers',
  'approve_students',
  'school_map',
  'school_members',
  'lineage_card',
  'featured_profile',
  'kung_fu_family',
  'supporter_badge',
  'home_picks',
  'school_business',
  'passport',
  'successor',
  'marketplace',
  'events',
  'poster',
  'almanac',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export interface FeatureValue {
  /** The cell of specification §3.1, word for word. */
  source: string;
  /** What the app shows. */
  label: string;
  /**
   * Whether the plan has what the row offers: the feature itself, or for Advertising, no ads.
   * improves() and upgradeBenefits() compare it; /plans draws a check for it and a dash for its
   * absence.
   */
  included: boolean;
  /**
   * A plain fact rather than a benefit or a lack ("Browse only"): /plans draws neither a check nor
   * a dash for it (review round 1, design-4). improves() still reads `included`.
   */
  neutral?: true;
  /**
   * A countable allowance: a number, or null for "unlimited". Only on the quota features. For
   * videos (D07) it is recorded and not enforced in Phase 1; photos are enforced from M16.
   */
  limit?: number | null;
}

export interface FeatureDefinition {
  key: FeatureKey;
  /** The row of specification §3.1, word for word. */
  source: string;
  label: string;
  availability: Availability;
  /** The phase that brings a planned feature (plan §2.3); null for 'now'. */
  phase: 2 | 3 | 4 | null;
  /**
   * Enforced on the server in Phase 1 (plan §6.5): the five approved students of Free Sifu (D06),
   * the public school pin of Professional Sifu (from M11), (from M16) the photo allowance (D07) and
   * (from M17) the events a Sifu publishes a month, (from M19) what of the passport the profile shows
   * and (from M21) the weekly statistics of a school.
   */
  enforced: boolean;
  /**
   * For a feature of the pilot (availability 'now') whose screens are not built yet: when it opens,
   * in the words the app shows beside it ("Opens with schools and the map"). An upgrade prompt and
   * /plans show it, so nothing reads as usable before it is (review round 1, requirements-1,
   * design-1). Removed by the milestone that builds the feature (M09, M11).
   */
  opens?: string;
  /** The unit of a quota, for "You have approved 5 of 5 students". */
  unit?: { one: string; many: string; verb: string };
  /** The heading of an upgrade prompt at this feature's limit; `{plan}` is the higher plan's name. */
  upgradeHeading?: string;
  /** A short note for /plans, where the plain values need one. */
  note?: string;
  /**
   * Left out of /plans and the API catalog (an owner decision keeps the row of specification §3.1
   * but does not offer it yet): never part of an upgrade prompt either.
   */
  hidden?: true;
  values: Readonly<Record<PlanCode, FeatureValue>>;
}

const yes = (label = 'Included'): FeatureValue => ({ source: 'Yes', label, included: true });
const no = (label = 'Not included'): FeatureValue => ({ source: 'No', label, included: false });
const text = (source: string, label: string = source, included = true): FeatureValue => ({ source, label, included });
const quota = (source: string, label: string, limit: number | null): FeatureValue => ({ source, label, included: limit !== 0, limit });

export const FEATURES: readonly FeatureDefinition[] = [
  {
    key: 'advertising',
    source: 'Advertising',
    label: 'Advertising',
    availability: 'planned',
    phase: 2,
    enforced: false,
    // Role replay 2026-11-25 (P1-5, ADR 0059): off /plans, so no plan reads as "Ads shown" while
    // the site shows no advertising at all. The row of specification §3.1 stays.
    hidden: true,
    note: 'WingChunRoots shows no advertising on any plan.',
    // The row offers no ads: "Ads shown" is the lack (a dash), "No ads" the benefit (a check).
    values: {
      free_student: { source: 'Yes', label: 'Ads shown', included: false },
      premium_student: { source: 'No', label: 'No ads', included: true },
      free_sifu: { source: 'Yes', label: 'Ads shown', included: false },
      pro_sifu: { source: 'No', label: 'No ads', included: true },
      federation: { source: 'No', label: 'No ads', included: true },
    },
  },
  {
    key: 'identity',
    source: 'Names and Kung Fu identity',
    label: 'Names and Kung Fu identity',
    availability: 'now',
    phase: null,
    enforced: false,
    values: {
      free_student: yes(),
      premium_student: yes(),
      free_sifu: yes(),
      pro_sifu: yes(),
      federation: text('Organization and leader identity'),
    },
  },
  {
    key: 'training_start',
    source: 'Training start information',
    label: 'Training history',
    availability: 'planned',
    phase: 2,
    enforced: false,
    note: 'Everyone records the year they started today; timelines and detailed histories come with the training passport.',
    values: {
      free_student: text('Start year'),
      premium_student: text('Start year and timeline'),
      free_sifu: text('Start year and experience'),
      pro_sifu: text('Detailed training history'),
      federation: text('Organization history'),
    },
  },
  {
    key: 'photos',
    source: 'Photo allowance',
    label: 'Photos',
    // M16 (owner decision 2026-11-03, docs/adr/0019-galleries.md): the profile gallery is part of
    // the pilot, so the allowance is available now and enforced on the server.
    availability: 'now',
    phase: null,
    enforced: true,
    unit: { one: 'gallery photo', many: 'gallery photos', verb: 'added' },
    upgradeHeading: 'A photo gallery with {plan}',
    note: 'Your profile photo is free on every plan and does not use up this number. Neither does evidence you send for review, which stays private.',
    // DEFAULT D07: these allowances. Owner decision 2026-11-18 (docs/adr/0044-premium-student.md):
    // the profile photo never counts, on any plan; the allowance is the photos of the gallery
    // besides it (src/server/services/gallery.ts), never an evidence file (DEFAULT D13) and never a
    // school's logo or room photos (their own limit). Free Student has the profile photo only.
    // Federation's "unlimited" is no limit in the pilot.
    values: {
      free_student: { source: 'Profile photo only', label: 'Profile photo only', included: false, limit: 0 },
      premium_student: quota('10', '10 gallery photos', 10),
      free_sifu: quota('2', '2 gallery photos', 2),
      pro_sifu: quota('100', '100 gallery photos', 100),
      federation: quota('Unlimited in source', 'Unlimited, with limits still to be defined', null),
    },
  },
  {
    key: 'videos',
    source: 'Video allowance',
    label: 'Videos',
    // Owner decision 2026-11-18 (docs/adr/0044-premium-student.md, docs/adr/0050-video-embeds.md):
    // embedded YouTube or Vimeo links only, never uploads; the player loads only when a visitor
    // asks for it (src/server/services/videos.ts). DEFAULT D07: the quotas of the specification.
    availability: 'now',
    phase: null,
    enforced: true,
    unit: { one: 'video', many: 'videos', verb: 'added' },
    upgradeHeading: 'Videos on your profile with {plan}',
    note: 'Links to your YouTube or Vimeo videos, shown on your profile. Nothing is uploaded, and a video plays only when a visitor asks for it.',
    values: {
      free_student: quota('0', 'No videos', 0),
      premium_student: quota('2', '2 videos', 2),
      free_sifu: quota('0', 'No videos', 0),
      pro_sifu: quota('20', '20 videos', 20),
      federation: quota('Unlimited in source', 'Unlimited, with limits still to be defined', null),
    },
  },
  {
    key: 'claim_teachers',
    source: 'Claim teacher relationships',
    label: 'Name your teachers',
    availability: 'now',
    phase: null,
    enforced: false,
    values: {
      free_student: yes(),
      premium_student: yes(),
      free_sifu: yes(),
      pro_sifu: yes(),
      federation: text('Organization root and authorized relationships'),
    },
  },
  {
    key: 'approve_students',
    source: 'Approve students',
    label: 'Approve students',
    availability: 'now',
    phase: null,
    enforced: true,
    unit: { one: 'student', many: 'students', verb: 'approved' },
    upgradeHeading: 'More students with {plan}',
    // DEFAULT D06: up to 5 approved students on Free Sifu; "unlimited" means no limit in the pilot.
    values: {
      free_student: quota('No', 'Not included', 0),
      premium_student: quota('No', 'Not included', 0),
      free_sifu: quota(`Up to ${FREE_SIFU_STUDENT_LIMIT}`, `Up to ${FREE_SIFU_STUDENT_LIMIT} students`, FREE_SIFU_STUDENT_LIMIT),
      pro_sifu: quota('Unlimited in source', 'No limit', null),
      federation: quota('Unlimited within authorized scope', 'No limit within the authorized scope', null),
    },
  },
  {
    key: 'school_map',
    source: 'Public school map presence',
    label: 'School on the map',
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'A public school pin with {plan}',
    // M11 built the map: anyone browses it; the pin needs the listing account's Professional Sifu (DEFAULT D08/D18).
    note: 'Anyone can browse the map. A public pin for a school needs the instructor who lists it to have Professional Sifu.',
    values: {
      free_student: { source: 'Browse only', label: 'Browse only', included: false, neutral: true },
      premium_student: { source: 'Browse only', label: 'Browse only', included: false, neutral: true },
      free_sifu: text('No school pin', 'No school pin', false),
      pro_sifu: text('Active school pin', 'Public pin for your school'),
      federation: text('Organization heatmap and school network'),
    },
  },
  {
    key: 'school_members',
    source: 'School members page',
    label: 'Your school’s members page',
    // Owner decision 2026-11-18 (docs/adr/0044-premium-student.md): a member who chooses "List me
    // on my school's page" (off by default) and whose profile is public is listed on the public
    // page of the school where they train; the plan decides how (src/server/services/schools.ts).
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'Your photo and rank on your school’s page with {plan}',
    note: 'You choose to be listed (off by default), and only while your profile is public. Every listed member shows by name; the higher plans add the photo and current rank.',
    values: {
      free_student: { source: 'Name only', label: 'Your name', included: false, neutral: true },
      premium_student: text('Name, photo and rank', 'Your name, photo and rank'),
      free_sifu: { source: 'Name only', label: 'Your name', included: false, neutral: true },
      pro_sifu: text('Name, photo and rank', 'Your name, photo and rank'),
      federation: { source: 'Not applicable', label: 'Not applicable', included: false, neutral: true },
    },
  },
  {
    key: 'lineage_card',
    source: 'Lineage card',
    label: 'Your lineage card',
    // Owner decision 2026-11-18 (docs/adr/0045-lineage-card.md): a designed card of a member's
    // public route of descent, from the earliest known teacher down to them, at
    // /people/<slug>/card, with a share image, a print page and PDF through the browser. Only for
    // a public person whose account's plan includes it (src/server/services/lineage-card.ts).
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'Your lineage card with {plan}',
    note: 'A designed card of your public route of descent, to share as an image, print or save as PDF. It shows only people whose profiles are public.',
    values: {
      free_student: { source: 'Lineage view only', label: 'Lineage view only', included: false },
      premium_student: text('Card, share image, print and PDF', 'Card, share image, print and PDF'),
      free_sifu: { source: 'Lineage view only', label: 'Lineage view only', included: false },
      pro_sifu: text('Card, share image, print and PDF', 'Card, share image, print and PDF'),
      federation: { source: 'Not applicable', label: 'Not applicable', included: false, neutral: true },
    },
  },
  {
    key: 'featured_profile',
    source: 'Featured profile',
    label: 'Your featured profile',
    // Owner decision 2026-11-18 (docs/adr/0047-featured-profile.md): a longer biography (10,000
    // characters instead of 5,000 since the owner's decision of 2026-12-11, ADR 0092), up to 5 links, the training timeline (when the training with
    // each public teacher began, and where) in the passport, and the current rank and school in
    // search results. Search order never depends on the plan. Paying never shows anyone: every
    // part needs a public profile (src/server/services/featured-profile.ts).
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'A featured profile with {plan}',
    note: 'A longer biography, links, a training timeline and your rank and school in search results. Search order is the same on every plan.',
    values: {
      free_student: { source: 'Biography up to 5,000 characters', label: 'Biography up to 5,000 characters', included: false },
      premium_student: text('Longer biography, links, timeline and search card', 'Longer biography, links, training timeline and search card'),
      free_sifu: { source: 'Biography up to 5,000 characters', label: 'Biography up to 5,000 characters', included: false },
      pro_sifu: text('Longer biography, links, timeline and search card', 'Longer biography, links, training timeline and search card'),
      federation: { source: 'Not applicable', label: 'Not applicable', included: false, neutral: true },
    },
  },
  {
    key: 'kung_fu_family',
    source: 'Kung fu family',
    label: 'Your kung fu family',
    // Owner decision 2026-11-18 (docs/adr/0048-kung-fu-family.md): the family page (classmates,
    // seniors and juniors, cousins), private follows of public people, and a weekly digest of who
    // joined under your teachers and the new ranks of the people you follow. Free accounts keep
    // seeing everyone on the public lineage graph. Only public people and public changes
    // (src/server/services/family.ts).
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'Your kung fu family with {plan}',
    note: 'Your classmates and cousins on one page, private follows, and a weekly digest of who joined under your teachers. Follows are never shown to anyone.',
    values: {
      free_student: { source: 'Classmates on the lineage graph', label: 'Classmates on the lineage graph', included: false },
      premium_student: text('Family page, follows and weekly digest', 'Family page, follows and weekly digest'),
      free_sifu: { source: 'Classmates on the lineage graph', label: 'Classmates on the lineage graph', included: false },
      pro_sifu: text('Family page, follows and weekly digest', 'Family page, follows and weekly digest'),
      federation: { source: 'Not applicable', label: 'Not applicable', included: false, neutral: true },
    },
  },
  {
    key: 'supporter_badge',
    source: 'Supporter badge',
    label: 'Supporter badge',
    // Owner decision 2026-11-18 (docs/adr/0049-supporter-badge.md): an optional "Supporter" badge
    // on the public profile of a member whose plan includes it, off until the member switches it on
    // (DEFAULT ADR 0049). A shape of its own, never the verification seal; it changes nothing in
    // search, the lineage or any review (src/server/services/supporter.ts).
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'The Supporter badge with {plan}',
    note: 'An optional Supporter badge on your profile, shown only if you switch it on. It says you support WingChunRoots and changes nothing else.',
    values: {
      free_student: no(),
      premium_student: text('Optional badge on your profile', 'Optional badge on your profile'),
      free_sifu: no(),
      pro_sifu: text('Optional badge on your profile', 'Optional badge on your profile'),
      federation: { source: 'Not applicable', label: 'Not applicable', included: false, neutral: true },
    },
  },
  {
    key: 'home_picks',
    source: 'Home page picks',
    label: 'Sifu and student of the day',
    // Owner decision 2026-12-29 (docs/adr/0107-home-daily-picks.md): every day the home page features
    // a Sifu and a student drawn among the public profiles with a photo and a verified link. A plan
    // that includes this row has PAID_CHANCES chances for every one of a free member, and two days a
    // week are kept for free members (src/server/services/home-draw.ts). Search order, the lineages
    // and the reviews still never depend on a plan.
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'More chances to be the pick of the day with {plan}',
    note: 'The home page features one Sifu and one student every day, drawn among public profiles with a photo and a verified link. Two days a week are kept for free members. You can leave the draw.',
    values: {
      free_student: { source: 'One chance in the daily draw', label: 'One chance in the daily draw', included: false, neutral: true },
      premium_student: text('Three chances in the daily draw', 'Three chances in the daily draw'),
      free_sifu: { source: 'One chance in the daily draw', label: 'One chance in the daily draw', included: false, neutral: true },
      pro_sifu: text('Three chances in the daily draw', 'Three chances in the daily draw'),
      federation: { source: 'Not applicable', label: 'Not applicable', included: false, neutral: true },
    },
  },
  {
    key: 'school_business',
    source: 'School schedule and business profile',
    label: 'School schedule and statistics',
    // M21 (Phase 2 "Trial lesson inquiry flow and basic school analytics", docs/adr/0024-trial-lessons.md):
    // part of the pilot. DEFAULT M21 (question 6): the schedule, the fees and the trial lesson
    // request are plain listing content of every listed school, with no plan gate; what the row
    // gates is the business side, the weekly statistics of a school (visits of its page, map
    // opens, contact clicks and trial requests), on the server (src/server/services/school-stats.ts).
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'Weekly school statistics with {plan}',
    note: 'Every listed school shows its schedule and fees and takes trial lesson requests. Professional Sifu adds weekly statistics of page visits, map opens, contact clicks and trial requests.',
    values: {
      free_student: no(),
      premium_student: no(),
      free_sifu: { source: 'No', label: 'Schedule and fees, no statistics', included: false },
      pro_sifu: { source: 'Yes', label: 'Schedule, fees and weekly statistics', included: true },
      federation: yes(),
    },
  },
  {
    key: 'passport',
    source: 'Digital passport',
    label: 'Training passport',
    // M19 (owner's pick 2026-11-07, docs/adr/0022-passport.md): the training passport is part of
    // the pilot. What the profile shows of it follows the plan of the passport's account, decided
    // on the server (src/server/services/passport.ts). DEFAULT M19 (question 3): the free plans show
    // the current rank, the teachers with their periods and the year training began; Premium
    // Student and Professional Sifu the whole timeline (examinations, forms and skills,
    // certificates, events). "Instructor record" means a Sifu records for their own students, which
    // the pilot does not limit. A free account's entries are kept and hidden, never deleted (D08).
    // Owner decision 2026-11-18 (docs/adr/0046-passport-extras.md): the full passport also asks an
    // event's organizer to confirm attendance, puts up to three gallery photos on each rank, and
    // prints or saves as a PDF.
    availability: 'now',
    phase: null,
    enforced: true,
    upgradeHeading: 'Your full training passport with {plan}',
    note: 'Your teachers record your ranks, examinations and skills; you choose what is public. Free plans show the current rank, your teachers and the year you began; nothing is deleted on any plan.',
    values: {
      free_student: text('Basic', 'Basic: rank, teachers and start year'),
      premium_student: text('Full timeline', 'Full timeline, event confirmations, rank photos and PDF'),
      free_sifu: text('Basic instructor record', 'Basic, and you record for your students'),
      pro_sifu: text('Full instructor record', 'Full timeline with confirmations, photos and PDF, and you record for your students'),
      federation: text('Administrative dashboard'),
    },
  },
  {
    key: 'successor',
    source: 'Digital successor',
    label: 'Digital successor',
    // M25 (Phase 3, docs/adr/0028-governance.md): nominating a successor needs Professional Sifu or
    // Federation (an owner of an organization holding it); enforced by succession.nominate.
    availability: 'now',
    phase: null,
    enforced: true,
    values: {
      free_student: no(),
      premium_student: no(),
      free_sifu: no(),
      pro_sifu: yes(),
      federation: yes(),
    },
  },
  {
    key: 'marketplace',
    source: 'Marketplace',
    label: 'Marketplace',
    availability: 'planned',
    phase: 4,
    enforced: false,
    values: {
      free_student: text('Buyer'),
      premium_student: text('Buyer'),
      free_sifu: text('No selling entitlement', 'No selling', false),
      pro_sifu: { source: 'Up to 20 listings', label: 'Up to 20 listings', included: true, limit: 20 },
      federation: text('Global brand catalog'),
    },
  },
  {
    key: 'events',
    source: 'Events',
    label: 'Events',
    // M17 (owner's choice 2026-11-04, docs/adr/0020-events.md): the event calendar is part of the
    // pilot. Anyone browses it; a Sifu publishes within the plan's allowance, enforced on the server.
    availability: 'now',
    phase: null,
    enforced: true,
    unit: { one: 'event', many: 'events', verb: 'published' },
    upgradeHeading: 'Publish events with {plan}',
    note: 'Anyone can browse the calendar. Publishing needs a Sifu plan that includes it; Professional Sifu counts the events that start in each calendar month.',
    // `included` is the right to publish: browsing needs no plan, so the Student cells are plain
    // facts (neutral), as for the school map. DEFAULT M17 (question 1): Professional Sifu counts
    // the published events that start in one calendar month in the event's own zone; 3 a month
    // (owner decision 2026-11-05, was 2 in the specification's source). DEFAULT D25:
    // Federation's "unlimited" is no limit in the pilot (an organization's events, M15 grant).
    values: {
      free_student: { source: 'Browse', label: 'Browse', included: false, neutral: true },
      premium_student: { source: 'Browse and notifications', label: 'Browse and notifications', included: false, neutral: true },
      free_sifu: text('No publishing entitlement', 'No publishing', false),
      pro_sifu: { source: 'Up to 3 events per month', label: 'Up to 3 events a month', included: true, limit: 3 },
      federation: text('Unlimited publishing and community push in source', 'Unlimited publishing, with limits still to be defined'),
    },
  },
  {
    key: 'poster',
    source: 'Lineage poster ordering',
    label: 'Lineage posters',
    availability: 'planned',
    phase: 4,
    enforced: false,
    values: {
      free_student: no(),
      premium_student: text('Personal'),
      free_sifu: no(),
      pro_sifu: text('School'),
      federation: text('Federation'),
    },
  },
  {
    key: 'almanac',
    source: 'Almanac inclusion',
    label: 'Almanac',
    availability: 'planned',
    phase: 4,
    enforced: false,
    note: 'Inclusion also needs your consent and the right verification.',
    values: {
      free_student: text('Purchase only'),
      premium_student: text('Name only'),
      free_sifu: text('Name and lineage'),
      pro_sifu: text('Full page with photo and biography'),
      federation: text('Premium branded section'),
    },
  },
];

/** Tier 4 extras that specification §3.1 lists below the matrix (all Phase 3). */
export const FEDERATION_EXTRAS: readonly string[] = [
  'Bulk CSV/Excel import',
  'Digital certificate issuance',
  'Organization analytics by country and city',
  'Administration of affiliated schools',
];

/**
 * Downgrade rules (DEFAULT D08, D06; plan §6.5). Recorded; only the pilot rule applies in Phase 1.
 * The paid rules arrive with payments in Phase 2.
 */
export const DOWNGRADE_RULES = {
  pilot: [
    'Revoking a test plan or switching from Sifu to Student keeps every confirmed relationship confirmed and public.',
    'Only new approvals above the limit are refused; pending requests stay pending.',
    'A school loses its public pin without being deleted (from M11).',
  ],
  paid: [
    'The paid period is honoured until it ends.',
    'Separate rules for students, Sifu and federations.',
  ],
  enforcedInPhase1: false,
} as const;

/** How /plans marks a value: a check for what the plan has, a dash for its lack, nothing for a plain fact. */
export type ValueMark = 'included' | 'not_included' | 'neutral';

export function valueMark(value: FeatureValue): ValueMark {
  if (value.neutral) return 'neutral';
  return value.included ? 'included' : 'not_included';
}

export function feature(key: FeatureKey): FeatureDefinition {
  const found = FEATURES.find((f) => f.key === key);
  if (!found) throw new Error(`unknown feature ${key}`);
  return found;
}

/** The free plan of an account type: the floor of every account (plan §6.5). */
export function freePlanFor(accountType: AccountType): PlanCode {
  return accountType === 'sifu' ? 'free_sifu' : 'free_student';
}

/** The plans of an audience from the lowest rank up. */
export function plansFor(audience: PlanDefinition['audience']): PlanDefinition[] {
  return PLAN_ORDER.map((code) => PLANS[code]).filter((p) => p.audience === audience).sort((a, b) => a.rank - b.rank);
}

/**
 * Plans an admin may give as a test or complimentary plan in the pilot (Federation is Phase 3).
 * Premium Student unlocked nothing in Phase 1 until M16: from then its photo allowance (10 instead
 * of 1, DEFAULT D07) is a benefit of the pilot (PLANS_WITHOUT_PILOT_BENEFITS is empty). The grant
 * form still says so of any plan that gives nothing of the pilot (review round 1, requirements-2).
 */
export const GRANTABLE_PLANS: readonly PlanCode[] = ['premium_student', 'pro_sifu'];

/**
 * M15: the plans an admin may give an organization as a test or complimentary plan: Federation
 * only. DEFAULT D09: its price stays a proposal ("Proposed price (not final)") and nothing is ever
 * charged; the plan itself stays 'planned' on /plans, since bulk import, the heatmap and the other
 * Federation features are later milestones. In M15 the grant opens the organization's member and
 * school administration (src/server/services/organizations.ts), and revoking it hides only that
 * (DEFAULT D08).
 */
export const ORGANIZATION_GRANTABLE_PLANS: readonly PlanCode[] = ['federation'];

const MONTH_WORDS = ['', 'one month', 'two months', 'three months', 'four months', 'five months', 'six months'];

/**
 * What a year saves against twelve monthly payments, in a few words: "two months free" when the
 * year costs a whole number of months less, else "save $288". Null without a yearly price or a saving.
 */
export function yearlySaving(price: PlanPrice): string | null {
  if (price.yearlyUsd === null || price.monthlyUsd === 0) return null;
  const saved = price.monthlyUsd * 12 - price.yearlyUsd;
  if (saved <= 0) return null;
  const months = saved / price.monthlyUsd;
  return Number.isInteger(months) && MONTH_WORDS[months] ? `${MONTH_WORDS[months]} free` : `save $${saved}`;
}

/** "$19 a month or $190 a year (two months free)", and "Free" for a plan without a price. */
export function formatPrice(price: PlanPrice): string {
  if (price.monthlyUsd === 0) return 'Free';
  const monthly = `$${price.monthlyUsd} a month`;
  if (price.yearlyUsd === null) return monthly;
  const saving = yearlySaving(price);
  return `${monthly} or $${price.yearlyUsd} a year${saving ? ` (${saving})` : ''}`;
}

// --- Billing in test mode (M22; docs/adr/0025-billing.md) --------------------------------------------

/** M22: the label of every billing screen and checkout (with "Proposed price (not final)" beside a price). */
export const TEST_MODE_LABEL = 'Test mode, no real charge';

export type BillingInterval = 'month' | 'year';

/**
 * M22 (DEFAULT D09): what a checkout of `code` charges in test mode, in US cents: the proposed
 * monthly price, or the yearly price (10 monthly prices, owner decision 2026-11-27). Null for a
 * free plan or an interval the plan has no price for.
 */
export function billingPrice(code: PlanCode, interval: BillingInterval): { amountCents: number; currency: 'usd' } | null {
  const price = PLANS[code].price;
  if (price.monthlyUsd === 0) return null;
  const usd = interval === 'month' ? price.monthlyUsd : price.yearlyUsd;
  return usd === null ? null : { amountCents: Math.round(usd * 100), currency: 'usd' };
}

/** M22: the paid plans of an audience that a checkout offers now (availability 'now', a price above zero). */
export function purchasablePlans(audience: PlanDefinition['audience']): PlanCode[] {
  return plansFor(audience)
    .filter((p) => p.availability === 'now' && p.price.monthlyUsd > 0)
    .map((p) => p.code);
}

/**
 * M23 (DEFAULT M23, question 1; docs/adr/0026-federation-billing.md): the plans an organization may
 * buy: Federation, monthly or yearly, for an approved federation, by its owner. The plan as a whole
 * stays 'planned' on /plans (bulk import, the heatmap and its other features are later
 * milestones); what the subscription gives now is what an active Federation grant gives now: the
 * member and school administration of M15 and the organization's events of M17
 * (FEDERATION_BENEFITS_NOW). The price stays a proposal (DEFAULT D09).
 */
export const ORGANIZATION_PURCHASABLE_PLANS: readonly PlanCode[] = ['federation'];

/**
 * M23 (CLAUDE.md §11): what a Federation subscription or trial gives an organization now, the
 * only benefits its billing page names.
 */
export const FEDERATION_BENEFITS_NOW: readonly string[] = [
  'Manage the organization’s members: public people as leader, officials or members',
  'Link affiliated schools that accept the link',
  'Publish the organization’s events without a monthly limit',
];

/** M23: an interval's words, "a month" or "a year". */
export const INTERVAL_WORDS: Readonly<Record<BillingInterval, string>> = { month: 'a month', year: 'a year' };

/** "$19.00" (cents of US dollars); another currency reads "19.00 EUR". */
/**
 * The yearly offer's line: what a year saves against twelve monthly payments, in plain words
 * ("Two months free compared with paying monthly."; Federation: "$288 less than paying monthly for a year.").
 */
export function yearlySavingNote(code: PlanCode): string | null {
  const price = PLANS[code].price;
  const saving = yearlySaving(price);
  if (!saving || price.yearlyUsd === null) return null;
  if (saving.startsWith('save ')) return `$${price.monthlyUsd * 12 - price.yearlyUsd} less than paying monthly for a year.`;
  return `${saving[0]!.toUpperCase()}${saving.slice(1)} compared with paying monthly.`;
}

export function formatAmount(cents: number, currency: string): string {
  const value = (cents / 100).toFixed(2);
  return currency.toLowerCase() === 'usd' ? `$${value}` : `${value} ${currency.toUpperCase()}`;
}

/**
 * Whether `to` gives more of a feature than `from`: a higher or unlimited allowance, or included
 * where `from` is not. A different text between two included values counts as more when `to`
 * ranks higher in the same audience.
 */
export function improves(f: FeatureDefinition, from: PlanCode, to: PlanCode): boolean {
  const a = f.values[from];
  const b = f.values[to];
  if (a.limit !== undefined || b.limit !== undefined) {
    const la = a.limit === undefined ? (a.included ? null : 0) : a.limit;
    const lb = b.limit === undefined ? (b.included ? null : 0) : b.limit;
    if (lb === null) return la !== null;
    return la !== null && lb > la;
  }
  if (!a.included) return b.included;
  if (!b.included) return false;
  return a.label !== b.label && PLANS[to].audience === PLANS[from].audience && PLANS[to].rank > PLANS[from].rank;
}

export interface Benefit {
  feature: FeatureKey;
  label: string;
  from: string;
  to: string;
  /** When a benefit of the pilot opens, while its screens are not built yet; null once it works. */
  opens: string | null;
}

/**
 * Features that joined the pilot after M08 (the photo allowance, M16; events, M17; the passport, M19; school statistics, M21): an upgrade prompt lists
 * their benefits after the ones the pilot had before, which keep the matrix's order. M25: the
 * digital successor comes last of all.
 */
const JOINED_PILOT_LATER: readonly FeatureKey[] = ['photos', 'videos', 'events', 'passport', 'school_business'];
const JOINED_PHASE_3: readonly FeatureKey[] = ['successor'];

/**
 * The real benefits of moving from one plan to another (plan §5.6): only features with
 * availability 'now', where `to` gives more. Planned features never appear here; a feature of the
 * pilot that is not built yet carries `opens`, which the prompt shows beside it. A prompt at a
 * limit passes that limit's feature as `lead`, so its benefit comes first (the one that was hit);
 * otherwise the matrix's order, with the features that joined the pilot later after the others.
 */
export function upgradeBenefits(from: PlanCode, to: PlanCode, lead?: FeatureKey): Benefit[] {
  const rank = (key: FeatureKey) => (key === lead ? 0 : JOINED_PHASE_3.includes(key) ? 3 : JOINED_PILOT_LATER.includes(key) ? 2 : 1);
  return FEATURES.filter((f) => !f.hidden && f.availability === 'now' && improves(f, from, to))
    .map((f, index) => ({ f, index }))
    .sort((a, b) => rank(a.f.key) - rank(b.f.key) || a.index - b.index)
    .map(({ f }) => ({
      feature: f.key,
      label: f.label,
      from: f.values[from].label,
      to: f.values[to].label,
      opens: f.opens ?? null,
    }));
}

/** Plans an admin can grant that give no benefit of the pilot over their free plan (Premium Student). */
export const PLANS_WITHOUT_PILOT_BENEFITS: readonly PlanCode[] = GRANTABLE_PLANS.filter(
  (code) => upgradeBenefits(freePlanFor(PLANS[code].audience === 'sifu' ? 'sifu' : 'student'), code).length === 0,
);

/**
 * M19 (DEFAULT M19, question 3): how much of a passport the profile shows on a plan: `basic` (the
 * current rank, the teachers with their periods, the year training began) or `full` (also the
 * examinations, forms and skills, certificates and events). Every entry is kept on every plan; a
 * lower plan only hides (DEFAULT D08).
 */
export type PassportLevel = 'basic' | 'full';
export const FULL_PASSPORT_PLANS: readonly PlanCode[] = ['premium_student', 'pro_sifu', 'federation'];

export function passportLevel(plan: PlanCode): PassportLevel {
  return FULL_PASSPORT_PLANS.includes(plan) ? 'full' : 'basic';
}

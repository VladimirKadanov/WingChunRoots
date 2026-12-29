// Home page (M00b, completed in M13; redesigned 2026-12-29 at the owner's request, ADR 0107): the
// claim, one search, and the lineage, the Sifu and the student of the day with their photos; then
// the picks of the days before, the next events, the way in for a new member, how verification works
// and the lineages on the record. Everything named here comes from the database (owner decision
// 2026-12-11, ADR 0093): no demo people, halls or labels.
// The page is prerendered and the same for everyone; the parts that read stream in per request.

import { Suspense, type ReactNode } from 'react';
import { BrandSeal } from '@/components/brand/brand-mark';
import { HomeAccountLine, VisitorAccountLine } from '@/components/home/home-account';
import { LockIcon } from '@/components/icons';
import { ComingUpFallback, HomeComingUp } from '@/components/home/home-coming-up';
import { DailyFallback, HomeDaily, HomeEarlier } from '@/components/home/daily-picks';
import { HomeDoors, HomeHero } from '@/components/home/home-hero';
import { HomeLineages } from '@/components/home/home-lineages';
import { LegalLinks } from '@/components/legal/legal-links';
import { LinkStroke, type LinkKind } from '@/components/ink/link-stroke';
import { Seal } from '@/components/ink/seal';
import { linkStyles, type VerificationState } from '@/design/tokens';

const STEPS: { state: VerificationState; text: string }[] = [
  {
    state: 'unconfirmed',
    text: 'A student names a teacher. The line is drawn in dots until someone confirms it.',
  },
  {
    state: 'under_review',
    text: 'An archivist reads certificates, photos or letters in private. The line is broken and carries an hourglass seal.',
  },
  {
    state: 'verified',
    text: 'The teacher confirms, or the evidence holds up. Solid ink, stamped with a jade seal.',
  },
];

const OTHER_MARKS: { kind: LinkKind | 'private'; title: string; text: string }[] = [
  {
    kind: 'arbitration',
    title: 'Disputed',
    // DEFAULT D19: one moderator or administrator, never a party, asks both people for evidence and decides.
    text: 'When a link is disputed, a moderator asks both people for evidence. The line stays, drawn split in two and marked Disputed, until the moderator decides.',
  },
  {
    kind: 'cross_lineage',
    title: 'Cross-lineage',
    text: 'Many people train in more than one hall. Those links are drawn hollow, curve in from the other hall and are labelled.',
  },
  {
    kind: 'private',
    title: 'Pending claims stay private',
    text: 'A new claim between living people is visible only to the two of them until it is confirmed. It never appears as a public fact.',
  },
];

/**
 * One mark of the verification section. Its drawing is beside the text in one column
 * (marks-row) and on top in three columns (marks-cols) or a section narrower than 18rem
 * (globals.css): the title then has the whole width. The title wraps between the step number
 * and the word, and inside a word only when a single word is wider than the column.
 */
function Mark({ art, title, children }: { art: ReactNode; title: ReactNode; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)] content-start gap-y-2 border-t border-border-subtle py-4.5 marks-row:grid-cols-[78px_minmax(0,1fr)] marks-row:gap-x-4 marks-row:gap-y-1">
      <div className="flex min-h-8 flex-row items-center gap-3.5 pt-1 marks-row:row-span-2 marks-row:min-h-0 marks-row:flex-col marks-row:items-start marks-row:gap-2.5">
        {art}
      </div>
      <h3 className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 font-display text-xl [overflow-wrap:anywhere]">{title}</h3>
      <p className="max-w-[42ch] text-sm text-fg-muted">{children}</p>
    </li>
  );
}

const HERO = {
  heading: (
    <>
      <p className="eyebrow mb-2 md:mb-3">A Wing Chun lineage record</p>
      {/* The brand seal stamps the end of the claim; it names the site for screen readers. */}
      <h1 className="font-display text-hero text-fg">
        Every teacher, every student, on the record
        <BrandSeal
          label="WingChunRoots"
          size={28}
          className="ml-[0.14em] inline-block size-[0.44em] -translate-y-[0.04em] -rotate-4 align-baseline"
        />
      </h1>
    </>
  ),
  lede: (
    <p className="max-w-[50ch] text-base text-fg-muted md:text-md">
      WingChunRoots maps who taught whom, from the halls of Foshan to evening classes in Sofia. Every teacher–student link
      carries its own evidence and its own seal.
    </p>
  ),
};

export default function HomePage() {
  return (
    <div data-home-page="" className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
      <HomeHero
        {...HERO}
        panel={
          <Suspense fallback={<DailyFallback />}>
            <HomeDaily />
          </Suspense>
        }
      />
      <Suspense fallback={null}>
        <HomeEarlier />
      </Suspense>
      <Suspense fallback={<ComingUpFallback />}>
        <HomeComingUp />
      </Suspense>
      {/* From 1280 px the same ways in stand beside the panel (HomeHero). */}
      <section aria-labelledby="around-heading" className="border-t border-border-subtle py-section md:py-section-desktop xl:hidden">
        <h2 id="around-heading" className="mb-5 font-display text-section">
          Look around
        </h2>
        <HomeDoors />
      </section>
      <Suspense fallback={<VisitorAccountLine />}>
        <HomeAccountLine />
      </Suspense>

      {/* A size container: the marks lay out by the section's width, not the window's (the rail
          takes 232 px from 768 px), see Mark. */}
      <section aria-labelledby="how-heading" className="@container/how border-t border-border-subtle py-section md:py-section-desktop">
        <h2 id="how-heading" className="mb-5 font-display text-section">
          How a link earns its seal
        </h2>
        <ol className="grid grid-cols-[minmax(0,1fr)] marks-cols:grid-cols-3 marks-cols:gap-x-8">
          {STEPS.map((step, i) => {
            const style = linkStyles[step.state];
            return (
              <Mark
                key={step.state}
                art={
                  <>
                    <LinkStroke kind={step.state} />
                    <Seal kind={style.seal} size={26} />
                  </>
                }
                title={
                  <>
                    <span className="text-fg-subtle tabular">{i + 1}</span>
                    {style.label}
                  </>
                }
              >
                {step.text}
              </Mark>
            );
          })}
        </ol>

        <details className="mt-4">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-ui font-semibold underline decoration-border-strong underline-offset-4 hover:decoration-current">Other marks on the line</summary>
          <ul className="mt-3 grid grid-cols-[minmax(0,1fr)] marks-cols:grid-cols-3 marks-cols:gap-x-8">
            {OTHER_MARKS.map((mark) => (
              <Mark
                key={mark.kind}
                art={
                  mark.kind === 'private' ? (
                    <LockIcon size={26} className="text-fg" />
                  ) : (
                    <>
                      <LinkStroke kind={mark.kind} />
                      <Seal kind={linkStyles[mark.kind].seal} size={26} />
                    </>
                  )
                }
                title={mark.title}
              >
                {mark.text}
              </Mark>
            ))}
          </ul>
        </details>
      </section>

      {/* Owner decision 2026-12-11 (ADR 0093): the lineages the database holds, no demo hall. */}
      <Suspense fallback={null}>
        <HomeLineages />
      </Suspense>

      <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border-subtle pt-4 text-sm text-fg-subtle">
        <LegalLinks className="ml-auto" />
      </footer>
    </div>
  );
}

// /dashboard/teachers (milestone M09, In scope 1, 6 and 7; plan §5.6): the student's side of
// teacher requests. "Requests" lists what waits for a teacher and what a teacher declined, with
// Withdraw and "Correct and send again"; "Teachers" lists the confirmed links, current before
// historical, with "Mark training as ended". Several teachers are independent: each row is its
// own request with its own answer.
//
// M10a: a historical teacher claim (committee_review) waits here too, under review, with its
// evidence, the reviewers' questions and, while it waits, a field to add more files; ?claimed=<id>
// says it was sent. "Name a historical teacher" opens its form.
//
// M10b: a request to a living teacher who is not here yet (awaiting_claim) shows "Unclaimed record",
// where its invitation stands and a link to send it (again); ?invited=<id> and ?invitation=<id>
// say it was saved or sent. "Invite your teacher" opens its form.
//
// After a change the page says what happened (?sent=, ?withdrawn=, ?ended= with the relationship's
// id, never a name in the address). The data comes from relationships.mine, the procedure /api/v1
// serves. Reads the session, so the page renders per request.

import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { ChecklistLink, ChecklistReturn, loadChecklist } from '@/components/account/checklist-return';
import { LoadError } from '@/components/account/load-error';
import { TEACHERS_LOAD_ERROR } from '@/components/account/load-errors/teachers';
import { PageRedirect } from '@/components/account/page-redirect';
import { NameText } from '@/components/account/person-names';
import { ConfirmFirst } from '@/components/confirm/confirm-first';
import { ArrowRightIcon } from '@/components/icons';
import { EvidenceUploader } from '@/components/evidence/uploader';
import { EndTrainingForm, PublishProfileForm, RemindForm, WithdrawForm } from '@/components/relationships/forms';
import { NotPublicNote, OutcomeNote, PeriodLines, PersonName, RelationshipBadge } from '@/components/relationships/parts';
import { buttonVariants } from '@/components/ui/button-variants';
import { formatDay } from '@/lib/dates';
import { formatSize } from '@/lib/file-size';
import { LONG_WAIT_DAYS, REMINDER_INTERVAL_DAYS } from '@/lib/request-reminders';
import { guardRoute } from '@/server/auth/web';
import { readFormResult } from '@/server/forms/flash';
import { pageRead } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import type { RelationshipView } from '@/server/services/relationships';
import { endTrainingAction, remindTeacherAction, showProfilePubliclyAction, withdrawRequestAction } from '../actions';
import { END_FORM, endForm, REMIND_FORM, remindForm, WITHDRAW_FORM, withdrawForm } from '../form-ids';

export const instant = false;

export const metadata: Metadata = {
  title: 'Your teachers',
  robots: { index: false },
};

type Search = Promise<Record<string, string | string[] | undefined>>;

const PAGE = '/dashboard/teachers';
const NEW = '/dashboard/teachers/new';

const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="grid content-start gap-3 border-t border-border-subtle pt-6">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={`${id}-heading`} className="font-display text-2xl">
          {title}
        </h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

function Empty({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <p data-testid={testId} className="max-w-[60ch] rounded-sm bg-surface-2 px-4 py-4 text-ui text-fg-muted">
      {children}
    </p>
  );
}

/**
 * M10a: the review of a historical teacher claim, as its student sees it: the status in words, the
 * evidence (each file opens through the app's own address, /api/evidence/<id>), the reviewers'
 * questions and reason, and while the claim waits, a field to add more files to it.
 */
function ClaimReview({ review }: { review: NonNullable<RelationshipView['review']> }) {
  return (
    <div data-testid="claim-review" data-case-status={review.status} className="grid gap-3 rounded-sm bg-surface-2 px-4 py-3 sm:col-span-2">
      <p className="text-sm font-semibold">{review.statusLabel}</p>
      {review.decision ? (
        <div data-testid="claim-decision" className="grid gap-1 text-sm">
          <p>{review.decision.text}</p>
          {review.decision.reason ? <p className="whitespace-pre-line text-fg-muted">Reviewers: {review.decision.reason}</p> : null}
        </div>
      ) : null}
      {review.messages.length > 0 ? (
        <ul className="grid gap-2 text-sm" data-testid="claim-messages">
          {review.messages.map((message, i) => (
            <li key={i} className="grid gap-0.5">
              <span className="font-semibold">{message.fromClaimant ? 'Your note' : 'The reviewers ask'}</span>
              <span className="whitespace-pre-line">{message.body}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="grid gap-1">
        <p className="text-sm font-semibold">Evidence</p>
        <ul className="grid gap-1 text-sm" data-testid="claim-files">
          {review.files.map((file) => (
            <li key={file.id}>
              {file.href ? (
                <a href={file.href} className="link inline-flex min-h-11 items-center" translate="no">
                  {file.name ?? `${file.kindLabel} file`}
                </a>
              ) : (
                <span translate="no">{file.name ?? `${file.kindLabel} file`}</span>
              )}{' '}
              <span className="text-fg-muted">
                · {file.kindLabel} · {formatSize(file.sizeBytes)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {review.canAddFiles ? (
        <EvidenceUploader
          caseId={review.caseId}
          // A file the list above shows already is not listed by the field again (screens-8).
          knownIds={review.files.map((file) => file.id)}
          label="Add evidence to this claim"
          hint="JPEG, PNG, WebP or PDF, up to 20 MB each. A file added to a claim stays with it."
        />
      ) : null}
    </div>
  );
}

/** M10b: where the invitation of a request to a teacher who has not joined yet stands, in words. */
function InvitationLine({ view }: { view: RelationshipView }) {
  const invitation = view.invitation;
  if (!invitation) return null;
  const text =
    invitation.state === 'sent'
      ? `Invitation sent. The link works until ${invitation.expiresAt ? formatDay(invitation.expiresAt) : 'it expires'}.`
      : invitation.state === 'expired'
        ? 'The invitation expired before your teacher used it.'
        : invitation.state === 'claimed'
          ? 'Your teacher accepted the invitation. A reviewer checks the claim; then your teacher answers your request.'
          : invitation.state === 'refused'
            ? 'The reviewers did not approve the claim to this profile. You can send a new invitation.'
            : 'No invitation sent yet.';
  return (
    <div className="grid gap-1 text-sm sm:col-span-2" data-testid="invitation-state" data-state={invitation.state}>
      <p>{text}</p>
      {invitation.canSend ? (
        <p>
          <Link href={`/dashboard/teachers/invite?relationship=${view.id}`} className="link inline-flex min-h-11 items-center">
            {invitation.state === 'none' ? 'Send the invitation' : 'Send a new invitation'}
            <span className="sr-only"> ({view.teacher.name.value})</span>
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** M10b: the files a student sent with an invitation (their own: each opens for them). */
function SentEvidence({ files }: { files: RelationshipView['evidence'] }) {
  if (files.length === 0) return null;
  return (
    <div className="grid gap-1 text-sm sm:col-span-2">
      <p className="font-semibold">Evidence</p>
      <ul className="grid gap-1" data-testid="request-files">
        {files.map((file) => (
          <li key={file.id}>
            {file.href ? (
              <a href={file.href} className="link inline-flex min-h-11 items-center" translate="no">
                {file.name ?? `${file.kindLabel} file`}
              </a>
            ) : (
              <span translate="no">{file.name ?? `${file.kindLabel} file`}</span>
            )}{' '}
            <span className="text-fg-muted">
              · {file.kindLabel} · {formatSize(file.sizeBytes)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ view, children, testId }: { view: RelationshipView; children?: ReactNode; testId: string }) {
  return (
    <li
      data-testid={testId}
      data-relationship={view.id}
      data-status={view.status}
      className="grid gap-2 border-b border-border-subtle py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-6"
    >
      <div className="grid content-start gap-1">
        <PersonName person={view.teacher} link={view.shown} />
        {view.unclaimedRecord ? (
          <span className="text-sm font-semibold" data-testid="unclaimed-label">
            Unclaimed record
          </span>
        ) : null}
        <span className="text-sm text-fg-muted">{view.lineage.name}</span>
        <div className="text-sm">
          <PeriodLines periods={view.periods} />
        </div>
      </div>
      <div className="grid content-start justify-items-start gap-2 sm:justify-items-end">
        <RelationshipBadge view={view} />
        {children}
      </div>
      <NotPublicNote view={view} publish={<PublishProfileForm action={showProfilePubliclyAction} page="teachers" />} />
      {view.review ? <ClaimReview review={view.review} /> : null}
      <InvitationLine view={view} />
      <SentEvidence files={view.evidence} />
    </li>
  );
}

export default async function TeachersPage({ searchParams }: { searchParams: Search }) {
  const guard = await guardRoute(PAGE);
  if (guard.redirectTo) return <PageRedirect to={guard.redirectTo} />;
  if (guard.forbidden) return <PageRedirect to="/sign-in" />;
  const query = await searchParams;
  const [mine, checklist] = await Promise.all([pageRead(serverClient(await headers(), guard.principal).relationships.mine()), loadChecklist()]);
  if (!mine) return <LoadError {...TEACHERS_LOAD_ERROR} retryHref={PAGE} />;
  const withdrawResult = await readFormResult(WITHDRAW_FORM, query.outcome);
  const endResult = await readFormResult(END_FORM, query.outcome);
  const remindResult = await readFormResult(REMIND_FORM, query.outcome);
  const all = [...mine.requests, ...mine.teachers];
  const byId = (id: string) => all.find((view) => view.id === id);
  const sent = byId(one(query.sent));
  const claimed = byId(one(query.claimed));
  const invited = byId(one(query.invited));
  const invitationSent = byId(one(query.invitation));
  const ended = byId(one(query.ended));
  const withdrawn = one(query.withdrawn);
  const reminded = byId(one(query.reminded));
  // The checklist's step "Name your teacher" was just done here: the way back to the other steps.
  const named = checklist !== null && Boolean(sent ?? claimed ?? invited ?? invitationSent);

  return (
    <div className="mx-auto max-w-content px-page pt-6 pb-10 md:pt-11 md:pb-14">
      <div className="max-w-[52rem]">
        <div className="flex flex-wrap items-center justify-between gap-x-6">
          <p className="eyebrow max-lg:hidden">
            <Link href="/dashboard" className="link inline-flex min-h-11 items-center">
              Dashboard
            </Link>
          </p>
          {named ? null : <ChecklistLink />}
        </div>
        <h1 className="mt-2 font-display text-feature">Your teachers</h1>
        <p className="mt-3 max-w-[60ch] text-ui text-fg-muted">
          Each teacher confirms their own link to you. A request waits here until that teacher answers; only the two of you and the reviewers see it
          until then.
        </p>
        {mine.hasProfile ? (
          <p className="mt-5 flex flex-wrap gap-3">
            {/* Journey review 2026-11-26 (P2-2, ADR 0080): one way in, which starts with the search;
                a teacher who is not here, or who has died, is offered from there. */}
            <Link href={NEW} className={buttonVariants({ variant: 'primary', size: 'lg' })} data-testid="add-teacher">
              Add a teacher
              <ArrowRightIcon />
            </Link>
          </p>
        ) : null}

        <div className="mt-8 grid gap-10">
          {sent ? (
            <OutcomeNote testId="request-sent">
              {sent.status === 'pending_teacher' ? (
                <>
                  Your request was sent to <NameText name={sent.teacher.name} />. It waits below until they answer, and they get a notification and an
                  e-mail.
                </>
              ) : (
                <>
                  Your request to <NameText name={sent.teacher.name} /> is {sent.statusLabel.toLowerCase()}.
                </>
              )}
            </OutcomeNote>
          ) : null}
          {claimed ? (
            <OutcomeNote testId="claim-sent">
              Your claim about <NameText name={claimed.teacher.name} /> was sent with its evidence. Reviewers check it; it waits below until they decide,
              and you get a notification and an e-mail.
            </OutcomeNote>
          ) : null}
          {invited ? (
            <OutcomeNote testId="teacher-invited">
              <NameText name={invited.teacher.name} /> is listed as your teacher, waiting to join.{' '}
              {invited.invitation?.state === 'sent'
                ? 'The invitation was sent; you get a notification when they accept it.'
                : 'No invitation was sent: send it from the request below when you have their e-mail address.'}{' '}
              Only you, your teacher and the reviewers see this request.
            </OutcomeNote>
          ) : null}
          {invitationSent ? (
            <OutcomeNote testId="invitation-sent">
              The invitation to <NameText name={invitationSent.teacher.name} /> was sent. The link works for 14 days; an earlier link no longer works.
            </OutcomeNote>
          ) : null}
          {named ? <ChecklistReturn checklist={checklist} /> : null}
          {withdrawn && !byId(withdrawn) ? (
            <OutcomeNote testId="request-withdrawn">
              The request was withdrawn. Nothing about it is shown to anyone; you can send a new one at any time.
            </OutcomeNote>
          ) : null}
          {one(query.published) === '1' ? (
            <OutcomeNote testId="profile-published">
              Your profile is public now. Each confirmed link appears in the public lineage once the other person&rsquo;s profile is public too.
            </OutcomeNote>
          ) : null}
          {reminded ? (
            <OutcomeNote testId="reminder-sent">
              A reminder was sent to <NameText name={reminded.teacher.name} />. They get a notification and an e-mail; you can send another one in{' '}
              {REMINDER_INTERVAL_DAYS} days.
            </OutcomeNote>
          ) : null}
          {ended ? (
            <OutcomeNote testId="training-ended">
              Training with <NameText name={ended.teacher.name} /> is marked as ended. The link stays on both profiles, shown as historical.
            </OutcomeNote>
          ) : null}

          {!mine.hasProfile ? (
            <div className="grid justify-items-start gap-3 rounded-sm border-l-4 border-fg bg-surface-2 px-4 py-4">
              <p className="text-ui">Your profile is not set up yet. A teacher confirms you by your name, so add it first.</p>
              <Link href={`/onboarding?next=${encodeURIComponent(PAGE)}`} className={buttonVariants({ variant: 'primary', size: 'lg' })}>
                Set up your profile
                <ArrowRightIcon />
              </Link>
            </div>
          ) : null}

          <Section id="requests" title="Requests">
            {mine.requests.length === 0 ? (
              <Empty testId="empty-requests">
                {mine.hasProfile ? 'No open requests. A request you send waits here until the teacher answers it.' : 'No requests yet.'}
              </Empty>
            ) : (
              <ul data-testid="requests" className="grid">
                {mine.requests.map((view) => {
                  const who = view.teacher.name.value;
                  const withdrawInitial = withdrawResult?.values?.relationshipId === view.id ? withdrawResult : null;
                  return (
                    <Row key={view.id} view={view} testId="request">
                      <span className="text-sm text-fg-muted">
                        Sent {formatDay(view.createdAt)}
                        {view.waitingDays !== null && view.waitingDays > 0 ? (
                          <>
                            {' · waiting '}
                            <span data-visual-days="">{view.waitingDays === 1 ? '1 day' : `${view.waitingDays} days`}</span>
                          </>
                        ) : null}
                      </span>
                      {view.reminder ? (
                        view.reminder.now ? (
                          <RemindForm
                            action={remindTeacherAction}
                            relationshipId={view.id}
                            idempotencyKey={randomUUID()}
                            who={who}
                            fixedId={remindForm(view.id)}
                            initial={remindResult?.values?.relationshipId === view.id ? remindResult : null}
                          />
                        ) : (
                          <span data-testid="reminder-from" className="text-sm text-fg-muted">
                            You can send a reminder from {formatDay(view.reminder.from)}.
                          </span>
                        )
                      ) : null}
                      {view.waitingDays !== null && view.waitingDays >= LONG_WAIT_DAYS ? (
                        <p data-testid="long-wait" className="max-w-[34ch] text-sm sm:text-right">
                          No answer for <span data-visual-days="">{view.waitingDays} days</span>. Your teacher may not be using WingChunRoots at the moment: you can send a reminder, or
                          withdraw the request and ask again later.
                        </p>
                      ) : null}
                      {view.rejection ? (
                        <p data-testid="rejection" className="max-w-[34ch] text-sm sm:text-right">
                          {view.rejection.text}
                        </p>
                      ) : null}
                      {view.can.resubmit ? (
                        <Link href={`${NEW}?resubmit=${view.id}`} className={buttonVariants({ variant: 'secondary' })}>
                          Correct and send again<span className="sr-only"> ({who})</span>
                        </Link>
                      ) : null}
                      {view.can.withdraw ? (
                        <ConfirmFirst
                          title="Withdraw this request?"
                          text={`${who} no longer sees it as waiting. To ask again you send a new request.`}
                          yes="Withdraw the request"
                        >
                          <WithdrawForm
                            action={withdrawRequestAction}
                            relationshipId={view.id}
                            idempotencyKey={randomUUID()}
                            who={who}
                            fixedId={withdrawForm(view.id)}
                            initial={withdrawInitial}
                          />
                        </ConfirmFirst>
                      ) : null}
                    </Row>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section id="teachers" title="Teachers">
            {mine.teachers.length === 0 ? (
              <Empty testId="empty-teachers">
                {mine.hasProfile
                  ? 'No confirmed teachers yet. When a teacher confirms your request, they appear here with their seal.'
                  : 'Your teachers appear here once your profile is set up and a teacher confirms you.'}
              </Empty>
            ) : (
              <ul data-testid="teachers" className="grid">
                {mine.teachers.map((view) => (
                  <Row key={view.id} view={view} testId="teacher">
                    {view.confirmedAt ? <span className="text-sm text-fg-muted">Confirmed {formatDay(view.confirmedAt)}</span> : null}
                    {view.can.end ? (
                      <ConfirmFirst
                        title={`End the training with ${view.teacher.name.value}?`}
                        text="The link stays in the history as a former one. You cannot open it again yourself."
                        yes="End the training"
                      >
                        <EndTrainingForm
                          action={endTrainingAction}
                          relationshipId={view.id}
                          idempotencyKey={randomUUID()}
                          who={view.teacher.name.value}
                          page="teachers"
                          fixedId={endForm(view.id)}
                          initial={endResult?.values?.relationshipId === view.id ? endResult : null}
                        />
                      </ConfirmFirst>
                    ) : null}
                  </Row>
                ))}
              </ul>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}

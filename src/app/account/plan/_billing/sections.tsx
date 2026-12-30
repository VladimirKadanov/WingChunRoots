// The billing part of /account/plan, "Plan and billing" (milestone M22; docs/adr/0025-billing.md;
// one plan page since the role replay 2026-11-25, P2-13, ADR 0068): the subscription in test mode
// (billing.mine): the status in words and a shape, what happens next with a date, cancel at the end
// of the period or resume, the payment history from the provider's invoices, and the paid plan of
// the account's type to choose. Every screen says "Test mode, no real charge" until real payments are on (ADR 0106). ?checkout=<id>
// reports on a checkout the account just left (the provider's event is applied by the worker within
// seconds; the page reads itself again meanwhile). M23: a change of plan or billing period
// scheduled for the period end, and the changes the subscription may make. Until P2-13 this was
// its own page, /dashboard/billing, which now redirects to /account/plan (next.config.ts).

import Link from 'next/link';
import type { ReactNode } from 'react';

import { LoadError } from '@/components/account/load-error';
import { BILLING_LOAD_ERROR } from '@/components/account/load-errors/billing';
import { SubscriptionStatusTag } from '@/components/billing/status';
import { ConfirmFirst } from '@/components/confirm/confirm-first';
import { CheckIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';
import { formatDay } from '@/lib/dates';
import type { Principal } from '@/server/auth/principal';
import { formatPrice, PLANS, type PlanCode } from '@/server/entitlements/plans';
import { readFormResult } from '@/server/forms/flash';
import { pageRead } from '@/server/rpc/form';
import { serverClient } from '@/server/rpc/server';
import { proposedPriceLabel } from '@/server/services/plans';
import { switchTypeForPlanAction } from '../actions';
import { CancelForm, CheckoutForm, ConfirmingRefresh, ReplaceCardForm, ResumeForm } from './forms';
import { SubscriptionChanges } from './changes';
import { BillingModeBanner, cardOutcome, PaymentRecording, PaymentRow, PriceNote, providerWords, ReceiptOutcome } from './payments';
import { CANCEL_CHANGE_FORM, CANCEL_FORM, changePlanFormId, CHECKOUT_FORM, checkoutFormId, RECEIPT_FORM, REPLACE_CARD_FORM, RESUME_FORM } from './form-ids';

const PAGE = '/account/plan';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');

function Outcome({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div id="outcome" role="status" tabIndex={-1} className="grid gap-2 rounded-sm border-l-4 border-fg bg-surface-2 px-4 py-3 text-ui" data-testid={testId}>
      {children}
    </div>
  );
}

/** The billing sections of the plan page, read with the page's own principal and request headers. */
export async function BillingSections({ principal, requestHeaders, query }: { principal: Principal; requestHeaders: Headers; query: Query }) {
  const checkoutId = one(query.checkout);
  const mine = await pageRead(serverClient(requestHeaders, principal).billing.mine(UUID.test(checkoutId) ? { checkout: checkoutId } : {}));
  if (!mine) return <LoadError {...BILLING_LOAD_ERROR} retryHref={PAGE} />;

  const outcome = one(query.outcome);
  const [checkoutState, yearlyCheckoutState, cancelState, resumeState] = await Promise.all([
    readFormResult(CHECKOUT_FORM, outcome),
    readFormResult(checkoutFormId('year', false), outcome),
    readFormResult(CANCEL_FORM, outcome),
    readFormResult(RESUME_FORM, outcome),
  ]);
  const sub = mine.subscription;
  const changeResults = Object.fromEntries(
    await Promise.all((sub?.changeOptions ?? []).map(async (o) => [`${o.planCode}-${o.interval}`, await readFormResult(changePlanFormId(o.planCode, o.interval), outcome)] as const)),
  );
  const cancelChangeState = await readFormResult(CANCEL_CHANGE_FORM, outcome);
  const live = sub !== null && (sub.status === 'active' || sub.status === 'past_due');
  const card = cardOutcome(one(query.card), live ? sub : null);
  const [replaceCardState, receiptState] = await Promise.all([readFormResult(REPLACE_CARD_FORM, outcome), readFormResult(RECEIPT_FORM, outcome)]);
  const wanted = one(query.plan) as PlanCode;
  const wantedPlan = Object.hasOwn(PLANS, wanted) ? PLANS[wanted] : null;
  const otherType = wantedPlan && !mine.offers.some((o) => o.planCode === wanted) && wantedPlan.audience !== mine.accountType && wantedPlan.audience !== 'organization';
  // Staging walk 2026-12-30 (ADR 0111): while a plan of one account type runs, the other type's plan
  // cannot be checked out. The page says so, and how or from which day it can be chosen: a Student who
  // became a Sifu changes to Professional Sifu at once (owner decision), the other way waits.
  const paidUntil = live && sub ? formatDay(sub.accessUntil ?? sub.currentPeriodEnd) : null;
  // The wanted plan the same day (credit), by resuming it, or once the current one ends.
  const sameDay = sub?.status === 'active' && wantedPlan?.audience === 'sifu' && PLANS[sub.planCode].audience === 'student';
  const dormant = live && sub !== null && PLANS[sub.planCode].audience !== mine.accountType;
  // Tester feedback 2026-12-04 (ADR 0091): Federation from /plans is bought on an organization's
  // billing page, listed further down this page.
  const organizationPlan = wantedPlan?.audience === 'organization';
  const confirming = mine.checkout !== null && mine.checkout.status === 'open' && query.cancelled !== '1' && !live;
  // Staging test 2026-12-29: the plan is on a moment before the provider's paid invoice arrives.
  const recording = mine.checkout !== null && live && sub !== null && sub.invoices.length === 0;

  return (
    <>
        <div className="grid gap-10" id="billing">
          <BillingModeBanner label={mine.testModeLabel} provider={mine.provider} />
          {mine.checkout && query.cancelled === '1' ? (
            <Outcome testId="checkout-left">
              <p>You left the checkout. Nothing was charged.</p>
            </Outcome>
          ) : confirming ? (
            <Outcome testId="checkout-confirming">
              <p>Confirming your payment for {mine.checkout!.planName} with {providerWords(mine.provider)}. This page updates by itself in a few seconds.</p>
              <p>
                <Link href={`${PAGE}?checkout=${mine.checkout!.id}#outcome`} className="link inline-flex min-h-11 items-center">
                  Check again
                </Link>
              </p>
              <ConfirmingRefresh />
            </Outcome>
          ) : mine.checkout && mine.checkout.status === 'expired' && !live ? (
            <Outcome testId="checkout-expired">
              <p>That checkout has expired. Nothing was charged; you can start again below.</p>
            </Outcome>
          ) : mine.checkout && live && sub ? (
            <Outcome testId="checkout-done">
              <p className="flex items-start gap-2">
                <CheckIcon size={18} className="mt-1 shrink-0" />
                <span>Your plan is now {sub.planName}.{mine.testModeLabel ? ` ${mine.testModeLabel}.` : ''}</span>
              </p>
            </Outcome>
          ) : null}

          {card ? (
            <Outcome testId="card-outcome">
              <p>{card}</p>
            </Outcome>
          ) : null}

          <section aria-labelledby="current-heading" className="grid gap-4">
            <h2 id="current-heading" className="font-display text-2xl">
              Subscription
            </h2>
            <p className="text-ui" data-testid="billing-plan">
              <span className="font-semibold">{mine.plan.name}</span>
              {!live ? <span className="text-fg-muted"> — no subscription</span> : null}
            </p>
            {sub && live ? (
              <div className="grid gap-4 border-t border-border-subtle pt-4" data-testid="billing-subscription" data-status={sub.status}>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-display text-xl">{sub.planName}</span>
                  <SubscriptionStatusTag status={sub.status} cancelAtPeriodEnd={sub.cancelAtPeriodEnd} label={sub.statusLabel} />
                </p>
                <p className="text-ui" data-testid="billing-summary">
                  <span data-visual-date="">{sub.summary}</span>
                </p>
                {dormant ? (
                  <p className="max-w-[60ch] text-ui" data-testid="billing-dormant">
                    {sub.planName} is for {mine.accountType === 'sifu' ? 'Student' : 'Sifu'} accounts, and yours is a {mine.accountType === 'sifu' ? 'Sifu' : 'Student'} account now, so its
                    extras are paused.{' '}
                    {sub.changeOptions.length > 0
                      ? `You can choose a paid ${mine.accountType === 'sifu' ? 'Sifu' : 'Student'} plan below today, or wait until it ends.`
                      : `You can choose a paid ${mine.accountType === 'sifu' ? 'Sifu' : 'Student'} plan here once it ends, on ${paidUntil}.`}
                  </p>
                ) : null}
                <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
                  <dt className="text-fg-muted">Price</dt>
                  <dd>
                    {sub.price} <PriceNote label={mine.testModeLabel} />
                  </dd>
                  <dt className="text-fg-muted">Current period</dt>
                  <dd data-visual-date="">
                    {formatDay(sub.currentPeriodStart)} to {formatDay(sub.currentPeriodEnd)}
                  </dd>
                </dl>
                {sub.canReplaceCard ? <ReplaceCardForm subscriptionId={sub.id} unpaid={sub.status === 'past_due'} initial={replaceCardState} /> : null}
                {sub.canCancel ? (
                  <ConfirmFirst
                    title={`Cancel ${sub.planName}?`}
                    text={`You keep ${sub.planName} until ${formatDay(sub.accessUntil ?? sub.currentPeriodEnd)}. After that your account has its free plan. Until that day you can resume the plan on this page.`}
                    yes="Cancel the plan"
                  >
                    <CancelForm subscriptionId={sub.id} planName={sub.planName} until={formatDay(sub.accessUntil ?? sub.currentPeriodEnd)} initial={cancelState} />
                  </ConfirmFirst>
                ) : null}
                {sub.canResume ? <ResumeForm subscriptionId={sub.id} initial={resumeState} /> : null}
                <SubscriptionChanges sub={sub} results={changeResults} cancelChangeResult={cancelChangeState} />
                {sub.status === 'past_due' ? (
                  <p className="max-w-[60ch] text-sm text-fg-muted">
                    {sub.provider === 'test' ? 'The test provider' : 'Stripe'} retries the payment. If it does not go through by the date above, the plan ends and your account has its
                    free plan; nothing you added is deleted.
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          {mine.grantNote ? (
            <p className="max-w-[60ch] text-ui" data-testid="billing-grant-note">
              {mine.grantNote}
            </p>
          ) : null}
          {/* Tester feedback 2026-12-04 (ADR 0091): a paid plan of the other account type, chosen on
              /plans, comes first with its price and a one-step switch, so a Student who chose
              Professional Sifu does not land on the student plans alone. */}
          {otherType && wantedPlan ? (
            <section aria-labelledby="other-type-heading" className="grid gap-3 rounded-sm border-2 border-fg p-4" data-testid="other-type">
              <h2 id="other-type-heading" className="font-display text-2xl">
                {wantedPlan.name}
              </h2>
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-display text-xl tabular">{formatPrice(wantedPlan.price)}</span>
                {proposedPriceLabel() ? <span className="text-sm text-fg-muted">{proposedPriceLabel()}</span> : null}
              </p>
              <p className="max-w-[52ch] text-ui text-fg-muted">{wantedPlan.summary}</p>
              <p className="max-w-[60ch] text-ui">
                {wantedPlan.name} is for {wantedPlan.audience === 'sifu' ? 'Sifu' : 'Student'} accounts, and yours is a{' '}
                {mine.accountType === 'sifu' ? 'Sifu' : 'Student'} account. {live && sub
                  ? `You have ${sub.planName} until ${paidUntil}. ${sub.cancelAtPeriodEnd ? 'Switch the account type' : `Cancel ${sub.planName} above first, then switch the account type`}; ${
                      sameDay ? `you can choose ${wantedPlan.name} the same day, with the unused part credited.` : wanted === sub.planCode ? 'you can resume it then.' : `you can choose ${wantedPlan.name} once it ends.`
                    }`
                  : 'Switch the account type to choose it, monthly or yearly.'}
              </p>
              {live && !sub?.cancelAtPeriodEnd ? null : (
                <form action={switchTypeForPlanAction} className="flex flex-wrap items-center gap-x-5 gap-y-2">
                  <input type="hidden" name="accountType" value={wantedPlan.audience === 'sifu' ? 'sifu' : 'student'} />
                  <input type="hidden" name="plan" value={wantedPlan.code} />
                  <button type="submit" className={buttonVariants({ variant: 'primary' })} data-testid="switch-type-for-plan">
                    Switch to a {wantedPlan.audience === 'sifu' ? 'Sifu' : 'Student'} account
                  </button>
                  <Link href="/account/plan#account-type-heading" className="link inline-flex min-h-11 items-center">
                    Read about account types first
                  </Link>
                </form>
              )}
            </section>
          ) : null}
          {organizationPlan ? (
            <p className="max-w-[60ch] text-ui" data-testid="organization-plan-note">
              Federation is paid by an organization, not by a person.{' '}
              <Link href="#organizations-heading" className="link inline-flex min-h-11 items-center">
                Your organizations and their plans
              </Link>
            </p>
          ) : null}
          {mine.offers.length > 0 ? (
            <section aria-labelledby="offers-heading" className="grid gap-4">
              <h2 id="offers-heading" className="font-display text-2xl">
                Choose a paid plan
              </h2>
              {mine.offers.map((offer) => (
                <CheckoutForm key={`${offer.planCode}-${offer.interval}`} offer={offer} testModeLabel={mine.testModeLabel} chosen={offer.planCode === wanted} initial={offer.interval === 'year' ? yearlyCheckoutState : checkoutState} />
              ))}
            </section>
          ) : null}

          <section aria-labelledby="history-heading" className="grid gap-4">
            <h2 id="history-heading" className="font-display text-2xl">
              Payment history
            </h2>
            <ReceiptOutcome id={RECEIPT_FORM} state={receiptState} />
            {[sub, ...mine.earlier].every((s) => !s || s.invoices.length === 0) ? (
              recording ? (
                <PaymentRecording />
              ) : (
                <p className="text-ui text-fg-muted" data-testid="no-payments">
                  No payments yet.
                </p>
              )
            ) : (
              <ul className="grid" data-testid="payment-history">
                {[sub, ...mine.earlier].flatMap((s) =>
                  s
                    ? s.invoices.map((invoice) => <PaymentRow key={invoice.id} invoice={invoice} />)
                    : [],
                )}
              </ul>
            )}
          </section>

          {mine.earlier.length > 0 || (sub && !live) ? (
            <section aria-labelledby="earlier-heading" className="grid gap-3">
              <h2 id="earlier-heading" className="font-display text-2xl">
                Earlier subscriptions
              </h2>
              <ul className="grid">
                {[...(sub && !live ? [sub] : []), ...mine.earlier].map((s) => (
                  <li key={s.id} className="grid gap-1 border-b border-border-subtle py-3" data-testid="earlier-subscription">
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold">{s.planName}</span>
                      <SubscriptionStatusTag status={s.status} cancelAtPeriodEnd={s.cancelAtPeriodEnd} label={s.statusLabel} />
                    </p>
                    <p className="text-sm text-fg-muted" data-visual-date="">
                      {s.summary}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

        </div>
    </>
  );
}

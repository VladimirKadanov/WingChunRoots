'use client';

// The forms of the billing part of /account/plan (milestone M22): choose a paid plan (a test-mode checkout), cancel
// at the end of the period, and resume. Each posts to a thin Server Action and works without
// JavaScript (src/server/forms/flash.ts). Plain words and a date; no countdown, no urgency
// (CLAUDE.md §11).
//
// M23: the same forms on an organization's billing page (`organizationId`), and the forms that
// change the plan or billing period or take back a scheduled change.

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState } from 'react';

import { FormMessage, SubmitButton, useFocusOnError } from '@/components/account/fields';
import { IDLE, type FormState } from '@/lib/form-state';
import { cancelChangeAction, cancelSubscriptionAction, changePlanAction, openReceiptAction, replaceCardAction, resumeSubscriptionAction, startCheckoutAction } from './actions';
import { CANCEL_CHANGE_FORM, CANCEL_FORM, changePlanFormId, checkoutFormId, REPLACE_CARD_FORM, RESUME_FORM } from './form-ids';

export interface OfferView {
  planCode: string;
  planName: string;
  interval: 'month' | 'year';
  price: string;
  /** "Proposed price (not final)"; null once real payments are on (ADR 0106). */
  priceLabel: string | null;
  summary: string;
  saving?: string | null;
}

/** One paid plan this account may choose, with its proposed price and the test-mode label. */
export function CheckoutForm({
  offer,
  testModeLabel,
  chosen,
  initial,
  organizationId,
  note,
}: {
  offer: OfferView;
  /** Null once real payments are on. */
  testModeLabel: string | null;
  chosen: boolean;
  initial?: FormState | null;
  organizationId?: string;
  note?: string;
}) {
  const [state, action, pending] = useActionState(startCheckoutAction, initial ?? IDLE);
  // A fixed id per offer for the outcome without JavaScript: an account's monthly offer keeps the
  // plain id, its yearly one (owner decision 2026-11-27) and an organization's two (M23) name the period.
  const formId = checkoutFormId(offer.interval, Boolean(organizationId));
  useFocusOnError(formId, state);
  return (
    <form
      id={formId}
      action={action}
      noValidate
      aria-busy={pending || undefined}
      data-testid={organizationId || offer.interval === 'year' ? `offer-${offer.planCode}-${offer.interval}` : `offer-${offer.planCode}`}
      className={`grid gap-3 rounded-sm border p-4 ${chosen ? 'border-2 border-fg' : 'border-border-strong'}`}
    >
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="planCode" value={offer.planCode} />
      <input type="hidden" name="interval" value={offer.interval} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <h3 className="font-display text-2xl">
        {offer.planName}
        {organizationId || offer.interval === 'year' ? <span className="text-fg-muted">, {offer.interval === 'year' ? 'yearly' : 'monthly'}</span> : null}
      </h3>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="font-display text-xl tabular">{offer.price}</span>
        {offer.priceLabel ? <span className="text-sm text-fg-muted">{offer.priceLabel}</span> : null}
      </p>
      <p className="max-w-[52ch] text-ui text-fg-muted">{offer.summary}</p>
      {offer.saving ? <p className="max-w-[52ch] text-ui">{offer.saving}</p> : null}
      {note ? <p className="max-w-[52ch] text-ui">{note}</p> : null}
      <p className="text-sm font-semibold">{testModeLabel ? `${testModeLabel}. ` : null}You can cancel at any time; the plan then runs to the end of the period.</p>
      <div>
        <SubmitButton pending={pending} pendingLabel="Opening the checkout…">
          {organizationId ? `Choose ${offer.interval === 'year' ? 'yearly' : 'monthly'} billing` : offer.interval === 'year' ? `Choose ${offer.planName} yearly` : `Choose ${offer.planName}`}
        </SubmitButton>
      </div>
    </form>
  );
}

export function CancelForm({
  subscriptionId,
  planName,
  until,
  initial,
  organizationId,
}: {
  subscriptionId: string;
  planName: string;
  until: string;
  initial?: FormState | null;
  organizationId?: string;
}) {
  const [state, action, pending] = useActionState(cancelSubscriptionAction, initial ?? IDLE);
  useFocusOnError(CANCEL_FORM, state);
  return (
    <form id={CANCEL_FORM} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="cancel-form">
      <FormMessage form={CANCEL_FORM} state={state} single />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <p className="max-w-[60ch] text-ui text-fg-muted">
        {organizationId ? (
          <>
            Cancelling stops the renewal. The organization keeps {planName} until <span data-visual-date="">{until}</span>; after that member and
            school administration closes, and its members, school links, events and history stay. Member schools and students keep their own plans.
          </>
        ) : (
          <>
            Cancelling stops the renewal. You keep {planName} until <span data-visual-date="">{until}</span>; after that your account has its free
            plan, and every confirmed link, school and photo stays.
          </>
        )}
      </p>
      <div>
        <SubmitButton pending={pending} pendingLabel="Cancelling…" variant="secondary">
          Cancel at the end of the period
        </SubmitButton>
      </div>
    </form>
  );
}

export function ResumeForm({ subscriptionId, initial, organizationId }: { subscriptionId: string; initial?: FormState | null; organizationId?: string }) {
  const [state, action, pending] = useActionState(resumeSubscriptionAction, initial ?? IDLE);
  useFocusOnError(RESUME_FORM, state);
  return (
    <form id={RESUME_FORM} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="resume-form">
      <FormMessage form={RESUME_FORM} state={state} single />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <div>
        <SubmitButton pending={pending} pendingLabel="Resuming…">
          Resume the subscription
        </SubmitButton>
      </div>
    </form>
  );
}

/**
 * ADR 0106: another card for the subscription, on the provider's own page. After a failed renewal
 * it is the way to keep the plan, so the button is the main one then.
 */
export function ReplaceCardForm({ subscriptionId, unpaid, initial, organizationId }: { subscriptionId: string; unpaid: boolean; initial?: FormState | null; organizationId?: string }) {
  const [state, action, pending] = useActionState(replaceCardAction, initial ?? IDLE);
  useFocusOnError(REPLACE_CARD_FORM, state);
  return (
    <form id={REPLACE_CARD_FORM} action={action} noValidate aria-busy={pending || undefined} className="grid gap-3" data-testid="replace-card-form">
      <FormMessage form={REPLACE_CARD_FORM} state={state} single />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <p className="max-w-[60ch] text-ui text-fg-muted">
        {unpaid ? 'You can pay with another card: the unpaid renewal is tried with it at once.' : 'You can change the card your renewals are paid with. Nothing is charged now.'}
      </p>
      <div>
        <SubmitButton pending={pending} pendingLabel="Opening…" variant={unpaid ? 'primary' : 'secondary'}>
          Use another card
        </SubmitButton>
      </div>
    </form>
  );
}

/** ADR 0106: opens the provider's page of one paid invoice. */
export function ReceiptForm({ invoiceId, payment, organizationId }: { invoiceId: string; payment: string; organizationId?: string }) {
  const [state, action, pending] = useActionState(openReceiptAction, IDLE);
  return (
    <form action={action} noValidate aria-busy={pending || undefined} className="flex flex-wrap items-center gap-x-3 sm:col-span-2">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <button type="submit" aria-disabled={pending || undefined} className="link inline-flex min-h-11 items-center text-ui" data-testid="receipt">
        Receipt<span className="sr-only">: {payment}</span>
      </button>
      <span role="alert" className="text-sm">
        {state.status === 'error' ? state.message : null}
      </span>
    </form>
  );
}

export interface ChangeOptionView {
  planCode: string;
  planName: string;
  interval: 'month' | 'year';
  price: string;
  when: 'now' | 'period_end';
  label: string;
  note: string;
}

/**
 * M23 (DEFAULT M23, question 2): one change of plan or billing period. An upgrade takes effect now,
 * a downgrade at the period end; the note says which, with a date.
 */
export function ChangePlanForm({ subscriptionId, option, initial, organizationId }: { subscriptionId: string; option: ChangeOptionView; initial?: FormState | null; organizationId?: string }) {
  const [state, action, pending] = useActionState(changePlanAction, initial ?? IDLE);
  const formId = changePlanFormId(option.planCode, option.interval);
  useFocusOnError(formId, state);
  return (
    <form id={formId} action={action} noValidate aria-busy={pending || undefined} className="grid gap-2" data-testid={`change-plan-${option.interval}`} data-when={option.when}>
      <FormMessage form={formId} state={state} single />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      <input type="hidden" name="planCode" value={option.planCode} />
      <input type="hidden" name="interval" value={option.interval} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <p className="max-w-[60ch] text-ui text-fg-muted">{option.note}</p>
      <div>
        <SubmitButton pending={pending} pendingLabel="Changing…" variant="secondary">
          {option.label}
        </SubmitButton>
      </div>
    </form>
  );
}

/** M23: takes back a change scheduled for the period end. */
export function CancelChangeForm({ subscriptionId, initial, organizationId }: { subscriptionId: string; initial?: FormState | null; organizationId?: string }) {
  const [state, action, pending] = useActionState(cancelChangeAction, initial ?? IDLE);
  useFocusOnError(CANCEL_CHANGE_FORM, state);
  return (
    <form id={CANCEL_CHANGE_FORM} action={action} noValidate aria-busy={pending || undefined} className="grid gap-2" data-testid="cancel-change-form">
      <FormMessage form={CANCEL_CHANGE_FORM} state={state} single />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      {organizationId ? <input type="hidden" name="organizationId" value={organizationId} /> : null}
      <div>
        <SubmitButton pending={pending} pendingLabel="Keeping…" variant="secondary">
          Keep the current plan and billing
        </SubmitButton>
      </div>
    </form>
  );
}

/**
 * While a paid checkout waits for the provider's event to be applied (a few seconds), the page reads
 * itself again every 2 seconds, at most 15 times; the "Check again" link does the same without
 * JavaScript. It says what it is doing, never a countdown.
 */
export function ConfirmingRefresh() {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries >= 15) return;
    const timer = setTimeout(() => {
      router.refresh();
      setTries((n) => n + 1);
    }, 2000);
    return () => clearTimeout(timer);
  }, [router, tries]);
  return null;
}

// The parts of a billing page that the account's (/account/plan) and an organization's
// (/dashboard/organization/<id>/billing) share since ADR 0106 (docs/adr/0106-billing-live-readiness.md):
// who takes the payments, in words; what happened after the page for another card; and one payment of
// the history, with a refund and the provider's receipt.

import type { ReactNode } from 'react';

import { CheckIcon, DashIcon } from '@/components/icons';
import { TestModeBanner } from '@/components/billing/status';
import { formatDay } from '@/lib/dates';
import type { FormState } from '@/lib/form-state';
import type { InvoiceView, SubscriptionView } from '@/server/services/billing';
import { ConfirmingRefresh, ReceiptForm } from './forms';

/** Who takes the payments, as a sentence names them. */
export const providerWords = (provider: SubscriptionView['provider']) => (provider === 'test' ? 'the test provider' : 'Stripe');

/** The test-mode banner of a billing page; nothing once real payments are on. */
export function BillingModeBanner({ label, provider }: { label: string | null; provider: SubscriptionView['provider'] }) {
  if (!label) return null;
  return (
    <TestModeBanner label={label}>
      Payments here use test cards only{provider === 'stripe' ? ' (Stripe test mode)' : ''}. Prices are proposed and not final.
    </TestModeBanner>
  );
}

/** "$19.00 a month (proposed, test mode)"; the price alone once real payments are on. */
export function PriceNote({ label }: { label: string | null }): ReactNode {
  return label ? <span className="text-fg-muted">(proposed, test mode)</span> : null;
}

/** Back from a paid checkout before its invoice has arrived: the page fetches it by itself. */
export function PaymentRecording() {
  return (
    <>
      <p role="status" className="text-ui text-fg-muted" data-testid="payment-recording">
        Your payment is being recorded. It appears here by itself in a few seconds.
      </p>
      <ConfirmingRefresh />
    </>
  );
}

/** ?card=received or ?card=kept: back from the provider's page for another card. */
export function cardOutcome(value: string, sub: SubscriptionView | null): string | null {
  if (value === 'kept') return 'You left the page without a new card. The card you had stays, and nothing was charged.';
  if (value !== 'received' || !sub) return null;
  return sub.status === 'past_due'
    ? 'Your new card was received. The unpaid renewal is being tried with it; reload this page in a minute to see the result.'
    : 'Your new card was received. Your next payment uses it.';
}

/** One payment of the history. */
export function PaymentRow({ planName, invoice, organizationId }: { planName: string; invoice: InvoiceView; organizationId?: string }) {
  return (
    <li className="grid gap-1 border-b border-border-subtle py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline" data-status={invoice.status}>
      <p className="text-ui">
        <span className="font-semibold">{planName}</span>{' '}
        <span className="text-fg-muted" data-visual-date="">
          {formatDay(invoice.periodStart)} to {formatDay(invoice.periodEnd)}
        </span>
      </p>
      <p className="flex items-center gap-2 text-ui tabular">
        {invoice.amount}
        <span className="inline-flex items-center gap-1 text-sm">
          {invoice.status === 'paid' ? <CheckIcon size={16} /> : <DashIcon size={16} />}
          {invoice.statusLabel}
        </span>
      </p>
      {invoice.refunded ? <p className="text-sm text-fg-muted">{invoice.refunded} refunded to your card.</p> : null}
      {invoice.hasReceipt ? <ReceiptForm invoiceId={invoice.id} payment={`${planName}, ${formatDay(invoice.periodStart)}`} organizationId={organizationId} /> : null}
    </li>
  );
}

/** Why a receipt could not be opened, for a post without JavaScript. */
export function ReceiptOutcome({ id, state }: { id: string; state: FormState | null }) {
  if (!state?.message) return null;
  return (
    <p id={id} role="alert" tabIndex={-1} className="rounded-sm border-l-4 border-fg bg-surface-2 px-4 py-3 text-ui">
      {state.message}
    </p>
  );
}

// The live-readiness of billing (docs/adr/0106-billing-live-readiness.md) against the database, with
// a Stripe that answers from memory (no network): a purchase in live mode and its words, another
// card after a failed renewal, receipts, refunds, and the end of what is left from test mode.

import { createHmac, randomBytes } from 'node:crypto';

import { and, desc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { setTestAuthEnv, stopAuthTestDatabase } from '../auth/test-support';
import { setBillingProvider } from '../billing/provider';
import { createStripeProvider } from '../billing/stripe';
import { receiveWebhook } from '../billing/webhook';
import { getDb } from '../db';
import { auditLog, billingCheckout, billingEvent, billingInvoice, billingSubscription, notification } from '../db/schema';
import { createTestDatabase, type TestDatabase } from '../db/testing';
import { effectivePlan } from '../entitlements/access';
import { renderNotification } from '../templates/notifications';
import { applyStoredEvent, cancelSubscription, endTestSubscriptions, moveTestClock, myBilling, receiptPage, replaceCard, startCheckout } from './billing';
import { applyPendingBillingEvents, paidSubscription } from './billing.test-support';
import { planCatalog } from './plans';
import { member, meta, staff } from './relationships.test-support';

vi.mock('next/cache', () => ({
  cacheTag: () => undefined,
  cacheLife: () => undefined,
  revalidateTag: () => undefined,
  updateTag: () => undefined,
}));

let testDb: TestDatabase | undefined;

beforeAll(async () => {
  setTestAuthEnv();
  testDb = await createTestDatabase({ seed: true });
  process.env.DATABASE_URL = testDb.url;
  delete (globalThis as { __wcrAuth?: unknown }).__wcrAuth;
});

afterEach(() => {
  vi.unstubAllEnvs();
  setBillingProvider(null);
});

afterAll(async () => {
  await stopAuthTestDatabase(testDb);
});

/** Fake keys and ids, built at run time (no key-like literal in the repository; gitleaks). */
const fake = (prefix: string) => [prefix, randomBytes(10).toString('hex')].join('_');
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** This process with Stripe as its provider, in live mode or test mode, and the answers it gives. */
function connectStripe(live: boolean) {
  const secret = fake('whsec');
  const env = { BILLING_LIVE: live ? 'true' : '', BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: fake(live ? 'rk_live' : 'sk_test'), STRIPE_WEBHOOK_SECRET: secret };
  vi.stubEnv('BILLING_LIVE', env.BILLING_LIVE);
  const routes: Record<string, unknown> = {};
  const asked: string[] = [];
  const provider = createStripeProvider({
    env,
    fetch: async (url, init) => {
      const route = `${init.method} ${url.replace('https://api.stripe.com/v1', '').split('?')[0]}`;
      asked.push(route);
      const answer = routes[route];
      if (typeof answer === 'number') return new Response('{}', { status: answer });
      return answer ? new Response(JSON.stringify(answer), { status: 200 }) : new Response('{}', { status: 404 });
    },
  });
  setBillingProvider(provider);
  /** Sends one signed event to the webhook and applies it as the job would. */
  const send = async (type: string, object: Record<string, unknown>, at = new Date()) => {
    const body = JSON.stringify({ id: fake('evt'), object: 'event', type, created: seconds(at), livemode: live, data: { object } });
    const t = seconds(new Date());
    const signature = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
    const response = await receiveWebhook(new Request('http://127.0.0.1:3999/api/billing/webhook', { method: 'POST', body, headers: { 'stripe-signature': signature } }));
    expect(response.status).toBe(200);
    return applyPendingBillingEvents();
  };
  return { routes, asked, send };
}

/** A new Sifu who bought Professional Sifu through that Stripe, with the first payment. */
async function bought(live: boolean) {
  const stripe = connectStripe(live);
  const buyer = await member('live-buyer', { sifu: true });
  stripe.routes['POST /checkout/sessions'] = { id: fake('cs'), url: 'https://checkout.stripe.com/c/pay/demo', livemode: live };
  const { checkoutId } = await startCheckout(buyer.principal, { planCode: 'pro_sifu' }, meta);
  const ids = { sub: fake('sub'), customer: fake('cus'), invoice: fake('in'), payment: fake('pi') };
  const start = new Date();
  const subscription = (over: Record<string, unknown> = {}) => ({
    id: ids.sub,
    object: 'subscription',
    customer: ids.customer,
    status: 'active',
    cancel_at_period_end: false,
    current_period_start: seconds(start),
    current_period_end: seconds(start) + 30 * 86400,
    metadata: { checkout_ref: checkoutId, plan_code: 'pro_sifu' },
    items: { data: [{ price: { recurring: { interval: 'month' } } }] },
    ...over,
  });
  const invoice = (over: Record<string, unknown> = {}) => ({
    id: ids.invoice,
    object: 'invoice',
    subscription: ids.sub,
    amount_paid: 1900,
    amount_due: 1900,
    currency: 'usd',
    created: seconds(start),
    period_start: seconds(start),
    period_end: seconds(start) + 30 * 86400,
    ...over,
  });
  expect(await stripe.send('customer.subscription.created', subscription())).toEqual(['applied']);
  expect(await stripe.send('invoice.paid', invoice())).toEqual(['applied']);
  const [row] = await getDb().select().from(billingSubscription).where(eq(billingSubscription.providerSubscriptionId, ids.sub));
  return { ...stripe, buyer, ids, subscription, invoice, id: row!.id, start };
}

const noticesOf = async (userId: string) => getDb().select({ kind: notification.template, payload: notification.payload }).from(notification).where(eq(notification.userId, userId));
const textOf = (n: { kind: string; payload: unknown }) => JSON.stringify(renderNotification(n.kind, n.payload));
const planOf = async (userId: string, now?: Date) => (await effectivePlan({ kind: 'user', userId }, { now })).plan;

describe('real payments (BILLING_LIVE)', () => {
  it('a purchase is stored under the live provider, gives the plan, and no text says test mode', async () => {
    const { buyer, ids } = await bought(true);
    expect(await planOf(buyer.account.id)).toBe('pro_sifu');
    const [row] = await getDb().select().from(billingSubscription).where(eq(billingSubscription.providerSubscriptionId, ids.sub));
    expect(row!.provider).toBe('stripe_live');
    const mine = await myBilling(buyer.principal);
    expect(mine).toMatchObject({ provider: 'stripe_live', testModeLabel: null, plan: { price: { label: null } } });
    expect(mine.subscription).toMatchObject({ canReplaceCard: true, invoices: [{ statusLabel: 'Paid', amount: '$19.00', hasReceipt: true, refunded: null }] });
    expect(planCatalog()).toMatchObject({ banner: null, testModeLabel: null });

    const notices = await noticesOf(buyer.account.id);
    expect(notices.map((n) => n.kind).sort()).toEqual(expect.arrayContaining(['billing.payment-received', 'billing.started']));
    for (const n of notices.filter((x) => x.kind.startsWith('billing.'))) expect(textOf(n)).not.toMatch(/test/i);
    expect(textOf(notices.find((n) => n.kind === 'billing.payment-received')!)).toContain('$19.00');
  });

  it('ends what is left from test mode once, with its grant, and only in live mode', async () => {
    const buyer = await member('test-leftover', { sifu: true });
    const { subscription } = await paidSubscription(buyer.principal, 'pro_sifu');
    expect(await planOf(buyer.account.id)).toBe('pro_sifu');
    expect(await endTestSubscriptions()).toEqual({ ended: 0, touchesSchools: false });

    const live = await bought(true);
    const result = await endTestSubscriptions();
    expect(result.ended).toBeGreaterThanOrEqual(1);
    expect(result.touchesSchools).toBe(true);
    const [row] = await getDb().select().from(billingSubscription).where(eq(billingSubscription.id, subscription.id));
    expect(row).toMatchObject({ status: 'canceled', endReason: 'provider' });
    // A grant lasts a second at least, and this one began in this test.
    expect(await planOf(buyer.account.id, new Date(Date.now() + 2000))).toBe('free_sifu');
    expect(await planOf(live.buyer.account.id)).toBe('pro_sifu');
    expect((await noticesOf(buyer.account.id)).map((n) => n.kind)).toContain('billing.ended');
    expect((await endTestSubscriptions()).ended).toBe(0);
    // The account can buy for real now.
    expect((await myBilling(buyer.principal)).offers.length).toBeGreaterThan(0);
  });
});

describe('another card', () => {
  it('the owner is sent to Stripe’s page; the event sets the card and pays the unpaid renewal', async () => {
    const s = await bought(false);
    const later = new Date(s.start.getTime() + 1000);
    const renewal = fake('in');
    await s.send('invoice.payment_failed', s.invoice({ id: renewal, amount_paid: 0 }), later);
    await s.send('customer.subscription.updated', s.subscription({ status: 'past_due' }), later);
    expect((await myBilling(s.buyer.principal)).subscription).toMatchObject({ status: 'past_due', canReplaceCard: true });

    s.routes['POST /checkout/sessions'] = { id: fake('cs'), url: 'https://checkout.stripe.com/c/setup/demo', livemode: false };
    expect(await replaceCard(s.buyer.principal, { subscriptionId: s.id }, meta)).toEqual({ url: 'https://checkout.stripe.com/c/setup/demo' });
    await expect(replaceCard((await member('card-stranger')).principal, { subscriptionId: s.id }, meta)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const setup = fake('seti');
    const card = fake('pm');
    s.routes[`GET /setup_intents/${setup}`] = { id: setup, status: 'succeeded', customer: s.ids.customer, payment_method: card, metadata: { subscription_id: s.ids.sub } };
    s.routes[`GET /subscriptions/${s.ids.sub}`] = { ...s.subscription({ status: 'past_due' }), latest_invoice: renewal };
    s.routes[`POST /customers/${s.ids.customer}`] = { id: s.ids.customer };
    s.routes[`POST /subscriptions/${s.ids.sub}`] = { id: s.ids.sub };
    s.routes[`GET /invoices/${renewal}`] = { id: renewal, status: 'open' };
    s.routes[`POST /invoices/${renewal}/pay`] = { id: renewal, status: 'paid' };
    const session = { id: fake('cs'), mode: 'setup', customer: s.ids.customer, setup_intent: setup, metadata: { subscription_id: s.ids.sub } };
    expect(await s.send('checkout.session.completed', session)).toEqual(['applied']);
    expect(s.asked).toContain(`POST /invoices/${renewal}/pay`);
    // The event kept for staff names no payment method.
    const [stored] = await getDb().select().from(billingEvent).where(eq(billingEvent.objectId, s.ids.sub)).orderBy(desc(billingEvent.receivedAt)).limit(1);
    expect(stored!.normalized).toMatchObject({ kind: 'card' });
    expect(JSON.stringify(stored)).not.toContain(card);

    const paidAt = new Date(s.start.getTime() + 2000);
    await s.send('invoice.paid', s.invoice({ id: renewal }), paidAt);
    await s.send('customer.subscription.updated', s.subscription(), paidAt);
    expect((await myBilling(s.buyer.principal)).subscription).toMatchObject({ status: 'active' });
    const kinds = (await noticesOf(s.buyer.account.id)).map((n) => n.kind);
    expect(kinds).toContain('billing.payment-recovered');
    // The first payment and the renewal, each told once.
    expect(kinds.filter((k) => k === 'billing.payment-received')).toHaveLength(2);
  });

  it('another customer’s setup changes nothing; an unanswered one retries, and is recorded at the last attempt', async () => {
    const s = await bought(false);
    const setup = fake('seti');
    const session = (customer: string) => ({ id: fake('cs'), mode: 'setup', customer, setup_intent: setup, metadata: { subscription_id: s.ids.sub } });
    const before = s.asked.length;
    expect(await s.send('checkout.session.completed', session(fake('cus')))).toEqual(['mismatch']);
    expect(s.asked.length).toBe(before);

    s.routes[`GET /setup_intents/${setup}`] = 503;
    const [event] = await getDb()
      .insert(billingEvent)
      .values({ provider: 'stripe', providerEventId: fake('evt'), providerType: 'checkout.session.completed', normalized: { kind: 'card', subscriptionId: s.ids.sub, customerId: s.ids.customer, setupId: setup }, raw: {}, providerCreatedAt: new Date() })
      .returning();
    await expect(applyStoredEvent(event!.id, { final: false })).rejects.toMatchObject({ code: 'unavailable' });
    expect((await applyStoredEvent(event!.id, { final: true })).outcome).toBe('conflict');
  });

  it('the test provider pays the failed renewal at once; a subscription set to stop takes no other card', async () => {
    const buyer = await member('test-card', { sifu: true });
    const { subscription } = await paidSubscription(buyer.principal, 'pro_sifu', 'fails_at_renewal');
    const admin = (await staff('admin', 'admin')).principal;
    await moveTestClock(admin, { subscriptionId: subscription.id, step: 'period_end' }, meta);
    await applyPendingBillingEvents();
    expect((await myBilling(buyer.principal)).subscription).toMatchObject({ status: 'past_due' });
    expect((await replaceCard(buyer.principal, { subscriptionId: subscription.id }, meta)).url).toMatch(/\/account\/plan\?card=received#outcome$/);
    await applyPendingBillingEvents();
    expect((await myBilling(buyer.principal)).subscription).toMatchObject({ status: 'active', invoices: [{ status: 'paid', hasReceipt: false }, { status: 'failed' }, { status: 'paid' }] });
    // The next renewal goes through: the new card stays.
    await moveTestClock(admin, { subscriptionId: subscription.id, step: 'period_end' }, meta);
    await applyPendingBillingEvents();
    expect((await myBilling(buyer.principal)).subscription).toMatchObject({ status: 'active' });

    await cancelSubscription(buyer.principal, { subscriptionId: subscription.id }, meta);
    await applyPendingBillingEvents();
    await expect(replaceCard(buyer.principal, { subscriptionId: subscription.id }, meta)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('receipts and refunds', () => {
  it('a receipt is Stripe’s page, asked for each time, for the payer alone', async () => {
    const s = await bought(false);
    const invoiceId = (await myBilling(s.buyer.principal)).subscription!.invoices[0]!.id;
    s.routes[`GET /invoices/${s.ids.invoice}`] = { id: s.ids.invoice, hosted_invoice_url: 'https://invoice.stripe.com/i/demo' };
    expect(await receiptPage(s.buyer.principal, { invoiceId })).toEqual({ url: 'https://invoice.stripe.com/i/demo' });
    await expect(receiptPage((await member('receipt-stranger')).principal, { invoiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(receiptPage(null, { invoiceId })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    s.routes[`GET /invoices/${s.ids.invoice}`] = 503;
    await expect(receiptPage(s.buyer.principal, { invoiceId })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('records a part and then the whole refund, tells each once, and leaves the plan as it is', async () => {
    const s = await bought(false);
    s.routes['GET /invoice_payments'] = { object: 'list', data: [{ id: fake('inpay'), invoice: s.ids.invoice }] };
    const refunded = (cents: number) => (s.routes[`GET /payment_intents/${s.ids.payment}`] = { id: s.ids.payment, latest_charge: { id: fake('ch'), amount_refunded: cents } });
    const invoiceView = async () => (await myBilling(s.buyer.principal)).subscription!.invoices[0]!;

    refunded(500);
    expect(await s.send('refund.created', { id: fake('re'), payment_intent: s.ids.payment })).toEqual(['applied']);
    expect(await invoiceView()).toMatchObject({ statusLabel: 'Partly refunded (test)', refunded: '$5.00' });
    // The second event of the same refund is a repeat.
    await s.send('charge.refunded', { id: fake('ch'), payment_intent: s.ids.payment });
    refunded(1900);
    await s.send('charge.refunded', { id: fake('ch'), payment_intent: s.ids.payment });
    expect(await invoiceView()).toMatchObject({ statusLabel: 'Refunded (test)', refunded: '$19.00' });

    const notices = (await noticesOf(s.buyer.account.id)).filter((n) => n.kind === 'billing.refunded');
    expect(notices.map((n) => (n.payload as { refundedCents: number }).refundedCents).sort((a, b) => a - b)).toEqual([500, 1400]);
    expect(await planOf(s.buyer.account.id)).toBe('pro_sifu');
    const audits = await getDb().select().from(auditLog).where(and(eq(auditLog.action, 'billing.refund'), eq(auditLog.subjectId, s.id)));
    expect(audits).toHaveLength(2);

    // A refund that failed at the bank is taken back, without a notice.
    refunded(500);
    await s.send('refund.failed', { id: fake('re'), payment_intent: s.ids.payment });
    expect(await invoiceView()).toMatchObject({ refunded: '$5.00' });
    expect((await noticesOf(s.buyer.account.id)).filter((n) => n.kind === 'billing.refunded')).toHaveLength(2);
  });

  it('a refund of a payment that paid no invoice is ignored; of an invoice the app does not know, unmatched', async () => {
    const s = connectStripe(false);
    s.routes['GET /invoice_payments'] = { object: 'list', data: [] };
    expect(await s.send('refund.created', { id: fake('re'), payment_intent: fake('pi') })).toEqual(['ignored']);
    const payment = fake('pi');
    s.routes['GET /invoice_payments'] = { object: 'list', data: [{ id: fake('inpay'), invoice: fake('in') }] };
    s.routes[`GET /payment_intents/${payment}`] = { id: payment, latest_charge: { amount_refunded: 100 } };
    expect(await s.send('refund.created', { id: fake('re'), payment_intent: payment })).toEqual(['unknown']);
  });
});

it('leaves no invoice above its amount and no live row beside a test customer', async () => {
  const rows = await getDb().select().from(billingInvoice);
  expect(rows.every((r) => r.refundedCents >= 0 && r.refundedCents <= r.amountCents)).toBe(true);
  const live = await getDb().select().from(billingCheckout).where(eq(billingCheckout.provider, 'stripe_live'));
  expect(live.length).toBeGreaterThan(0);
});

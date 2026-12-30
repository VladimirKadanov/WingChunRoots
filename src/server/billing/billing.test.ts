// The billing module without a database (milestone M22; docs/adr/0025-billing.md): the settings
// that refuse a live key, the webhook signature, the Stripe adapter's mapping against recorded
// fictional events (./fixtures), its requests through a fake fetch (never the network), the
// redaction of what is stored, and the test provider's event format. Every key here is built at
// run time, so the repository holds nothing that looks like a real key (gitleaks).

import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { BillingConfigError, billingProviderName, checkBillingSettings, stripeSecretKey, testWebhookSecret } from './config';
import { redactEvent } from './redact';
import { signPayload, verifySignature, WEBHOOK_TOLERANCE_SECONDS } from './signature';
import { addStripeInterval, createStripeProvider, formEncode, invoiceFromStripe, normalizeStripeEvent, stripeStatus, STRIPE_API_VERSION, subscriptionFromStripe } from './stripe';
import { addInterval, normalizeTestEvent, prorate } from './test-provider';
import { WebhookSignatureError } from './types';

const fakeKey = (prefix: string) => [prefix, randomBytes(12).toString('hex')].join('_');
const fixture = (name: string): unknown => JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));
const stripeSignature = (body: string, secret: string, at = Math.floor(Date.now() / 1000)) =>
  `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;

describe('settings', () => {
  it('uses the test provider by default and refuses any other name', () => {
    expect(billingProviderName({})).toBe('test');
    expect(billingProviderName({ BILLING_PROVIDER: 'stripe' })).toBe('stripe');
    expect(() => billingProviderName({ BILLING_PROVIDER: 'live' })).toThrow(BillingConfigError);
  });

  it('accepts only a Stripe test secret key, and says so without the value', () => {
    for (const prefix of ['sk_live', 'rk_live']) {
      const key = fakeKey(prefix);
      expect(() => stripeSecretKey({ STRIPE_SECRET_KEY: key })).toThrow(/live key/);
      try {
        stripeSecretKey({ STRIPE_SECRET_KEY: key });
      } catch (error) {
        expect((error as Error).message).not.toContain(key);
      }
    }
    for (const prefix of ['pk_test', 'pk_live', 'whsec']) expect(() => stripeSecretKey({ STRIPE_SECRET_KEY: fakeKey(prefix) })).toThrow(/test secret key/);
    expect(() => stripeSecretKey({})).toThrow(/not set/);
    const test = fakeKey('sk_test');
    expect(stripeSecretKey({ STRIPE_SECRET_KEY: ` ${test} ` })).toBe(test);
    // ADR 0106: a restricted test key, as Stripe recommends for a server.
    const restricted = fakeKey('rk_test');
    expect(stripeSecretKey({ STRIPE_SECRET_KEY: restricted })).toBe(restricted);
  });

  it('refuses a live key at start even with the test provider, and Stripe without its webhook secret', () => {
    expect(() => checkBillingSettings({ STRIPE_SECRET_KEY: fakeKey('sk_live') })).toThrow(/live key/);
    expect(() => checkBillingSettings({ BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: fakeKey('sk_test') })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(checkBillingSettings({ BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') })).toBe('stripe');
    expect(checkBillingSettings({ STRIPE_SECRET_KEY: fakeKey('sk_test') })).toBe('test');
  });

  it('ADR 0106: takes live keys only with BILLING_LIVE, and then nothing of test mode', () => {
    const live = { BILLING_LIVE: 'true', BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: fakeKey('rk_live'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') };
    expect(checkBillingSettings(live)).toBe('stripe_live');
    expect(checkBillingSettings({ ...live, STRIPE_SECRET_KEY: fakeKey('sk_live') })).toBe('stripe_live');
    for (const value of ['', 'false', '0', 'live']) expect(() => checkBillingSettings({ ...live, BILLING_LIVE: value })).toThrow(/live key/);
    for (const prefix of ['sk_test', 'rk_test', 'pk_live']) expect(() => checkBillingSettings({ ...live, STRIPE_SECRET_KEY: fakeKey(prefix) })).toThrow(/must be a Stripe live key/);
    expect(() => checkBillingSettings({ ...live, STRIPE_SECRET_KEY: '' })).toThrow(/must be a Stripe live key/);
    expect(() => checkBillingSettings({ ...live, STRIPE_WEBHOOK_SECRET: '' })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(() => checkBillingSettings({ ...live, BILLING_PROVIDER: '' })).toThrow(/BILLING_PROVIDER=stripe/);
    expect(() => checkBillingSettings({ ...live, STRIPE_TEST_CLOCKS: 'true' })).toThrow(/STRIPE_TEST_CLOCKS/);
    expect(() => checkBillingSettings({ ...live, WCR_DEMO_SIGN_IN: '1' })).toThrow(/WCR_DEMO_SIGN_IN/);
    // The live provider's name is never a setting of its own.
    expect(() => billingProviderName({ BILLING_PROVIDER: 'stripe_live' })).toThrow(BillingConfigError);
  });

  it('derives the test provider key from MAIL_SEAL_KEY unless it has its own', () => {
    const seal = 'x'.repeat(40);
    expect(testWebhookSecret({ MAIL_SEAL_KEY: seal })).toBe(testWebhookSecret({ MAIL_SEAL_KEY: seal }));
    expect(testWebhookSecret({ MAIL_SEAL_KEY: seal })).not.toBe(testWebhookSecret({ MAIL_SEAL_KEY: 'y'.repeat(40) }));
    expect(testWebhookSecret({ MAIL_SEAL_KEY: seal, BILLING_TEST_WEBHOOK_SECRET: 'z'.repeat(32) })).toBe('z'.repeat(32));
    expect(() => testWebhookSecret({ BILLING_TEST_WEBHOOK_SECRET: 'short' })).toThrow(/32/);
    expect(() => testWebhookSecret({})).toThrow(/MAIL_SEAL_KEY/);
  });
});

describe('webhook signature', () => {
  const secret = 's'.repeat(40);
  const body = '{"id":"tevt_demo0001"}';
  const now = new Date('2026-11-11T10:00:00Z');

  it('accepts its own signature within the tolerance, and one of several v1 values', () => {
    expect(() => verifySignature(body, signPayload(body, secret, now), secret, now)).not.toThrow();
    const late = new Date(now.getTime() + (WEBHOOK_TOLERANCE_SECONDS - 1) * 1000);
    expect(() => verifySignature(body, signPayload(body, secret, now), secret, late)).not.toThrow();
    const t = Math.floor(now.getTime() / 1000);
    const good = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    expect(() => verifySignature(body, `t=${t},v1=${'0'.repeat(64)},v1=${good}`, secret, now)).not.toThrow();
  });

  it('refuses another body, another key, an old or future time, a missing or malformed header', () => {
    const header = signPayload(body, secret, now);
    expect(() => verifySignature(`${body} `, header, secret, now)).toThrow(WebhookSignatureError);
    expect(() => verifySignature(body, header, 'o'.repeat(40), now)).toThrow(WebhookSignatureError);
    expect(() => verifySignature(body, header, secret, new Date(now.getTime() + (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000))).toThrow(/too old/);
    expect(() => verifySignature(body, header, secret, new Date(now.getTime() - (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000))).toThrow(/too old/);
    expect(() => verifySignature(body, null, secret, now)).toThrow(/no signature/);
    expect(() => verifySignature(body, 'v1=abc', secret, now)).toThrow(/malformed/);
    expect(() => verifySignature(body, `t=${Math.floor(now.getTime() / 1000)},v0=abc`, secret, now)).toThrow(/malformed/);
    expect(() => verifySignature(body, 'x'.repeat(3000), secret, now)).toThrow(WebhookSignatureError);
  });
});

describe('the Stripe adapter', () => {
  it('maps a subscription update (period on the item, metadata checkout_ref)', () => {
    const read = normalizeStripeEvent(fixture('customer.subscription.updated'));
    expect(read).toMatchObject({ id: 'evt_1DemoSubUpdated0000000001', type: 'customer.subscription.updated' });
    expect(read.normalized).toEqual({
      kind: 'subscription',
      subscription: {
        id: 'sub_1DemoSubscription000000001',
        customerId: 'cus_DemoCustomer0001',
        checkoutRef: '0190a5c0-0000-7000-8000-00000000c0de',
        status: 'active',
        interval: 'month',
        cancelAtPeriodEnd: true,
        currentPeriodStart: new Date(1793865600 * 1000),
        currentPeriodEnd: new Date(1796544000 * 1000),
        endedAt: null,
        version: 1794470400 * 1000,
      },
    });
  });

  it('an invoice of a change of plan has the period of the new plan, not of the credit for the old one', () => {
    const old = { start: 1798560000, end: 1801238400 };
    const next = { start: 1798560000, end: 1830096000 };
    const raw = (lines: unknown[]) => ({ id: 'in_Demo0009', object: 'invoice', subscription: 'sub_Demo0009', amount_paid: 3600, amount_due: 3600, currency: 'usd', created: 1798560000, lines: { data: lines } });
    for (const lines of [[{ period: old }, { period: next }], [{ period: next }, { period: old }]]) {
      expect(invoiceFromStripe(raw(lines), 'paid')).toMatchObject({ periodStart: new Date(next.start * 1000), periodEnd: new Date(next.end * 1000) });
    }
  });

  it('ADR 0111: a year’s credit never gives a new month its period, and the line names the plan it bills', () => {
    const credit = { amount: -3990, period: { start: 1798560000, end: 1830096000 }, pricing: { price_details: { product: 'prod_Demo0009' } } };
    const next = { amount: 1900, period: { start: 1798560000, end: 1801238400 }, pricing: { price_details: { product: 'wcr_pro_sifu' } } };
    for (const data of [[credit, next], [next, credit]]) {
      const raw = { id: 'in_Demo0010', object: 'invoice', subscription: 'sub_Demo0010', amount_paid: 0, amount_due: 0, currency: 'usd', created: 1798560000, lines: { data } };
      expect(invoiceFromStripe(raw, 'paid')).toMatchObject({ planCode: 'pro_sifu', periodEnd: new Date(1801238400 * 1000) });
    }
  });

  it('maps a failed invoice (the subscription under parent.subscription_details) and a completed checkout', () => {
    expect(normalizeStripeEvent(fixture('invoice.payment_failed')).normalized).toEqual({
      kind: 'invoice',
      subscription: null,
      invoice: {
        id: 'in_1DemoInvoice00000000001',
        subscriptionId: 'sub_1DemoSubscription000000001',
        status: 'failed',
        amountCents: 1900,
        currency: 'usd',
        periodStart: new Date(1796544000 * 1000),
        periodEnd: new Date(1799222400 * 1000),
        issuedAt: new Date(1796544000 * 1000),
      },
    });
    expect(normalizeStripeEvent(fixture('checkout.session.completed')).normalized).toEqual({
      kind: 'checkout',
      checkoutRef: '0190a5c0-0000-7000-8000-00000000c0de',
      customerId: 'cus_DemoCustomer0001',
      subscriptionId: 'sub_1DemoSubscription000000001',
    });
  });

  it('refuses a live event and ignores the types it does not use', () => {
    const live = { ...(fixture('customer.subscription.updated') as Record<string, unknown>), livemode: true };
    expect(() => normalizeStripeEvent(live)).toThrow(/test mode only/);
    const other = { ...(fixture('customer.subscription.updated') as Record<string, unknown>), type: 'customer.created' };
    expect(normalizeStripeEvent(other).normalized).toEqual({ kind: 'ignored' });
  });

  it('reads the statuses of Stripe as the app’s', () => {
    expect(['active', 'trialing', 'past_due', 'unpaid', 'paused', 'canceled', 'incomplete_expired', 'incomplete'].map(stripeStatus)).toEqual([
      'active',
      'active',
      'past_due',
      'past_due',
      'past_due',
      'canceled',
      'canceled',
      'incomplete',
    ]);
  });

  it('encodes a request as Stripe’s form body', () => {
    expect(formEncode({ mode: 'subscription', line_items: [{ quantity: 1, price_data: { unit_amount: 1900 } }], skip: undefined, none: null })).toBe(
      'mode=subscription&line_items%5B0%5D%5Bquantity%5D=1&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=1900',
    );
  });

  it('verifies the Stripe-Signature header and stores the event without card or personal data', () => {
    const webhookSecret = fakeKey('whsec');
    const stripe = createStripeProvider({ env: { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: webhookSecret }, fetch: async () => new Response(null, { status: 500 }) });
    const body = readFileSync(path.join(import.meta.dirname, 'fixtures', 'checkout.session.completed.json'), 'utf8');
    const verified = stripe.verifyWebhook(body, new Headers({ 'stripe-signature': stripeSignature(body, webhookSecret, 1793865600) }), new Date(1793865600 * 1000));
    expect(verified).toMatchObject({ provider: 'stripe', eventId: 'evt_1DemoCheckoutDone00000001', type: 'checkout.session.completed' });
    const stored = JSON.stringify(verified.raw);
    for (const personal of ['demo-buyer@example.test', 'Demo Buyer', 'Demo City']) expect(stored).not.toContain(personal);
    expect(stored).toContain('cs_test_DemoSession0001');
    expect(() => stripe.verifyWebhook(body, new Headers({ 'stripe-signature': stripeSignature(body, fakeKey('whsec'), 1793865600) }), new Date(1793865600 * 1000))).toThrow(WebhookSignatureError);
  });

  it('calls Stripe with the test key, form bodies and an idempotency key, and only follows its own checkout page', async () => {
    const key = fakeKey('sk_test');
    const calls: { url: string; init: RequestInit }[] = [];
    let answer: Record<string, unknown> = { id: 'cs_test_Demo0001', url: 'https://checkout.stripe.com/c/pay/cs_test_Demo0001', livemode: false };
    const stripe = createStripeProvider({
      env: { STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: fakeKey('whsec') },
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const request = {
      checkoutId: '0190a5c0-0000-7000-8000-00000000c0de',
      planCode: 'pro_sifu' as const,
      planName: 'Professional Sifu',
      interval: 'month' as const,
      amountCents: 1900,
      currency: 'usd',
      customerId: null,
      successUrl: 'http://localhost:3000/account/plan?checkout=0190a5c0-0000-7000-8000-00000000c0de#outcome',
      cancelUrl: 'http://localhost:3000/account/plan?checkout=0190a5c0-0000-7000-8000-00000000c0de&cancelled=1#outcome',
      expiresAt: new Date(Date.now() + 60 * 60_000),
    };
    expect(await stripe.createCheckout(request)).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_test_Demo0001', sessionId: 'cs_test_Demo0001' });
    const [call] = calls;
    expect(call!.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    const headers = new Headers(call!.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${key}`);
    expect(headers.get('idempotency-key')).toBe('wcr-checkout-0190a5c0-0000-7000-8000-00000000c0de');
    const form = new URLSearchParams(String(call!.init.body));
    expect(form.get('mode')).toBe('subscription');
    expect(form.get('client_reference_id')).toBe(request.checkoutId);
    expect(form.get('subscription_data[metadata][checkout_ref]')).toBe(request.checkoutId);
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('1900');
    expect(form.get('expires_at')).toBe(String(Math.floor(request.expiresAt.getTime() / 1000)));
    // The payer's own address goes along on a first checkout only (ADR 0109), and only when it is known.
    expect(form.has('customer_email')).toBe(false);
    await stripe.createCheckout({ ...request, customerEmail: 'demo-payer@example.test' });
    expect(new URLSearchParams(String(calls.at(-1)!.init.body)).get('customer_email')).toBe('demo-payer@example.test');
    await stripe.createCheckout({ ...request, customerId: 'cus_Demo0001', customerEmail: 'demo-payer@example.test' });
    const later = new URLSearchParams(String(calls.at(-1)!.init.body));
    expect([later.get('customer'), later.has('customer_email')]).toEqual(['cus_Demo0001', false]);
    // Another address than Stripe's hosted checkout is never followed.
    answer = { id: 'cs_test_Demo0002', url: 'https://example.test/pay', livemode: false };
    await expect(stripe.createCheckout(request)).rejects.toMatchObject({ code: 'unavailable' });
    // An answer in live mode is refused.
    answer = { id: 'sub_Demo0001', object: 'subscription', livemode: true };
    await expect(stripe.cancelAtPeriodEnd('sub_Demo0001')).rejects.toMatchObject({ code: 'refused' });
    const cancel = calls.at(-1)!;
    // A cancellation reads the subscription first (its schedule goes before it); the live answer stops it there.
    expect(cancel.url).toBe('https://api.stripe.com/v1/subscriptions/sub_Demo0001');
    expect(cancel.init.method).toBe('GET');
  });

  it('M23: a checkout during a trial sets trial_end and plan_code; a change now prorates', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let product: Record<string, unknown> | null = null;
    let answer: Record<string, unknown> = { id: 'cs_test_Demo0003', url: 'https://checkout.stripe.com/c/pay/cs_test_Demo0003', livemode: false };
    const stripe = createStripeProvider({
      env: { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') },
      fetch: async (url, init) => {
        calls.push({ url, init });
        if (url.includes('/products')) {
          if (init.method === 'POST') product = { id: 'wcr_federation', object: 'product', livemode: false, active: true };
          return new Response(JSON.stringify(product ?? {}), { status: product ? 200 : 404, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const trialEndsAt = new Date(Date.now() + 90 * 86_400_000);
    await stripe.createCheckout({
      checkoutId: '0190a5c0-0000-7000-8000-00000000fed1',
      planCode: 'federation',
      planName: 'Federation',
      interval: 'year',
      amountCents: 99000,
      currency: 'usd',
      customerId: null,
      successUrl: 'http://localhost:3000/dashboard/organization/x/billing#outcome',
      cancelUrl: 'http://localhost:3000/dashboard/organization/x/billing#outcome',
      expiresAt: new Date(Date.now() + 60 * 60_000),
      trialEndsAt,
    });
    const form = new URLSearchParams(String(calls[0]!.init.body));
    expect(form.get('adaptive_pricing[enabled]')).toBe('false');
    expect(form.get('subscription_data[trial_end]')).toBe(String(Math.floor(trialEndsAt.getTime() / 1000)));
    expect(form.get('subscription_data[metadata][plan_code]')).toBe('federation');
    expect(form.get('line_items[0][price_data][recurring][interval]')).toBe('year');

    answer = {
      id: 'sub_Demo0002',
      object: 'subscription',
      livemode: false,
      status: 'active',
      customer: 'cus_Demo0002',
      cancel_at_period_end: false,
      metadata: { checkout_ref: '0190a5c0-0000-7000-8000-00000000fed1', plan_code: 'federation' },
      items: { data: [{ id: 'si_Demo0002', price: { product: 'prod_Demo0002', recurring: { interval: 'month' } }, current_period_start: 1794470400, current_period_end: 1797148800 }] },
    };
    const change = { planCode: 'federation' as const, planName: 'Federation', interval: 'year' as const, amountCents: 99000, currency: 'usd' };
    await stripe.changePlan('sub_Demo0002', { ...change, when: 'now' });
    const post = new URLSearchParams(String(calls.at(-1)!.init.body));
    expect(calls.at(-1)!.url).toBe('https://api.stripe.com/v1/subscriptions/sub_Demo0002');
    expect(post.get('proration_behavior')).toBe('always_invoice');
    // An object since Stripe's API of 2026-09-30: the plain word was refused on staging (2026-12-29).
    expect(post.get('billing_cycle_anchor[type]')).toBe('now');
    expect(post.has('billing_cycle_anchor')).toBe(false);
    expect(post.get('items[0][id]')).toBe('si_Demo0002');
    expect(post.get('items[0][price_data][unit_amount]')).toBe('99000');
    expect(post.get('metadata[plan_code]')).toBe('federation');
    expect(post.has('cancel_at_period_end')).toBe(false);
    // Never the product of the current price: Stripe archives what a checkout made, and refused it on staging (2026-12-29).
    expect(post.get('items[0][price_data][product]')).toBe('wcr_federation');
    const productCalls = () => calls.filter((c) => c.url.includes('/products')).map((c) => `${c.init.method} ${c.url.replace('https://api.stripe.com/v1', '')} ${String(c.init.body ?? '')}`);
    expect(productCalls()).toEqual(['GET /products/wcr_federation ', `POST /products ${formEncode({ id: 'wcr_federation', name: 'WingChunRoots Federation (test mode)', metadata: { plan_code: 'federation' } })}`]);

    // ADR 0111: a change now takes back a cancellation, so the plan chosen renews.
    answer = { ...(answer as object), cancel_at_period_end: true };
    await stripe.changePlan('sub_Demo0002', { ...change, when: 'now' });
    expect(new URLSearchParams(String(calls.at(-1)!.init.body)).get('cancel_at_period_end')).toBe('false');

    // The next change finds the product; an archived one is taken back into use first.
    calls.length = 0;
    await stripe.changePlan('sub_Demo0002', { ...change, when: 'now' });
    expect(productCalls()).toEqual(['GET /products/wcr_federation ']);
    calls.length = 0;
    product = { id: 'wcr_federation', object: 'product', livemode: false, active: false };
    await stripe.changePlan('sub_Demo0002', { ...change, when: 'now' });
    expect(productCalls()).toEqual(['GET /products/wcr_federation ', 'POST /products/wcr_federation active=true']);
  });

  it('a refusal of Stripe names the kind and the parameter, never its text', async () => {
    const stripe = createStripeProvider({
      env: { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') },
      fetch: async () => new Response(JSON.stringify({ error: { type: 'invalid_request_error', param: 'billing_cycle_anchor', message: 'A text that may quote a value' } }), { status: 400 }),
    });
    await expect(stripe.cancelAtPeriodEnd('sub_Demo0002')).rejects.toMatchObject({ code: 'refused', message: 'Stripe refused the request (400, type invalid_request_error, param billing_cycle_anchor).' });
  });

  it('a declined card is told apart from a refused request', async () => {
    const stripe = createStripeProvider({
      env: { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') },
      fetch: async () => new Response(JSON.stringify({ error: { type: 'card_error', code: 'card_declined', message: 'A text that may quote a value' } }), { status: 402 }),
    });
    await expect(stripe.resume('sub_Demo0002')).rejects.toMatchObject({ code: 'declined', message: 'Stripe refused the request (402, type card_error, code card_declined).' });
  });

  it('M23: a change at the period end is a subscription schedule of two phases, and taking it back releases it', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const start = 1794470400;
    const end = 1826006400;
    const subscription = (extra: Record<string, unknown> = {}) => ({
      id: 'sub_Demo0003',
      object: 'subscription',
      livemode: false,
      status: 'active',
      customer: 'cus_Demo0003',
      cancel_at_period_end: false,
      schedule: null,
      metadata: { checkout_ref: '0190a5c0-0000-7000-8000-00000000fed2', plan_code: 'federation' },
      items: { data: [{ id: 'si_Demo0003', quantity: 1, price: { id: 'price_Demo0003', product: 'prod_Demo0003', recurring: { interval: 'year' } }, current_period_start: start, current_period_end: end }] },
      ...extra,
    });
    let current = subscription();
    const stripe = createStripeProvider({
      env: { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') },
      now: () => new Date((start + 86_400) * 1000),
      fetch: async (url, init) => {
        calls.push({ url, init });
        let answer: Record<string, unknown> = current;
        if (url.endsWith('/subscription_schedules')) answer = { id: 'sub_sched_Demo0003', object: 'subscription_schedule', livemode: false, phases: [{ start_date: start, end_date: end, items: [{ price: 'price_Demo0003', quantity: 1 }] }] };
        else if (url.includes('/products/')) answer = { id: 'wcr_federation', object: 'product', livemode: false, active: true };
        else if (url.includes('/subscription_schedules/')) answer = { id: 'sub_sched_Demo0003', object: 'subscription_schedule', livemode: false };
        else if ((init.method ?? 'GET') === 'POST') {
          const form = new URLSearchParams(String(init.body));
          const plan = form.get('metadata[scheduled_plan_code]');
          if (plan) current = subscription({ schedule: plan === 'none' ? null : 'sub_sched_Demo0003', metadata: { ...current.metadata, scheduled_plan_code: plan, scheduled_interval: form.get('metadata[scheduled_interval]') } });
          answer = current;
        }
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const snap = await stripe.changePlan('sub_Demo0003', { planCode: 'federation', planName: 'Federation', interval: 'month', amountCents: 9900, currency: 'usd', when: 'period_end' });
    expect(snap).toMatchObject({ interval: 'year', scheduledChange: { planCode: 'federation', interval: 'month' } });
    const create = calls.find((c) => c.url.endsWith('/subscription_schedules'))!;
    expect(String(create.init.body)).toBe('from_subscription=sub_Demo0003');
    const update = calls.find((c) => c.url.endsWith('/subscription_schedules/sub_sched_Demo0003'))!;
    const form = new URLSearchParams(String(update.init.body));
    expect(form.get('end_behavior')).toBe('release');
    expect(form.get('proration_behavior')).toBe('none');
    // The current price until the period end, untouched.
    expect(form.get('phases[0][start_date]')).toBe(String(start));
    expect(form.get('phases[0][end_date]')).toBe(String(end));
    expect(form.get('phases[0][items][0][price]')).toBe('price_Demo0003');
    expect(form.get('phases[0][metadata][scheduled_plan_code]')).toBe('federation');
    // Then the new price, from a new period; when it starts, nothing is scheduled any more.
    expect(form.get('phases[1][items][0][price_data][unit_amount]')).toBe('9900');
    expect(form.get('phases[1][items][0][price_data][recurring][interval]')).toBe('month');
    expect(form.get('phases[1][items][0][price_data][product]')).toBe('wcr_federation');
    expect(form.get('phases[1][billing_cycle_anchor]')).toBe('phase_start');
    expect(form.get('phases[1][end_date]')).toBe(String(Math.floor(addStripeInterval(new Date(end * 1000), 'month').getTime() / 1000)));
    expect(addStripeInterval(new Date('2027-01-31T08:00:00Z'), 'month').toISOString()).toBe('2027-02-28T08:00:00.000Z');
    expect(form.get('phases[1][metadata][scheduled_plan_code]')).toBe('none');
    expect(form.get('phases[1][metadata][plan_code]')).toBe('federation');
    // Nothing is charged now: no change of the subscription's items.
    expect(calls.some((c) => String(c.init.body ?? '').includes('items[0][id]'))).toBe(false);

    // The webhook reads the scheduled change from the metadata; none once it runs or is taken back.
    expect(subscriptionFromStripe(current, 1, new Date()).scheduledChange).toEqual({ planCode: 'federation', interval: 'month' });
    expect(subscriptionFromStripe(subscription(), 1, new Date()).scheduledChange).toBeUndefined();

    calls.length = 0;
    const back = await stripe.cancelScheduledChange('sub_Demo0003');
    expect(back.scheduledChange).toBeNull();
    expect(calls.map((c) => `${c.init.method ?? 'GET'} ${c.url.replace('https://api.stripe.com/v1', '')}`)).toEqual([
      'GET /subscriptions/sub_Demo0003',
      'POST /subscription_schedules/sub_sched_Demo0003/release',
      'POST /subscriptions/sub_Demo0003',
    ]);
    expect(new URLSearchParams(String(calls[2]!.init.body)).get('metadata[scheduled_plan_code]')).toBe('none');
  });

  it('STRIPE_TEST_CLOCKS: a new customer gets its own test clock, which the admin test clock moves past the period end', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const end = 1797148800;
    const answers: Record<string, Record<string, unknown>> = {
      '/test_helpers/test_clocks': { id: 'clock_Demo0001', object: 'test_helpers.test_clock', livemode: false },
      '/customers': { id: 'cus_Demo0004', object: 'customer', livemode: false },
      '/checkout/sessions': { id: 'cs_test_Demo0004', url: 'https://checkout.stripe.com/c/pay/cs_test_Demo0004', livemode: false },
      '/subscriptions/sub_Demo0004?expand[]=customer': {
        id: 'sub_Demo0004',
        object: 'subscription',
        livemode: false,
        status: 'active',
        customer: { id: 'cus_Demo0004', object: 'customer', test_clock: 'clock_Demo0001' },
        cancel_at_period_end: false,
        metadata: { plan_code: 'pro_sifu' },
        items: { data: [{ id: 'si_Demo0004', price: { product: 'prod_Demo0004', recurring: { interval: 'month' } }, current_period_start: 1794470400, current_period_end: end }] },
      },
      '/test_helpers/test_clocks/clock_Demo0001': { id: 'clock_Demo0001', object: 'test_helpers.test_clock', livemode: false, status: 'ready', frozen_time: 1794470400 },
      '/test_helpers/test_clocks/clock_Demo0001/advance': { id: 'clock_Demo0001', object: 'test_helpers.test_clock', livemode: false, status: 'advancing' },
    };
    const env = { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec'), STRIPE_TEST_CLOCKS: 'true' };
    const stripe = createStripeProvider({
      env,
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(answers[url.replace('https://api.stripe.com/v1', '')] ?? {}), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const checkoutId = '0190a5c0-0000-7000-8000-00000000c10c';
    await stripe.createCheckout({
      checkoutId,
      planCode: 'pro_sifu',
      planName: 'Professional Sifu',
      interval: 'month',
      amountCents: 1900,
      currency: 'usd',
      customerId: null,
      successUrl: 'http://localhost:3000/account/plan#outcome',
      cancelUrl: 'http://localhost:3000/account/plan#outcome',
      expiresAt: new Date(Date.now() + 60 * 60_000),
    });
    expect(calls.map((c) => c.url.replace('https://api.stripe.com/v1', ''))).toEqual(['/test_helpers/test_clocks', '/customers', '/checkout/sessions']);
    const customer = new URLSearchParams(String(calls[1]!.init.body));
    expect(customer.get('test_clock')).toBe('clock_Demo0001');
    // No name or e-mail address of the account.
    expect([...customer.keys()].sort()).toEqual(['metadata[checkout_ref]', 'test_clock']);
    expect(new URLSearchParams(String(calls[2]!.init.body)).get('customer')).toBe('cus_Demo0004');

    calls.length = 0;
    await stripe.advanceClock!('sub_Demo0004', 'period_end');
    const advance = calls.at(-1)!;
    expect(advance.url).toBe('https://api.stripe.com/v1/test_helpers/test_clocks/clock_Demo0001/advance');
    expect(String(advance.init.body)).toBe(`frozen_time=${end + 2 * 3600}`);

    // Without the setting there is no test clock, and Checkout makes the customer.
    expect(createStripeProvider({ env: { ...env, STRIPE_TEST_CLOCKS: '' } }).advanceClock).toBeUndefined();
  });

  /** A Stripe that answers from `routes` ("GET /path" without its query) and keeps what it was asked. */
  function fakeStripe(live: boolean, routes: Record<string, unknown>) {
    const calls: { route: string; url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
    const adapter = createStripeProvider({
      env: live
        ? { BILLING_LIVE: 'true', BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: fakeKey('rk_live'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') }
        : { STRIPE_SECRET_KEY: fakeKey('sk_test'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') },
      fetch: async (url, init) => {
        const route = `${init.method} ${url.replace('https://api.stripe.com/v1', '').split('?')[0]}`;
        calls.push({ route, url, body: new URLSearchParams(String(init.body ?? '')), headers: init.headers as Record<string, string> });
        const answer = routes[route];
        return typeof answer === 'number' ? new Response('{}', { status: answer }) : new Response(JSON.stringify(answer ?? {}), { status: answer ? 200 : 404 });
      },
    });
    return { adapter, calls };
  }

  it('ADR 0106: in live mode takes live events and answers only, and names no test mode at the checkout', async () => {
    const event = { id: 'evt_Demo0009', object: 'event', type: 'customer.created', created: 1_800_000_000, data: { object: {} } };
    expect(normalizeStripeEvent({ ...event, livemode: true }, true).normalized.kind).toBe('ignored');
    expect(() => normalizeStripeEvent({ ...event, livemode: false }, true)).toThrow(/Test billing events are refused/);

    const session = { id: 'cs_live_Demo', url: 'https://checkout.stripe.com/c/pay/demo', livemode: true };
    const request = {
      checkoutId: '0190a5c0-0000-7000-8000-00000000c0de',
      planCode: 'pro_sifu' as const,
      planName: 'Professional Sifu',
      interval: 'month' as const,
      amountCents: 1900,
      currency: 'usd',
      customerId: null,
      successUrl: 'http://localhost:3000/account/plan',
      cancelUrl: 'http://localhost:3000/account/plan',
      expiresAt: new Date(Date.now() + 60 * 60_000),
    };
    const { adapter, calls } = fakeStripe(true, { 'POST /checkout/sessions': session });
    expect(adapter.name).toBe('stripe_live');
    await adapter.createCheckout(request);
    expect(calls[0]!.body.get('line_items[0][price_data][product_data][name]')).toBe('WingChunRoots Professional Sifu');
    expect(calls[0]!.headers['stripe-version']).toBe(STRIPE_API_VERSION);
    await expect(fakeStripe(true, { 'POST /checkout/sessions': { ...session, livemode: false } }).adapter.createCheckout(request)).rejects.toThrow(/test mode/);
    await expect(fakeStripe(false, { 'POST /checkout/sessions': session }).adapter.createCheckout(request)).rejects.toThrow(/live mode/);
  });

  it('ADR 0106: asks for another card in a setup checkout, then sets it and pays the open renewal', async () => {
    const asked = fakeStripe(false, { 'POST /checkout/sessions': { id: 'cs_test_Demo', url: 'https://checkout.stripe.com/c/setup/demo', livemode: false } });
    const card = { subscriptionId: 'sub_Demo1', customerId: 'cus_Demo1', currency: 'usd', successUrl: 'http://localhost:3000/a', cancelUrl: 'http://localhost:3000/b' };
    expect((await asked.adapter.replaceCard(card)).url).toBe('https://checkout.stripe.com/c/setup/demo');
    expect(Object.fromEntries(asked.calls[0]!.body)).toEqual({
      mode: 'setup',
      currency: 'usd',
      customer: 'cus_Demo1',
      success_url: 'http://localhost:3000/a',
      cancel_url: 'http://localhost:3000/b',
      'metadata[subscription_id]': 'sub_Demo1',
      'setup_intent_data[metadata][subscription_id]': 'sub_Demo1',
    });
    await expect(fakeStripe(false, { 'POST /checkout/sessions': { id: 'x', url: 'https://example.test/' } }).adapter.replaceCard(card)).rejects.toThrow(/page for the card/);

    const setup = { id: 'seti_Demo1', status: 'succeeded', customer: 'cus_Demo1', payment_method: 'pm_Demo1', metadata: { subscription_id: 'sub_Demo1' }, livemode: false };
    const routes = {
      'GET /setup_intents/seti_Demo1': setup,
      'GET /subscriptions/sub_Demo1': { id: 'sub_Demo1', status: 'past_due', customer: 'cus_Demo1', latest_invoice: 'in_Demo1' },
      'POST /customers/cus_Demo1': { id: 'cus_Demo1' },
      'POST /subscriptions/sub_Demo1': { id: 'sub_Demo1' },
      'GET /invoices/in_Demo1': { id: 'in_Demo1', status: 'open' },
      'POST /invoices/in_Demo1/pay': { id: 'in_Demo1', status: 'paid' },
    };
    const paid = fakeStripe(false, routes);
    expect(await paid.adapter.useNewCard!('sub_Demo1', 'cus_Demo1', 'seti_Demo1')).toBe('done');
    const sent = Object.fromEntries(paid.calls.filter((c) => c.route.startsWith('POST')).map((c) => [c.route, c.body.toString()]));
    expect(sent).toEqual({
      'POST /customers/cus_Demo1': 'invoice_settings%5Bdefault_payment_method%5D=pm_Demo1',
      'POST /subscriptions/sub_Demo1': 'default_payment_method=pm_Demo1',
      'POST /invoices/in_Demo1/pay': 'payment_method=pm_Demo1',
    });
    // A declined card stays set; Stripe not answering is an error, so the job tries again.
    expect(await fakeStripe(false, { ...routes, 'POST /invoices/in_Demo1/pay': 402 }).adapter.useNewCard!('sub_Demo1', 'cus_Demo1', 'seti_Demo1')).toBe('declined');
    await expect(fakeStripe(false, { ...routes, 'POST /invoices/in_Demo1/pay': 503 }).adapter.useNewCard!('sub_Demo1', 'cus_Demo1', 'seti_Demo1')).rejects.toMatchObject({ code: 'unavailable' });
    // An active subscription has nothing to pay now.
    const active = fakeStripe(false, { ...routes, 'GET /subscriptions/sub_Demo1': { id: 'sub_Demo1', status: 'active', customer: 'cus_Demo1', latest_invoice: 'in_Demo1' } });
    expect(await active.adapter.useNewCard!('sub_Demo1', 'cus_Demo1', 'seti_Demo1')).toBe('done');
    expect(active.calls.some((c) => c.route.includes('/invoices/'))).toBe(false);
    // A setup of another customer or subscription, or an unfinished one, changes nothing.
    for (const other of [{ customer: 'cus_Demo2' }, { metadata: { subscription_id: 'sub_Demo2' } }, { status: 'requires_action' }]) {
      const wrong = fakeStripe(false, { ...routes, 'GET /setup_intents/seti_Demo1': { ...setup, ...other } });
      expect(await wrong.adapter.useNewCard!('sub_Demo1', 'cus_Demo1', 'seti_Demo1')).toBe('mismatch');
      expect(wrong.calls.some((c) => c.route.startsWith('POST'))).toBe(false);
    }
  });

  it('ADR 0106: reads a new card and a refund from their events, and the receipt and the refunded amount from Stripe', async () => {
    const read = (type: string, object: Record<string, unknown>) => normalizeStripeEvent({ id: 'evt_Demo0010', object: 'event', type, created: 1_800_000_000, livemode: false, data: { object } }).normalized;
    expect(read('checkout.session.completed', { mode: 'setup', customer: 'cus_Demo1', setup_intent: 'seti_Demo1', metadata: { subscription_id: 'sub_Demo1' } })).toEqual({
      kind: 'card',
      subscriptionId: 'sub_Demo1',
      customerId: 'cus_Demo1',
      setupId: 'seti_Demo1',
    });
    expect(read('checkout.session.completed', { mode: 'setup', customer: 'cus_Demo1', setup_intent: 'seti_Demo1' }).kind).toBe('ignored');
    for (const type of ['charge.refunded', 'refund.created', 'refund.updated', 'refund.failed']) expect(read(type, { payment_intent: 'pi_Demo1' })).toEqual({ kind: 'refund', paymentId: 'pi_Demo1' });
    expect(read('refund.created', { payment_intent: null }).kind).toBe('ignored');

    const { adapter, calls } = fakeStripe(false, {
      'GET /invoice_payments': { object: 'list', data: [{ id: 'inpay_Demo1', invoice: 'in_Demo1' }] },
      'GET /payment_intents/pi_Demo1': { id: 'pi_Demo1', latest_charge: { id: 'ch_Demo1', amount_refunded: 500 } },
      'GET /invoices/in_Demo1': { id: 'in_Demo1', hosted_invoice_url: 'https://invoice.stripe.com/i/demo' },
      'GET /invoices/in_Demo2': { id: 'in_Demo2', hosted_invoice_url: 'https://invoice.stripe.com.example.test/i/demo' },
    });
    expect(await adapter.refundedInvoice!('pi_Demo1')).toEqual({ invoiceId: 'in_Demo1', refundedCents: 500 });
    expect(decodeURIComponent(calls[0]!.url)).toContain('payment[type]=payment_intent&payment[payment_intent]=pi_Demo1');
    expect(await fakeStripe(false, { 'GET /invoice_payments': { object: 'list', data: [] } }).adapter.refundedInvoice!('pi_Demo1')).toBeNull();
    expect(await adapter.invoicePage!('in_Demo1')).toBe('https://invoice.stripe.com/i/demo');
    await expect(adapter.invoicePage!('in_Demo2')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('cannot be made with a live key', () => {
    expect(() => createStripeProvider({ env: { STRIPE_SECRET_KEY: fakeKey('sk_live'), STRIPE_WEBHOOK_SECRET: fakeKey('whsec') } })).toThrow(/live key/);
  });
});

describe('redaction', () => {
  it('removes card data, names, e-mail addresses, phones and addresses, and keeps the ids', () => {
    const out = JSON.stringify(
      redactEvent({
        id: 'evt_demo',
        data: {
          object: {
            id: 'pi_demo',
            customer_email: 'demo@example.test',
            billing_details: { name: 'Demo Person', address: { line1: '1 Demo Street' } },
            payment_method_details: { card: { last4: '4242', brand: 'visa', fingerprint: 'abc' } },
            description: 'Paid by demo-other@example.test',
            metadata: { checkout_ref: '0190a5c0-0000-7000-8000-00000000c0de' },
            hosted_invoice_url: 'https://invoice.stripe.test/i/demo-link',
            invoice_pdf: 'https://pay.stripe.test/invoice/demo-pdf',
            collected_information: { individual_name: 'Demo Collected', business_name: 'Demo Business' },
          },
        },
      }),
    );
    for (const gone of ['demo@example.test', 'Demo Person', '1 Demo Street', '4242', 'visa', 'abc', 'demo-other@example.test', 'demo-link', 'demo-pdf', 'Demo Collected', 'Demo Business']) {
      expect(out).not.toContain(gone);
    }
    expect(out).toContain('pi_demo');
    expect(out).toContain('0190a5c0-0000-7000-8000-00000000c0de');
  });
});

describe('the test provider', () => {
  it('adds a calendar month (the last day of a shorter month) or a year', () => {
    expect(addInterval(new Date('2026-01-31T09:00:00Z'), 'month').toISOString()).toBe('2026-02-28T09:00:00.000Z');
    expect(addInterval(new Date('2026-11-11T09:00:00Z'), 'month').toISOString()).toBe('2026-12-11T09:00:00.000Z');
    expect(addInterval(new Date('2028-02-29T09:00:00Z'), 'year').toISOString()).toBe('2029-03-01T09:00:00.000Z');
  });

  it('M23: credits the unused part of the current period on a change now', () => {
    const row = { amountCents: 9900, currentPeriodStart: new Date('2026-11-01T00:00:00Z'), currentPeriodEnd: new Date('2026-12-01T00:00:00Z') };
    expect(prorate(row, 99000, new Date('2026-11-01T00:00:00Z'))).toBe(99000 - 9900);
    expect(prorate(row, 99000, new Date('2026-11-16T00:00:00Z'))).toBe(99000 - 4950);
    expect(prorate(row, 99000, new Date('2026-12-05T00:00:00Z'))).toBe(99000);
    // Never below zero.
    expect(prorate({ ...row, amountCents: 99000 }, 9900, new Date('2026-11-02T00:00:00Z'))).toBe(0);
  });

  it('reads its own events and refuses a live or malformed one', () => {
    const subscription = {
      id: 'tsub_demo00000001',
      customer: 'tcus_demo00000001',
      checkout_ref: '0190a5c0-0000-7000-8000-00000000c0de',
      status: 'active',
      interval: 'month',
      cancel_at_period_end: false,
      current_period_start: '2026-11-01T09:00:00.000Z',
      current_period_end: '2026-12-01T09:00:00.000Z',
      ended_at: null,
      version: 3,
    };
    const event = { id: 'tevt_demo00000001', object: 'event', type: 'subscription.updated', created: 1794470400, livemode: false, data: { subscription } };
    expect(normalizeTestEvent(event).normalized).toMatchObject({ kind: 'subscription', subscription: { id: 'tsub_demo00000001', version: 3, status: 'active' } });
    expect(() => normalizeTestEvent({ ...event, livemode: true })).toThrow(WebhookSignatureError);
    expect(() => normalizeTestEvent({ ...event, id: 'evt_other' })).toThrow(WebhookSignatureError);
    expect(normalizeTestEvent({ ...event, type: 'something.else' }).normalized).toEqual({ kind: 'ignored' });
  });
});

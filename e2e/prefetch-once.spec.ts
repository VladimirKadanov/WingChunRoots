/**
 * Links are prefetched once (2026-12-27, docs/adr/0001-stack.md, the `next` row): Next.js 16.4.5
 * asked again and again, hundreds of times a second, for the prefetch of a page whose @nav slot
 * depends on the address, and of the same page with another query. The pages below are the ones
 * that did it, one of each kind: record links, a filter by query, and the same two in the
 * dashboard. Only reads, so it runs in the ordinary projects. Fictional demo accounts (D20).
 */

import { expect, test } from '@playwright/test';

import { closeHelpers, giveOwnAddress, loadTestEnv, signInAs } from './helpers/auth';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

const PAGES = [
  { who: 'admin', paths: ['/admin/archive/people', '/admin/archive', '/admin/billing'] },
  { who: 'demo-pro-sifu-8', paths: ['/dashboard/students', '/dashboard/events'] },
  { who: 'demo-premium-student', paths: ['/dashboard/passport'] },
] as const;

for (const { who, paths } of PAGES) {
  test(`@nav an open page asks for each prefetch once (${who})`, async ({ page, context }) => {
    await giveOwnAddress(context);
    await signInAs(page, who);

    /** How often each prefetch was asked for: the address and the part of the page. */
    const asked = new Map<string, number>();
    page.on('request', (request) => {
      const headers = request.headers();
      if (headers['next-router-prefetch'] === undefined) return;
      const { pathname, search } = new URL(request.url());
      const key = `${pathname}${search} ${headers['next-router-segment-prefetch'] ?? 'whole page'}`;
      asked.set(key, (asked.get(key) ?? 0) + 1);
    });

    for (const path of paths) {
      asked.clear();
      await page.goto(path);
      // The page has prefetched something, so an empty list below means "once each", not "never".
      await expect.poll(() => asked.size, { message: `${path} prefetches its links` }).toBeGreaterThan(3);
      // A fixed wait on purpose: the fault is requests that keep coming while nothing happens.
      await page.waitForTimeout(1500);
      // Up to 3: Next.js may ask again for a page it has only in part.
      expect([...asked].filter(([, times]) => times > 3), `${path} repeats no prefetch`).toEqual([]);
    }
  });
}

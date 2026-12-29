/**
 * What the walk as a teacher and as an administrator changed (2026-12-29, ADR 0110), on a computer and
 * on a phone: the invite link is copied with one button and speaks to whoever opens it, an answered
 * request leaves no unread notice behind, the family's cousins fold, the statistics fit a phone, and
 * the review queue and the menu count the same cases. Fictional demo data (D20).
 */
import { expect, type Locator, test } from '@playwright/test';

import { closeHelpers, loadTestEnv, signInAs } from './helpers/auth';
import { freshAccount } from './helpers/plans';
import { openAdminMenu, unfold } from './helpers/phone-layout';
import { freshContext } from './helpers/schools';
import { expectNoAxeViolations } from './helpers/ui';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

const seen = (locator: Locator) => locator.filter({ visible: true }).first();

test('@invite the invite link is copied, speaks to a signed-in student, and an answered request is read', async ({ page, browser, context }, info) => {
  test.setTimeout(120_000);
  if (info.project.name !== 'mobile-webkit') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await freshAccount(page, { name: 'Demo Walk Sifu', sifu: true });
  await page.goto('/dashboard/students/invite');
  await seen(page.getByRole('button', { name: 'Show my profile publicly' })).click();
  const link = await seen(page.getByTestId('invite-link-text')).inputValue();
  if (info.project.name !== 'mobile-webkit') {
    await seen(page.getByRole('button', { name: 'Copy the link' })).click();
    await expect(seen(page.getByRole('button', { name: 'Copied' }))).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  }
  // The teacher's own link says so, and offers no account.
  const path = new URL(link).pathname;
  await page.goto(path);
  await expect(seen(page.getByTestId('join-own'))).toBeVisible();
  await expect(page.getByTestId('join-sign-up')).toHaveCount(0);

  const student = await freshContext(browser);
  await student.page.setViewportSize(page.viewportSize()!);
  await freshAccount(student.page, { name: 'Demo Walk Pupil' });
  await student.page.goto(path);
  await expect(student.page.getByTestId('join-sign-up')).toHaveCount(0);
  await expectNoAxeViolations(student.page, '/join/<slug>, signed in');
  await seen(student.page.getByTestId('join-ask')).click();
  await student.page.waitForURL((u) => u.pathname === '/dashboard/teachers/new' && u.searchParams.get('from') === 'invite');
  await expect(seen(student.page.getByText(/^You came from the invite link of/))).toBeVisible();
  await student.page.getByLabel('Lineage of this training').selectOption({ index: 1 });
  await seen(student.page.getByLabel(/^Started \(year\)/)).fill('2018');
  await seen(student.page.getByRole('button', { name: 'Send the request' })).click();
  await student.page.waitForURL((u) => u.pathname === '/dashboard/teachers');
  await student.context.close();

  await page.goto('/dashboard/students/requests');
  await seen(page.getByRole('button', { name: /^Approve/ })).click();
  await expect(seen(page.getByText(/^You confirmed Demo Walk Pupil/))).toBeVisible();
  // One notice is left, that the student is confirmed: the request itself is answered, so it is read.
  await page.goto('/dashboard');
  await expect(seen(page.getByText('1 unread', { exact: true }))).toBeVisible();
  await expect(seen(page.getByRole('link', { name: 'See your students' }))).toBeVisible();
});

test('@family a large family folds its cousins by teacher', async ({ page }) => {
  await signInAs(page, 'demo-pro-sifu-8');
  await page.goto('/dashboard/family');
  const group = seen(page.getByTestId('family-cousin-group'));
  await expect(group.getByTestId('family-person').first()).toBeHidden();
  await unfold(group);
  await expect(group.getByTestId('family-person').first()).toBeVisible();
  await expectNoAxeViolations(page, '/dashboard/family with a group open');
});

test('@admin the menu and the dashboard count the cases of the review queue, and deletion requests apart', async ({ page }) => {
  await signInAs(page, 'admin');
  await page.goto('/admin/review');
  const all = seen(page.getByRole('link', { name: /^All waiting/ }));
  const waiting = Number((await all.innerText()).match(/\d+/)![0]);
  await openAdminMenu(page);
  const entry = page.getByTestId('admin-nav').filter({ visible: true }).getByRole('link', { name: /^Review requests/ }).filter({ visible: true });
  if (waiting > 0) await expect(entry).toHaveAccessibleName(new RegExp(`${waiting} open`));
  await expect(page.getByTestId('admin-nav').getByRole('link', { name: 'Archival records' })).toHaveCount(0);
  await page.goto('/admin');
  await expect(seen(page.getByTestId('review-queue-link'))).toContainText(String(waiting));
});

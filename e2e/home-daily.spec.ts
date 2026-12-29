/**
 * The home page's lineage, Sifu and student of the day (ADR 0107): the panel turns by itself, holds
 * and stops when asked, never starts under reduced motion, keeps its height, says how the picks are
 * drawn; the picks of the days before; and a member who leaves the draw. Fictional demo data (D20).
 */
import { expect, test } from '@playwright/test';

import { closeHelpers, giveOwnAddress, loadTestEnv } from './helpers/auth';
import { apiPost, freshAccount } from './helpers/plans';
import { expectNoAxeViolations } from './helpers/ui';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

const TURN_MS = 8_000;

test('@M13 the panel of the day turns by itself, holds under the pointer and stops at the visitor\'s own choice', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  const panel = page.getByTestId('home-daily');
  await expect(panel).toHaveAttribute('data-shown', 'sifu');
  await expect(panel.getByRole('button', { name: 'Pause the rotation' })).toBeVisible();
  const height = (await panel.boundingBox())!.height;
  await expect(async () => {
    await page.clock.runFor(TURN_MS);
    await expect(panel).toHaveAttribute('data-shown', 'student', { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await page.clock.runFor(TURN_MS);
  await expect(panel).toHaveAttribute('data-shown', 'lineage');
  await expect(page.getByTestId('home-daily-heading')).toHaveText('Lineage of the day');
  expect((await panel.boundingBox())!.height, 'nothing below it moves').toBe(height);

  // Focus inside holds it.
  await panel.getByTestId('home-line-explore').focus();
  await page.clock.runFor(2 * TURN_MS);
  await expect(panel).toHaveAttribute('data-shown', 'lineage');

  // A choice of one's own stops it for good.
  await panel.getByRole('button', { name: 'Student', exact: true }).click();
  await expect(panel).toHaveAttribute('data-shown', 'student');
  await page.getByRole('heading', { level: 1 }).click();
  await page.clock.runFor(3 * TURN_MS);
  await expect(panel).toHaveAttribute('data-shown', 'student');
  await expect(panel.getByRole('button', { name: 'Play the rotation' })).toBeVisible();
});

test('@M13 under reduced motion the panel stays still until it is played', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await page.goto('/');
  const panel = page.getByTestId('home-daily');
  await expect(panel.getByRole('button', { name: 'Play the rotation' })).toBeVisible();
  await page.clock.runFor(3 * TURN_MS);
  await expect(panel).toHaveAttribute('data-shown', 'sifu');
  // Played from the keyboard, it turns while the focus is still on the button.
  await panel.getByRole('button', { name: 'Play the rotation' }).press('Enter');
  await expect(panel.getByRole('button', { name: 'Pause the rotation' })).toBeFocused();
  await page.clock.runFor(TURN_MS);
  await expect(panel).toHaveAttribute('data-shown', 'student');
});

test('@M13 each pick leads to its record, the odds are written under the panel, and the days before follow', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const panel = page.getByTestId('home-daily');
  await expect(panel.getByRole('button', { name: 'Play the rotation' })).toBeVisible();
  for (const [tab, link, href] of [
    ['Lineage', 'home-line-explore', /^\/explore\?focus=.+&lineage=/],
    ['Student', 'home-daily-student', /^\/people\/demo-/],
    ['Sifu', 'home-daily-sifu', /^\/people\/demo-/],
  ] as const) {
    await panel.getByRole('button', { name: tab, exact: true }).click();
    await expect(panel.getByTestId(link)).toBeVisible();
    await expect(panel.getByTestId(link)).toHaveAttribute('href', href);
    // The two panels cross-fade: scanned once both are at rest, or the scan sees a half-hidden name.
    await panel.evaluate((el) => Promise.allSettled(el.getAnimations({ subtree: true }).map((x) => x.finished)));
    await expectNoAxeViolations(page, `/ with the ${tab} of the day`);
  }
  await page.getByTestId('home-daily-rule').locator('summary').click();
  await expect(page.getByTestId('home-daily-rule')).toContainText('three chances for every one on a free plan');
  await expect(page.getByTestId('home-daily-rule')).toContainText('two days a week are kept for free members');

  const earlier = page.getByTestId('home-earlier');
  await expect(earlier.getByRole('listitem')).toHaveCount(4);
  await expect(earlier.getByRole('link').first()).toHaveAttribute('href', /^\/people\/demo-/);
});

test('@M13 a photo is shown whole: the square its owner chose is never cut again', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByTestId('home-daily').getByRole('button', { name: 'Play the rotation' })).toBeVisible();
  for (const area of ['home-daily', 'home-earlier']) {
    const photos = page.getByTestId(area).locator('[data-person-photo]').filter({ visible: true });
    await expect(photos.first()).toBeVisible();
    const boxes = await photos.evaluateAll((all) =>
      all.map((img) => {
        const box = img.getBoundingClientRect();
        const frame = img.parentElement!.getBoundingClientRect();
        return { square: Math.abs(box.width - box.height) < 1, inside: box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1 };
      }),
    );
    for (const box of boxes) expect(box, area).toEqual({ square: true, inside: true });
  }
});

test('@M13 a member leaves the draw and joins it again on their profile page, on a free plan', async ({ page, context }) => {
  await giveOwnAddress(context);
  await freshAccount(page);
  const onboard = await apiPost(page, '/account/onboard', { primaryName: 'Demo Draw Pupil', showPublicly: false });
  expect(onboard.status(), await onboard.text()).toBe(200);
  await page.goto('/dashboard/profile');
  const section = page.getByTestId('profile-home-picks');
  await expect(section).toContainText('Your profile cannot be drawn yet');
  const box = section.getByTestId('profile-home-picks-join');
  await expect(box).toBeChecked();
  await box.uncheck();
  const save = section.getByTestId('profile-home-picks-save');
  expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await save.click();
  await expect(page.getByTestId('profile-home-picks-notice')).toContainText('You have left the daily draw.');
  await expect(box).not.toBeChecked();
  await expectNoAxeViolations(page, '/dashboard/profile with the daily draw');
  await box.check();
  await save.click();
  await expect(page.getByTestId('profile-home-picks-notice')).toHaveText('You are in the daily draw.');
});

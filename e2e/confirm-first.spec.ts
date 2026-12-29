/**
 * The window that asks before what cannot be undone (docs/adr/0108-confirm-first.md), on the request
 * to delete one's account: it names the action, starts on the button that changes nothing, and only
 * its second button sends the form. "Go back", Escape, Enter and the browser's Back change nothing.
 * Every other form with the window is confirmed in its own spec (helpers/confirm.ts).
 */

import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';

import { getDb } from '../src/server/db';
import { BASE_URL, closeHelpers, createConfirmedAccount, giveOwnAddress, loadTestEnv, userIdOf } from './helpers/auth';
import { confirmYes } from './helpers/confirm';
import { expectNoAxeViolations, switchColorScheme } from './helpers/ui';
import { THEMES } from './routes';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

test.beforeEach(async ({ context }) => {
  await giveOwnAddress(context);
});

const TITLE = 'Ask for your account to be deleted?';

const requests = async (userId: string) =>
  (await getDb().execute(sql`SELECT 1 FROM review_case WHERE kind = 'deletion_request' AND opened_by_user_id = ${userId}::uuid`)).rows.length;

/** Presses the page's own button and waits for the question. */
async function openQuestion(page: Page) {
  await page.getByRole('button', { name: 'Request account deletion' }).click();
  const dialog = page.getByRole('dialog', { name: TITLE });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('deleting the account asks first, and only the second button sends the request', async ({ page }) => {
  const userId = (await userIdOf((await createConfirmedAccount(page, 'confirm-first')).email))!;
  await page.goto('/account/privacy');

  // Nothing to confirm while the box is not ticked: the form says so, without a window.
  await page.getByRole('button', { name: 'Request account deletion' }).click();
  await expect(page.getByText('Tick this box to confirm that you want your account deleted.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel(/I want my account deleted/).check();

  const dialog = await openQuestion(page);
  await expect(dialog).toContainText('this cannot be undone');
  await expect(dialog.getByTestId('confirm-no')).toBeFocused();
  for (const button of ['confirm-no', 'confirm-yes']) expect((await dialog.getByTestId(button).boundingBox())!.height, button).toBeGreaterThanOrEqual(44);
  for (const theme of THEMES) {
    await switchColorScheme(page, theme);
    await expectNoAxeViolations(page, `the question before an account is deleted (${theme})`);
  }

  // Enter on the focused button, Escape and the browser's Back all leave everything as it was.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await openQuestion(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await openQuestion(page);
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(`${BASE_URL}/account/privacy`);
  expect(await requests(userId)).toBe(0);

  await openQuestion(page);
  await confirmYes(page, TITLE);
  await expect(page.getByRole('status').filter({ hasText: 'Your request is sent.' })).toBeVisible();
  expect(await requests(userId)).toBe(1);
});

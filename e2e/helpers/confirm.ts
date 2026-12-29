// The window that asks first (docs/adr/0108-confirm-first.md): presses its second button.

import { expect, type Page } from '@playwright/test';

/** Confirms the open question; `title` when the test also checks which one it is. */
export async function confirmYes(page: Page, title?: string) {
  const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('confirm-yes') });
  await expect(dialog).toBeVisible();
  if (title) await expect(dialog.getByRole('heading', { name: title })).toBeVisible();
  await dialog.getByTestId('confirm-yes').click();
}

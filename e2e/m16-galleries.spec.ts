/**
 * Milestone M16: galleries (docs/adr/0019-galleries.md), the specs that write. A new account adds
 * a photo with the keyboard on /dashboard/photos, captions it, meets its Free Student limit (the upgrade prompt,
 * only there) and removes it; a Sifu adds a logo and a room photo to their school, whose public
 * page then shows them, and no served rendition carries the photo's GPS position. axe runs on both
 * management pages, in both themes. The viewer of a seeded gallery, which writes nothing, is
 * e2e/m16-gallery-viewer.spec.ts (desktop and phone projects). Every image is
 * generated here: a flat colour, nothing of a real person.
 *
 * The school becomes public and a new public profile is made, which changes pages other specs and
 * the visual regression compare, so the spec runs in the `exclusive` project, in a Playwright run of
 * its own after the others (e2e/projects.ts, PUBLIC_WRITE_SPECS).
 */

import { expect, test, type Page } from '@playwright/test';

import { jpegWithGps, plainImage } from '../src/server/storage/test-images';
import { closeHelpers, giveOwnAddress, loadTestEnv, signInAs } from './helpers/auth';
import { confirmYes } from './helpers/confirm';
import { apiPost, freshAccount } from './helpers/plans';
import { approveListing, freshContext, pendingListing, signedIn } from './helpers/schools';
import { expectNoAxeViolations, switchColorScheme } from './helpers/ui';
import { THEMES } from './routes';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

test.beforeEach(async ({ context }) => {
  await giveOwnAddress(context);
});

/** Moves the focus with Tab until the focused element has `testId` (at most `max` steps). */
async function tabTo(page: Page, testId: string, max = 120) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((id) => document.activeElement?.getAttribute('data-testid') === id, testId)) return;
  }
  throw new Error(`Tab never reached ${testId}`);
}

test('@M16 an owner adds a photo with the keyboard, captions it, meets the Free Student limit (the profile photo only, ADR 0044), and removes it', async ({ page }) => {
  test.setTimeout(120_000);
  await freshAccount(page, { name: 'Demo Gallery Owner' });
  await page.goto('/dashboard/photos');
  await expect(page.getByRole('heading', { level: 1, name: 'Your photos' })).toBeVisible();
  await expect(page.getByTestId('gallery-manager-allowance')).toHaveText('Free Student includes your profile photo only. It is free and never counts.');
  await expect(page.getByTestId('upgrade-prompt')).toHaveCount(0);
  for (const theme of THEMES) {
    await switchColorScheme(page, theme);
    await expectNoAxeViolations(page, `dashboard photos, empty (${theme})`);
  }

  // Keyboard only: Tab to the picker, Enter opens the system file chooser.
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  // Listening starts before the Tabs: Playwright turns it on in the browser a moment later, and a
  // chooser that opens before that is cancelled unseen.
  const chooser = page.waitForEvent('filechooser');
  await tabTo(page, 'gallery-input');
  const label = page.getByTestId('gallery-manager').locator('label', { hasText: 'Add photo' });
  await expect(label).toHaveCSS('outline-style', 'solid');
  expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await (await chooser).setFiles({ name: 'demo-photo.png', mimeType: 'image/png', buffer: Buffer.from(await plainImage('png', 400, 300)) });
  // The first photo becomes the profile photo: its visible part is chosen first (ADR 0103).
  await page.getByTestId('crop-save').click();
  await expect(page.getByTestId('gallery-status')).toHaveText('Photo added.');
  await expect(page.getByTestId('gallery-item')).toHaveCount(1);
  await expect(page.getByTestId('gallery-item-state')).toHaveText('Photo 1 of 1 · Profile photo');

  // At the real limit (Free Student has no gallery besides the profile photo, which never counts):
  // the line says so in words, the upgrade prompt appears, and the same button changes that photo.
  await expect(page.getByTestId('gallery-manager-allowance')).toHaveText('Free Student includes your profile photo only. It is free and never counts.');
  await expect(page.getByTestId('upgrade-prompt')).toBeVisible();
  await expect(page.getByTestId('gallery-manager').locator('label', { hasText: 'Replace profile photo' })).toBeVisible();
  const before = (await page.getByTestId('gallery-item').locator('img').getAttribute('src'))!;
  await page.getByTestId('gallery-input').setInputFiles({ name: 'demo-photo-2.png', mimeType: 'image/png', buffer: Buffer.from(await plainImage('png', 300, 400)) });
  await page.getByTestId('crop-save').click();
  await expect(page.getByTestId('gallery-status')).toHaveText('Profile photo changed.');
  await expect(page.getByTestId('gallery-item')).toHaveCount(1);
  await expect(page.getByTestId('gallery-item').locator('img')).not.toHaveAttribute('src', before);

  // The caption: the photo's alt text everywhere.
  await page.getByTestId('gallery-caption').fill('Demo morning class');
  await page.getByTestId('gallery-caption-save').click();
  await expect(page.getByTestId('gallery-status')).toHaveText('Caption saved.');
  for (const theme of THEMES) {
    await switchColorScheme(page, theme);
    await expectNoAxeViolations(page, `dashboard photos, at the limit (${theme})`);
  }

  // The profile shows it, with the alt text from the caption.
  await page.getByTestId('gallery-profile-link').click();
  const grid = page.getByTestId('profile-gallery').getByTestId('gallery-grid');
  await expect(grid.locator('img')).toHaveAttribute('alt', 'Demo morning class');
  await expect(page.getByTestId('gallery-allowance')).toContainText('profile photo only');

  // Removed: the gallery is empty and the picker free again.
  await page.goto('/dashboard/photos');
  // Asked first: the photo is removed only by the second button.
  await page.getByTestId('gallery-remove').click();
  await expect(page.getByTestId('gallery-item')).toHaveCount(1);
  await confirmYes(page, 'Remove the photo?');
  await expect(page.getByTestId('gallery-status')).toHaveText('Photo removed. You have no profile photo now.');
  await expect(page.getByTestId('gallery-item')).toHaveCount(0);
  await expect(page.getByTestId('upgrade-prompt')).toHaveCount(0);
  await expect(page.getByTestId('gallery-input')).not.toHaveAttribute('aria-disabled', 'true');
});

test('@M16 the owner makes another photo of the gallery the profile photo and chooses its visible part (ADR 0103)', async ({ page }) => {
  await signInAs(page, 'demo-pro-sifu-8');
  await page.goto('/dashboard/photos');
  const items = page.getByTestId('gallery-item');
  const profile = items.filter({ has: page.getByTestId('gallery-adjust') });
  const first = (await profile.getAttribute('data-photo'))!;
  const other = items.filter({ has: page.getByTestId('gallery-make-profile') }).first();
  const second = (await other.getAttribute('data-photo'))!;
  for (const id of [second, first]) {
    const item = page.locator(`[data-testid="gallery-item"][data-photo="${id}"]`);
    await item.getByTestId('gallery-make-profile').click();
    await page.getByTestId('crop-save').click();
    await expect(page.getByTestId('gallery-status')).toHaveText('Profile photo changed.');
    await expect(item.getByTestId('gallery-adjust')).toBeVisible();
  }
});

test('@M16 a Sifu adds a logo and a room photo to their school; the public page shows them and no rendition carries a GPS position', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const admin = await signedIn(browser, 'admin');
  try {
    const { school } = await pendingListing(page, admin.page);
    await page.goto(`/dashboard/schools/${school.id}/photos`);
    await expect(page.getByRole('heading', { level: 1, name: 'Logo and photos' })).toBeVisible();
    await expect(page.getByTestId('school-rooms-count')).toHaveText('0 of 12 photos.');
    for (const theme of THEMES) {
      await switchColorScheme(page, theme);
      await expectNoAxeViolations(page, `school photos, empty (${theme})`);
    }

    await page.getByTestId('school-logo-input').setInputFiles({ name: 'demo-logo.png', mimeType: 'image/png', buffer: Buffer.from(await plainImage('png', 300, 120)) });
    await expect(page.getByTestId('school-photos-status')).toHaveText('Logo added.');
    await expect(page.getByTestId('school-logo-preview')).toBeVisible();
    await page.getByTestId('school-room-input').setInputFiles({ name: 'demo-room.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await jpegWithGps(640, 480)) });
    await expect(page.getByTestId('school-photos-status')).toHaveText('Photo added.');
    await expect(page.getByTestId('school-rooms-count')).toHaveText('1 of 12 photos.');
    await page.getByTestId('school-room-item').getByTestId('gallery-caption').fill('Demo training room');
    await page.getByTestId('school-room-item').getByTestId('gallery-caption-save').click();
    await expect(page.getByTestId('school-photos-status')).toHaveText('Caption saved.');
    for (const theme of THEMES) {
      await switchColorScheme(page, theme);
      await expectNoAxeViolations(page, `school photos, with a logo and a room (${theme})`);
    }

    // Listed: an anonymous visitor sees the logo and the room photo on the public page.
    await approveListing(admin.page, school.id);
    const visitor = await freshContext(browser);
    try {
      await visitor.page.goto(`/schools/${school.slug}`);
      await expect(visitor.page.getByTestId('school-logo')).toBeVisible();
      const room = visitor.page.getByTestId('school-gallery-grid').locator('img');
      await expect(room).toHaveAttribute('alt', 'Demo training room');
      const link = (await visitor.page.getByTestId('school-gallery-grid').locator('a').getAttribute('href'))!;
      const sources = [link, (await room.getAttribute('src'))!, (await visitor.page.getByTestId('school-logo').getAttribute('src'))!];
      for (const src of sources) {
        expect(src).toMatch(/^\/api\/school-photos\/[0-9a-f-]{36}\/[0-9a-f]{16}\/(96|512|full)\.webp$/);
        const served = await visitor.page.request.get(src);
        expect(served.status()).toBe(200);
        expect(served.headers()['content-type']).toBe('image/webp');
        const bytes = await served.body();
        expect(bytes.includes(Buffer.from('GPS'))).toBe(false);
        expect(bytes.includes(Buffer.from('Exif'))).toBe(false);
      }
      // The page itself names no exact position either (city-only or exact, never the photo's).
      expect(await visitor.page.content()).not.toContain('GPS');
    } finally {
      await visitor.context.close();
    }

    // The owner removes the room photo again; the count says so.
    const removed = await apiPost(page, '/schools/photos/remove', { photoId: (await page.getByTestId('school-room-item').getAttribute('data-photo'))! });
    expect(removed.status(), await removed.text()).toBe(200);
  } finally {
    await admin.context.close();
  }
});

/**
 * Milestone M11, review fixes of the finder and the school form (screens-3, screens-7, screens-9,
 * screens-10, screens-11): the phone's map view with large text, a distance chosen without a place,
 * the list's selected row and the form's checkboxes in forced colours, and the focus around "Drop
 * the pin on a map". The pages run on the project's own device (the phone checks on
 * mobile-chromium; WebKit only in CI).
 *
 * Read only: nothing is saved, and the Sifus are new `demo-e2e-…@example.test` accounts with
 * private profiles and fictional `Demo …` names (D20), so nothing public changes and the spec runs
 * in the ordinary run, not with PUBLIC_WRITE_SPECS.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';

import { closeHelpers, giveOwnAddress, loadTestEnv } from './helpers/auth';
import { letters } from './helpers/evidence';
import { freshAccount } from './helpers/plans';
import { mapSettled, visible } from './helpers/schools';
import { chooseCity, expectNoAxeViolations } from './helpers/ui';
import { THEMES } from './routes';
import { openFilters } from './helpers/phone-layout';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

test.beforeEach(async ({ context }) => {
  // Rate limits are per client address: each test is its own client.
  await giveOwnAddress(context);
});

const finderSearch = (page: Page) => page.getByRole('search', { name: 'Find a school' });

/** The page is narrower than the finder's two-column layout (1024 px): the phone's map view. */
const narrow = (page: Page) => page.evaluate(() => !matchMedia('(min-width: 64rem)').matches);

// --- Geometry ----------------------------------------------------------------------------------

type Box = { x: number; y: number; width: number; height: number };

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const inside = (inner: Box, outer: Box) =>
  inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;

/** After scrolling it into view, the control itself is what a tap at its centre reaches (nothing covers it). */
async function reachable(control: Locator): Promise<boolean> {
  await control.scrollIntoViewIfNeeded();
  return control.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });
}

/** The selected option of a <select> and whether its text fits the select's text box (not cut). */
function selectText(select: Locator) {
  return select.evaluate((el: HTMLSelectElement) => {
    const style = getComputedStyle(el);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const text = el.options[el.selectedIndex]?.text ?? '';
    const room = el.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
    return { text, fits: context.measureText(text).width <= room };
  });
}

// --- Pixels ------------------------------------------------------------------------------------

type Rgb = [number, number, number];

/** The pixels of a screenshot (PNG), decoded by the page's own canvas. */
async function pixels(page: Page, png: Buffer): Promise<{ width: number; height: number; rgb: Rgb[] }> {
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, image.width, image.height).data;
    const rgb: [number, number, number][] = [];
    for (let i = 0; i < data.length; i += 4) rgb.push([data[i]!, data[i + 1]!, data[i + 2]!]);
    return { width: image.width, height: image.height, rgb };
  }, png.toString('base64'));
}

const distance = (a: Rgb, b: Rgb) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const mean = (list: Rgb[]): Rgb => [0, 1, 2].map((i) => list.reduce((sum, p) => sum + p[i]!, 0) / list.length) as Rgb;

/** The most common colour of a screenshot: its ground (Canvas, in forced colours). */
function ground(list: Rgb[]): Rgb {
  const counts = new Map<string, number>();
  for (const p of list) counts.set(p.join(','), (counts.get(p.join(',')) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]![0].split(',').map(Number) as Rgb;
}

/** The mean colour of a strip of the page (CSS px, in the viewport). */
async function stripColour(page: Page, clip: Box): Promise<Rgb> {
  return mean((await pixels(page, await page.screenshot({ clip, scale: 'css' }))).rgb);
}

/** How far a row's 4 px left edge is from the ground just inside it: a bar is far, no bar is near. */
async function leftBar(page: Page, row: Locator): Promise<number> {
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  const band = { y: Math.round(box.y + 8), height: Math.max(4, Math.round(box.height - 16)) };
  const edge = await stripColour(page, { x: Math.round(box.x), width: 4, ...band });
  const ground = await stripColour(page, { x: Math.round(box.x) + 6, width: 4, ...band });
  return distance(edge, ground);
}

// --- The tests ---------------------------------------------------------------------------------

test('@M11 with text at 150% and 200% the map view of /schools keeps every filter readable and reachable, and the map and its summary clear of them', async ({ page }) => {
  for (const size of ['150%', '200%']) {
    const tab = await page.context().newPage();
    try {
      // As a phone's text-size setting does: before the first layout (src/app/layout.tsx keeps
      // text-size-adjust at 100%, so the page's own size is the one that grows).
      await tab.addInitScript((value) => document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('font-size', value)), size);
      await tab.goto('/schools?near=Sofia&radius=50');
      await mapSettled(tab);
      const form = finderSearch(tab);
      const at = `at ${size} text`;
      // Every control is reachable: scrolled into view, nothing covers it. First the row's (the
      // Filters panel folded); then, ADR 0053, Distance and Lineage, which are behind the Filters
      // button below 1024 px: opened for their checks, folded again for the checks of the map.
      const rowControls: [string, Locator][] = [
        ['Map', visible(tab.getByTestId('view-map'))],
        ['List', visible(tab.getByTestId('view-list'))],
        ['Near', form.getByLabel('Near')],
        ['Search', visible(form.getByRole('button', { name: 'Search' }))],
      ];
      for (const [name, control] of rowControls) {
        expect(await reachable(control), `"${name}" is reachable and uncovered ${at}`).toBe(true);
      }
      await openFilters(form);

      // Each select shows its whole value, under a label that is shown (not for screen readers only).
      for (const name of ['Distance', 'Lineage']) {
        const select = form.getByLabel(name);
        const shown = await selectText(select);
        expect(shown.fits, `${name} ("${shown.text}") is not cut ${at}`).toBe(true);
        const label = (await form.locator('label', { hasText: name }).boundingBox())!;
        expect(label.width > 20 && label.height > 10, `the label "${name}" is shown ${at}`).toBe(true);
        expect(await reachable(select), `"${name}" is reachable and uncovered ${at}`).toBe(true);
      }

      const filtersButton = form.getByTestId('filters').locator(':scope > summary');
      if (await filtersButton.isVisible()) {
        expect(await reachable(filtersButton), `"Filters" is reachable and uncovered ${at}`).toBe(true);
        await filtersButton.click();
        await expect(form.getByLabel('Distance')).toBeHidden();
      }
      // The open Filters panel lies over the map, the summary button with it (the reader opened it);
      // folded, the summary button is reachable and uncovered.
      if (await narrow(tab)) {
        expect(await reachable(tab.getByTestId('show-list')), `"Show the list" is reachable and uncovered ${at}`).toBe(true);
      }

      // The map keeps a usable height; the page never scrolls sideways.
      const frame = (await tab.getByTestId('school-map-frame').boundingBox())!;
      expect(frame.height, `the map's height ${at}`).toBeGreaterThanOrEqual(200);
      const sideways = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways, `sideways scroll ${at}`).toBeLessThanOrEqual(0);

      // On the phone: the summary that opens the list stays on the map, clear of the filters, with
      // "Show the list" in it whole.
      if (await narrow(tab)) {
        const showList = tab.getByTestId('show-list');
        await showList.scrollIntoViewIfNeeded();
        const button = (await showList.boundingBox())!;
        const map = (await tab.getByTestId('school-map-frame').boundingBox())!;
        expect(inside(button, map), `the summary button lies within the map ${at}`).toBe(true);
        expect(inside((await showList.getByText('Show the list').boundingBox())!, button), `"Show the list" is whole ${at}`).toBe(true);
        for (const [name, control] of [['Near', form.getByLabel('Near')], ['Filters', filtersButton]] as const) {
          expect(overlaps(button, (await control.boundingBox())!), `the summary button is clear of ${name} ${at}`).toBe(false);
        }
        await expect(showList).toContainText('1 school within 50 km of Sofia');
      }
    } finally {
      await tab.close();
    }
  }
});

test('@M11 a distance chosen without a place says that it limits nothing, in the list and the map view', async ({ page }) => {
  const note = page.getByTestId('distance-unused');
  for (const view of ['list', 'map'] as const) {
    await page.goto(view === 'list' ? '/schools?view=list' : '/schools');
    await expect(note).toHaveCount(0);
    const form = finderSearch(page);
    await expect(form.getByLabel('Near')).toHaveValue('');
    await openFilters(form);
    await form.getByLabel('Distance').selectOption('10');
    await visible(form.getByRole('button', { name: 'Search' })).click();
    await page.waitForURL(/radius=10/);
    // Said in words (never by colour alone), and the select points to it.
    await expect(note).toBeVisible();
    await expect(note).toHaveAttribute('role', 'status');
    await expect(note).toHaveText('The distance needs a place to measure from: enter a city or town in “Near”. Until then the schools are not limited by distance.');
    await expect(form.getByLabel('Distance')).toHaveAccessibleDescription(/The distance needs a place to measure from/);
    if (view === 'list') await expect(page.getByTestId('school-summary')).not.toContainText('within');

    // With a place the distance applies and the note goes.
    await form.getByLabel('Near').fill('Sofia');
    await visible(form.getByRole('button', { name: 'Search' })).click();
    await page.waitForURL(/near=Sofia/);
    await expect(note).toHaveCount(0);
    await expect(form.getByLabel('Distance')).not.toHaveAttribute('aria-describedby', /.+/);
    if (view === 'list') await expect(page.getByTestId('school-summary')).toContainText('within 10 km of Sofia');
    else await expect(page.getByTestId(await narrow(page) ? 'show-list' : 'school-summary')).toContainText('within 10 km of Sofia');
  }
});

test('@M11 in forced colours only the selected school of the list has the bar beside it', async ({ page }) => {
  // The list view: nothing is selected, so no row has a bar.
  await page.goto('/schools?view=list');
  const rows = visible(page.getByTestId('school-row'));
  expect(await rows.count()).toBeGreaterThan(2);
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme, forcedColors: 'active' });
    for (let i = 0; i < 3; i += 1) {
      expect(await leftBar(page, rows.nth(i)), `${theme}, forced colours: row ${i + 1} of the list view has no bar`).toBeLessThan(40);
    }
  }
  await page.emulateMedia({ forcedColors: 'none' });

  // The list beside the map (from 1024 px): "Show on the map" selects a school; its row alone has the bar.
  if (await narrow(page)) await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/schools');
  await mapSettled(page);
  const aside = page.locator('aside[aria-labelledby="school-list-heading"]');
  const sofia = aside.locator('[data-testid="school-row"][data-slug="demo-school-sofia"]');
  await sofia.getByTestId('show-on-map').click();
  await expect(sofia).toHaveAttribute('data-selected', 'true');
  const others = aside.locator('[data-testid="school-row"]:not([data-selected])');
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme, forcedColors: 'active' });
    expect(await leftBar(page, sofia), `${theme}, forced colours: the selected row has its bar`).toBeGreaterThan(100);
    for (let i = 0; i < 2; i += 1) {
      expect(await leftBar(page, others.nth(i)), `${theme}, forced colours: an unselected row beside the map has no bar`).toBeLessThan(40);
    }
  }
  await page.emulateMedia({ forcedColors: 'none' });
});

test('@M11 "Show on the map" in the list zooms in to the school, never out', async ({ page }) => {
  if (await narrow(page)) await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/schools');
  const map = await mapSettled(page);
  const aside = page.locator('aside[aria-labelledby="school-list-heading"]');
  /** The map's zoom is `z`: the view the finder writes into the address (at most every 500 ms) once it settles. */
  const zoomIs = (z: number) => expect.poll(() => Math.round(Number(new URL(page.url()).searchParams.get('z')) * 10) / 10, { timeout: 5_000 }).toBe(z);
  /** Presses "Show on the map" and waits until the map has stopped with the school's pin in its middle. */
  const show = async (slug: string) => {
    await aside.locator(`[data-testid="school-row"][data-slug="${slug}"]`).getByTestId('show-on-map').click();
    await expect(async () => {
      await expect(map).toHaveAttribute('data-moving', 'false', { timeout: 100 });
      const frame = (await map.boundingBox())!;
      const pin = (await page.locator(`[data-testid="school-marker"][data-slug="${slug}"]`).boundingBox())!;
      expect(Math.abs(pin.x + pin.width / 2 - (frame.x + frame.width / 2)), `${slug} is in the middle of the map`).toBeLessThan(4);
    }).toPass({ timeout: 10_000 });
  };

  // A city-only school: its city (its public point is the city's centre, so no closer).
  await show('demo-school-city-only');
  await zoomIs(10);
  // An exact location: its streets.
  await show('demo-school-new-york');
  await zoomIs(14);
  // Already closer than a city: the map moves to the city-only school without zooming out.
  await show('demo-school-city-only');
  await zoomIs(14);
});

test('@M11 in forced colours a checked box of the school form looks checked, and an unchecked one does not', async ({ page }) => {
  await freshAccount(page, { name: `Demo Checkbox Sifu ${letters()}`, sifu: true });
  await page.goto('/dashboard/schools/new');
  // A Free Sifu is told before filling the form in that the school stays a draft (ADR 0105).
  await expect(visible(page.getByTestId('school-draft-only'))).toContainText('Professional Sifu');
  const form = visible(page.getByTestId('school-form'));
  const checked = form.getByRole('checkbox', { name: 'Siu Nim Tao' });
  const unchecked = form.getByRole('checkbox', { name: 'Chum Kiu' });
  await checked.check();
  await expect(unchecked).not.toBeChecked();

  /** The share of the box's inner area (inside its 2 px border) drawn clearly apart from the ground. */
  const inked = async (box: Locator) => {
    const label = box.locator('xpath=ancestor::label[1]');
    await label.scrollIntoViewIfNeeded();
    const base = ground((await pixels(page, await label.screenshot({ scale: 'css' }))).rgb);
    const shot = await pixels(page, await box.locator('xpath=..').screenshot({ scale: 'css' }));
    const inner = shot.rgb.filter((_, i) => {
      const x = i % shot.width;
      const y = Math.floor(i / shot.width);
      return x >= 4 && y >= 4 && x < shot.width - 4 && y < shot.height - 4;
    });
    return inner.filter((p) => distance(p, base) > 96).length / inner.length;
  };
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme, forcedColors: 'active' });
    // The system draws the box (and its tick); the ink tick of the normal look steps aside.
    expect(await checked.evaluate((el) => getComputedStyle(el).appearance), `${theme}, forced colours: the system draws the box`).toBe('auto');
    await expect(checked.locator('xpath=following-sibling::*[1]')).toBeHidden();
    const [on, off] = [await inked(checked), await inked(unchecked)];
    expect(on, `${theme}, forced colours: the checked box shows its mark`).toBeGreaterThan(0.15);
    expect(off, `${theme}, forced colours: the unchecked box is empty`).toBeLessThan(0.05);
  }
  await page.emulateMedia({ forcedColors: 'none' });
});

test('@M11 "Drop the pin on a map" takes the focus into the map, "Hide the map" brings it back, and the controls leave the dropped pin in view', async ({ page }) => {
  await freshAccount(page, { name: `Demo Pin Sifu ${letters()}`, sifu: true });
  await page.goto('/dashboard/schools/new');
  const form = visible(page.getByTestId('school-form'));
  await chooseCity(form, 'Leip', 'Leipzig, DE');
  const dropPin = form.getByTestId('drop-pin');
  const panel = form.getByTestId('pin-picker-panel');

  // By keyboard: the focus goes into the map's panel (not to the page), then "Hide the map".
  await dropPin.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeFocused();
  await expect(panel).toHaveAccessibleName('Tap or click the map where the school is: the latitude and longitude fill in.');
  await expect(form.getByTestId('pin-picker')).toBeVisible();
  await page.keyboard.press('Tab');
  const hide = form.getByRole('button', { name: 'Hide the map' });
  await expect(hide).toBeFocused();
  const target = (await hide.boundingBox())!;
  if (await narrow(page)) expect(target.height, 'a 44 px touch target').toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(form.getByTestId('pin-picker')).toHaveCount(0);
  await expect(dropPin).toBeFocused();

  // Open again; a pin dropped near the top right corner is covered by no map control.
  await page.keyboard.press('Enter');
  await expect(panel).toBeFocused();
  const picker = form.getByTestId('pin-picker');
  await expect(picker.locator('.maplibregl-ctrl-attrib-inner')).not.toBeEmpty();
  const canvas = picker.locator('canvas.maplibregl-canvas');
  const area = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: area.width - 130, y: 60 } });
  await expect(form.getByLabel('Latitude', { exact: true })).not.toHaveValue('');
  const pin = picker.locator('.maplibregl-marker');
  await expect(pin).toBeVisible();
  const pinBox = (await pin.boundingBox())!;
  for (const control of await picker.locator('.maplibregl-ctrl').all()) {
    const box = await control.boundingBox();
    if (box && box.width > 0) expect(overlaps(pinBox, box), `the pin is clear of ${await control.getAttribute('class')}`).toBe(false);
  }
  await expectNoAxeViolations(page, 'the school form with the pin map open');
});

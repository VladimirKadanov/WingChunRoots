/**
 * Role replay 2026-11-25, P3-4 and P3-6: the home page has one search box and "Coming up" (the
 * next three public events), and from ADR 0107 one way each to the schools, lineages and library; the explorer's start page
 * has the search on top and its lineages as cards with the root and the size. Fictional demo data
 * only (D20).
 */
import { expect, test } from '@playwright/test';

import { expectNoAxeViolations } from './helpers/ui';

test('@nav the home page has one search box, the next three events and the ways to the schools, the lineages and the library (P3-4, ADR 0107)', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-home-search]').filter({ visible: true })).toHaveCount(1);

  // While the section streams in, React briefly holds both the fallback (loading) and the content
  // (shown) in the page: wait for the fallback to go before reading the one section.
  await expect(page.locator('[data-testid="home-coming-up"][data-state="loading"]')).toHaveCount(0);
  const comingUp = page.getByTestId('home-coming-up');
  await expect(comingUp).toHaveAttribute('data-state', 'shown');
  await expect(comingUp.getByRole('heading', { name: 'Coming up' })).toBeVisible();
  const rows = comingUp.getByTestId('event-row');
  await expect(rows).toHaveCount(3);
  // Soonest first, and only upcoming ones.
  for (const row of await rows.all()) await expect(row).not.toHaveAttribute('data-slug', 'demo-past-seminar-athens');
  await expect(comingUp.getByRole('link', { name: 'All events' })).toHaveAttribute('href', '/events');

  for (const [id, href] of [['home-hero-schools', '/schools'], ['home-explore', '/explore'], ['home-library', '/library']] as const) {
    await expect(page.getByTestId(id).filter({ visible: true })).toHaveAttribute('href', href);
  }
});

test('@nav the home page passes axe with the new start section', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-testid="home-coming-up"][data-state="loading"]')).toHaveCount(0);
  await expect(page.getByTestId('home-coming-up')).toHaveAttribute('data-state', 'shown');
  await expectNoAxeViolations(page, '/ (start here with Coming up)');
});

test('@nav the explorer starts with a search and the lineages as cards with root and size (P3-6)', async ({ page }) => {
  await page.goto('/explore');
  const main = page.getByRole('main');
  const cards = main.getByTestId('explore-lineage');
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) {
    await expect(card.getByRole('heading', { level: 3 })).toHaveText(/^Demo Lineage [A-C]$/);
    await expect(card.locator('a[href^="/people/"]')).toHaveAttribute('href', /^\/people\/demo-[a-z0-9-]+$/);
    await expect(card.getByTestId('explore-lineage-size')).toHaveText(/^\d[\d,]* (person|people) on the public record$/);
    await expect(card.getByRole('link', { name: /^Explore Demo Lineage [A-C]$/ })).toHaveAttribute('href', /^\/explore\?focus=.+&lineage=.+$/);
  }

  // A lineage by its name opens the explorer at its root; a person by name opens it around them.
  const search = main.getByRole('search', { name: 'Search the lineages' });
  await search.getByLabel('A person or a lineage').fill('Demo Lineage B');
  await search.getByRole('button', { name: 'Search' }).click();
  await page.waitForURL((url) => url.pathname === '/explore' && url.searchParams.get('q') === 'Demo Lineage B');
  const results = main.getByTestId('explore-search-results');
  await expect(results).toHaveAttribute('data-state', 'shown');
  await expect(results.locator('[data-kind="lineage"]').first().getByRole('link')).toHaveAttribute('href', /^\/explore\?focus=.+&lineage=.+$/);
  await expectNoAxeViolations(page, '/explore?q= (results)');

  await search.getByLabel('A person or a lineage').fill('zzzz-nobody');
  await search.getByRole('button', { name: 'Search' }).click();
  await expect(results).toHaveAttribute('data-state', 'none');
});

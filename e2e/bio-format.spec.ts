// Biography formatting (ADR 0097): the public profile keeps the paragraphs and line breaks of a
// biography and shows its simple marks (headings, bold, italic, lists, http(s) links); anything
// else, HTML and javascript: links included, stays plain text.

import { expect, test } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { getDb } from '../src/server/db';
import { closeHelpers, loadTestEnv } from './helpers/auth';
import { apiPost, freshAccount } from './helpers/plans';

test.beforeAll(() => loadTestEnv());
test.afterAll(closeHelpers);

const BIO = [
  'A fictional practitioner of the demo data. The profile is invented for the end-to-end tests and names nobody real.',
  'Trained **every evening** in a *made-up* hall.',
  '',
  '## Teachers',
  '- Demo Teacher One',
  '- Demo Teacher Two',
  '',
  'More on [the demo site](https://example.test/demo) and [not a link](javascript:alert(1)).',
  '<b>not bold</b>',
].join('\n');

test('@M04 a public biography keeps its paragraphs, line breaks and simple marks, and nothing else', async ({ page }) => {
  // Letters only: a name in Latin letters takes no digits.
  const tag = Date.now().toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[Number(d)]!);
  const name = `Demo Inkbrush ${tag.charAt(0).toUpperCase()}${tag.slice(1)}`;
  const { userId } = await freshAccount(page, { name });
  const saved = await apiPost(page, '/profile/update', {
    names: [{ kind: 'name', value: name, script: 'Latn', lang: 'und-Latn', romanization: null, isPrimary: true }],
    bio: { body: BIO, lang: 'en' },
    showPublicly: true,
  });
  expect(saved.status(), await saved.text()).toBe(200);
  const own = await getDb().execute<{ slug: string }>(sql`SELECT slug FROM person WHERE claimed_by_user_id = ${userId} AND deleted_at IS NULL`);
  await page.goto(`/people/${own.rows[0]!.slug}`);

  const about = page.locator('section[aria-labelledby="about-heading"]');
  // Longer than the preview: opened with "Read all".
  await about.getByText('Read all').click();
  const bio = about.getByTestId('bio-text');
  await expect(bio).toBeVisible();
  const first = bio.locator('p').first();
  await expect(first.locator('br')).toHaveCount(1);
  await expect(first.locator('strong')).toHaveText('every evening');
  await expect(first.locator('em')).toHaveText('made-up');
  await expect(bio.getByRole('heading', { level: 3, name: 'Teachers' })).toBeVisible();
  await expect(bio.getByRole('listitem')).toHaveText(['Demo Teacher One', 'Demo Teacher Two']);
  const link = bio.getByRole('link', { name: 'the demo site' });
  await expect(link).toHaveAttribute('href', 'https://example.test/demo');
  await expect(link).toHaveAttribute('rel', /nofollow/);
  // Only that one link; the javascript: one and the HTML stay as typed.
  await expect(bio.getByRole('link')).toHaveCount(1);
  await expect(bio).toContainText('[not a link](javascript:alert(1))');
  await expect(bio).toContainText('<b>not bold</b>');
  await expect(bio.locator('b')).toHaveCount(0);
  // The three-line preview is the plain words, without the marks.
  await about.getByText('Show less').click();
  await expect(about.locator('p[aria-hidden="true"]')).toContainText('Trained every evening in a made-up hall. Teachers Demo Teacher One;');
});

// A paste from Word: the clipboard's HTML (Word's own list paragraphs, <b>, <i>, a heading and a
// link) becomes the marks in the field; a script in it is never run or kept.
const WORD_HTML = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body>
<h1>Early years</h1>
<p class=MsoNormal>Trained <b>every evening</b> in a <i>made-up</i> hall.<o:p></o:p></p>
<p class=MsoNormal>A second paragraph with <a href="https://example.test/demo">the demo site</a>.<script>window.__pasted = true</script></p>
<p class=MsoListParagraphCxSpFirst style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span>Demo Teacher One</p>
<p class=MsoListParagraphCxSpLast style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span>Demo Teacher Two</p>
</body></html>`;

test('@M04 pasting formatted text from Word into the biography keeps its formatting as marks', async ({ page }) => {
  await freshAccount(page, { name: 'Demo Pasting Example' });
  await page.goto('/dashboard/profile');
  const field = page.locator('textarea[name="bio"]').filter({ visible: true });
  await field.fill('');
  await field.focus();
  await field.evaluate((el, html) => {
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', 'plain fallback');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, WORD_HTML);
  await expect(field).toHaveValue(
    ['## Early years', 'Trained **every evening** in a *made-up* hall.', 'A second paragraph with [the demo site](https://example.test/demo).', '- Demo Teacher One\n- Demo Teacher Two'].join('\n\n'),
  );
  expect(await page.evaluate(() => (window as { __pasted?: boolean }).__pasted)).toBeUndefined();
});

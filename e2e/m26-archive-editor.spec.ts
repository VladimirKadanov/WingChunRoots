// M26 (docs/plan/M26-archive-editor.md): the archive editor end to end, in the exclusive run (it
// writes public data: PUBLIC_WRITE_SPECS). An administrator creates two historical records, a lineage
// whose root is the first, and a verified link with its source; the teacher's public profile appears
// and never shows the source; the explorer offers the lineage. The long pole taught back is recorded
// as a part of the system (ADR 0095). A moderator is refused. Fictional data
// only (D20): every name is "Demo …" with random letters.

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';

import { getDb } from '../src/server/db';
import { BASE_URL, closeHelpers, giveOwnAddress, loadTestEnv, signInAs, type SignInTarget } from './helpers/auth';
import { plainImage } from '../src/server/storage/test-images';
import { confirmYes } from './helpers/confirm';
import { letters } from './helpers/evidence';
import { openAdminMenu } from './helpers/phone-layout';
import { expectNoAxeViolations } from './helpers/ui';

test.beforeAll(loadTestEnv);
test.afterAll(closeHelpers);

/** A visible element (Next.js keeps earlier routes in the document, hidden). */
const visible = (locator: Locator) => locator.filter({ visible: true });
const capital = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

async function signedIn(browser: Browser, target: SignInTarget) {
  const context = await browser.newContext({ baseURL: BASE_URL });
  await giveOwnAddress(context);
  const page = await context.newPage();
  await signInAs(page, target);
  return { context, page };
}

/** Creates a historical record from the editor's form; returns its address. */
async function createRecord(page: Page, name: string): Promise<string> {
  await page.goto('/admin/archive/people?new=record#new-record');
  const form = visible(page.getByTestId('record-create-form'));
  await form.getByLabel(/^Name in Latin letters/).fill(name);
  await form.getByLabel(/^Life status/).selectOption({ label: 'Deceased' });
  await form.getByLabel(/^Reason/).fill('A fictional register of the end-to-end test.');
  await form.getByRole('button', { name: 'Create the record' }).click();
  await page.waitForURL(/[?&]done=record/);
  await expect(visible(page.getByTestId('archive-outcome'))).toContainText('The record is created');
  const slug = new URL(page.url()).searchParams.get('record');
  expect(slug).toMatch(/^demo-/);
  return slug!;
}

test('@M26 an administrator records two historical teachers, a lineage and a verified link with its source; the public profile shows the link and never the source @admin', async ({ browser }) => {
  const tag = capital(letters(8));
  const { context, page } = await signedIn(browser, 'admin');

  const teacherName = `Demo Archive Teacher ${tag}`;
  const studentName = `Demo Archive Student ${tag}`;
  const teacher = await createRecord(page, teacherName);
  const student = await createRecord(page, studentName);

  // A new lineage with the teacher at its root.
  await page.goto('/admin/archive?new=lineage#new-lineage');
  const lineageForm = visible(page.getByTestId('lineage-create-form'));
  await lineageForm.getByLabel(/^Name of the lineage/).fill(`Demo Archive Lineage ${tag}`);
  await lineageForm.getByLabel(/^Root record/).fill(teacher);
  await lineageForm.getByLabel(/^Reason/).fill('A fictional lineage of the end-to-end test.');
  await lineageForm.getByRole('button', { name: 'Create the lineage' }).click();
  await page.waitForURL(/\/admin\/archive\/lineages\/demo-archive-lineage-[a-z]+\?done=created/);
  await expect(visible(page.getByTestId('lineage-facts'))).toContainText('Not in the explorer yet');
  await expectNoAxeViolations(page, 'the new lineage');

  // The search fills the teacher and the student; the link needs its source.
  const lineagePath = new URL(page.url()).pathname;
  await page.goto(`${lineagePath}?q=${encodeURIComponent(tag)}#add-link`);
  const results = visible(page.getByTestId('archive-search-results'));
  await results.locator(`[data-record="${teacher}"]`).getByRole('link', { name: 'Use as teacher' }).click();
  await page.waitForURL(new RegExp(`teacher=${teacher}`));
  await visible(page.getByTestId('archive-search-results')).locator(`[data-record="${student}"]`).getByRole('link', { name: 'Use as student' }).click();
  await page.waitForURL(new RegExp(`student=${student}`));
  const linkForm = visible(page.getByTestId('link-add-form'));
  await expect(linkForm.getByLabel(/^Teacher/)).toHaveValue(teacher);
  await expect(linkForm.getByLabel(/^Student/)).toHaveValue(student);
  await linkForm.getByLabel(/^From \(year\)/).fill('1890');
  await linkForm.getByLabel(/^To \(year\)/).fill('1901');
  await linkForm.getByRole('button', { name: 'Add the link' }).click();
  // No source: refused, nothing written.
  await expect(visible(page.getByText('Write the source: where this training is recorded.')).first()).toBeVisible();
  const source = `A fictional chronicle ${tag}, page 7.`;
  await visible(page.getByTestId('link-add-form')).getByLabel(/^Source/).fill(source);
  await visible(page.getByTestId('link-add-form')).getByRole('button', { name: 'Add the link' }).click();
  await page.waitForURL(/[?&]done=linked/);
  await expect(visible(page.getByTestId('archive-outcome'))).toContainText('shown on the public pages');
  await expect(visible(page.getByTestId('lineage-facts'))).toContainText('In the explorer');
  // The outline shows the root with its new student; the links grid has the years and the source.
  const tree = visible(page.getByTestId('lineage-tree'));
  await expect(tree.locator(`[data-node="${teacher}"]`)).toContainText('1 student');
  await page.goto(`${lineagePath}/links`);
  const links = visible(page.getByTestId('lineage-links'));
  await expect(links).toContainText('1890–1901');
  await expect(links).toContainText(source);
  await expectNoAxeViolations(page, 'the links grid');

  // ADR 0095: the student taught the teacher the long pole back. The whole system back is a cycle;
  // "Part taught" records the part apart from the lineage, on both records and both profiles.
  await page.goto(`${lineagePath}?teacher=${student}&student=${teacher}#add-link`);
  const backForm = visible(page.getByTestId('link-add-form'));
  await backForm.getByLabel(/^Source/).fill(source);
  await backForm.getByRole('button', { name: 'Add the link' }).click();
  await expect(visible(page.getByText(/This would create a cycle.*Part taught/)).first()).toBeVisible();
  await visible(page.getByTestId('link-add-form')).getByLabel(/^Part taught/).fill('Long pole');
  await visible(page.getByTestId('link-add-form')).getByRole('button', { name: 'Add the link' }).click();
  await page.waitForURL(/[?&]done=part/);
  await expect(visible(page.getByTestId('archive-outcome'))).toContainText('the tree does not show it');
  await expect(visible(page.getByTestId('lineage-tree')).locator(`[data-node="${teacher}"]`)).toContainText('1 student');
  await page.goto(`/admin/review/records/${teacher}`);
  const parts = visible(page.getByTestId('record-parts'));
  await expect(parts).toContainText('Long pole');
  await expect(parts).toContainText('Learned from');
  await expect(parts).toContainText(studentName);
  await expectNoAxeViolations(page, 'the record with a part');

  const rows = await getDb().execute<{ status: string; path: string; event: string | null }>(sql`
    SELECT r.status, r.verification_path AS path,
           (SELECT e.reason FROM relationship_event e WHERE e.relationship_id = r.id ORDER BY e.created_at LIMIT 1) AS event
      FROM teaching_relationship r
      JOIN person t ON t.id = r.teacher_person_id
      JOIN person s ON s.id = r.student_person_id
     WHERE t.slug = ${teacher} AND s.slug = ${student}`);
  expect(rows.rows).toEqual([{ status: 'verified', path: 'committee_review', event: 'archive' }]);

  // The teacher's public profile: the student is there, the source is not.
  const visitor = await browser.newContext({ baseURL: BASE_URL });
  const anonymous = await visitor.newPage();
  const response = await anonymous.goto(`/people/${teacher}`);
  expect(response?.status()).toBe(200);
  await expect(anonymous.locator('main')).toContainText(teacherName);
  expect(await anonymous.content()).not.toContain(source);
  await expect(anonymous.getByTestId('profile-parts')).toContainText(`Long pole from ${studentName}`);

  // A moderator is told plainly that the editor is not theirs.
  const moderator = await signedIn(browser, 'moderator');
  await moderator.page.goto('/admin/archive');
  await expect(visible(moderator.page.getByTestId('archive-denied'))).toBeVisible();

  await Promise.all([context.close(), visitor.close(), moderator.context.close()]);
});

test('@M26 an archivist records the ranks of a historical record with their descriptions; its public profile shows them as recorded by the archive', async ({ browser }) => {
  // Tester feedback 2026-12-12 (docs/adr/0094-archive-ranks.md).
  const tag = capital(letters(8));
  const { context, page } = await signedIn(browser, 'archivist');
  const name = `Demo Ranked Teacher ${tag}`;
  const slug = await createRecord(page, name);

  // The creation form shows a deceased record on the public pages at once (ADR 0092).
  await page.goto(`/admin/review/records/${slug}`);
  await expect(visible(page.getByTestId('record-facts'))).toContainText('Public');

  const ranks = visible(page.getByTestId('record-ranks-form'));
  await ranks.getByLabel('Rank 1', { exact: true }).fill(`Demo first grade ${tag}`);
  await ranks.getByLabel(/^Date/).first().fill('1950');
  await ranks.getByLabel('Rank 2', { exact: true }).fill(`Demo inheritor ${tag}`);
  await ranks.getByLabel(/^Date/).nth(1).fill('20 May 1962');
  await ranks.getByLabel(/^Description/).nth(1).fill('A fictional title from a demo register.');
  await ranks.getByRole('button', { name: 'Save the ranks' }).click();
  // A date in words is refused at its own field; the rows keep what was typed.
  await expect(visible(page.getByTestId('record-ranks')).getByText('Enter a year (1950), a month (1950-05) or a day (1950-05-12), or leave it empty.')).toBeVisible();
  await expect(visible(page.getByTestId('record-ranks-form')).getByLabel('Rank 2', { exact: true })).toHaveValue(`Demo inheritor ${tag}`);
  await visible(page.getByTestId('record-ranks-form')).getByLabel(/^Date/).nth(1).fill('1962-05');
  await visible(page.getByTestId('record-ranks-form')).getByRole('button', { name: 'Save the ranks' }).click();
  await page.waitForURL(/[?&]done=ranks-saved/);
  await expect(visible(page.getByTestId('record-outcome'))).toContainText('The ranks are saved.');
  // The latest first, and one empty row for the next rank.
  const saved = visible(page.getByTestId('record-ranks-form'));
  await expect(saved.getByLabel('Rank 1', { exact: true })).toHaveValue(`Demo inheritor ${tag}`);
  await expect(saved.getByTestId('record-rank-row')).toHaveCount(3);
  await expectNoAxeViolations(page, 'the record page with its ranks');

  // A historical record of someone who has died shows its ranks, not a passport.
  const visitor = await browser.newContext({ baseURL: BASE_URL });
  const anonymous = await visitor.newPage();
  expect((await anonymous.goto(`/people/${slug}`))?.status()).toBe(200);
  const section = anonymous.getByTestId('profile-passport');
  await expect(section).toHaveAttribute('data-level', 'ranks');
  await expect(section.getByRole('heading', { name: 'Ranks' })).toBeVisible();
  await expect(section.getByTestId('passport-entry')).toHaveCount(2);
  await expect(section.getByTestId('passport-entry').first()).toContainText(`Demo inheritor ${tag}`);
  await expect(section.getByTestId('rank-description')).toHaveText('A fictional title from a demo register.');
  await expect(section).toContainText('Recorded by the archive');
  await expect(section).not.toContainText('No rank on the record.');

  await Promise.all([context.close(), visitor.close()]);
});

test('@M26 an archivist adds a book about a historical record from the catalogue form; the public profile lists it; staff take it down with a reason', async ({ browser }) => {
  // Owner decision 2026-12-21 (docs/adr/0100-bibliography.md).
  const tag = capital(letters(8));
  const { context, page } = await signedIn(browser, 'archivist');
  const name = `Demo Written About ${tag}`;
  const slug = await createRecord(page, name);
  const title = `Demo Notes on the Forms ${tag}`;

  await page.goto(`/admin/review/records/${slug}`);
  const editor = visible(page.getByTestId('works-editor'));
  await expect(editor.getByTestId('works-empty')).toBeVisible();
  const add = editor.getByTestId('works-add-form');
  await add.getByLabel('How the work concerns this person').selectOption({ label: 'About this person' });
  await add.getByLabel(/^Title/).first().fill(title);
  await add.getByLabel(/^Authors/).fill('Demo Author');
  await add.getByLabel(/^Year/).fill('1999');
  await add.getByLabel(/^ISBN/).fill('12345');
  await add.getByTestId('works-add').click();
  // A wrong ISBN is refused at its own field; the form keeps what was typed.
  const refused = visible(page.getByTestId('works-add-form'));
  await expect(refused.getByText('Enter an ISBN of 10 or 13 digits')).toBeVisible();
  await expect(refused.getByLabel(/^Title/).first()).toHaveValue(title);
  await refused.getByLabel(/^ISBN/).fill('978-0-306-40615-7');
  // ADR 0101: a cover picture with the work (a file input is never kept after a refusal).
  await refused.getByTestId('works-cover-input').setInputFiles({ name: 'demo-cover.png', mimeType: 'image/png', buffer: Buffer.from(await plainImage('png', 200, 300)) });
  await refused.getByTestId('works-add').click();
  await page.waitForURL(/[?&]done=work-added/);
  await expect(visible(page.getByTestId('record-outcome'))).toContainText('The work is added');
  const entry = visible(page.getByTestId('works-list')).getByTestId('works-entry');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(title);
  await expect(entry).toContainText('ISBN 9780306406157');
  await expect(entry.getByTestId('work-cover')).toHaveAttribute('src', /^\/api\/bibliography-covers\/[0-9a-f-]{36}\/[0-9a-f]{16}\/96\.webp$/);
  // The catalogue search finds it and says it is already here.
  const search = visible(page.getByTestId('works-search-form'));
  await search.getByLabel('Title, author or ISBN').fill(`Notes ${tag}`);
  await search.getByRole('button', { name: 'Search' }).click();
  await expect(visible(page.getByTestId('works-hits')).getByTestId('works-hit')).toContainText('Already on this profile.');
  await expectNoAxeViolations(page, 'the record page with a book');

  // The public profile: "About …", and no moderation for a visitor.
  const visitor = await browser.newContext({ baseURL: BASE_URL });
  const anonymous = await visitor.newPage();
  expect((await anonymous.goto(`/people/${slug}`))?.status()).toBe(200);
  const works = anonymous.getByTestId('profile-works');
  await expect(works.getByRole('heading', { name: `About ${name}` })).toBeVisible();
  await expect(works.getByTestId('profile-work')).toContainText(title);
  // The cover loads for a visitor (the image, not a 404).
  const coverSrc = await works.getByTestId('work-cover').getAttribute('src');
  expect((await anonymous.request.get(coverSrc!)).status()).toBe(200);
  await expect(anonymous.getByTestId('profile-works-moderation')).toHaveCount(0);

  // The library lists it, found by a word of its title and by its year, with a link to the record.
  await works.getByTestId('profile-works-library').click();
  await anonymous.waitForURL(/\/library$/);
  const form = anonymous.getByTestId('library-search');
  await form.getByLabel('Title, author, publisher or year').fill(`${tag} 1999`);
  await form.getByLabel('Kind').selectOption({ label: 'Book' });
  await form.getByRole('button', { name: 'Search' }).click();
  await anonymous.waitForURL(/[?&]q=/);
  const shelf = anonymous.getByTestId('library-work');
  await expect(shelf).toHaveCount(1);
  await expect(shelf).toContainText(title);
  await expect(shelf.getByRole('link', { name })).toHaveAttribute('href', `/people/${slug}`);
  await expect(shelf.getByTestId('work-cover')).toBeVisible();
  await expectNoAxeViolations(anonymous, 'the library with a book');

  // Staff with a verified second factor take it down with a reason; it leaves the profile.
  const moderator = await signedIn(browser, 'admin');
  await moderator.page.goto(`/people/${slug}`);
  const moderation = moderator.page.getByTestId('profile-work-remove-form');
  await moderation.getByLabel('Reason').fill('A fictional duplicate of another entry.');
  await moderation.getByTestId('profile-work-remove-submit').click();
  await confirmYes(moderation.page());
  await moderator.page.waitForURL(/[?&]work-removed=1/);
  await expect(moderator.page.getByTestId('profile-work-removed')).toBeVisible();
  await expect(moderator.page.getByTestId('profile-work')).toHaveCount(0);
  // Taken down, it leaves the library too.
  await anonymous.goto(`/library?q=${encodeURIComponent(tag)}`);
  await expect(anonymous.getByTestId('library-empty')).toBeVisible();

  await Promise.all([context.close(), visitor.close(), moderator.context.close()]);
});

test('@M26 an archivist adds a book in the Library, links its suggested author, and gives a photo its year, place and people; the profile shows both, with quick links', async ({ browser }) => {
  // Owner decisions 2026-12-27 (docs/adr/0104-library-authors-photo-details.md).
  const tag = capital(letters(8));
  const { context, page } = await signedIn(browser, 'archivist');
  const authorName = `Demo Author ${tag}`;
  const author = await createRecord(page, authorName);
  const friendName = `Demo Friend ${tag}`;
  const friend = await createRecord(page, friendName);

  // The book goes in from the Library, with the author's name turned round.
  await page.goto('/library');
  await visible(page.getByTestId('library-add')).click();
  await page.waitForURL(/\/admin\/archive\/works\/new$/);
  const add = visible(page.getByTestId('library-work-add-form'));
  const title = `Demo Library Book ${tag}`;
  await add.getByLabel(/^Title/).first().fill(title);
  await add.getByLabel(/^Authors/).fill(`${tag} Demo Author`);
  await add.getByTestId('library-work-add').click();
  await page.waitForURL(/\/admin\/archive\/works\/[0-9a-f-]{36}\?.*done=added/);
  await expect(visible(page.getByTestId('library-work-outcome'))).toContainText('The work is in the Library');
  const match = visible(page.getByTestId('works-author-match'));
  await expect(match).toHaveCount(1);
  await expect(match).toHaveAttribute('data-record', author);
  await expectNoAxeViolations(page, 'a work of the Library with a suggested author');

  // Nothing is linked before the archivist says so.
  const visitor = await browser.newContext({ baseURL: BASE_URL });
  const anonymous = await visitor.newPage();
  await anonymous.goto(`/library?q=${encodeURIComponent(title)}`);
  await expect(anonymous.getByTestId('library-work')).toContainText(title);
  await expect(anonymous.getByTestId('library-work').getByRole('link', { name: authorName })).toHaveCount(0);
  await expect(anonymous.getByTestId('library-add')).toHaveCount(0);
  await match.getByTestId('works-link-author').click();
  await page.waitForURL(/[?&]done=linked/);
  await expect(visible(page.getByTestId('library-work-people'))).toContainText(authorName);
  await expect(visible(page.getByTestId('works-author-matches'))).toHaveCount(0);

  // Another person is found by name and linked as the subject.
  const search = visible(page.getByTestId('record-search-form'));
  await search.getByRole('searchbox').fill(friendName);
  await search.getByRole('button', { name: 'Search' }).click();
  await page.waitForURL(/[?&]q=/);
  const hits = visible(page.getByTestId('record-search-hits'));
  await hits.getByLabel('How the work concerns this person').selectOption({ label: 'About this person' });
  await hits.getByTestId('library-work-tie').click();
  await page.waitForURL(/[?&]done=linked/);
  await expect(visible(page.getByTestId('library-work-people')).getByRole('listitem')).toHaveCount(2);

  // A photo of the author, with its year, place and the other person.
  await page.goto(`/admin/review/records/${author}`);
  const photoForm = visible(page.getByTestId('record-photo-form'));
  // The page's script takes the form over once it is there; the first photo's part is chosen (ADR 0103).
  await expect(photoForm).toHaveAttribute('data-uploader', 'ready');
  await photoForm.locator('input[type="file"]').first().setInputFiles({ name: 'demo-photo.png', mimeType: 'image/png', buffer: Buffer.from(await plainImage('png', 480, 360)) });
  await photoForm.getByTestId('record-photo-add').click();
  await page.getByTestId('crop-save').click();
  await expect(visible(page.getByText('The photo is added.')).first()).toBeVisible();
  await visible(page.getByTestId('record-photo-details')).click();
  await page.waitForURL(/\/admin\/archive\/photos\/[0-9a-f-]{36}$/);
  const details = visible(page.getByTestId('photo-details-form'));
  await details.getByLabel(/^Caption/).fill('A fictional training hall');
  await details.getByLabel(/^Year/).fill('1700');
  await details.getByLabel(/^Place/).fill('Demo City');
  await details.getByTestId('photo-details-save').click();
  // A wrong year is refused at its own field; the form keeps what was typed.
  await expect(visible(page.getByTestId('photo-details-form')).getByLabel(/^Year/)).toHaveAttribute('aria-invalid', 'true');
  await expect(visible(page.getByTestId('photo-details-form')).getByLabel(/^Place/)).toHaveValue('Demo City');
  await visible(page.getByTestId('photo-details-form')).getByLabel(/^Year/).fill('1965');
  await visible(page.getByTestId('photo-details-save')).click();
  await page.waitForURL(/[?&]done=saved/);
  const people = visible(page.getByTestId('record-search-form'));
  await people.getByRole('searchbox').fill(friendName);
  await people.getByRole('button', { name: 'Search' }).click();
  await page.waitForURL(/[?&]q=/);
  await visible(page.getByTestId('photo-person-add')).click();
  await page.waitForURL(/[?&]done=named/);
  await expect(visible(page.getByTestId('photo-people'))).toContainText(friendName);
  await expectNoAxeViolations(page, 'the details of a photo');

  // The public profile: the photos come before the books, and the quick links lead to both.
  await anonymous.goto(`/people/${author}`);
  const quick = anonymous.getByTestId('profile-quick-links');
  await expect(quick.getByRole('link', { name: 'Photos' })).toBeVisible();
  await quick.getByRole('link', { name: /^Books/ }).click();
  await expect(anonymous).toHaveURL(/#works-heading$/);
  await expect(anonymous.getByTestId('profile-works')).toBeInViewport();
  await expect(anonymous.getByTestId('profile-work')).toContainText(title);
  const order = await anonymous.evaluate(() => {
    const photos = document.querySelector('[data-testid="profile-gallery"]')!;
    const works = document.querySelector('[data-testid="profile-works"]')!;
    return photos.compareDocumentPosition(works) & Node.DOCUMENT_POSITION_FOLLOWING;
  });
  expect(order).toBeTruthy();
  await anonymous.getByTestId('profile-gallery').locator('a[data-gallery-photo]').first().click();
  const shown = anonymous.getByTestId('gallery-viewer-details');
  await expect(shown).toContainText('1965');
  await expect(shown).toContainText('Demo City');
  await expect(shown.getByRole('link', { name: friendName })).toHaveAttribute('href', `/people/${friend}`);
  await expectNoAxeViolations(anonymous, 'the photo viewer with its details');

  await Promise.all([context.close(), visitor.close()]);
});

test('@M26 the first photo of a record, the next profile photo and the current one each get their visible part (ADR 0103) @admin', async ({ browser }) => {
  const { context, page } = await signedIn(browser, 'admin');
  const slug = await createRecord(page, `Demo Archive Pictured ${capital(letters(8))}`);
  await page.goto(`/admin/review/records/${slug}`);
  const photos = visible(page.getByTestId('record-photos'));
  const add = async (width: number, height: number) => {
    await photos.getByTestId('record-photo-form').locator('input[type="file"]').setInputFiles({ name: 'demo.png', mimeType: 'image/png', buffer: Buffer.from(await plainImage('png', width, height)) });
    await photos.getByTestId('record-photo-add').click();
  };

  // The first photo becomes the profile photo: its part is chosen before it is sent.
  // The page's script takes the form over once it is there.
  await expect(photos.getByTestId('record-photo-form')).toHaveAttribute('data-uploader', 'ready');
  await add(400, 200);
  await expect(page.getByTestId('crop-editor')).toBeVisible();
  await expectNoAxeViolations(page, 'the visible part of a record’s photo');
  await page.getByTestId('crop-save').click();
  await expect(visible(page.getByText('The photo is added.')).first()).toBeVisible();
  await expect(photos.locator('[data-photo]')).toHaveCount(1);

  // The next one goes straight to the gallery; it becomes the profile photo with its part.
  await add(200, 400);
  await expect(photos.locator('[data-photo]')).toHaveCount(2);
  await expect(page.getByTestId('crop-editor')).toHaveCount(0);
  await photos.getByRole('button', { name: 'Use as the profile photo' }).click();
  await expect(page.getByTestId('crop-editor')).toBeVisible();
  await page.getByTestId('crop-save').click();
  await expect(visible(page.getByText('That photo is the profile photo now.')).first()).toBeVisible();
  const second = photos.locator('[data-photo]').nth(1);
  await expect(second.getByTestId('record-profile-photo')).toBeVisible();

  // The current one is adjusted: a new part, a new address.
  const before = (await second.locator('img').getAttribute('src'))!;
  await second.getByTestId('record-photo-adjust').click();
  await page.getByTestId('crop-zoom').focus();
  await page.keyboard.press('End');
  await page.getByTestId('crop-save').click();
  await expect(visible(page.getByText('The visible part of the profile photo is saved.')).first()).toBeVisible();
  await expect(second.locator('img')).not.toHaveAttribute('src', before);
  await context.close();
});

test('@M26 saving one part of a record keeps what is typed in the others; a work nobody is linked to is found in the panel and removed (ADR 0105)', async ({ browser }) => {
  const tag = capital(letters(8));
  const { context, page } = await signedIn(browser, 'admin');
  const slug = await createRecord(page, `Demo Kept ${tag}`);
  await page.goto(`/admin/review/records/${slug}`);
  const bio = visible(page.locator('textarea[name="bio"]'));
  await bio.fill('A fictional biography, typed and not saved.');
  const videos = visible(page.getByTestId('record-videos-form'));
  await videos.locator('[name="videos.0.title"]').fill('Demo video');
  await videos.locator('[name="videos.0.url"]').fill('https://youtu.be/dQw4w9WgXcQ');
  await videos.locator('button[type="submit"]').click();
  await page.waitForURL(/[?&]done=videos-saved/);
  await expect(bio).toHaveValue('A fictional biography, typed and not saved.');
  await expect(visible(page.getByTestId('typed-kept'))).toContainText('not saved yet');
  // Kept for this return only.
  await page.goto(`/admin/review/records/${slug}`);
  await expect(bio).toHaveValue('');
  await expect(page.getByTestId('typed-kept')).toHaveText('');

  await page.goto('/admin/archive/works/new');
  const title = `Demo Orphan Book ${tag}`;
  await visible(page.getByTestId('library-work-add-form')).getByLabel(/^Title/).first().fill(title);
  await visible(page.getByTestId('library-work-add')).click();
  await page.waitForURL(/[?&]done=added/);
  await openAdminMenu(page);
  await visible(page.getByTestId('admin-nav')).getByRole('link', { name: 'Library' }).filter({ visible: true }).click();
  await page.waitForURL(/\/admin\/archive\/works$/);
  await openAdminMenu(page);
  await expect(visible(page.getByTestId('admin-nav')).locator('a[aria-current="page"]').filter({ visible: true })).toHaveText('Library');
  const search = visible(page.getByTestId('library-works-search'));
  await search.getByRole('searchbox').fill(title);
  await search.getByRole('button', { name: 'Search' }).click();
  await page.waitForURL(/[?&]q=/);
  await expectNoAxeViolations(page, 'the Library of the control panel');
  await visible(page.getByTestId('library-works-open')).click();
  await visible(page.getByTestId('library-work-remove-open')).click();
  const remove = visible(page.getByTestId('library-work-remove-form'));
  // The reason is required.
  await remove.getByTestId('library-work-remove').click();
  await expect(visible(page.getByTestId('library-work-remove-form')).locator('[aria-invalid="true"]')).toBeVisible();
  await visible(page.getByTestId('library-work-remove-form')).locator('textarea').fill('Entered twice (a fictional work).');
  await visible(page.getByTestId('library-work-remove')).click();
  await confirmYes(page);
  await page.waitForURL(/[?&]done=removed/);
  await page.goto(`/library?q=${encodeURIComponent(title)}`);
  await expect(page.getByTestId('library-empty')).toBeVisible();
  await context.close();
});

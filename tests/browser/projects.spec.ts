import { expect, test } from '@playwright/test';

test('creates, opens, searches, shares, and archives a private project', async ({ page, browser }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('one@example.test');
  await page.getByLabel('Password').fill('disposable-test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New project' }).click();
  const form = page.getByRole('dialog', { name: 'New project' });
  await expect(form.getByLabel('Project name')).toBeFocused();
  await form.getByLabel('Project name').fill('Field guide');
  await form.getByLabel('Problem statement').fill('How can the team find its notes?');
  const pdf = form.getByLabel('Reference PDF');
  await pdf.setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('broken') });
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(form.getByRole('alert')).toContainText('Choose a readable PDF');
  await expect(form.getByLabel('Project name')).toHaveValue('Field guide');
  await expect(form.getByLabel('Problem statement')).toHaveValue('How can the team find its notes?');

  await pdf.setInputFiles('sam_api/samples/field-notes.pdf');
  await form.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Field guide' })).toBeVisible();
  await expect(page.getByRole('list').getByRole('listitem')).toHaveText(['Research notes', 'Ideas', 'Features', 'Architecture']);
  const projectUrl = page.url();
  const pdfHref = await page.getByRole('link', { name: 'Open PDF' }).getAttribute('href');
  expect(pdfHref).toMatch(/^\/api\/files\//);
  const pdfResponse = await page.request.get(pdfHref!);
  expect(pdfResponse.headers()['content-type']).toBe('application/pdf');
  expect((await pdfResponse.body()).subarray(0, 5).toString()).toBe('%PDF-');
  await page.getByRole('link', { name: 'All projects' }).click();

  const search = page.getByRole('searchbox', { name: 'Search projects by name' });
  await search.fill('missing');
  await expect(page.getByText('No projects match your search.')).toBeVisible();
  await search.fill('fIeLd');
  const card = page.getByRole('link', { name: 'Field guide' });
  await expect(card).toBeVisible();
  await expect(page.getByRole('list', { name: 'Projects' })).toContainText('Founder One');

  const other = await browser.newPage();
  try {
    await other.goto(projectUrl);
    await expect(other).toHaveURL(/\/sign-in$/);
    expect((await other.request.get(new URL(pdfHref!, projectUrl).href)).status()).toBe(401);
    await other.getByLabel('Email').fill('two@example.test');
    await other.getByLabel('Password').fill('disposable-test-password');
    await other.getByRole('button', { name: 'Sign in', exact: true }).click();
    await other.getByRole('link', { name: 'Field guide' }).click();
    await expect(other).toHaveURL(projectUrl);
    await expect(other.getByRole('heading', { name: 'Field guide' })).toBeVisible();
  } finally {
    await other.close();
  }

  await page.getByRole('button', { name: 'Archive Field guide' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Archive project?' });
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'Archive Field guide' }).click();
  await confirmation.getByRole('button', { name: 'Archive project' }).click();
  await expect(page.getByText('Field guide archived.')).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.goto(projectUrl);
  await expect(page.getByText('Archived project')).toBeVisible();
});

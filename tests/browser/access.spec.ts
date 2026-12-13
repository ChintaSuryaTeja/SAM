import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, email: string, password = 'disposable-test-password') {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('keeps workspace and file links private across sign-in and sign-out', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Canvas prototype' })).toHaveCount(0);
  const pdf = '/api/files/workshop-field-notes';
  const image = '/api/files/verification-image';
  for (const path of [pdf, image, '/api/auth/session']) {
    expect((await page.request.get(path)).status()).toBe(401);
  }
  await signIn(page, 'one@example.test', 'incorrect-password');
  await expect(page.getByRole('alert')).toHaveText('The email or password is incorrect.');
  await signIn(page, 'one@example.test');
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await expect(page.getByRole('banner').getByText('Founder One', { exact: true })).toBeVisible();
  expect((await page.request.get(pdf, { headers: { Range: 'bytes=0-7' } })).status()).toBe(206);
  expect((await page.request.get(image)).status()).toBe(200);

  const otherTab = await page.context().newPage();
  await otherTab.goto('/');
  await expect(otherTab.getByRole('banner').getByText('Founder One', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');
  await expect(otherTab).toHaveURL('/sign-in');
  for (const path of [pdf, image, '/api/auth/session']) {
    expect((await page.request.get(path)).status()).toBe(401);
  }
  await page.goto('/');
  await expect(page).toHaveURL('/sign-in');
});

test('keeps local prototype drafts separate for each founder', async ({ page }) => {
  await page.goto('/');
  await signIn(page, 'two@example.test');
  await page.getByRole('link', { name: 'Canvas prototype' }).click();
  await expect(page.getByText('Founder Two', { exact: true })).toBeVisible();
  const row = page.getByRole('article', { name: 'Checklist' }).getByRole('textbox', { name: 'Checklist item 1' });
  await row.fill('Draft for founder two');
  await page.reload();
  await expect(row).toHaveValue('Draft for founder two');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');

  await signIn(page, 'three@example.test');
  await page.getByRole('link', { name: 'Canvas prototype' }).click();
  await expect(page.getByText('Founder Three', { exact: true })).toBeVisible();
  await expect(row).toHaveValue('Review the field notes');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/sign-in');

  await signIn(page, 'two@example.test');
  await page.getByRole('link', { name: 'Canvas prototype' }).click();
  await expect(row).toHaveValue('Draft for founder two');
});

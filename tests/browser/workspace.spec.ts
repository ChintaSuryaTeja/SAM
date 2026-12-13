import { expect, test, type BrowserContext } from '@playwright/test';

let founderCookies: Awaited<ReturnType<BrowserContext['cookies']>>;

test.beforeAll(async ({ request, baseURL }) => {
  const response = await request.post('/api/auth/login', {
    headers: { Origin: baseURL! },
    data: { email: 'one@example.test', password: 'disposable-test-password' },
  });
  expect(response.status()).toBe(204);
  founderCookies = (await request.storageState()).cookies;
});

test.beforeEach(async ({ context }) => {
  await context.addCookies(founderCookies);
});

test('edits custom canvas cards and restores them after reload', async ({ page }) => {
  await page.goto('/prototype');
  const checklist = page.getByRole('article', { name: 'Checklist' });
  const item = checklist.getByRole('textbox', { name: 'Checklist item 1' });
  const completed = checklist.getByRole('checkbox', { name: 'Complete item 1' });
  const text = page.getByRole('article', { name: 'Rich text' });

  await item.fill('Confirm the source page');
  await completed.check();
  await text.getByRole('textbox', { name: 'Heading' }).fill('Evidence to bring');
  await text.getByRole('textbox', { name: 'Bold text' }).fill('Check the wording');
  await text.getByRole('textbox', { name: 'Bullet text' }).fill('Compare with the notes');
  await expect(checklist.getByText('1 / 2 complete')).toBeVisible();

  await page.reload();
  await expect(item).toHaveValue('Confirm the source page');
  await expect(completed).toBeChecked();
  await expect(text.locator('h3 input')).toHaveValue('Evidence to bring');
  await expect(text.locator('strong input')).toHaveValue('Check the wording');
  await expect(text.locator('li input')).toHaveValue('Compare with the notes');
});

test('copies custom cards through Excalidraw and keeps edits and PDF origins independent', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/prototype');
  const notes = page.getByRole('article', { name: 'Checklist' });
  const item = notes.getByRole('textbox', { name: 'Checklist item 1' });
  const card = page.getByRole('article', { name: 'PDF quote' });
  const pdf = page.getByRole('complementary', { name: 'Reference PDF' });
  const canvas = page.getByRole('tabpanel');

  await expect(item).toHaveValue('Review the field notes');
  await canvas.click({ position: { x: 48, y: 120 } });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(async () => page.evaluate(() => navigator.clipboard.readText())).toContain('excalidraw/clipboard');

  await page.getByRole('tab', { name: 'Ideas' }).click();
  await expect(notes).toHaveCount(0);
  await canvas.click({ position: { x: 48, y: 120 } });
  const viewport = await canvas.boundingBox();
  if (!viewport) throw new Error('Canvas is unavailable');
  await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  await page.keyboard.press('ControlOrMeta+v');

  await expect(page.getByRole('article', { name: 'Rich text' }).getByRole('textbox', { name: 'Heading' })).toHaveValue('What we learned');
  await item.fill('Edit the copied checklist');
  await card.getByRole('button', { name: /Workshop field notes · p\. 2/ }).click();
  await expect(pdf.getByText('Working with evidence', { exact: true })).toBeVisible();
  await expect(pdf.getByRole('status')).toHaveText('2 / 3');

  await page.getByRole('tab', { name: 'Research notes' }).click();
  await expect(item).toHaveValue('Review the field notes');
  await page.reload();
  await page.getByRole('tab', { name: 'Ideas' }).click();
  await expect(item).toHaveValue('Edit the copied checklist');
  await card.getByRole('button', { name: /Workshop field notes · p\. 2/ }).click();
  await expect(pdf.getByRole('status')).toHaveText('2 / 3');
});

test('creates a linked card from the PDF text layer', async ({ page }) => {
  await page.goto('/prototype');
  const pdf = page.getByRole('complementary', { name: 'Reference PDF' });
  await page.getByRole('tab', { name: 'Features' }).click();
  await pdf.getByRole('button', { name: 'Next page' }).click();
  const excerpt = 'Small teams work faster when they can see the source behind a decision.';
  await pdf.getByText(excerpt, { exact: true }).evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await pdf.getByRole('button', { name: 'Quote selection' }).click();

  const card = page.getByRole('article', { name: 'PDF quote' });
  await expect(card.getByText(excerpt, { exact: true })).toBeVisible();
  await pdf.getByRole('button', { name: 'Next page' }).click();
  await expect(pdf.getByRole('status')).toHaveText('3 / 3');
  await card.getByRole('button', { name: /Workshop field notes · p\. 2/ }).click();
  await expect(pdf.getByRole('status')).toHaveText('2 / 3');
});

test('moves an editable checklist with the native canvas selection', async ({ page }) => {
  await page.goto('/prototype');
  await page.getByRole('tab', { name: 'Architecture' }).click();
  await page.getByRole('button', { name: 'Checklist', exact: true }).click();
  const card = page.getByRole('article', { name: 'Checklist' });
  await expect(card).toBeVisible();

  const before = await card.boundingBox();
  if (!before) throw new Error('Checklist is unavailable');
  await page.mouse.move(before.x + 26, before.y + 22);
  await page.mouse.down();
  await page.mouse.move(before.x + 106, before.y + 62, { steps: 8 });
  await page.mouse.up();

  await expect.poll(async () => (await card.boundingBox())?.x ?? 0).toBeGreaterThan(before.x + 50);
  await card.getByRole('checkbox', { name: 'Complete item 1' }).check();
  await expect(card.getByText('1 / 2 complete')).toBeVisible();
});

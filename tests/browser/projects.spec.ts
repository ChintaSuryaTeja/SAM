import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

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
  await expect(page.getByRole('tab')).toHaveText(['Research notes', 'Ideas', 'Features', 'Architecture']);
  await expect(page.getByRole('complementary', { name: 'Reference PDF' }).getByText('Workshop field notes', { exact: true }).first()).toBeVisible();
  const projectUrl = page.url();
  const pdfHref = await page.getByRole('link', { name: 'Open PDF' }).getAttribute('href');
  expect(pdfHref).toMatch(/^\/api\/files\//);
  const pdfResponse = await page.request.get(pdfHref!);
  expect(pdfResponse.headers()['content-type']).toBe('application/pdf');
  expect((await pdfResponse.body()).subarray(0, 5).toString()).toBe('%PDF-');
  const back = page.getByRole('link', { name: 'All projects' });
  await expect(back).toContainText('←');
  await back.click();
  await expect(page).toHaveURL('/');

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

async function openProject(page: Page, origin: string, name: string) {
  const signedIn = await page.request.post('/api/auth/login', {
    headers: { Origin: origin },
    data: { email: 'one@example.test', password: 'disposable-test-password' },
  });
  expect(signedIn.status()).toBe(204);
  const { csrf_token } = await (await page.request.get('/api/auth/session')).json();
  const response = await page.request.post('/api/projects', {
    headers: { Origin: origin, 'X-SAM-CSRF': csrf_token },
    multipart: {
      name, problem_statement: 'How can we keep the source close?', request_id: randomUUID(),
      pdf: { name: 'field-notes.pdf', mimeType: 'application/pdf', buffer: await readFile('sam_api/samples/field-notes.pdf') },
    },
  });
  expect(response.status()).toBe(201);
  const project = await response.json();
  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('reads the uploaded PDF and adjusts the reference pane', async ({ page, baseURL }) => {
  await openProject(page, baseURL!, 'PDF workspace');
  const pdf = page.getByRole('complementary', { name: 'Reference PDF' });
  const pageNumber = pdf.getByRole('spinbutton', { name: 'Page number' });
  const canvas = pdf.locator('canvas.react-pdf__Page__canvas');
  await expect(canvas).toBeVisible();

  await pdf.getByRole('button', { name: 'Next page' }).click();
  await expect(pageNumber).toHaveValue('2');
  await pageNumber.fill('3');
  await pageNumber.press('Enter');
  await expect(pdf.getByText('What to test next', { exact: true })).toBeVisible();
  await pdf.getByRole('button', { name: 'Previous page' }).click();
  await expect(pageNumber).toHaveValue('2');
  const fittedWidth = (await canvas.boundingBox())!.width;
  await pdf.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeGreaterThan(fittedWidth);

  await pdf.getByRole('button', { name: 'Find in PDF' }).click();
  const query = pdf.getByRole('searchbox', { name: 'Search PDF text' });
  await query.fill('ExCeRpT');
  await query.press('Enter');
  await expect(pdf.getByRole('status')).toHaveText('1 of 3 matches');
  await expect(pageNumber).toHaveValue('1');
  await expect(pdf.locator('mark.pdf-match')).toHaveText('excerpt');
  await pdf.getByRole('button', { name: 'Next match' }).click();
  await expect(pageNumber).toHaveValue('2');
  await expect(pdf.locator('mark.pdf-match')).toHaveText('excerpt');
  await pdf.getByRole('button', { name: 'Previous match' }).click();
  await expect(pageNumber).toHaveValue('1');
  await query.fill('nothing matches this phrase');
  await query.press('Enter');
  await expect(pdf.getByRole('status')).toHaveText('No matches');

  const divider = page.getByRole('separator', { name: 'Resize PDF pane' });
  await expect(divider).toHaveAttribute('aria-valuenow', '30');
  await divider.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', '28');
  const handle = (await divider.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 120, handle.y + handle.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(divider).toHaveAttribute('aria-valuenow', '36');

  await page.getByRole('button', { name: 'Hide PDF' }).click();
  await expect(pdf).toBeHidden();
  await expect(page.getByRole('tabpanel')).toBeVisible();
  await page.getByRole('button', { name: 'Show PDF' }).click();
  await expect(divider).toHaveAttribute('aria-valuenow', '36');
  await expect(pageNumber).toHaveValue('1');
  await expect(pdf.getByRole('button', { name: /current zoom 125%/ })).toBeVisible();
  await pdf.getByRole('button', { name: /Fit to width/ }).click();
  await expect(pdf.getByRole('button', { name: /current zoom 100%/ })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(divider).toBeHidden();
  await page.getByRole('button', { name: 'Hide PDF' }).click();
  await expect(page.getByRole('tabpanel')).toBeInViewport();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('manages shared tabs while retaining separate canvas drafts', async ({ page, browser, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openProject(page, baseURL!, 'Canvas workspace');
  const tabs = page.getByRole('tab');
  const canvas = page.getByRole('tabpanel');
  const add = page.getByRole('button', { name: 'Add tab', exact: true });
  const manage = page.getByRole('button', { name: 'Manage tab' });
  const other = await browser.newPage();
  try {
    expect((await other.request.post('/api/auth/login', {
      headers: { Origin: baseURL! }, data: { email: 'two@example.test', password: 'disposable-test-password' },
    })).status()).toBe(204);
    await other.goto(page.url());
    await expect(other.getByRole('tab')).toHaveCount(4);
    await page.bringToFront();

    await add.click();
    let dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Tab name' }).fill('Decision log');
    await dialog.getByRole('button', { name: 'Add tab' }).click();
    const decision = page.getByRole('tab', { name: 'Decision log' });
    await expect(decision).toHaveAttribute('aria-selected', 'true');
    const tabId = await decision.getAttribute('id');

    const rectangle = page.getByRole('radio', { name: 'Rectangle', exact: true });
    await canvas.locator('label').filter({ has: rectangle }).click();
    await expect(rectangle).toBeChecked();
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width * 0.45, bounds.y + bounds.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.65, bounds.y + bounds.height * 0.6, { steps: 8 });
    await page.mouse.up();

    async function copyScene() {
      await page.evaluate(() => navigator.clipboard.writeText(''));
      await canvas.click({ position: { x: bounds.width * 0.35, y: bounds.height * 0.65 } });
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      return page.evaluate(() => navigator.clipboard.readText());
    }
    expect(await copyScene()).toContain('"type":"rectangle"');
    await page.getByRole('tab', { name: 'Ideas' }).click();
    expect(await copyScene()).not.toContain('"type":"rectangle"');
    await decision.click();
    expect(await copyScene()).toContain('"type":"rectangle"');

    await manage.click();
    dialog = page.getByRole('dialog', { name: 'Manage tab' });
    await dialog.getByRole('textbox', { name: 'Tab name' }).fill('Decisions');
    await dialog.getByRole('button', { name: 'Save name' }).click();
    const renamed = page.getByRole('tab', { name: 'Decisions', exact: true });
    await expect(renamed).toHaveAttribute('id', tabId!);
    await manage.click();
    await dialog.getByRole('button', { name: 'Move left' }).click();
    const order = ['Research notes', 'Ideas', 'Features', 'Decisions', 'Architecture'];
    await expect(tabs).toHaveText(order);
    await page.reload();
    await expect(tabs).toHaveText(order);
    await renamed.click();
    expect(await copyScene()).toContain('"type":"rectangle"');

    await other.getByRole('button', { name: 'Add tab', exact: true }).click();
    const teammateDialog = other.getByRole('dialog');
    await teammateDialog.getByRole('textbox', { name: 'Tab name' }).fill('Follow-up');
    await teammateDialog.getByRole('button', { name: 'Add tab' }).click();
    await expect(teammateDialog.getByRole('alert')).toContainText('A teammate changed the tabs');
    await expect(teammateDialog.getByRole('textbox')).toHaveValue('Follow-up');
    await teammateDialog.getByRole('button', { name: 'Close' }).click();
    await expect(other.getByRole('tab')).toHaveText(order);
    await other.reload();
    await expect(other.getByRole('tab')).toHaveText(order);

    await manage.click();
    await dialog.getByRole('button', { name: 'Delete…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete tab?' });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await dialog.getByRole('button', { name: 'Delete…' }).click();
    await confirm.getByRole('button', { name: 'Delete tab' }).click();
    await expect(renamed).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Architecture' })).toHaveAttribute('aria-selected', 'true');
  } finally {
    await other.close();
  }
});

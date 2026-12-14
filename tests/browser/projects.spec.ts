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

async function openProject(page: Page, origin: string, name: string, testClient?: string, pdfBytes?: Buffer) {
  const signedIn = await page.request.post('/api/auth/login', {
    headers: { Origin: origin, ...(testClient && { 'X-Forwarded-For': testClient }) },
    data: { email: 'one@example.test', password: 'disposable-test-password' },
  });
  expect(signedIn.status()).toBe(204);
  const { csrf_token } = await (await page.request.get('/api/auth/session')).json();
  const response = await page.request.post('/api/projects', {
    headers: { Origin: origin, 'X-SAM-CSRF': csrf_token },
    multipart: {
      name, problem_statement: 'How can we keep the source close?', request_id: randomUUID(),
      pdf: { name: 'field-notes.pdf', mimeType: 'application/pdf', buffer: pdfBytes ?? await readFile('sam_api/samples/field-notes.pdf') },
    },
  });
  expect(response.status()).toBe(201);
  const project = await response.json();
  await page.goto(`/projects/${project.id}`);
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

async function currentCanvas(page: Page, tabName = 'Research notes') {
  const path = '/api' + new URL(page.url()).pathname;
  const { tabs } = await (await page.request.get(path)).json() as { tabs: { id: string; name: string }[] };
  const tab = tabs.find(({ name }) => name === tabName);
  if (!tab) throw new Error(`No tab named ${tabName}`);
  return `${path}/tabs/${tab.id}/canvas`;
}

async function savedImages(page: Page, path: string) {
  const { records } = await (await page.request.get(path)).json() as {
    records: { element: { type: string; fileId: string; isDeleted: boolean } }[];
  };
  return records.flatMap(({ element }) => element.type === 'image' && !element.isDeleted ? [element.fileId] : []);
}

test('drags selected PDF text onto the canvas and opens the original page from copied quotes', async ({ page, browser, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openProject(page, baseURL!, 'Quote source', '192.0.2.62');
  const sourcePath = await currentCanvas(page);
  const pdf = page.getByRole('complementary', { name: 'Reference PDF' });
  const board = page.getByRole('tabpanel');
  const quoteButton = pdf.getByRole('button', { name: 'Quote selection' });
  const quote = board.getByRole('article', { name: 'PDF quote' });
  const sourceLink = quote.getByRole('button', { name: /Workshop field notes.*p\. 2/ });
  const originalPdf = await pdf.getByRole('link', { name: 'Open PDF' }).getAttribute('href');
  if (!originalPdf) throw new Error('The source PDF is unavailable');
  await expect(quoteButton).toBeDisabled();
  await pdf.getByRole('button', { name: 'Next page' }).click();
  const excerpt = 'Small teams work faster when they can see the source behind a decision.';
  const text = pdf.getByText(excerpt, { exact: true });
  async function selectExcerpt() {
    await text.scrollIntoViewIfNeeded();
    return text.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 3, y: rect.top + rect.height / 2 };
    });
  }
  await board.getByRole('button', { name: 'Zoom in' }).click();
  const start = await selectExcerpt();
  await expect(quoteButton).toBeEnabled();
  const bounds = (await board.boundingBox())!;
  const drop = { x: bounds.x + bounds.width * 0.62, y: bounds.y + bounds.height * 0.54 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(drop.x, drop.y, { steps: 18 });
  await page.mouse.move(drop.x + 1, drop.y + 1);
  await page.mouse.up();
  await expect(quote).toContainText(excerpt);
  const placed = (await quote.boundingBox())!;
  expect(Math.abs(placed.x + placed.width / 2 - drop.x)).toBeLessThan(10);
  expect(Math.abs(placed.y + placed.height / 2 - drop.y)).toBeLessThan(10);
  await expect.poll(async () => (await (await page.request.get(sourcePath)).json()).records.length).toBe(1);

  await page.reload();
  await page.getByRole('button', { name: 'Fit view' }).click();
  await page.getByRole('button', { name: 'Hide PDF' }).click();
  await sourceLink.click();
  await expect(pdf.getByRole('spinbutton', { name: 'Page number' })).toHaveValue('2');
  await expect(text).toBeVisible();
  await board.click({ position: { x: 220, y: 80 } });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(originalPdf.split('/').at(-1));

  await page.getByRole('tab', { name: 'Ideas' }).click();
  await board.click({ position: { x: 380, y: 230 } });
  await page.keyboard.press('ControlOrMeta+v');
  await expect(sourceLink).toBeVisible();
  await selectExcerpt();
  await quoteButton.focus();
  await page.keyboard.press('Enter');
  await expect(quote).toHaveCount(2);

  // Change the second PDF's title without changing PDF object offsets.
  const sample = await readFile('sam_api/samples/field-notes.pdf');
  const destinationPdf = Buffer.from(sample.toString('latin1').replaceAll('Workshop field notes', 'Destination document'), 'latin1');
  await openProject(page, baseURL!, 'Quote destination', '192.0.2.63', destinationPdf);
  const destination = await currentCanvas(page);
  const destinationUrl = page.url();
  await board.click({ position: { x: 380, y: 230 } });
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(async () => (await (await page.request.get(destination)).json()).records.length).toBe(1);

  const teammate = await browser.newPage();
  try {
    expect((await teammate.request.get(new URL(originalPdf, destinationUrl).href)).status()).toBe(401);
    await teammate.goto(destinationUrl);
    await teammate.getByLabel('Email').fill('two@example.test');
    await teammate.getByLabel('Password').fill('disposable-test-password');
    await teammate.getByRole('button', { name: 'Sign in', exact: true }).click();
    await teammate.getByRole('link', { name: 'Quote destination' }).click();
    const otherPdf = teammate.getByRole('complementary', { name: 'Reference PDF' });
    await expect(otherPdf.getByRole('heading', { name: 'Destination document' })).toBeVisible();
    await otherPdf.getByRole('button', { name: 'Next page' }).click();
    await otherPdf.getByRole('button', { name: 'Next page' }).click();
    const copiedQuote = teammate.getByRole('article', { name: 'PDF quote' });
    await teammate.getByRole('button', { name: 'Fit view' }).click();
    const copiedLink = copiedQuote.getByRole('button', { name: /Workshop field notes.*p\. 2/ });
    await teammate.getByRole('button', { name: 'Hide PDF' }).click();
    await copiedLink.click();
    await expect(otherPdf.getByRole('link', { name: 'Open PDF' })).toHaveAttribute('href', originalPdf);
    await expect(otherPdf.getByRole('spinbutton', { name: 'Page number' })).toHaveValue('2');
    await expect(otherPdf.getByText(excerpt, { exact: true })).toBeVisible();
    await expect(teammate).toHaveURL(destinationUrl);
    await otherPdf.getByRole('button', { name: 'Back to project PDF' }).click();
    await expect(otherPdf.getByRole('heading', { name: 'Destination document' })).toBeVisible();
    await expect(otherPdf.getByRole('spinbutton', { name: 'Page number' })).toHaveValue('3');

    await teammate.route(`**${originalPdf}`, (route) => route.fulfill({ status: 404 }));
    await copiedLink.click();
    await expect(otherPdf.getByRole('alert')).toHaveText('Could not open the PDF.');
    await expect(copiedQuote).toContainText(excerpt);
    await expect(otherPdf.getByRole('button', { name: 'Back to project PDF' })).toBeEnabled();
  } finally {
    await teammate.close();
  }
});

test('adds visible, separately positioned sticky notes beside a canvas checklist', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openProject(page, baseURL!, 'Sticky note placement', '192.0.2.57');
  await page.getByRole('button', { name: 'Hide PDF' }).click();
  await page.getByLabel('Add list').selectOption('checklist');
  const checklist = page.getByRole('article', { name: 'Checklist' });
  await checklist.getByLabel('Task, row 1').fill('Bring the workshop notes');
  const path = await currentCanvas(page);
  type Element = {
    type: string; x: number; y: number; width: number; height: number; isDeleted: boolean;
    originalText?: string; backgroundColor?: string;
  };
  async function scene() {
    const { records } = await (await page.request.get(path)).json() as { records: { element: Element }[] };
    return records.map(({ element }) => element).filter((element) => !element.isDeleted);
  }
  const sticky = page.getByRole('button', { name: '+ Sticky note', exact: true });
  await sticky.click();
  await page.getByLabel('Sticky note color').selectOption({ label: 'Blue' });
  await sticky.click();
  await expect.poll(async () => (await scene()).filter(({ type }) => type === 'rectangle')).toHaveLength(2);
  const elements = await scene();
  const list = elements.find(({ type }) => type === 'embeddable');
  const first = elements.find(({ type, backgroundColor }) => type === 'rectangle' && backgroundColor === '#ffe58b');
  const second = elements.find(({ type, backgroundColor }) => type === 'rectangle' && backgroundColor === '#bcdcf8');
  if (!list || !first || !second) throw new Error('The checklist and both notes should be saved');
  const overlaps = (a: Element, b: Element) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  expect(overlaps(first, list)).toBe(false);
  expect(overlaps(second, list)).toBe(false);
  expect(overlaps(first, second)).toBe(false);

  await page.getByRole('tabpanel').locator('.excalidraw').press('Enter');
  const note = page.locator('textarea[data-type="wysiwyg"]');
  await expect(note).toBeInViewport();
  await note.fill('Remember the workshop notes');
  await note.press('Escape');
  await expect.poll(async () => (await scene()).map(({ originalText }) => originalText))
    .toContain('Remember the workshop notes');

  await page.reload();
  await expect(checklist.getByLabel('Task, row 1')).toHaveValue('Bring the workshop notes');
  expect((await scene()).map(({ originalText }) => originalText)).toContain('Remember the workshop notes');
});

test('uploads, pastes, drops and copies private images into another project', async ({ page, browser, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openProject(page, baseURL!, 'Image source', '192.0.2.51');
  const sourceUrl = page.url();
  const sourceCanvas = await currentCanvas(page);
  const board = page.getByRole('tabpanel');
  const teammate = await browser.newPage();
  try {
    expect((await teammate.request.post('/api/auth/login', {
      headers: { Origin: baseURL!, 'X-Forwarded-For': '192.0.2.52' },
      data: { email: 'two@example.test', password: 'disposable-test-password' },
    })).status()).toBe(204);
    await teammate.goto(sourceUrl);
    await expect(teammate.getByRole('button', { name: '+ Image', exact: true })).toBeEnabled();

    const rejected = page.waitForResponse((response) => response.url().endsWith('/api/canvas-images'));
    await page.getByLabel('Canvas image files').setInputFiles({
      name: 'corrupt.png', mimeType: 'image/png', buffer: Buffer.from('invalid image bytes'),
    });
    expect((await rejected).status()).toBe(422);
    await expect(page.getByRole('alert')).toContainText('Choose a valid JPEG, PNG, or WebP image.');

    const preview = teammate.waitForResponse((response) => response.url().includes('/api/files/image-'));
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '+ Image', exact: true }).click();
    await (await chooser).setFiles('sam_api/samples/verification.png');
    await expect.poll(() => savedImages(page, sourceCanvas)).toHaveLength(1);
    const [fileId] = await savedImages(page, sourceCanvas);
    expect((await preview).headers()['content-type']).toBe('image/webp');

    await page.evaluate(async () => {
      const png = await (await fetch('/api/files/verification-image')).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    });
    await board.click({ position: { x: 350, y: 110 } });
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(() => savedImages(page, sourceCanvas)).toHaveLength(2);

    const dataTransfer = await page.evaluateHandle(async () => {
      const png = await (await fetch('/api/files/verification-image')).blob();
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], 'dropped.png', { type: 'image/png' }));
      return transfer;
    });
    const bounds = await board.boundingBox();
    if (!bounds) throw new Error('Canvas is unavailable');
    await board.dispatchEvent('drop', { dataTransfer, clientX: bounds.x + 175, clientY: bounds.y + 250 });
    await expect.poll(() => savedImages(page, sourceCanvas)).toEqual([fileId, fileId, fileId]);

    await board.click({ position: { x: 350, y: 110 } });
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(fileId);
    await page.keyboard.press('Delete');
    await expect.poll(() => savedImages(page, sourceCanvas)).toHaveLength(0);

    await openProject(page, baseURL!, 'Image destination', '192.0.2.53');
    const destination = await currentCanvas(page);
    await board.click({ position: { x: 380, y: 245 } });
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(() => savedImages(page, destination)).toEqual([fileId, fileId, fileId]);
    const loaded = teammate.waitForResponse((response) => response.url().endsWith(fileId));
    await teammate.goto(page.url());
    expect((await loaded).ok()).toBeTruthy();
    await expect(teammate.locator('.excalidraw__canvas.static')).toBeVisible();
    const guest = await browser.newPage();
    try {
      expect((await guest.request.get(`/api/files/${fileId}`)).status()).toBe(401);
    } finally {
      await guest.close();
    }
  } finally {
    await teammate.close();
  }
});

test('edits typed canvas lists, sorts and filters locally, and copies lists independently', async ({ page, browser, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openProject(page, baseURL!, 'List source', '192.0.2.54');
  const source = page.url();
  const teammate = await browser.newPage();
  try {
    await page.getByLabel('Add list').selectOption('checklist');
    const checklist = page.getByRole('article', { name: 'Checklist' });
    await checklist.getByLabel('Task, row 1').fill('Visit the workshop');
    await checklist.getByLabel('Done, row 1').check();
    await checklist.getByLabel('Assignee, row 1').selectOption({ label: 'Founder Two' });
    await expect(checklist.locator('.list-avatar')).toHaveText('FT');
    await checklist.getByLabel('Due date, row 1').fill('2026-12-20');
    await checklist.getByLabel('Notes, row 1').fill('Bring the reference PDF');
    await checklist.getByRole('button', { name: 'Add row' }).click();
    await checklist.getByLabel('Task, row 2').fill('Ask about access');
    await checklist.getByRole('button', { name: 'Move row 2 up' }).click();
    await expect(checklist.getByLabel('Task, row 1')).toHaveValue('Ask about access');
    await checklist.getByRole('button', { name: 'Task', exact: true }).click();
    await checklist.getByRole('button', { name: 'Task', exact: true }).click();
    await expect(checklist.locator('tbody tr').first().getByRole('textbox').first()).toHaveValue('Visit the workshop');
    await checklist.getByLabel('Filter by completion').selectOption('Done');
    await expect(checklist.locator('tbody tr')).toHaveCount(1);
    await expect(checklist.getByLabel('Done, row 2')).toBeChecked();
    await checklist.getByLabel('Filter by completion').selectOption('');
    await checklist.getByRole('button', { name: 'Task', exact: true }).click();
    await checklist.getByRole('button', { name: 'Delete row 1' }).click();
    await expect(checklist.getByLabel('Task, row 1')).toHaveValue('Visit the workshop');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    await page.getByRole('tab', { name: 'Ideas' }).click();
    await page.getByLabel('Add list').selectOption('leads');
    const leads = page.getByRole('article', { name: 'Lead list' });
    await leads.getByLabel('Name, row 1').fill('North Workshop');
    const phone = leads.getByLabel('Phone, row 1');
    await phone.fill('98765 43210');
    await phone.press('Enter');
    await expect(leads.getByRole('alert')).toContainText('Include + and country code.');
    await phone.fill('+91 (98765) 43210');
    await leads.getByLabel('Follow-up, row 1').fill('2026-12-22');
    await expect(phone).toHaveValue('+919876543210');
    await leads.getByLabel('Owner, row 1').selectOption({ label: 'Founder Three' });
    await leads.getByLabel('Status, row 1').selectOption('Qualified');
    await leads.getByLabel('Notes, row 1').fill('Send meeting notes');
    await leads.getByLabel('Filter lead list rows').fill('missing');
    await expect(leads.getByText('No matching rows.')).toBeVisible();
    await leads.getByLabel('Filter lead list rows').clear();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();

    expect((await teammate.request.post('/api/auth/login', {
      headers: { Origin: baseURL!, 'X-Forwarded-For': '192.0.2.55' },
      data: { email: 'two@example.test', password: 'disposable-test-password' },
    })).status()).toBe(204);
    await teammate.goto(source);
    await expect(teammate.getByLabel('Due date, row 1')).toHaveValue('2026-12-20');
    await teammate.getByRole('tab', { name: 'Ideas' }).click();
    await expect(teammate.getByLabel('Phone, row 1')).toHaveValue('+919876543210');
    await leads.getByLabel('Status, row 1').selectOption('Follow-up');
    await expect(teammate.getByLabel('Status, row 1')).toHaveValue('Follow-up');

    const board = page.getByRole('tabpanel');
    await board.click({ position: { x: 60, y: 110 } });
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('North Workshop');
    await openProject(page, baseURL!, 'List destination', '192.0.2.56');
    await board.click({ position: { x: 420, y: 260 } });
    await page.keyboard.press('ControlOrMeta+v');
    await expect(leads.getByLabel('Name, row 1')).toHaveValue('North Workshop');
    await teammate.goto(page.url());
    await teammate.getByLabel('Name, row 1').fill('Destination workshop');
    await expect(page.getByLabel('Name, row 1')).toHaveValue('Destination workshop');
    await page.goto(source);
    await page.getByRole('tab', { name: 'Ideas' }).click();
    await expect(page.getByLabel('Name, row 1')).toHaveValue('North Workshop');
    await teammate.goto(source);
    await teammate.getByRole('tab', { name: 'Ideas' }).click();
    await expect(teammate.getByLabel('Name, row 1')).toHaveValue('North Workshop');
    const path = await currentCanvas(page, 'Ideas');
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await teammate.route('**' + path, async (route) => {
      if (route.request().method() === 'PATCH') await gate;
      await route.continue();
    });
    try {
      await teammate.getByLabel('Name, row 1').fill('Private workshop draft');
      const accepted = page.waitForResponse((response) => response.url().endsWith(path)
        && response.request().method() === 'PATCH' && response.ok());
      await page.getByLabel('Notes, row 1').fill('Confirmed by both founders');
      await accepted;
    } finally {
      release();
    }
    await expect(teammate.getByRole('alert')).toContainText('A teammate changed this canvas');
    await expect(teammate.getByLabel('Name, row 1')).toHaveValue('Private workshop draft');
    await teammate.getByRole('button', { name: 'Preview shared canvas' }).click();
    await expect(teammate.getByLabel('Notes, row 1')).toHaveValue('Confirmed by both founders');
  } finally {
    await teammate.close();
  }
});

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

test('three founders see live cursors and elements before autosave, then catch up after reconnect', async ({ page, browser, baseURL }) => {
  await openProject(page, baseURL!, 'Live founder canvas', '192.0.2.31');
  const second = await browser.newPage();
  const third = await browser.newPage();
  const getHeading = (founder: Page) => founder.getByRole('textbox', { name: 'Heading' });
  const members = (founder: Page) => founder.getByRole('list', { name: 'Founders in this canvas' });
  const endpoint = '**/tabs/*/canvas';
  let allowPatch = () => {};
  const patchGate = new Promise<void>((resolve) => { allowPatch = resolve; });
  let online = true;
  let closeThird: (() => Promise<void>) | undefined;
  try {
    await third.routeWebSocket('**/canvas/live', (ws) => {
      if (!online) {
        void ws.close();
        return;
      }
      const upstream = ws.connectToServer();
      closeThird = async () => { await upstream.close(); await ws.close().catch(() => {}); };
    });
    for (const [founder, email, testClient] of [
      [second, 'two@example.test', '192.0.2.32'], [third, 'three@example.test', '192.0.2.33'],
    ] as const) {
      expect((await founder.request.post('/api/auth/login', {
        headers: { Origin: baseURL!, 'X-Forwarded-For': testClient },
        data: { email, password: 'disposable-test-password' },
      })).status()).toBe(204);
      await founder.goto(page.url());
    }
    await expect(members(page).getByRole('listitem')).toHaveCount(2);
    await expect(members(second).getByRole('listitem')).toHaveCount(2);
    await expect(members(third).getByRole('listitem')).toHaveCount(2);
    const project = await (await page.request.get('/api' + new URL(page.url()).pathname)).json();
    const visitor = await browser.newPage();
    try {
      await visitor.goto('/sign-in');
      const livePath = '/api/projects/' + project.id + '/tabs/' + project.tabs[0].id + '/canvas/live';
      expect(await visitor.evaluate(async (path) => new Promise<boolean>((resolve) => {
        const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + path);
        socket.onopen = () => { socket.close(); resolve(true); };
        socket.onclose = () => resolve(false);
      }), livePath)).toBe(false);
    } finally {
      await visitor.close();
    }
    await page.route(endpoint, async (route) => {
      if (route.request().method() === 'PATCH') await patchGate;
      await route.continue();
    });
    const thirdCanvas = third.getByRole('tabpanel');
    const rectangle = third.getByRole('radio', { name: 'Rectangle', exact: true });
    await thirdCanvas.locator('label').filter({ has: rectangle }).click();
    const thirdArea = (await thirdCanvas.boundingBox())!;
    await third.mouse.move(thirdArea.x + thirdArea.width * 0.35, thirdArea.y + thirdArea.height * 0.25);
    await third.mouse.down();
    await third.mouse.move(thirdArea.x + thirdArea.width * 0.47, thirdArea.y + thirdArea.height * 0.35, { steps: 6 });
    await page.getByRole('button', { name: 'Text block' }).click();
    await expect(getHeading(second)).toHaveValue('Heading');
    await expect(getHeading(third)).toHaveValue('Heading');
    await third.mouse.up();
    const area = (await page.getByRole('tabpanel').boundingBox())!;
    await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.35);
    await expect(second.getByRole('tabpanel').getByText('Founder One', { exact: true })).toBeVisible();
    await expect(third.getByRole('tabpanel').getByText('Founder One', { exact: true })).toBeVisible();
    const sent = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith('/canvas'));
    allowPatch();
    expect((await sent).ok()).toBeTruthy();
    await expect(page.getByText('Created by Founder One')).toBeVisible();
    await second.getByRole('button', { name: 'Sticky note' }).click();
    await expect(second.getByText('Created by Founder Two')).toBeVisible();

    online = false;
    await closeThird?.();
    await expect(members(page).getByRole('listitem')).toHaveCount(1);
    await third.route(endpoint, (route) => route.request().method() === 'PATCH' ? route.abort() : route.continue());
    await third.getByRole('button', { name: 'Sticky note' }).click();
    await expect(third.getByRole('alert')).toContainText('Your draft is kept in this browser');
    await getHeading(second).fill('Changed while you were away');
    await expect(getHeading(page)).toHaveValue('Changed while you were away');
    online = true;
    await third.unroute(endpoint);
    await expect(members(third).getByRole('listitem')).toHaveCount(2);
    await expect(getHeading(third)).toHaveValue('Changed while you were away');
    await expect(third.getByText('Created by Founder Three')).toBeVisible();

    await third.reload();
    await expect(getHeading(third)).toHaveValue('Changed while you were away');
    await expect(members(third).getByRole('listitem')).toHaveCount(2);
  } finally {
    allowPatch();
    await second.close();
    await third.close();
  }
});

test('saves native shapes, drawing, and connectors with undo and redo', async ({ page, baseURL }) => {
  await openProject(page, baseURL!, 'Brainstorming tools', '192.0.2.36');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Hide PDF' }).click();
  const projectId = new URL(page.url()).pathname.split('/').at(-1);
  const project = await (await page.request.get('/api/projects/' + projectId)).json();
  const endpoint = '/api/projects/' + projectId + '/tabs/' + project.tabs[0].id + '/canvas';
  const board = page.getByRole('tabpanel');
  type Element = { id: string; type: string; x: number; isDeleted: boolean; startBinding?: { elementId: string }; endBinding?: { elementId: string } };
  async function scene() {
    const { records } = await (await page.request.get(endpoint)).json() as { records: { element: Element }[] };
    return records.map(({ element }) => element).filter((element) => !element.isDeleted);
  }
  async function draw(tool: string, from: [number, number], to: [number, number]) {
    const radio = page.getByRole('radio', { name: tool, exact: true });
    await board.locator('label').filter({ has: radio }).click();
    const area = (await board.boundingBox())!;
    await page.mouse.move(area.x + area.width * from[0], area.y + area.height * from[1]);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * to[0], area.y + area.height * to[1], { steps: 9 });
    await page.mouse.up();
  }
  await draw('Rectangle', [0.27, 0.33], [0.39, 0.48]);
  await draw('Ellipse', [0.61, 0.33], [0.73, 0.48]);
  await draw('Diamond', [0.45, 0.57], [0.55, 0.73]);
  await draw('Arrow', [0.39, 0.405], [0.61, 0.405]);
  await draw('Draw', [0.62, 0.64], [0.76, 0.73]);
  await expect.poll(async () => (await scene()).map(({ type }) => type).sort()).toEqual(['arrow', 'diamond', 'ellipse', 'freedraw', 'rectangle']);
  const before = await scene();
  const rectangle = before.find(({ type }) => type === 'rectangle')!;
  const ellipse = before.find(({ type }) => type === 'ellipse')!;
  const arrow = before.find(({ type }) => type === 'arrow')!;
  expect(arrow.startBinding?.elementId).toBe(rectangle.id);
  expect(arrow.endBinding?.elementId).toBe(ellipse.id);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await scene()).some(({ type }) => type === 'freedraw')).toBe(false);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(async () => (await scene()).some(({ type }) => type === 'freedraw')).toBe(true);
  const selection = page.getByRole('radio', { name: /^Selection/ });
  await board.locator('label').filter({ has: selection }).click();
  const area = (await board.boundingBox())!;
  await page.mouse.move(area.x + area.width * 0.33, area.y + area.height * 0.33);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.37, area.y + area.height * 0.27, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await scene()).find(({ id }) => id === rectangle.id)?.x).toBeGreaterThan(rectangle.x + 20);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Fit view' })).toBeEnabled();
  await page.getByRole('button', { name: 'Fit view' }).click();
  const movedArrow = (await scene()).find(({ id }) => id === arrow.id)!;
  expect(movedArrow.startBinding?.elementId).toBe(rectangle.id);
  expect(movedArrow.endBinding?.elementId).toBe(ellipse.id);
  expect(movedArrow.x).not.toBe(arrow.x);

  await board.click({ position: { x: 350, y: 110 } });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  const copied = await page.evaluate(async () => JSON.parse(await navigator.clipboard.readText()) as { elements: Element[] });
  expect(copied.elements).toHaveLength(5);
  await openProject(page, baseURL!, 'Shared clipboard destination', '192.0.2.37');
  const destination = await (await page.request.get('/api' + new URL(page.url()).pathname)).json();
  const destinationEndpoint = '/api/projects/' + destination.id + '/tabs/' + destination.tabs[0].id + '/canvas';
  await board.getByRole('radio', { name: 'Rectangle', exact: true }).waitFor();
  await board.click({ position: { x: 350, y: 180 } });
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(async () => (await (await page.request.get(destinationEndpoint)).json()).records.length).toBe(5);
  const { records } = await (await page.request.get(destinationEndpoint)).json() as { records: { element: Element }[] };
  expect(records.every(({ element }) => !before.some(({ id }) => id === element.id))).toBeTruthy();
  expect(await scene()).toHaveLength(5);
});

test('same-element conflict keeps the losing draft through reload and allows returning to shared work', async ({ page, browser, baseURL }) => {
  await openProject(page, baseURL!, 'Canvas conflict recovery', '192.0.2.34');
  const teammate = await browser.newPage();
  const endpoint = '**/tabs/*/canvas';
  const heading = (founder: Page) => founder.getByRole('textbox', { name: 'Heading' });
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    await teammate.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Text block' }).click();
    await expect(page.getByText('Created by Founder One')).toBeVisible();
    expect((await teammate.request.post('/api/auth/login', {
      headers: { Origin: baseURL!, 'X-Forwarded-For': '192.0.2.35' },
      data: { email: 'two@example.test', password: 'disposable-test-password' },
    })).status()).toBe(204);
    await teammate.goto(page.url());
    await expect(heading(teammate)).toHaveValue('Heading');
    await teammate.route(endpoint, async (route) => {
      if (route.request().method() === 'PATCH') await gate;
      await route.continue();
    });
    await heading(teammate).fill('My private draft');
    const accepted = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().endsWith('/canvas'));
    await heading(page).fill('Shared decision');
    expect((await accepted).ok()).toBeTruthy();
    release();
    await expect(teammate.getByRole('alert')).toContainText('A teammate changed this canvas');
    await expect(heading(teammate)).toHaveValue('My private draft');
    await teammate.reload();
    await expect(teammate.getByRole('alert')).toContainText('A teammate changed this canvas');
    await expect(heading(teammate)).toHaveValue('My private draft');
    await teammate.getByRole('button', { name: 'Preview shared canvas' }).click();
    await expect(heading(teammate)).toHaveValue('Shared decision');
    await teammate.getByRole('button', { name: 'Keep draft and continue' }).click();
    await expect(teammate.getByRole('button', { name: 'Copy saved draft' })).toBeVisible();
    await teammate.getByRole('button', { name: 'Copy saved draft' }).click();
    await teammate.getByRole('tab', { name: 'Ideas' }).click();
    const newBoard = teammate.getByRole('tabpanel');
    await newBoard.getByRole('radio', { name: 'Rectangle', exact: true }).waitFor();
    await newBoard.click({ position: { x: 350, y: 180 } });
    await teammate.keyboard.press('ControlOrMeta+v');
    await expect(heading(teammate)).toHaveValue('My private draft');
    await teammate.getByRole('tab', { name: 'Research notes' }).click();
    await expect(heading(teammate)).toHaveValue('Shared decision');
  } finally {
    release();
    await teammate.close();
  }
});

test('recovers an unsaved draft after a teammate removes its tab and the project reloads', async ({ page, browser, baseURL }) => {
  await openProject(page, baseURL!, 'Removed tab recovery', '192.0.2.38');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const projectUrl = page.url();
  const projectPath = '/api' + new URL(projectUrl).pathname;
  const project = await (await page.request.get(projectPath)).json();
  const tabId = project.tabs.find(({ name }: { name: string }) => name === 'Ideas').id;
  const canvasPath = projectPath + '/tabs/' + tabId + '/canvas';
  const teammate = await browser.newPage();
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });

  try {
    await page.getByRole('tab', { name: 'Ideas' }).click();
    await expect(page.getByRole('button', { name: 'Text block' })).toBeEnabled();
    await page.route('**' + canvasPath, async (route) => {
      if (route.request().method() === 'PATCH') await gate;
      await route.continue();
    });
    const requested = page.waitForRequest((request) => request.method() === 'PATCH' && request.url().endsWith(canvasPath));
    await page.getByRole('button', { name: 'Text block' }).click();
    const heading = page.getByRole('textbox', { name: 'Heading' });
    await heading.fill('Unsaved ideas worth keeping');
    const loaded = page.waitForRequest((request) => request.url().includes('/api/files/image-'));
    await page.getByLabel('Canvas image files').setInputFiles('sam_api/samples/verification.png');
    const imageId = new URL((await loaded).url()).pathname.split('/').at(-1);
    await expect(page.getByRole('button', { name: '+ Image', exact: true })).toBeEnabled();
    await requested;

    expect((await teammate.request.post('/api/auth/login', {
      headers: { Origin: baseURL!, 'X-Forwarded-For': '192.0.2.39' },
      data: { email: 'two@example.test', password: 'disposable-test-password' },
    })).status()).toBe(204);
    const { csrf_token } = await (await teammate.request.get('/api/auth/session')).json();
    expect((await teammate.request.patch(projectPath + '/tabs', {
      headers: { Origin: baseURL!, 'X-SAM-CSRF': csrf_token },
      data: { action: 'delete', tab_id: tabId, revision: project.tabs_revision },
    })).status()).toBe(200);
    release();
    await expect(page.getByRole('alert')).toContainText('This tab was removed');
    await expect(heading).toHaveValue('Unsaved ideas worth keeping');
    await expect(heading).not.toBeEditable();
    await expect(page.getByRole('button', { name: 'Copy draft elements' })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('tab', { name: 'Ideas' })).toHaveCount(0);
    await page.getByText('Draft from a removed canvas tab', { exact: true }).click();
    const recovery = page.locator('.removed-canvas-drafts');
    await expect(recovery.getByText('Ideas', { exact: true })).toBeVisible();
    await recovery.getByRole('button', { name: 'Copy draft', exact: true }).click();
    await expect(recovery.getByRole('status')).toContainText('Draft copied');
    await page.getByText('Draft from a removed canvas tab', { exact: true }).click();

    const board = page.getByRole('tabpanel');
    await board.getByRole('radio', { name: 'Rectangle', exact: true }).waitFor();
    await board.click({ position: { x: 350, y: 180 } });
    await page.keyboard.press('ControlOrMeta+v');
    await expect(heading).toHaveValue('Unsaved ideas worth keeping');
    const restored = await currentCanvas(page);
    await expect.poll(() => savedImages(page, restored)).toEqual([imageId]);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect((await page.request.post('/api/auth/login', {
      headers: { Origin: baseURL!, 'X-Forwarded-For': '192.0.2.40' },
      data: { email: 'three@example.test', password: 'disposable-test-password' },
    })).status()).toBe(204);
    await page.goto(projectUrl);
    await expect(heading).toHaveValue('Unsaved ideas worth keeping');
    await expect(page.getByText('Draft from a removed canvas tab', { exact: true })).toHaveCount(0);
  } finally {
    release();
    await teammate.close();
  }
});

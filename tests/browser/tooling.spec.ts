import { expect, test } from '@playwright/test';

test('Chromium renders and interacts with a fixture', async ({ page }) => {
  await page.setContent(`
    <details>
      <summary>Verification details</summary>
      <p>Chromium is running.</p>
    </details>
  `);

  const result = page.getByText('Chromium is running.');
  await expect(result).toBeHidden();
  await page.getByText('Verification details').click();
  await expect(result).toBeVisible();
});

// Known bug: after Save override the dialog still says the latest overrides are
// applied, from the check of the override before it.
import { test, expect } from '@playwright/test';
import { addFromOrigin, fixture, openLocalPlugins } from './settings.mjs';

const NAME = 'lpm-fake-git';

test('a saved override that is not applied is not shown as verified', async ({ page }) => {
  fixture('init');
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  const dialog = page.getByRole('dialog', { name: `Dependency overrides — ${NAME}` });
  const submit = async (range, button) => {
    await card.getByRole('button', { name: 'Dependency overrides' }).click();
    await dialog.getByPlaceholder(/^dependency/).fill('ms');
    await dialog.getByPlaceholder('range').fill(range);
    await dialog.getByRole('button', { name: button }).click();
  };

  await addFromOrigin(page, settings, NAME);
  await submit('2.1.3', 'Apply override');
  await expect(page.getByTestId('lp-op')).toContainText('✔ apply override', { timeout: 90_000 });
  await submit('2.1.2', 'Save override');
  await expect(card.getByTestId('lp-running')).toContainText('not applied', { timeout: 60_000 });
  await card.getByRole('button', { name: 'Dependency overrides' }).click();
  await expect(dialog).toContainText('ms → 2.1.2');

  test.fail(true, 'known bug, no ticket yet: the override check of an earlier Apply is still shown after Save override');
  await expect(dialog).not.toContainText('latest overrides applied', { timeout: 2000 });
});

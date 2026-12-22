// Shared steps for the specs: open Settings → Local Plugins and add an installed plugin.
export async function openLocalPlugins(page, url) {
  await page.goto(url);
  // Two onboarding dialogs appear one after the other; dismiss both without entering credentials.
  await page.getByRole('dialog', { name: 'Preview Notice' }).getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog', { name: 'Get started' }).getByRole('button', { name: 'Close' }).click();

  return openSettings(page);
}

export async function openSettings(page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  const settings = page.getByRole('dialog').filter({ hasText: 'Local Plugins' }).first();
  await settings.getByText('Local Plugins', { exact: true }).click();
  return settings;
}

export async function migrate(page, settings, name) {
  await settings.getByRole('button', { name: '+ Add' }).click();
  const add = page.getByRole('dialog').last();
  await add.getByTestId(`lp-pick-${name}`).click();
  await add.getByRole('button', { name: 'Migrate to local' }).click();
}

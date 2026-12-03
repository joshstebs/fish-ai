import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Dialog regressions at phone size.
//
// Every test drives the real app on a 360 px wide phone viewport, the same
// width the clipping reports came from. The catches/quick-log flows are
// client-side (localStorage), so no backend or API key is needed: the app is
// allowed to fail its live-weather requests exactly as it does for a
// first-time visitor.

const PHONE = { width: 360, height: 640 };

async function openTab(page: Page, label: string) {
  const sidebarLink = page.locator('.sidebar-link', { hasText: label }).first();
  if (await sidebarLink.isVisible().catch(() => false)) {
    await sidebarLink.click();
    return;
  }
  const mobileNav = page.locator('nav[aria-label="Mobile navigation"]');
  const mobileLink = mobileNav.getByRole('button', { name: label, exact: true });
  if (await mobileLink.isVisible().catch(() => false)) {
    await mobileLink.click();
    return;
  }
  await mobileNav.getByRole('button', { name: 'More' }).click();
  await page.locator('#mobile-tools').getByRole('button', { name: label }).click();
}

async function focusIsInsideDialog(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return !!dialog && dialog.contains(document.activeElement);
  });
}

async function horizontalOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(PHONE);
  // Each test starts from a clean logbook/spots/profile: no borrowed state.
  await page.addInitScript(() => window.localStorage.clear());
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Logbook' }).first()).toBeVisible();
});

test('Save Spot Marker is reachable, labelled and tappable at 360x640', async ({ page }) => {
  await openTab(page, 'Spot Map');
  await expect(page.locator('main')).toHaveAttribute('data-view', 'spots');

  await page.getByRole('button', { name: 'Add Spot' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tag new fishing spot' });
  await expect(dialog).toBeVisible();

  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

  for (const label of [
    'Spot Name:',
    'Water Body / Lake Name:',
    'Top Target Species:',
    'Best Bait / Lure:',
    'Water Clarity:',
    'Average Depth (ft):',
    'Spot Notes & Structure Description:',
    'Spot Privacy:',
  ]) {
    await expect(dialog.getByLabel(label)).toBeVisible();
  }

  const close = dialog.getByRole('button', { name: 'Close new spot form' });
  const save = dialog.getByRole('button', { name: 'Save Spot Marker' });

  // The panel is taller than the viewport, so the overlay has to be its scroll
  // container: a centred flex overlay clips the panel's top at a negative
  // offset that cannot be scrolled to and strands the close button there.
  const layout = await dialog.evaluate((el) => {
    const overlay = el.parentElement;
    const rect = el.getBoundingClientRect();
    return {
      panelHeight: rect.height,
      panelTop: rect.top,
      overlayScrolls: !!overlay && overlay.scrollHeight > overlay.clientHeight,
      overlayOverflowY: overlay ? getComputedStyle(overlay).overflowY : null,
    };
  });
  expect(layout.panelHeight).toBeGreaterThan(PHONE.height);
  expect(layout.panelTop).toBeGreaterThanOrEqual(0);
  expect(layout.overlayScrolls).toBe(true);
  expect(layout.overlayOverflowY).toBe('auto');

  // From the top of the panel the dismiss control is fully on screen...
  await expect(close).toBeInViewport({ ratio: 1 });

  // ...and the primary action at the bottom of the panel is reachable by
  // scrolling the overlay, not clipped off the top of the viewport.
  await expect(save).toBeEnabled();
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 1 });

  // 44x44 minimum: the panel is the tallest dialog in the app (762 px), so the
  // primary action must stay a full-size touch target after the overlay scrolls.
  const box = await save.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(PHONE.height + 0.5);
});

test('Quick Log validation is visible and announced at 360x400', async ({ page }) => {
  // 400 px tall is the viewport left once the on-screen keyboard is open.
  await page.setViewportSize({ width: 360, height: 400 });

  await openTab(page, 'Logbook');
  await expect(page.locator('main')).toHaveAttribute('data-view', 'logbook');

  await page.getByRole('button', { name: 'Quick Log' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Quick Log' });
  await expect(dialog).toBeVisible();

  const save = dialog.getByRole('button', { name: 'Log Catch' });
  await save.scrollIntoViewIfNeeded();
  await save.click();

  const alert = dialog.getByRole('alert');
  await expect(alert).toHaveText('Pick a species first.');
  await expect(alert).toHaveAttribute('aria-live', 'assertive');
  // The message is at the top of a panel the user has scrolled past; it must be
  // brought into the viewport instead of sitting at a negative offset.
  await expect(alert).toBeInViewport({ ratio: 1 });

  const box = await alert.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(400 + 0.5);

  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);

  // The action row moves back below the fold when the message is announced;
  // it must still be reachable by scrolling.
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 1 });
});

test('keyboard focus stays inside the dialog and returns to the opener on close', async ({ page }) => {
  await openTab(page, 'Spot Map');
  const opener = page.getByRole('button', { name: 'Add Spot' });
  await opener.focus();
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Tag new fishing spot' });
  await expect(dialog).toBeVisible();
  expect(await focusIsInsideDialog(page)).toBe(true);

  const close = dialog.getByRole('button', { name: 'Close new spot form' });
  const save = dialog.getByRole('button', { name: 'Save Spot Marker' });

  // Focus starts on the panel, so the first Tab lands on the first control.
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();

  // Shift+Tab from the first control wraps to the last one, never to the page.
  await page.keyboard.press('Shift+Tab');
  await expect(save).toBeFocused();

  // Tab wraps forward too.
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();

  for (let i = 0; i < 24; i += 1) {
    await page.keyboard.press('Tab');
    expect(await focusIsInsideDialog(page)).toBe(true);
  }
  for (let i = 0; i < 24; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await focusIsInsideDialog(page)).toBe(true);
  }

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  // The page is scrollable again once the dialog is gone.
  expect(await page.evaluate(() => ({ html: document.documentElement.style.overflow, body: document.body.style.overflow })))
    .toEqual({ html: '', body: '' });
});

test('the Pro and shop dialogs trap focus on the same contract', async ({ page }) => {
  const proOpener = page.getByRole('button', { name: 'Try Pro', exact: true });
  await proOpener.click();
  const proDialog = page.getByRole('dialog', { name: 'Upgrade to FishAI Pro' });
  await expect(proDialog).toBeVisible();
  expect(await focusIsInsideDialog(page)).toBe(true);
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    expect(await focusIsInsideDialog(page)).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(proDialog).toBeHidden();
  await expect(proOpener).toBeFocused();

  await page.goto('/shop');
  await page.locator('a[href^="/shop/"]').first().click();
  const shopDialog = page.getByRole('dialog').first();
  await expect(shopDialog).toBeVisible();
  expect(await focusIsInsideDialog(page)).toBe(true);
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    expect(await focusIsInsideDialog(page)).toBe(true);
  }
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(shopDialog).toBeHidden();
});

test('a catch can be created from Quick Log and persists to the logbook', async ({ page }) => {
  await openTab(page, 'Logbook');
  const opener = page.getByRole('button', { name: 'Quick Log' }).first();
  await opener.click();

  const dialog = page.getByRole('dialog', { name: 'Quick Log' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Species *').selectOption('Largemouth Bass');
  await dialog.getByLabel('Length (in, optional)').fill('17.5');
  await dialog.getByLabel('Weight (lbs, optional)').fill('3.2');
  await dialog.getByLabel('Bait / Lure').fill('Wacky Senko');
  await dialog.getByLabel('Notes').fill('E2E catch: weed edge at dusk.');

  await dialog.getByRole('button', { name: 'Log Catch' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Catch logged!');
  await expect(dialog).toBeHidden();

  const stored = await page.evaluate(() => window.localStorage.getItem('fish_ai_catch_logbook'));
  expect(stored).not.toBeNull();
  const catches = JSON.parse(stored!);
  expect(catches).toHaveLength(1);
  expect(catches[0]).toMatchObject({
    species: 'Largemouth Bass',
    estimatedLength: '17.5 inches',
    estimatedWeight: '3.2 lbs',
    baitUsed: 'Wacky Senko',
  });

  await expect(page.locator('main').getByText('Largemouth Bass').first()).toBeVisible();
  await expect(page.locator('main').getByText('17.5 inches').first()).toBeVisible();

  // Closing by saving still hands focus back to the control that opened it.
  await expect(opener).toBeFocused();
});

test('no serious or critical axe violations in the converted dialogs at 360x640', async ({ page }) => {
  await openTab(page, 'Spot Map');
  await page.getByRole('button', { name: 'Add Spot' }).click();
  const addSpot = page.getByRole('dialog', { name: 'Tag new fishing spot' });
  await expect(addSpot).toBeVisible();

  const addSpotResults = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    addSpotResults.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
  ).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(addSpot).toBeHidden();

  await openTab(page, 'Logbook');
  await page.getByRole('button', { name: 'Quick Log' }).first().click();
  const quickLog = page.getByRole('dialog', { name: 'Quick Log' });
  await expect(quickLog).toBeVisible();

  const logResults = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(
    logResults.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
  ).toEqual([]);
});

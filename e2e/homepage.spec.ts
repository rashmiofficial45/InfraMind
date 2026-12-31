import { signInToTeam } from './team-login';
import { test, expect } from '@playwright/test';

test('public preview links each answer back to its own runbook', async ({page}) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL(/#explore$/);
  const demo = page.getByRole('region', { name: 'Guest demo' });
  const questions = demo.getByRole('combobox');
  await expect(questions.locator('option')).toHaveCount(9);
  await page.setViewportSize({width:320,height:720});
  await expect(questions.locator('option:checked')).toHaveText('Maintenance');
  await expect(demo.getByRole('heading')).toHaveText('Free guest demo');
  await expect(demo.getByText('Which Harbor region has the longer maintenance window, and by how many minutes?')).toBeVisible();
  expect(await demo.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await questions.selectOption({label: 'Is it broken?'});
  await demo.getByRole('button', {name: 'Run question'}).click();
  await expect(demo.locator('article')).toContainText('abstained');
  await demo.locator('summary').click();
  await expect(demo.locator('details')).toContainText('Context and query planning');
  await demo.getByRole('button', {name: 'Reset'}).click();
  await expect(demo.locator('article')).toHaveCount(0);
  await page.goto('/#demo');
  await expect(page).toHaveURL(/#demo$/);
  await page.reload();
  const preview = page.getByRole('region', { name: 'Guest demo' });
  for (const label of ['HTTP 502 errors', 'High CPU usage', 'Disk capacity', 'TLS certificates']) {
    const topic = preview.getByRole('group', { name: 'Runbook topics' }).getByRole('button', { name: label, exact: true });
    await topic.click();
    await expect(topic).toHaveAttribute('aria-pressed', 'true');
    const source = preview.locator('[aria-controls="runbook-source"]');
    await source.click();
    const quote = preview.locator('#runbook-source');
    await expect(quote).toBeVisible();
    const steps = await preview.getByRole('listitem').allTextContents();
    expect(steps.length).toBeGreaterThan(1);
    for (const step of steps) await expect(quote).toContainText(step);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('team links open a dismissible sign-in over the current homepage and keep the requested page', async ({ page }) => {
  await page.goto('/team#copilot');
  const dialog = page.getByRole('dialog', { name: 'Sign in to InfraMind' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#im-title')).toBeVisible();
  await expect(dialog.getByLabel('Email address')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close sign-in' }).click();
  await expect(dialog).toHaveCount(0);

  await page.goto('/team#knowledge');
  await signInToTeam(page);
  await expect(page.getByRole('heading', { name: 'Knowledge base', exact: true })).toBeVisible();
});

test('a local preview question survives sign-in without being submitted', async ({ page }) => {
  await page.goto('/#demo');
  const question = 'What should I check after a 502?';
  await page.getByLabel('Your question').fill(question);
  await page.getByRole('button', { name: 'Sign in to ask' }).click();
  await signInToTeam(page);
  await expect(page).toHaveURL(/\/team#copilot$/);
  await expect(page.getByLabel('Your question')).toHaveValue(question);
  await expect(page.locator('.message-answer')).toHaveCount(0);
});

test('guest demo remains usable when browser storage is denied', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, key, { get() { throw new DOMException('Access denied', 'SecurityError'); } });
    }
  });
  await page.goto('/#explore');
  await expect(page.getByRole('button', { name: 'Run question' })).toBeEnabled();
  await page.locator('.im-mode').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});

test('a delayed sign-in configuration cannot drop or replace the selected guest question', async ({ page }) => {
  let release!: () => void;
  // Hold configuration until the disabled controls have been checked. A fixed delay would race
  // page initialization on slower machines.
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/sign-in', async route => {
    await ready;
    await route.fulfill({json: {}});
  });
  await page.goto('/#explore');
  const question = page.getByRole('combobox', {name: 'Demo question'});
  const run = page.getByRole('button', {name: 'Run question'});
  try {
    // The model and its controls load only as the walkthrough approaches the viewport.
    await page.locator('#how-it-works').scrollIntoViewIfNeeded();
    await expect(page.locator('.trace-controls button').first()).toBeDisabled();
    await expect(question).toBeDisabled();
    await expect(run).toBeDisabled();
  } finally { release(); }
  await expect(run).toBeEnabled();
  // Team entry remounts the landing page at its original #explore anchor.
  await page.locator('#how-it-works').scrollIntoViewIfNeeded();
  await expect(page.locator('.trace-controls button').first()).toBeEnabled();
  await question.selectOption({label: 'Is it broken?'});
  const request = page.waitForRequest('**/api/demo/chat');
  await run.click();
  expect((await request).postDataJSON()).toEqual({index: 8});
  await expect(page.locator('#explore article')).toContainText('abstained');
});

test('the default comparison opens both citations even when sign-in is unavailable (simulated stream)', async ({page}) => {
  // A configuration outage still leaves the public demo available. Exercise the fallback
  // independently of the identity provider.
  await page.route('**/api/sign-in', route => route.fulfill({ status: 503, json: {} }));
  const answer = 'East lasts 35 minutes [1]. West lasts 50 minutes [2]. West is 15 minutes longer.';
  const sources = [
    { id: 1, title: 'Harbor east', text: 'East maintenance lasts 35 minutes.' },
    { id: 2, title: 'Harbor west', text: 'West maintenance lasts 50 minutes.' },
  ];
  const citations = sources.map(({ id, text }) => ({
    at: answer.indexOf('[' + id + ']'), sourceId: id, ranges: [{start: 0, end: text.length}],
  }));
  await page.route('**/api/demo/chat', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'data: ' + JSON.stringify({ type: 'done', state: 'answered', answer, sources, citations }) + '\n\n',
  }));
  await page.goto('/#explore');
  const demo = page.locator('#explore');
  const request = page.waitForRequest('**/api/demo/chat');
  await demo.getByRole('button', { name: 'Run question' }).click();
  expect((await request).postDataJSON()).toEqual({index: 2});
  await expect(demo.locator('article')).toContainText('15 minutes longer');
  for (const {id, title, text} of sources) {
    await demo.getByRole('button', {name: 'Source ' + id + ': ' + title}).press('Enter');
    await expect(demo.locator('blockquote')).toContainText(text);
  }
});

for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test('runbook walkthrough follows scroll in both directions with ' + reducedMotion, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    const section = page.locator('#how-it-works');
    for (const [width, height] of [[1440, 900], [390, 844], [320, 720]]) {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await section.waitFor();
      await page.evaluate(() => document.fonts.ready);
      for (const step of [0, 1, 2, 3, 2, 1, 0]) {
        await section.evaluate((root, step) => {
          const pin = root.firstElementChild as HTMLElement;
          scrollTo({ top: scrollY + root.getBoundingClientRect().top - parseFloat(getComputedStyle(pin).top)
            + (root.offsetHeight - pin.offsetHeight) * (step + .5) / 4, behavior: 'instant' });
        }, step);
        await expect(section.locator('.trace-step').nth(step)).toHaveAttribute('aria-pressed', 'true');
        await expect(section.locator('.trace-labels strong')).toHaveText(
          ['Harbor operations', 'Maintenance windows', '50 − 35 = 15 min', 'West is 15 min longer'][step]);
        await expect(section.locator('.trace-stage')).toBeInViewport({ratio:.99});
        await expect(section.locator('a')).toBeInViewport({ratio:.95});
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}

test('3D model rotates, picks a surface and exposes all layers by keyboard', async ({page}) => {
  await page.goto('/#how-it-works');
  const model = page.locator('.trace-stage');
  const canvas = model.locator('canvas');
  await expect(canvas).toBeVisible();
  const pixels = () => canvas.evaluate(el => (el as HTMLCanvasElement).toDataURL().slice(-3000));
  const before = await pixels();
  await model.getByRole('button', {name:'Rotate right'}).press('Enter');
  await expect.poll(pixels).not.toBe(before);
  const box = (await canvas.boundingBox())!;
  const rotated = await pixels();
  await page.mouse.move(box.x + box.width * .32, box.y + box.height * .43);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .43, {steps:5});
  await page.mouse.up();
  await expect.poll(pixels).not.toBe(rotated);
  await expect(model.locator('strong')).toHaveAttribute('data-detail','false');
  await canvas.click({position:{x:box.width*.5,y:box.height*.43}});
  await expect(model.getByRole('button',{name:'Evidence'})).toHaveAttribute('aria-pressed','true');
  for (const name of ['Search','Runbooks','Evidence']) {
    const button = model.getByRole('button',{name,exact:true});
    await button.press('Space');
    await expect(button).toHaveAttribute('aria-pressed','true');
    await expect(model.locator('strong')).toHaveAttribute('data-detail','true');
  }
});

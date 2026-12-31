import { expect, test } from '@playwright/test';

const space = { _id: '8'.repeat(24), name: 'Manuals', files: 0, parts: 0 };
// The smallest PDF with something to draw: one page, filled with a dark rectangle.
const pdf = (() => {
  const draw = '0 0 0 rg 0 0 200 200 re f';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<<>>>>', `<</Length ${draw.length}>>stream\n${draw}\nendstream`];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj${body}endobj\n`; return at; });
  const xref = out.length;
  return Buffer.from(out + 'xref\n0 5\n0000000000 65535 f \n' + offsets.map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('')
    + `trailer<</Size 5/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
})();

test('the upload card draws the file, reports a failure and finishes after a retry', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => { if (/Content Security Policy/i.test(message.text())) problems.push(message.text()); });
  let sent = 0;
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.route('**/api/auth/session', route => route.fulfill({ json: { _id: '1'.repeat(24), email: 'reader@example.test', role: 'operator' } }));
  await page.route('**/api/health', route => route.fulfill({ json: { database: true, ollama: true, chatReady: true, embeddingReady: true,
    busy: false, model: 'qwen3.5:4b-q4', embedding: 'x' } }));
  await page.route('**/api/spaces', route => route.fulfill({ json: [space] }));
  await page.route('**/api/spaces/*/files', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    return ++sent === 1 ? route.fulfill({ status: 503, json: { error: 'The model is restarting' } })
      : route.fulfill({ status: 201, json: { _id: '9'.repeat(24), title: 'Pump.pdf', parts: 1, createdAt: new Date().toISOString() } });
  });
  await page.goto('/team');
  await page.getByRole('button', { name: 'Upload files' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add files' });
  const picker = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'browse files' }).click();
  await (await picker).setFiles({ name: 'Pump.pdf', mimeType: 'application/pdf', buffer: pdf });
  const bar = dialog.getByRole('progressbar', { name: 'Upload of Pump.pdf' });
  await expect(bar).toHaveAttribute('aria-valuenow', '0');
  await dialog.getByRole('button', { name: 'Upload 1 file' }).click();
  await expect(dialog.getByText('The model is restarting')).toBeVisible();
  await expect(bar).toHaveAttribute('aria-valuenow', '0');
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByText('Ready', { exact: true })).toBeVisible();
  await expect(bar).toHaveAttribute('aria-valuenow', '100');
  // The finished picture shows the real page: its middle is the dark rectangle, not blank paper.
  await expect.poll(() => dialog.locator('.pixel-preview').evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('2d')!.getImageData(canvas.width * .42, canvas.height * .45, 1, 1).data[0]), { timeout: 10_000 }).toBeLessThan(40);
  expect(sent).toBe(2);
  expect(problems).toEqual([]);
});

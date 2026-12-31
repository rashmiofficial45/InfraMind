// Draws a picture of the chosen file for the upload card. Everything happens on this device.
const TEXT = /\.(md|txt|csv|log|json)$/i;
const extension = (name: string) => name.split('.').pop()?.toUpperCase() ?? 'FILE';

/** The first page of a PDF. The reader is large, so load it only when someone picks a PDF. */
async function firstPage(file: File, width: number): Promise<HTMLCanvasElement> {
  const { getDocument } = await import('unpdf/pdfjs');
  // Drawing glyphs as paths keeps fonts from the file out of the page's font list and its CSP.
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), disableFontFace: true, verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(4, width / natural.width) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.min(Math.ceil(viewport.height), Math.ceil(width * 1.5));
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    return canvas;
  } finally { void task.destroy(); }
}

/** The opening lines of a text file, laid out as a page. */
function textPage(name: string, text: string, width: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.ceil(width * 1.3);
  const c = canvas.getContext('2d')!;
  const u = width / 100;
  c.fillStyle = '#fffdf9';
  c.fillRect(0, 0, canvas.width, canvas.height);
  const kind = extension(name);
  const lines = text.replace(/\r/g, '').split('\n');
  let y = 11 * u;
  const clip = (value: string, limit: number) => {
    let out = value.slice(0, 160);
    while (out && c.measureText(out).width > limit) out = out.slice(0, -1);
    return out;
  };
  if (kind === 'CSV') {
    const rows = lines.filter(Boolean).slice(0, 18).map(line => line.split(',').slice(0, 5));
    const columns = Math.max(1, ...rows.map(row => row.length));
    const cell = 84 * u / columns;
    rows.forEach((row, r) => {
      if (r === 0) { c.fillStyle = '#c96f42'; c.fillRect(8 * u, y - 4.6 * u, 84 * u, 7 * u); }
      else if (r % 2 === 0) { c.fillStyle = '#f1e8dc'; c.fillRect(8 * u, y - 4.6 * u, 84 * u, 7 * u); }
      c.fillStyle = r ? '#3a3632' : '#ffffff';
      c.font = `${r ? 400 : 650} ${3.6 * u}px system-ui, sans-serif`;
      row.forEach((value, i) => c.fillText(clip(value.replace(/^"|"$/g, ''), cell - 3 * u), 9.5 * u + i * cell, y));
      y += 7 * u;
    });
    return canvas;
  }
  const mono = kind === 'JSON' || kind === 'LOG';
  let started = false;
  for (const raw of lines) {
    if (y > canvas.height) break;
    const line = mono ? raw : raw.trim();
    if (!line) { if (started) y += 2.4 * u; continue; }
    const heading = kind === 'MD' ? line.match(/^#{1,6}\s+(.*)/) : null;
    const bullet = !mono && line.match(/^(?:[-*+]|\d+[.)])\s+(.*)/);
    const size = heading ? (started ? 5 : 7) : mono ? 3.2 : 3.7;
    if (heading && started) y += 2 * u;
    c.font = `${heading ? 680 : 400} ${size * u}px ${mono ? 'ui-monospace, Menlo, monospace' : 'system-ui, sans-serif'}`;
    c.fillStyle = heading ? '#26221f' : '#4b4641';
    const words = (heading?.[1] ?? (bullet ? bullet[1] : line)).replace(mono ? /$^/ : /[*_`]/g, '').slice(0, 600);
    const left = bullet ? 12 * u : 8 * u;
    if (bullet) { c.save(); c.fillStyle = '#c96f42'; c.fillRect(8 * u, y - 2.2 * u, 1.8 * u, 1.8 * u); c.restore(); }
    let current = '';
    for (const word of mono ? [words] : words.split(/\s+/)) {
      const next = current ? current + ' ' + word : word;
      if (current && c.measureText(next).width > 92 * u - left) {
        c.fillText(current, left, y); y += size * 1.5 * u; current = word;
      } else current = next;
    }
    c.fillText(clip(current, 92 * u - left), left, y);
    y += size * 1.6 * u;
    started = true;
  }
  return canvas;
}

/** A still life: the file's own page on a plinth of warm paper, with a tag for its type. */
export async function drawPreview(file: File, width: number, height: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext('2d', { willReadFrequently: true })!;
  const wall = c.createLinearGradient(0, 0, width, height * .7);
  wall.addColorStop(0, '#e9ddcd'); wall.addColorStop(.55, '#d9c8b3'); wall.addColorStop(1, '#bca58c');
  c.fillStyle = wall;
  c.fillRect(0, 0, width, height);
  const floor = c.createLinearGradient(0, height * .68, 0, height);
  floor.addColorStop(0, 'rgb(150 116 86 / 0)'); floor.addColorStop(.2, 'rgb(150 116 86 / .35)'); floor.addColorStop(1, 'rgb(150 116 86 / .12)');
  c.fillStyle = floor;
  c.fillRect(0, height * .68, width, height * .32);

  const pageWidth = Math.round(Math.min(width * .5, height * .84));
  let page: HTMLCanvasElement;
  try {
    page = TEXT.test(file.name) ? textPage(file.name, await file.slice(0, 6000).text(), pageWidth * 2)
      : await firstPage(file, pageWidth * 2);
  } catch { page = textPage(file.name, '', pageWidth * 2); }
  const scale = Math.max(pageWidth / page.width, 0);
  const w = page.width * scale, h = page.height * scale;
  const x = width * .2, y = height * .11;
  c.save();
  c.shadowColor = 'rgb(74 48 28 / .42)'; c.shadowBlur = height * .11; c.shadowOffsetX = width * .035; c.shadowOffsetY = height * .03;
  c.fillStyle = '#fffdf9';
  c.fillRect(x, y, w, h);
  c.restore();
  c.imageSmoothingQuality = 'high';
  c.drawImage(page, x, y, w, h);

  // The type tag stands where the reference has its vase, and the ball keeps it company.
  const s = height * .25, tx = width * .765, ty = height * .3;
  const clay = c.createLinearGradient(tx, 0, tx + s, 0);
  clay.addColorStop(0, '#c56b3d'); clay.addColorStop(.3, '#d98a58'); clay.addColorStop(1, '#8a4526');
  c.save();
  c.shadowColor = 'rgb(74 48 28 / .4)'; c.shadowBlur = height * .07; c.shadowOffsetX = width * .02; c.shadowOffsetY = height * .02;
  c.fillStyle = clay;
  c.beginPath(); c.roundRect(tx, ty, s, s, s * .24); c.fill();
  c.restore();
  c.fillStyle = '#fff8f0'; c.textAlign = 'center'; c.textBaseline = 'middle';
  const kind = extension(file.name).slice(0, 4);
  c.font = `700 ${s * (kind.length > 3 ? .3 : .36)}px system-ui, sans-serif`;
  c.fillText(kind, tx + s / 2, ty + s * .52);
  const r = height * .095, bx = width * .88, by = height * .8;
  c.fillStyle = 'rgb(74 48 28 / .3)';
  c.beginPath(); c.ellipse(bx + r * .7, by + r * .92, r * 1.5, r * .2, 0, 0, 7); c.fill();
  const ball = c.createRadialGradient(bx - r * .35, by - r * .4, r * .1, bx, by, r);
  ball.addColorStop(0, '#75857d'); ball.addColorStop(.5, '#3b4a45'); ball.addColorStop(1, '#1d2725');
  c.fillStyle = ball;
  c.beginPath(); c.arc(bx, by, r, 0, 7); c.fill();
  return canvas;
}

// Ordered dithering, 8 × 8. Neighbouring thresholds are far apart, which gives the woven texture.
export const BAYER = (() => {
  let grid = [[0]];
  while (grid.length < 8) {
    const n = grid.length;
    grid = Array.from({ length: n * 2 }, (_, y) => Array.from({ length: n * 2 }, (_, x) =>
      grid[y % n][x % n] * 4 + [[0, 2], [3, 1]][y < n ? 0 : 1][x < n ? 0 : 1]));
  }
  return grid.flat().map(value => (value + .5) / 64);
})();

type Rgb = [number, number, number];
const PALETTE: Rgb[] = [[250, 244, 235], [226, 211, 192], [201, 180, 156], [196, 113, 67], [140, 86, 55], [62, 78, 73], [38, 33, 30]];
const PAPER: Rgb = [247, 240, 233], INK: Rgb = [42, 36, 32];
const GREYS: Rgb[] = [INK, [118, 112, 105], [181, 176, 168], PAPER];

function nearest(r: number, g: number, b: number): Rgb {
  let best = PALETTE[0], distance = Infinity;
  for (const color of PALETTE) {
    const d = (color[0] - r) ** 2 * .9 + (color[1] - g) ** 2 * 1.4 + (color[2] - b) ** 2 * .7;
    if (d < distance) { distance = d; best = color; }
  }
  return best;
}

/** Four rougher versions of the picture, from black squares to fine colour. The last stage is the picture. */
export function ditherStages(source: HTMLCanvasElement, unit: number): HTMLCanvasElement[] {
  const cells = [8, 5.4, 4, 2.6].map(size => size * unit);
  return cells.map((cell, stage) => {
    const w = Math.max(1, Math.round(source.width / cell)), h = Math.max(1, Math.round(source.height / cell));
    const small = document.createElement('canvas');
    small.width = w; small.height = h;
    const c = small.getContext('2d', { willReadFrequently: true })!;
    c.imageSmoothingQuality = 'high';
    c.drawImage(source, 0, 0, w, h);
    const image = c.getImageData(0, 0, w, h), data = image.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, t = BAYER[(y % 8) * 8 + x % 8];
      const r = data[i], g = data[i + 1], b = data[i + 2];
      let out: Rgb;
      if (stage < 2) {
        // Stretch the contrast, since the scene is mostly pale paper.
        const light = Math.min(1, Math.max(0, ((r * .3 + g * .59 + b * .11) / 255 - .3) / .66));
        out = stage === 0 ? (light > t * .92 ? PAPER : INK)
          : GREYS[Math.min(3, Math.floor(light * 3 + t))];
      } else if (stage === 2) {
        const n = (t - .5) * 62;
        out = nearest(r + n, g + n, b + n);
      } else {
        // Each channel reads its own threshold, so flat areas break into pink and green threads.
        const q = (value: number, dx: number, dy: number) =>
          Math.min(255, Math.floor(value / 51 + BAYER[((y + dy) % 8) * 8 + (x + dx) % 8]) * 51);
        out = [q(r, 0, 0), q(g, 1, 0), q(b, 0, 1)];
      }
      data[i] = out[0]; data[i + 1] = out[1]; data[i + 2] = out[2]; data[i + 3] = 255;
    }
    c.putImageData(image, 0, 0);
    return small;
  });
}

/** Where each finer version starts to sweep down the picture, as a share of the upload. */
export const SWEEPS = [.12, .33, .54, .75].map(start => ({ start, length: .21 }));

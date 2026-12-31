// Orthographic 3D runbook stack. Fine surface textures are rasterized once per
// theme at 3× resolution (1320×1320) so rotated plates stay razor sharp at DPR 2–3
// while scroll, drag, focus crossfades, and spacing ease smoothly with dt damping.

const SIZE = 440;
const HALF = SIZE / 2;
const VIEW_W = 760;
const VIEW_H = 640;
const TEX_SCALE = 3;
const TILT = 0.37;
const SLAB_DEPTH = 26;
const CORNER_R = 5;

// Single source of truth for East & West coordinates across ALL 3 layers,
// contour peaks, target reticles, comparison pillars, and provenance beams.
const EAST = { lx: -94, ly: 86, tx: HALF - 94, ty: HALF + 86 }; // (126, 306)
const WEST = { lx: 94, ly: -86, tx: HALF + 94, ty: HALF - 86 }; // (314, 134)
const EAST_HUB = { lx: EAST.lx * 0.45, ly: EAST.ly * 0.45, tx: HALF + EAST.lx * 0.45, ty: HALF + EAST.ly * 0.45 };
const WEST_HUB = { lx: WEST.lx * 0.45, ly: WEST.ly * 0.45, tx: HALF + WEST.lx * 0.45, ty: HALF + WEST.ly * 0.45 };

export type ThemeMode = 'dark' | 'light';

type Palette = {
  east: string;
  eastSoft: string;
  west: string;
  westSoft: string;
  overlap: string;
  grid: string;
  ruler: string;
  contourMinor: string;
  contourMajor: string;
  plateTopA: string;
  plateTopB: string;
  plateTopC: string;
  plateBorder: string;
  plateBorderLit: string;
  innerFrame: string;
  screw: string;
  wallLeft: [string, string, string];
  wallRight: [string, string, string];
  wallLip: string;
  wallGroove: string;
  wallStroke: string;
  wallSeam: string;
  wallTick: string;
  wallTickRecess: string;
  guidePin: string;
  shadow: string;
  hubRing: string;
  hubCore: string;
  labelBg: string;
  labelStroke: string;
  labelInk: string;
  bracket: string;
};

const PALETTES: Record<ThemeMode, Palette> = {
  dark: {
    east: '#5eead4',
    eastSoft: 'rgba(94, 234, 212, 0.22)',
    west: '#93c5fd',
    westSoft: 'rgba(147, 197, 253, 0.22)',
    overlap: '#e2e8f0',
    grid: 'rgba(203, 213, 225, 0.085)',
    ruler: 'rgba(203, 213, 225, 0.28)',
    contourMinor: 'rgba(198, 212, 228, 0.24)',
    contourMajor: 'rgba(241, 245, 249, 0.72)',
    plateTopA: 'rgba(50, 56, 65, 0.96)',
    plateTopB: 'rgba(21, 24, 29, 0.95)',
    plateTopC: 'rgba(30, 35, 42, 0.97)',
    plateBorder: 'rgba(203, 213, 225, 0.30)',
    plateBorderLit: 'rgba(248, 250, 252, 0.92)',
    innerFrame: 'rgba(226, 232, 240, 0.18)',
    screw: 'rgba(226, 232, 240, 0.68)',
    // Directional lighting: left front wall catches cool key light, right wall sits deeper
    wallLeft: ['#525b68', '#333a44', '#1d2229'],
    wallRight: ['#2b313a', '#191d23', '#0e1115'],
    wallLip: 'rgba(248, 250, 252, 0.30)',
    wallGroove: 'rgba(0, 0, 0, 0.55)',
    wallStroke: 'rgba(203, 213, 225, 0.36)',
    wallSeam: 'rgba(248, 250, 252, 0.52)',
    wallTick: 'rgba(203, 213, 225, 0.26)',
    wallTickRecess: 'rgba(0, 0, 0, 0.42)',
    guidePin: 'rgba(203, 213, 225, 0.30)',
    shadow: 'rgba(0, 0, 0, 0.52)',
    hubRing: 'rgba(248, 250, 252, 0.58)',
    hubCore: '#f8fafc',
    labelBg: 'rgba(18, 21, 25, 0.92)',
    labelStroke: 'rgba(255, 255, 255, 0.22)',
    labelInk: '#f4f4f5',
    bracket: 'rgba(241, 245, 249, 0.82)',
  },
  light: {
    east: '#0d9488',
    eastSoft: 'rgba(13, 148, 136, 0.18)',
    west: '#2563eb',
    westSoft: 'rgba(37, 99, 235, 0.18)',
    overlap: '#334155',
    grid: 'rgba(15, 23, 42, 0.065)',
    ruler: 'rgba(15, 23, 42, 0.24)',
    contourMinor: 'rgba(51, 65, 85, 0.22)',
    contourMajor: 'rgba(15, 23, 42, 0.68)',
    plateTopA: 'rgba(255, 255, 255, 0.97)',
    plateTopB: 'rgba(244, 246, 249, 0.96)',
    plateTopC: 'rgba(235, 239, 244, 0.98)',
    plateBorder: 'rgba(15, 23, 42, 0.18)',
    plateBorderLit: 'rgba(15, 23, 42, 0.78)',
    innerFrame: 'rgba(15, 23, 42, 0.11)',
    screw: 'rgba(15, 23, 42, 0.36)',
    // Anodized machined aluminum shading in light mode
    wallLeft: ['#eef2f6', '#d8dfe8', '#bcc6d4'],
    wallRight: ['#cbd5e1', '#b4c0cf', '#98a7ba'],
    wallLip: 'rgba(255, 255, 255, 0.88)',
    wallGroove: 'rgba(15, 23, 42, 0.18)',
    wallStroke: 'rgba(15, 23, 42, 0.22)',
    wallSeam: 'rgba(255, 255, 255, 0.90)',
    wallTick: 'rgba(15, 23, 42, 0.22)',
    wallTickRecess: 'rgba(255, 255, 255, 0.45)',
    guidePin: 'rgba(15, 23, 42, 0.20)',
    shadow: 'rgba(15, 23, 42, 0.18)',
    hubRing: 'rgba(15, 23, 42, 0.44)',
    hubCore: '#0f172a',
    labelBg: 'rgba(255, 255, 255, 0.95)',
    labelStroke: 'rgba(15, 23, 42, 0.16)',
    labelInk: '#0f172a',
    bracket: 'rgba(15, 23, 42, 0.74)',
  },
};

const noise = (x: number, y: number) => {
  const n = Math.sin(x * 213.13 + y * 71.91) * 44127;
  return n - Math.floor(n);
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function drawReticle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  color: string,
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.15;
  ctx.globalAlpha = 0.78;
  ctx.beginPath();
  ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.28;
  ctx.beginPath();
  ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
  ctx.stroke();

  // Precision crosshair tick marks outside the inner ring
  ctx.globalAlpha = 0.56;
  ctx.lineWidth = 0.9;
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * (rInner + 3), cy + dy * (rInner + 3));
    ctx.lineTo(cx + dx * (rOuter + 4), cy + dy * (rOuter + 4));
    ctx.stroke();
  }
  ctx.restore();
}

function makeTexture(layer: number, mode: ThemeMode) {
  const pal = PALETTES[mode];
  const surface = document.createElement('canvas');
  surface.width = surface.height = SIZE * TEX_SCALE;
  const ctx = surface.getContext('2d')!;
  ctx.scale(TEX_SCALE, TEX_SCALE);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Crisp subtle base drafting grid
  ctx.lineWidth = 0.6;
  ctx.strokeStyle = pal.grid;
  for (let i = 20; i <= SIZE - 20; i += 20) {
    ctx.beginPath();
    ctx.moveTo(i, 14);
    ctx.lineTo(i, SIZE - 14);
    ctx.moveTo(14, i);
    ctx.lineTo(SIZE - 14, i);
    ctx.stroke();
  }

  // Subtle edge graduation ruler ticks along all 4 sides
  ctx.strokeStyle = pal.ruler;
  ctx.lineWidth = 0.7;
  for (let i = 40; i <= SIZE - 40; i += 20) {
    const major = i % 80 === 0;
    const len = major ? 5.5 : 3;
    ctx.beginPath();
    ctx.moveTo(i, 10);
    ctx.lineTo(i, 10 + len);
    ctx.moveTo(i, SIZE - 10);
    ctx.lineTo(i, SIZE - 10 - len);
    ctx.moveTo(10, i);
    ctx.lineTo(10 + len, i);
    ctx.moveTo(SIZE - 10, i);
    ctx.lineTo(SIZE - 10 - len, i);
    ctx.stroke();
  }

  if (layer === 0) {
    // Layer 0 — Original Runbooks: crisp dual-ridge contour map centered EXACTLY on EAST/WEST
    for (let y = 26; y < SIZE - 20; y += 5.5) {
      const major = Math.round(y) % 22 === 0;
      ctx.beginPath();
      for (let x = 20; x <= SIZE - 20; x += 2) {
        const warp = x + 14 * Math.sin(y / 25);
        const eastPeak = Math.exp(-((warp - EAST.tx) ** 2 + (y - EAST.ty) ** 2) / 5200);
        const westPeak = Math.exp(-((warp - WEST.tx) ** 2 + (y - WEST.ty) ** 2) / 6200);
        const bridge = 0.24 * Math.exp(-((warp - HALF) ** 2 + (y - HALF) ** 2) / 4800);
        const h = (eastPeak * 0.85 + westPeak * 1.12 + bridge) * (48 + 3.5 * Math.cos(x / 10));
        if (x === 20) ctx.moveTo(x, y - h);
        else ctx.lineTo(x, y - h);
      }
      ctx.strokeStyle = major ? pal.contourMajor : pal.contourMinor;
      ctx.lineWidth = major ? 1.0 : 0.65;
      ctx.stroke();
    }
    // Exact aligned origin reticles (where Chapter 4 provenance beams land dead center!)
    drawReticle(ctx, EAST.tx, EAST.ty, 12, 24, pal.east);
    drawReticle(ctx, WEST.tx, WEST.ty, 12, 24, pal.west);
  } else if (layer === 1) {
    // Layer 1 — Hybrid Retrieval: smooth cubic Bezier routing lanes converging to center hub
    const hubX = HALF;
    const hubY = HALF;
    for (let i = 0; i < 36; i++) {
      const isWest = i >= 18;
      const idx = i % 18;
      const color = isWest ? pal.west : pal.east;
      const t = idx / 17;
      const sx = isWest ? 416 : 24;
      const sy = isWest ? 48 + t * 240 : 152 + t * 240;
      const c1x = isWest ? 310 - noise(i, 1) * 26 : 130 + noise(i, 1) * 26;
      const c1y = sy + (hubY - sy) * 0.16;
      const c2x = isWest ? 275 : 165;
      const c2y = hubY + (t - 0.5) * 42;

      ctx.strokeStyle = color;
      ctx.globalAlpha = idx % 3 === 0 ? 0.8 : 0.28;
      ctx.lineWidth = idx % 3 === 0 ? 1.2 : 0.72;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, hubX, hubY);
      ctx.stroke();

      if (idx % 2 === 0) {
        ctx.globalAlpha = idx % 4 === 0 ? 0.94 : 0.5;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(sx, sy, idx % 4 === 0 ? 2.7 : 1.85, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Crisp concentric center retrieval hub with fine radial ticks
    ctx.globalAlpha = 1;
    ctx.strokeStyle = pal.hubRing;
    for (const r of [14, 28, 48]) {
      ctx.globalAlpha = r === 14 ? 0.88 : r === 28 ? 0.44 : 0.2;
      ctx.lineWidth = r === 14 ? 1.2 : 0.85;
      ctx.beginPath();
      ctx.arc(hubX, hubY, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.36;
    ctx.lineWidth = 0.8;
    for (let deg = 0; deg < 360; deg += 30) {
      const a = (deg * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(hubX + Math.cos(a) * 31, hubY + Math.sin(a) * 31);
      ctx.lineTo(hubX + Math.cos(a) * 38, hubY + Math.sin(a) * 38);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = pal.hubCore;
    ctx.beginPath();
    ctx.arc(hubX, hubY, 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Etched physical terminal pads at exact EAST_HUB / WEST_HUB beam transit points!
    for (const [hx, hy, color] of [
      [EAST_HUB.tx, EAST_HUB.ty, pal.east],
      [WEST_HUB.tx, WEST_HUB.ty, pal.west],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(hubX, hubY);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = mode === 'dark' ? '#14171c' : '#ffffff';
      ctx.beginPath();
      ctx.arc(hx, hy, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(hx, hy, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  } else {
    // Layer 2 — Evidence Matrix: razor-sharp rounded passage cells centered EXACTLY on EAST/WEST
    const step = 9;
    for (let x = 24; x < SIZE - 24; x += step) {
      for (let y = 24; y < SIZE - 24; y += step) {
        const dEast = Math.hypot(x - EAST.tx, y - EAST.ty);
        const dWest = Math.hypot(x - WEST.tx, y - WEST.ty);
        const dMid = Math.hypot(x - HALF, y - HALF) * 1.48;
        const dist = Math.min(dEast, dWest, dMid);
        const density = 1 - dist / 150 + 0.12 * Math.cos(x / 20) + 0.08 * Math.sin(y / 14);
        const seed = noise(x, y);
        if (density < seed * 0.72) continue;

        const isOverlap = Math.abs(dEast - dWest) < 52 && dMid < 178;
        const fill = isOverlap ? pal.overlap : dEast < dWest ? pal.east : pal.west;
        ctx.globalAlpha = clamp01(0.18 + density * 0.76);
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.roundRect(x - 2.9, y - 2.9, 5.8, 5.8, 1.3);
        ctx.fill();
      }
    }
    // Precision crosshair reticles exactly around the matched East & West passage clusters
    drawReticle(ctx, EAST.tx, EAST.ty, 16, 40, pal.east);
    drawReticle(ctx, WEST.tx, WEST.ty, 16, 40, pal.west);
  }

  // Crisp inner plate frame & precision corner machined screws
  ctx.strokeStyle = pal.innerFrame;
  ctx.lineWidth = 0.85;
  ctx.strokeRect(10, 10, SIZE - 20, SIZE - 20);
  for (const cx of [19, SIZE - 19]) {
    for (const cy of [19, SIZE - 19]) {
      ctx.fillStyle = pal.screw;
      ctx.beginPath();
      ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = mode === 'dark' ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(cx - 1.4, cy);
      ctx.lineTo(cx + 1.4, cy);
      ctx.stroke();
    }
  }
  return surface;
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  accent: string,
  pal: Palette,
  alpha = 1,
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = '600 11.5px ui-monospace, "SFMono-Regular", Menlo, monospace';
  const tw = ctx.measureText(text).width;
  const padX = 10;
  const h = 23;
  const w = tw + padX * 2 + 10;
  const left = x - w / 2;
  const top = y - h / 2;

  ctx.fillStyle = pal.labelBg;
  ctx.strokeStyle = pal.labelStroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(left, top, w, h, 999);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(left + 9, y, 2.8, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = pal.labelInk;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, left + 16, y + 0.5);
  ctx.restore();
}

// Smooth continuous focus weights per layer [layer0, layer1, layer2]
// so plate borders & LED glows crossfade seamlessly as you scroll through chapters.
function computeLayerWeights(phase: number, selected: number): [number, number, number] {
  if (selected >= 0) {
    return [selected === 0 ? 1 : 0, selected === 1 ? 1 : 0, selected === 2 ? 1 : 0];
  }
  // Chapter 0 (0..1) -> Layer 2
  // Chapter 1 (1..2) -> Layer 1
  // Chapter 2 (2..3) -> Layer 2
  // Chapter 3 (3..4) -> Layer 0
  const to1 = smoothstep(0.68, 1.32, phase);
  const to2 = smoothstep(1.68, 2.32, phase);
  const to3 = smoothstep(2.68, 3.32, phase);

  const w2 = (1 - to1) + to2 * (1 - to3);
  const w1 = to1 * (1 - to2);
  const w0 = to3;
  return [clamp01(w0), clamp01(w1), clamp01(w2)];
}

export function createModel(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const textureCache = new Map<ThemeMode, HTMLCanvasElement[]>();
  const faces: Path2D[] = [];

  function getTextures(mode: ThemeMode) {
    let set = textureCache.get(mode);
    if (!set) {
      set = [0, 1, 2].map((l) => makeTexture(l, mode));
      textureCache.set(mode, set);
    }
    return set;
  }

  function pick(x: number, y: number) {
    ctx.resetTransform();
    for (let i = faces.length - 1; i >= 0; i--) {
      if (faces[i] && ctx.isPointInPath(faces[i], x, y)) return i;
    }
    return -1;
  }

  function draw(
    rotation: number,
    spread: number,
    phase: number,
    selected: number,
    mode: ThemeMode = 'dark',
    selectionFade = selected >= 0 ? 1 : 0,
  ) {
    const pal = PALETTES[mode];
    const textures = getTextures(mode);
    const scale = canvas.width / VIEW_W;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, VIEW_W, VIEW_H);

    const angle = (rotation * Math.PI) / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const project = (x: number, y: number, z: number) =>
      [VIEW_W / 2 + c * x - s * y, 350 + TILT * (s * x + c * y) - z] as const;

    const corners = [
      [-HALF, -HALF],
      [HALF, -HALF],
      [HALF, HALF],
      [-HALF, HALF],
    ] as const;

    const heights = [-spread, 0, spread];
    const focusWeights = computeLayerWeights(phase, selected);
    const searchWindow = smoothstep(0.68, 1.32, phase) * (1 - smoothstep(1.78, 2.34, phase));
    const traceStrength = smoothstep(2.68, 3.35, phase) * (1 - selectionFade);

    // Soft grounded shadow directly beneath bottom thick slab
    const shadowCenter = project(0, 0, -spread - SLAB_DEPTH - 20);
    const shadowGrad = ctx.createRadialGradient(
      shadowCenter[0],
      shadowCenter[1],
      48,
      shadowCenter[0],
      shadowCenter[1],
      305,
    );
    shadowGrad.addColorStop(0, pal.shadow);
    shadowGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = shadowGrad;
    ctx.beginPath();
    ctx.ellipse(shadowCenter[0], shadowCenter[1], 308, 102, 0, 0, Math.PI * 2);
    ctx.fill();

    // Draw plates bottom-to-top
    for (let layer = 0; layer < 3; layer++) {
      const z = heights[layer];
      const litW = focusWeights[layer];
      const points = corners.map(([x, y]) => project(x, y, z));

      const face = new Path2D();
      points.forEach(([x, y], i) => (i === 0 ? face.moveTo(x, y) : face.lineTo(x, y)));
      face.closePath();
      faces[layer] = face;

      // Smooth fade when isolating one layer or revealing Layer 1 underneath Layer 2
      const ghostTarget = selected >= 0 && selected !== layer ? 0.16 : 1;
      const layerOpacity =
        selected >= 0
          ? lerp(1, ghostTarget, selectionFade)
          : layer === 2
            ? 1 - 0.76 * searchWindow
            : 1;

      // Vertical dashed registration pins connecting plate corners
      if (layer > 0) {
        ctx.save();
        ctx.globalAlpha = lerp(0.14, 0.78, layerOpacity);
        ctx.setLineDash([2.5, 4.5]);
        ctx.strokeStyle = pal.guidePin;
        ctx.lineWidth = 0.9;
        for (const [x, y] of corners) {
          ctx.beginPath();
          ctx.moveTo(...project(x, y, heights[layer - 1]));
          ctx.lineTo(...project(x, y, z));
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Machined thick extruded side walls (directional key/fill lighting!)
      ctx.save();
      ctx.globalAlpha = layerOpacity;
      let frontCorner: readonly [number, number] | null = null;
      const visibleEdges: Array<{ a: readonly [number, number]; b: readonly [number, number] }> = [];

      for (let i = 0; i < 4; i++) {
        const a = points[i];
        const b = points[(i + 1) % 4];
        if (a[0] <= b[0]) continue; // back-facing wall
        visibleEdges.push({ a, b });

        const [x, y] = a;
        const [u, v] = b;
        // Directional shading based on wall horizontal normal direction
        const isLeftLitWall = (x + u) / 2 < VIEW_W / 2;
        const stops = isLeftLitWall ? pal.wallLeft : pal.wallRight;

        const wallGrad = ctx.createLinearGradient(x, y, u, v + SLAB_DEPTH);
        wallGrad.addColorStop(0, stops[0]);
        wallGrad.addColorStop(0.45, stops[1]);
        wallGrad.addColorStop(1, stops[2]);

        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(u, v);
        ctx.lineTo(u, v + SLAB_DEPTH);
        ctx.lineTo(x, y + SLAB_DEPTH);
        ctx.closePath();
        ctx.fillStyle = wallGrad;
        ctx.fill();

        // Top machined bright lip bevel right under glass face
        ctx.strokeStyle = pal.wallLip;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(x, y + 1.1);
        ctx.lineTo(u, v + 1.1);
        ctx.stroke();

        // Subtle recessed base shadow groove along bottom edge of thick slab
        ctx.strokeStyle = pal.wallGroove;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(x, y + SLAB_DEPTH - 0.9);
        ctx.lineTo(u, v + SLAB_DEPTH - 0.9);
        ctx.stroke();

        // Outer hairline border
        ctx.strokeStyle = pal.wallStroke;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + SLAB_DEPTH);
        ctx.moveTo(u, v);
        ctx.lineTo(u, v + SLAB_DEPTH);
        ctx.moveTo(x, y + SLAB_DEPTH);
        ctx.lineTo(u, v + SLAB_DEPTH);
        ctx.stroke();

        // Precision machined recessed ventilation / telemetry slots across the thick band
        for (let j = 2; j <= 34; j++) {
          const t = j / 36;
          const sx = x + (u - x) * t;
          const sy = y + (v - y) * t;
          const isLed = j <= 4;
          if (isLed && litW > 0.04) {
            // Subtle LED glow proportional to smooth focus weight
            ctx.fillStyle = pal.wallTickRecess;
            ctx.fillRect(sx, sy + 9.5, 2.2, 6.2);
            ctx.save();
            ctx.globalAlpha = layerOpacity * litW;
            ctx.fillStyle = j % 2 ? pal.east : pal.west;
            ctx.fillRect(sx, sy + 10.2, 2.2, 4.8);
            ctx.restore();
          } else {
            ctx.fillStyle = pal.wallTickRecess;
            ctx.fillRect(sx, sy + 9.5, 1.9, 6.0);
            ctx.fillStyle = pal.wallTick;
            ctx.fillRect(sx, sy + 10.1, 1.9, 4.2);
          }
        }
      }

      // Crisp bright vertical seam where the two visible thick walls meet
      if (visibleEdges.length === 2) {
        const lowest = visibleEdges
          .flatMap((e) => [e.a, e.b])
          .reduce((best, p) => (p[1] > best[1] ? p : best));
        frontCorner = lowest;
      }
      if (frontCorner) {
        ctx.strokeStyle = pal.wallSeam;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(frontCorner[0], frontCorner[1] + 0.5);
        ctx.lineTo(frontCorner[0], frontCorner[1] + SLAB_DEPTH - 0.5);
        ctx.stroke();
      }

      // Top glass surface with crisp 3× supersampled CAD texture
      ctx.save();
      ctx.transform(c, TILT * s, -s, TILT * c, ...points[0]);

      const glass = ctx.createLinearGradient(0, 0, SIZE, SIZE);
      glass.addColorStop(0, pal.plateTopA);
      glass.addColorStop(0.5, pal.plateTopB);
      glass.addColorStop(1, pal.plateTopC);

      ctx.beginPath();
      ctx.roundRect(0, 0, SIZE, SIZE, CORNER_R);
      ctx.fillStyle = glass;
      ctx.fill();

      ctx.save();
      ctx.clip();
      ctx.drawImage(textures[layer], 0, 0, SIZE, SIZE);

      // Smooth fade-in/out retrieval pulse ring on Layer 1
      if (layer === 1 && selected < 0 && searchWindow > 0.02) {
        const pulse = ((phase - 0.85) % 1 + 1) % 1;
        const r = 16 + pulse * 176;
        const fade = Math.sin(Math.PI * pulse); // zero at both ends = seamless wrap!
        ctx.globalAlpha = searchWindow * fade * 0.62;
        ctx.strokeStyle = pal.hubCore;
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.arc(HALF, HALF, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      // Smoothly crossfaded glass rim highlight (zero snap at chapter boundaries!)
      ctx.strokeStyle = pal.plateBorder;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.roundRect(0, 0, SIZE, SIZE, CORNER_R);
      ctx.stroke();

      if (litW > 0.01) {
        ctx.save();
        ctx.globalAlpha = layerOpacity * litW;
        ctx.strokeStyle = pal.plateBorderLit;
        ctx.lineWidth = 1.85;
        ctx.beginPath();
        ctx.roundRect(0, 0, SIZE, SIZE, CORNER_R);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
      ctx.restore();
    }

    // Precision 3D comparison pillars (Chapter 3: 35 min vs 50 min + delta bracket)
    const barRise =
      smoothstep(1.72, 2.32, phase) * (1 - smoothstep(2.86, 3.36, phase)) * (1 - selectionFade);
    if (barRise > 0.01) {
      const specs = [
        { x: EAST.lx, y: EAST.ly, val: 35, label: '35 min', color: pal.east, soft: pal.eastSoft },
        { x: WEST.lx, y: WEST.ly, val: 50, label: '50 min', color: pal.west, soft: pal.westSoft },
      ];
      const projectedBars = specs
        .map((spec) => ({ ...spec, base: project(spec.x, spec.y, spread) }))
        .sort((a, b) => a.base[1] - b.base[1]);

      const scaleH = 1.56 * barRise;
      const hEast = 35 * scaleH;
      const hWest = 50 * scaleH;

      for (const bar of projectedBars) {
        const [bx, by] = bar.base;
        const h = bar.val * scaleH;

        ctx.save();
        ctx.globalAlpha = barRise;

        // Soft glowing base pad on exact reticle center
        ctx.fillStyle = bar.soft;
        ctx.beginPath();
        ctx.ellipse(bx, by, 30, 11, 0, 0, Math.PI * 2);
        ctx.fill();

        // Sleek extruded cylindrical column with machined specular highlight
        const bodyGrad = ctx.createLinearGradient(bx - 18, by, bx + 18, by);
        bodyGrad.addColorStop(0, bar.color);
        bodyGrad.addColorStop(0.42, mode === 'dark' ? '#1e293b' : '#f8fafc');
        bodyGrad.addColorStop(1, bar.color);
        ctx.globalAlpha = 0.9 * barRise;
        ctx.fillStyle = bodyGrad;
        ctx.beginPath();
        ctx.moveTo(bx - 18, by - h);
        ctx.lineTo(bx - 18, by);
        ctx.ellipse(bx, by, 18, 6.8, 0, Math.PI, 0, true);
        ctx.lineTo(bx + 18, by - h);
        ctx.closePath();
        ctx.fill();

        // Crisp beveled top cap
        ctx.globalAlpha = barRise;
        ctx.fillStyle = bar.color;
        ctx.beginPath();
        ctx.ellipse(bx, by - h, 18, 6.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = mode === 'dark' ? 'rgba(255,255,255,0.78)' : 'rgba(15,23,42,0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        // Smooth fade-in pill (zero instant pop!)
        const pillAlpha = smoothstep(0.35, 0.85, barRise);
        drawPill(ctx, bx, by - h - 18 - (1 - pillAlpha) * 4, bar.label, bar.color, pal, pillAlpha);
      }

      // Smooth fade-in architectural bracket highlighting the exact +15 min delta
      const bracketAlpha = smoothstep(0.45, 0.9, barRise);
      if (bracketAlpha > 0.01) {
        const eastBase = projectedBars.find((b) => b.val === 35)!.base;
        const westBase = projectedBars.find((b) => b.val === 50)!.base;
        const eastTop = [eastBase[0], eastBase[1] - hEast] as const;
        const westTop = [westBase[0], westBase[1] - hWest] as const;
        const midX = (eastTop[0] + westTop[0]) / 2;
        const midY = Math.max(eastTop[1], westTop[1]) - 18;
        ctx.save();
        ctx.globalAlpha = bracketAlpha;
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = pal.bracket;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(eastTop[0], eastTop[1]);
        ctx.lineTo(westTop[0], eastTop[1]);
        ctx.lineTo(westTop[0], westTop[1]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        drawPill(ctx, midX, midY - (1 - bracketAlpha) * 4, '+15 min delta', pal.east, pal, bracketAlpha);
      }
    }

    // Chapter 4 (*Check the answer*): exact 3D vertical provenance beams tying
    // Layer 2 reticle -> Layer 1 etched terminal pad -> Layer 0 source contour origin
    if (traceStrength > 0.01) {
      const anchors = [
        { p: EAST, h: EAST_HUB, label: 'East · [1]', color: pal.east },
        { p: WEST, h: WEST_HUB, label: 'West · [2]', color: pal.west },
      ];
      for (const anchor of anchors) {
        const pTop = project(anchor.p.lx, anchor.p.ly, spread);
        const pMid = project(anchor.h.lx, anchor.h.ly, 0);
        const pBot = project(anchor.p.lx, anchor.p.ly, -spread);

        ctx.save();
        ctx.globalAlpha = 0.88 * traceStrength;
        ctx.strokeStyle = anchor.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pTop[0], pTop[1]);
        ctx.lineTo(pMid[0], pMid[1]);
        ctx.lineTo(pBot[0], pBot[1]);
        ctx.stroke();

        // Hairline vertical laser datum connecting exact top/bottom reticle origins
        ctx.globalAlpha = 0.34 * traceStrength;
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pTop[0], pTop[1]);
        ctx.lineTo(pBot[0], pBot[1]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Precision concentric anchor rings snapped dead-center onto all 3 planes
        ctx.globalAlpha = traceStrength;
        for (const [px, py, rad] of [
          [pTop[0], pTop[1], 14],
          [pMid[0], pMid[1], 9],
          [pBot[0], pBot[1], 12],
        ] as const) {
          ctx.fillStyle = anchor.color;
          ctx.beginPath();
          ctx.ellipse(px, py, 3.6, 2.2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = anchor.color;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.ellipse(px, py, rad, rad * TILT, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();

        const pillAlpha = smoothstep(0.32, 0.85, traceStrength);
        drawPill(ctx, pTop[0], pTop[1] - 26 - (1 - pillAlpha) * 4, anchor.label, anchor.color, pal, pillAlpha);
      }
    }

    ctx.resetTransform();
  }

  function dispose() {
    for (const set of textureCache.values()) {
      for (const offscreen of set) {
        offscreen.width = 0;
        offscreen.height = 0;
      }
    }
    textureCache.clear();
    faces.length = 0;
  }

  return { draw, pick, dispose };
}

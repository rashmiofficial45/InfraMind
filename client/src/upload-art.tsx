import { useEffect, useRef, type ReactNode } from 'react';
import { BAYER, ditherStages, drawPreview, SWEEPS } from './upload-preview';
import './upload-art.css';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Match the canvas to its box and the screen's pixels. Returns the size in CSS pixels. */
function fit(canvas: HTMLCanvasElement) {
  const { clientWidth: width, clientHeight: height } = canvas;
  const ratio = Math.min(3, devicePixelRatio || 1);
  const w = Math.round(width * ratio), h = Math.round(height * ratio);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return { width, height, ratio };
}

/** The dotted drop area. Dark squares gather around the pointer while files are held over it. */
export function DropField({ over, pick, className = '', children }: { over: boolean; pick?: () => void; className?: string; children: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const strength = useRef(0);
  useEffect(() => {
    const element = canvas.current!;
    let frame = 0;
    let target: { x: number; y: number } | null = null;
    let at: { x: number; y: number } | null = null;
    const draw = (time: number) => {
      frame = 0;
      const { width, height, ratio } = fit(element);
      const c = element.getContext('2d')!;
      const style = getComputedStyle(field.current!);
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, width, height);
      const pitch = 10.75;
      c.fillStyle = style.getPropertyValue('--drop-dot');
      const left = (width % pitch) / 2, top = (height % pitch) / 2;
      for (let y = top; y < height; y += pitch) for (let x = left; x < width; x += pitch) c.fillRect(x - 1, y - 1, 2, 2);

      const motion = !still();
      strength.current = motion ? strength.current + ((over ? 1 : 0) - strength.current) * .16 : over ? 1 : 0;
      const goal = target ?? { x: width / 2, y: height / 2 };
      at = !at || !motion ? goal : { x: at.x + (goal.x - at.x) * .2, y: at.y + (goal.y - at.y) * .2 };
      if (strength.current > .01) {
        c.fillStyle = style.getPropertyValue('--drop-ink');
        const half = pitch / 2, radius = Math.min(150, Math.max(70, height * .62)) * (motion ? 1 + Math.sin(time / 420) * .05 : 1);
        for (let row = 0; top + row * half < height; row++) for (let col = 0; left + col * half < width; col++) {
          const x = left + col * half, y = top + row * half;
          const near = 1 - Math.hypot((x - at.x) / 1.08, y - at.y) / radius;
          if (near > 0 && near ** 1.25 * .72 * strength.current > BAYER[(row % 8) * 8 + col % 8]) c.fillRect(x - 2, y - 2, 4, 4);
        }
      }
      if (motion && (over || strength.current > .01)) frame = requestAnimationFrame(draw);
    };
    const schedule = () => { frame ||= requestAnimationFrame(draw); };
    const follow = (event: DragEvent) => {
      const box = element.getBoundingClientRect();
      target = { x: Math.min(box.width, Math.max(0, event.clientX - box.left)), y: Math.min(box.height, Math.max(0, event.clientY - box.top)) };
      schedule();
    };
    if (over) window.addEventListener('dragover', follow);
    const size = new ResizeObserver(schedule);
    size.observe(element);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('dragover', follow);
      size.disconnect(); theme.disconnect();
    };
  }, [over]);
  return <div ref={field} className={'drop-field ' + className} data-over={over}
    onClick={event => { if (!(event.target as Element).closest('button')) pick?.(); }}>
    <canvas ref={canvas} aria-hidden="true"/>
    <svg className="drop-edge" aria-hidden="true"><rect x="1" y="1" rx="17"/></svg>
    {children}
  </div>;
}

/** The file's own first page, sharpening from black squares as its bytes leave this device. */
export function PixelPreview({ file, progress }: { file: File; progress: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const goal = useRef(progress);
  const wake = useRef<() => void>(() => undefined);
  useEffect(() => { goal.current = progress; wake.current(); }, [progress]);
  useEffect(() => {
    const element = canvas.current!;
    let frame = 0, live = true, shown = goal.current, last = 0, job = 0;
    let picture: HTMLCanvasElement | undefined, stages: HTMLCanvasElement[] = [];
    const draw = (time: number) => {
      frame = 0;
      if (!picture) return;
      // A small file can finish within one frame. Let the picture catch up; the numbers stay exact.
      const step = last ? Math.min(.05, (time - last) / 1400) : 0;
      last = time;
      shown = still() || goal.current < shown ? goal.current : Math.min(goal.current, shown + step);
      const c = element.getContext('2d')!, { width, height } = element;
      const layers = [...stages, picture];
      const paint = (layer: HTMLCanvasElement, from: number, to: number) => {
        c.save();
        c.beginPath(); c.rect(0, from, width, to - from); c.clip();
        c.imageSmoothingEnabled = layer === picture;
        c.drawImage(layer, 0, 0, width, height);
        c.restore();
      };
      paint(layers[0], 0, height);
      SWEEPS.forEach(({ start, length }, i) => {
        const part = Math.min(1, (shown - start) / length);
        if (part <= 0) return;
        const edge = Math.round(height * part);
        paint(layers[i + 1], 0, edge);
        if (part < 1) { c.fillStyle = 'rgb(255 255 255 / .85)'; c.fillRect(0, edge, width, Math.max(1, Math.round(height / 300))); }
      });
      if (shown !== goal.current) frame = requestAnimationFrame(draw); else last = 0;
    };
    const schedule = () => { frame ||= requestAnimationFrame(draw); };
    wake.current = schedule;
    const prepare = async () => {
      const current = ++job;
      const { width, height, ratio } = fit(element);
      if (!width || !height) return;
      const drawn = await drawPreview(file, element.width, element.height);
      if (!live || current !== job) return;
      picture = drawn;
      stages = ditherStages(drawn, ratio * Math.max(.42, width / 494));
      schedule();
    };
    const size = new ResizeObserver(() => void prepare());
    size.observe(element);
    return () => { live = false; wake.current = () => undefined; cancelAnimationFrame(frame); size.disconnect(); };
  }, [file]);
  return <canvas ref={canvas} className="pixel-preview" aria-hidden="true"/>;
}

/** Four rows of small squares. The leading edge breaks up instead of ending in a straight line. */
export function PixelBar({ progress, label, text }: { progress: number; label: string; text: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current!;
    const draw = () => {
      const { width, height, ratio } = fit(element);
      const c = element.getContext('2d')!, style = getComputedStyle(element);
      const ink = style.getPropertyValue('--drop-ink'), rest = style.getPropertyValue('--drop-rest');
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, width, height);
      const pitch = 2.75, columns = Math.floor(width / pitch), fade = 10;
      const edge = progress >= 1 ? columns + fade : progress * columns;
      for (let row = 0; row < 4; row++) for (let col = 0; col < columns; col++) {
        const lit = progress > 0 && (edge - col) / fade > BAYER[(row % 8) * 8 + (col * 3) % 8];
        c.fillStyle = lit ? ink : rest;
        c.fillRect(col * pitch, row * pitch, 2.15, 2.15);
      }
    };
    draw();
    const size = new ResizeObserver(draw);
    size.observe(element);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => { size.disconnect(); theme.disconnect(); };
  }, [progress]);
  return <div className="pixel-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.round(progress * 100)} aria-valuetext={text}><canvas ref={canvas} aria-hidden="true"/></div>;
}

import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Calculator,
  FileText,
  RotateCcw,
  RotateCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { createModel } from './runbook-model';

const chapters = [
  [
    'Choose the files',
    'Start with two Harbor runbooks. Which region has the longer maintenance window, and by how much?',
  ],
  [
    'Find the passages',
    'InfraMind searches for the words and meaning of your question, keeping each passage linked to its runbook.',
  ],
  [
    'Compare the numbers',
    'Both windows use minutes. InfraMind subtracts the shorter window from the longer one in code.',
  ],
  [
    'Check the answer',
    'Harbor west has 15 more minutes. Open either citation in the live demo to check the original wording.',
  ],
] as const;

const clamp = (x: number) => Math.max(0, Math.min(1, x));

const layers = [
  ['Runbooks', 'The original Harbor east and west documents.'],
  ['Search', 'Links between matching passages and their sources.'],
  ['Evidence', 'The selected passages for each region.'],
] as const;

const titles = [
  'Harbor operations',
  'Maintenance windows',
  '50 − 35 = 15 min',
  'West is 15 min longer',
] as const;

const chapterMeta: Array<{ sub: string; badge: string; icon: LucideIcon }> = [
  { sub: '2 scoped runbooks · Ready', badge: 'Input', icon: FileText },
  { sub: 'BM25 + qwen3-embedding:0.6b', badge: 'Top 2', icon: Search },
  { sub: 'server/derived.ts · 0.13 s', badge: 'Code', icon: Calculator },
  { sub: 'Offsets verified · 2 citations', badge: 'Verified', icon: ShieldCheck },
];

const tagMeta = [
  ['p. 1', 'p. 1'],
  ['35 min', '50 min'],
  ['35 min', '50 min'],
  ['[1] · 35m', '[2] · 50m'],
] as const;

function Model({
  active,
  pending,
  phase,
  redraw,
  dark,
}: {
  redraw: React.RefObject<() => void>;
  active: number;
  pending: boolean;
  phase: React.RefObject<number>;
  dark: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const model = useRef<ReturnType<typeof createModel> | null>(null);
  const angle = useRef(0);
  const drag = useRef<{ start: number; angle: number } | null>(null);
  const themeRef = useRef<'dark' | 'light'>(dark ? 'dark' : 'light');
  const [selected, select] = useState(-1);

  const previousChapter = useRef(active);
  useEffect(() => {
    if (previousChapter.current !== active) select(-1);
    previousChapter.current = active;
  }, [active]);

  const layer = useRef(-1);
  useEffect(() => {
    layer.current = selected;
    redraw.current();
  }, [selected, active, redraw]);

  useEffect(() => {
    themeRef.current = dark ? 'dark' : 'light';
    redraw.current();
  }, [dark, redraw]);

  useEffect(() => {
    const el = canvas.current!;
    const { draw } = (model.current = createModel(el));
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let lastTime = 0;
    let smoothSpacing = 98;
    let smoothAngle = 0;
    let smoothPhase = phase.current;
    let smoothSelection = layer.current >= 0 ? 1 : 0;

    function paint(now: number) {
      frame = 0;
      const dt = lastTime ? Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000)) : 1 / 60;
      lastTime = now;

      const targetPhase = phase.current;
      const targetAngle = angle.current;
      const targetSelection = layer.current >= 0 ? 1 : 0;
      const targetSpacing =
        layer.current >= 0 ? 114 : 88 + 10 * Math.sin(Math.PI * Math.min(1, targetPhase % 1));

      if (reduced.matches) {
        smoothPhase = targetPhase;
        smoothAngle = targetAngle;
        smoothSpacing = targetSpacing;
        smoothSelection = targetSelection;
      } else {
        // Frame-rate-independent exponential smoothing (identical buttery feel on 60Hz/120Hz/144Hz)
        const kPhase = 1 - Math.exp(-6.8 * dt);
        const kAngle = 1 - Math.exp(-9.0 * dt);
        const kSpace = 1 - Math.exp(-7.2 * dt);
        const kSel = 1 - Math.exp(-8.5 * dt);

        smoothPhase += (targetPhase - smoothPhase) * kPhase;
        smoothAngle += (targetAngle - smoothAngle) * kAngle;
        smoothSpacing += (targetSpacing - smoothSpacing) * kSpace;
        smoothSelection += (targetSelection - smoothSelection) * kSel;

        if (Math.abs(targetPhase - smoothPhase) < 0.0008) smoothPhase = targetPhase;
        if (Math.abs(targetAngle - smoothAngle) < 0.03) smoothAngle = targetAngle;
        if (Math.abs(targetSpacing - smoothSpacing) < 0.1) smoothSpacing = targetSpacing;
        if (Math.abs(targetSelection - smoothSelection) < 0.004) smoothSelection = targetSelection;
      }

      const yaw =
        45 + smoothAngle + (reduced.matches ? 0 : 7.5 * Math.sin(smoothPhase * 1.1));
      draw(
        yaw,
        smoothSpacing,
        smoothPhase,
        layer.current,
        themeRef.current,
        smoothSelection,
      );

      if (
        smoothPhase !== targetPhase ||
        smoothAngle !== targetAngle ||
        smoothSpacing !== targetSpacing ||
        smoothSelection !== targetSelection
      ) {
        schedule();
      } else {
        lastTime = 0;
      }
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    redraw.current = schedule;

    const resize = new ResizeObserver(() => {
      const dpr = Math.max(2, window.devicePixelRatio || 1);
      el.width = Math.min(2400, Math.max(960, Math.round(el.clientWidth * dpr)));
      el.height = Math.round((el.width * 640) / 760);
      schedule();
    });
    resize.observe(el);

    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
      redraw.current = () => {};
      model.current?.dispose();
      model.current = null;
    };
  }, [phase, redraw]);

  function rotate(degrees: number) {
    angle.current += degrees;
    redraw.current();
  }

  const caption = selected < 0 ? titles[active] : layers[selected][1];
  const meta = chapterMeta[active];
  const MetaIcon = meta.icon;
  const swapKey = `${active}-${selected}`;

  return (
    <div className="trace-stage" role="group" aria-label="Interactive 3D runbook model">
      <canvas
        inert={pending}
        ref={canvas}
        width="1520"
        height="1280"
        aria-label="Drag to rotate or select a layer to inspect it"
        role="img"
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { start: e.clientX, angle: angle.current };
        }}
        onPointerMove={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          angle.current =
            drag.current.angle + ((e.clientX - drag.current.start) * 240) / e.currentTarget.clientWidth;
          redraw.current();
        }}
        onPointerUp={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          if (Math.abs(e.clientX - drag.current.start) < 5 && model.current) {
            const rect = e.currentTarget.getBoundingClientRect();
            const hit = model.current.pick(
              ((e.clientX - rect.left) * 760) / rect.width,
              ((e.clientY - rect.top) * 640) / rect.height,
            );
            select(hit === selected ? -1 : hit);
          }
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      />

      <div className="trace-labels" aria-live="polite">
        <div className="trace-tags">
          <span className="trace-tag is-east">
            <i aria-hidden="true" />
            <span className="trace-tag-name">Harbor east</span>
            <b key={`e-${active}`} className="trace-fade-swap">{tagMeta[active][0]}</b>
          </span>
          <span className="trace-tag is-west">
            <i aria-hidden="true" />
            <span className="trace-tag-name">Harbor west</span>
            <b key={`w-${active}`} className="trace-fade-swap">{tagMeta[active][1]}</b>
          </span>
        </div>

        <div className="trace-hero-card" data-detail={selected >= 0}>
          <div className="trace-hero-inner trace-fade-swap" key={swapKey}>
            <div className="trace-hero-row">
              <strong data-detail={selected >= 0}>{caption}</strong>
              {selected < 0 && <em className="trace-hero-badge">{meta.badge}</em>}
            </div>
            {selected < 0 ? (
              <small className="trace-hero-sub">
                <MetaIcon size={13} aria-hidden="true" />
                <span>{meta.sub}</span>
              </small>
            ) : (
              <small className="trace-hero-sub">
                <span>Click again or drag to rotate all 3 layers</span>
              </small>
            )}
          </div>
        </div>
      </div>

      <div className="trace-controls">
        <button
          disabled={pending}
          type="button"
          title="Rotate left"
          aria-label="Rotate left"
          onClick={() => rotate(-20)}
        >
          <RotateCcw />
        </button>
        {layers.map(([label], i) => (
          <button
            disabled={pending}
            key={label}
            type="button"
            aria-pressed={selected === i}
            onClick={() => select(selected === i ? -1 : i)}
          >
            {label}
          </button>
        ))}
        <button
          disabled={pending}
          type="button"
          title="Rotate right"
          aria-label="Rotate right"
          onClick={() => rotate(20)}
        >
          <RotateCw />
        </button>
      </div>
    </div>
  );
}

export function HowItWorksScroll({
  pending = false,
  dark = true,
}: {
  pending?: boolean;
  dark?: boolean;
}) {
  const phase = useRef(0.5);
  const redraw = useRef(() => {});
  const track = useRef<HTMLElement>(null);
  const scrollRailFill = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const root = track.current!;
    const pin = root.firstElementChild as HTMLElement;
    const lines = root.querySelectorAll<HTMLElement>('.trace-step i');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let lastTime = 0;
    let smoothRatio = 0.08;
    let targetRatio = 0.08;
    let currentIndex = -1;

    function paint(now: number) {
      frame = 0;
      const dt = lastTime ? Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000)) : 1 / 60;
      lastTime = now;

      const bounds = root.getBoundingClientRect();
      const travel = bounds.height - pin.offsetHeight;
      if (getComputedStyle(pin).position !== 'sticky' || travel <= 1) {
        if (currentIndex !== -1) {
          lines.forEach((line) => line.removeAttribute('style'));
          scrollRailFill.current?.removeAttribute('style');
          currentIndex = -1;
        }
        return;
      }

      const offset = parseFloat(getComputedStyle(pin).top);
      targetRatio = clamp((offset - bounds.top) / travel);
      const targetPosition = targetRatio * chapters.length;
      const nextIndex = Math.min(chapters.length - 1, Math.floor(targetPosition));

      if (nextIndex !== currentIndex) {
        currentIndex = nextIndex;
        setActive(nextIndex);
      }

      phase.current = reduced.matches ? nextIndex + 0.5 : targetPosition;
      redraw.current();

      if (reduced.matches) {
        smoothRatio = targetRatio;
      } else {
        const k = 1 - Math.exp(-10 * dt);
        smoothRatio += (targetRatio - smoothRatio) * k;
        if (Math.abs(targetRatio - smoothRatio) < 0.0006) smoothRatio = targetRatio;
      }

      const smoothPos = smoothRatio * chapters.length;
      if (scrollRailFill.current) {
        scrollRailFill.current.style.transform = `scaleY(${Math.max(0.06, smoothRatio)})`;
      }
      lines.forEach((line, i) => {
        const fill = reduced.matches
          ? i <= nextIndex
            ? 1
            : 0
          : clamp(smoothPos - i);
        line.style.transform = `scaleX(${fill})`;
      });

      if (smoothRatio !== targetRatio) {
        schedule();
      } else {
        lastTime = 0;
      }
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    function reset() {
      currentIndex = -1;
      lines.forEach((line) => line.removeAttribute('style'));
      scrollRailFill.current?.removeAttribute('style');
      schedule();
    }

    reduced.addEventListener('change', reset);
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    resize.observe(pin);
    window.addEventListener('scroll', schedule, { passive: true });
    paint(performance.now());

    return () => {
      reduced.removeEventListener('change', reset);
      resize.disconnect();
      window.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);

  function jump(i: number) {
    const root = track.current!;
    const pin = root.firstElementChild as HTMLElement;
    const rect = root.getBoundingClientRect();
    const travel = rect.height - pin.offsetHeight;
    if (getComputedStyle(pin).position !== 'sticky' || travel <= 1) {
      phase.current = i + 0.5;
      redraw.current();
      return setActive(i);
    }
    window.scrollTo({
      top:
        scrollY +
        rect.top -
        parseFloat(getComputedStyle(pin).top) +
        (travel * (i + 0.5)) / chapters.length,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  return (
    <section id="how-it-works" ref={track} aria-labelledby="im-story-title">
      <div className="im-story-sticky">
        <div className="trace-text">
          <span className="trace-eyebrow">Interactive walkthrough</span>
          <h2 id="im-story-title">
            Two runbooks.
            <br /> <em>One answer.</em>
          </h2>
          <div className="trace-steps-shell">
            <div className="trace-scrollbar" aria-hidden="true">
              <i ref={scrollRailFill} />
            </div>
            <div className="trace-steps">
              {chapters.map(([title, body], i) => (
                <button
                  type="button"
                  className="trace-step"
                  disabled={pending}
                  key={title}
                  aria-pressed={active === i}
                  onClick={() => jump(i)}
                >
                  <span className="trace-step-head">
                    <span className="trace-step-num">0{i + 1}</span>
                    <span>{title}</span>
                  </span>
                  <span className="trace-description" aria-hidden={active !== i}>
                    <span>{body}</span>
                  </span>
                  <span className="trace-step-track" aria-hidden="true">
                    <i />
                  </span>
                </button>
              ))}
            </div>
          </div>
          <a href="#explore" className="trace-demo-link">
            Try the live demo <ArrowUpRight size={17} />
          </a>
        </div>
        <Model pending={pending} active={active} phase={phase} redraw={redraw} dark={dark} />
      </div>
    </section>
  );
}

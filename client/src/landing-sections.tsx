import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, RefObject } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Calculator,
  CheckCheck,
  ChevronRight,
  FileSpreadsheet,
  FolderLock,
  Radio,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { savedPreferences } from './storage';

type Substep = {
  label: string;
  meta: string;
};

type Stage = {
  id: string;
  step: string;
  label: string;
  title: string;
  description: string;
  modules: string[];
  action: string;
  pendingBadge?: string;
  doneMeta: string;
  tasks: [Substep, Substep, Substep];
  icon: LucideIcon;
};

const CASE_STUDY_URL = 'https://www.rashmiranjanparija.in/case-studies/inframind';
export const releaseReport = 'https://github.com/rashmiofficial45/InfraMind/blob/v3.1.3-final/docs/FINAL-PRODUCTION-REPORT.md';

const NODE_RADIUS = 9.5;
const NODE_CIRCUMFERENCE = 2 * Math.PI * NODE_RADIUS;
const NODE_CENTER_X = 20;
const STEM_DX = 18;
const HOLD_TAIL = 0.45;

function buildBranchGeometry(row: number, branch: number, isLast: boolean) {
  const cx = NODE_CENTER_X;
  const sx = cx + STEM_DX;
  const topY = row / 2 + NODE_RADIUS;
  const subYs: [number, number, number] = [
    row + branch * (1 / 6),
    row + branch * (3 / 6),
    row + branch * (5 / 6),
  ];
  const bendPad = Math.min(10, branch * 0.08);
  const stemTop = subYs[0] - bendPad;
  const stemBottom = subYs[2] + bendPad;
  const bottomY = row + branch + row / 2 - NODE_RADIUS;
  const topMidY = (topY + stemTop) / 2;
  const botMidY = (stemBottom + bottomY) / 2;
  const d = isLast
    ? `M ${cx} ${topY} C ${cx} ${topMidY}, ${sx} ${topMidY}, ${sx} ${stemTop} L ${sx} ${subYs[2]}`
    : `M ${cx} ${topY} C ${cx} ${topMidY}, ${sx} ${topMidY}, ${sx} ${stemTop} L ${sx} ${stemBottom} C ${sx} ${botMidY}, ${cx} ${botMidY}, ${cx} ${bottomY}`;
  return { cx, sx, width: sx + 14, height: isLast ? subYs[2] + 12 : row + branch + row / 2, subYs, d };
}

const stages: Stage[] = [
  {
    id: 'upload',
    step: '01',
    label: 'Secure the upload',
    title: 'Keep files in their Space',
    description: 'InfraMind checks the account and Space before indexing a PDF. While a new index is built, searches can still use the previous version.',
    action: 'Scoping',
    doneMeta: 'Space',
    tasks: [
      { label: 'Check account and Space', meta: 'spaces.ts' },
      { label: 'Build isolated index', meta: 'atomic swap' },
      { label: 'Keep previous index live', meta: '0 downtime' },
    ],
    modules: ['server/spaces.ts', 'server/document-index.ts'],
    icon: FolderLock,
  },
  {
    id: 'extract',
    step: '02',
    label: 'Read the PDF',
    title: 'Preserve the page layout',
    description: 'InfraMind extracts headings, paragraphs and table cells. Each passage keeps its page number so you can trace an answer back to the PDF.',
    action: 'Reading',
    doneMeta: 'PDF',
    tasks: [
      { label: 'Extract text and headings', meta: 'pdf-layout.ts' },
      { label: 'Parse table rows and cells', meta: 'row / col' },
      { label: 'Keep page and year context', meta: 'page #' },
    ],
    modules: ['server/pdf-layout.ts'],
    icon: FileSpreadsheet,
  },
  {
    id: 'retrieve',
    step: '03',
    label: 'Find evidence',
    title: 'Search by wording and meaning',
    description: 'Within the selected documents, InfraMind combines exact keyword matches with vector similarity. This helps find a passage even when the question uses different words.',
    action: 'Searching',
    doneMeta: 'Hybrid',
    tasks: [
      { label: 'Filter to selected files', meta: 'scoped' },
      { label: 'Match keywords and vectors', meta: '0.6b embed' },
      { label: 'Expand linked passages', meta: 'retrieval.ts' },
    ],
    modules: ['server/retrieval.ts'],
    icon: Search,
  },
  {
    id: 'compute',
    step: '04',
    label: 'Build the answer',
    title: 'Choose the right calculation',
    description: 'For supported table questions, TypeScript computes the result directly. For prose, Qwen selects evidence from the retrieved passages.',
    action: 'Routing',
    doneMeta: 'Math/LLM',
    tasks: [
      { label: 'Detect table or prose query', meta: 'router' },
      { label: 'Compute math in TypeScript', meta: 'no LLM' },
      { label: 'Select line IDs with Qwen', meta: '4b-q4_K_M' },
    ],
    modules: ['server/derived.ts', 'server/ollama.ts'],
    icon: Calculator,
  },
  {
    id: 'verify',
    step: '05',
    label: 'Verify quotes',
    title: 'Match quotes to the source',
    description: 'InfraMind checks quoted text against the original characters. When evidence falls short, it can give a partial answer or say it cannot verify the claim.',
    action: 'Checking',
    doneMeta: 'Offsets',
    tasks: [
      { label: 'Match quoted substrings', meta: 'claim-guard.ts' },
      { label: 'Validate character offsets', meta: 'exact span' },
      { label: 'Abstain when evidence lacks', meta: 'no guess' },
    ],
    modules: ['server/claim-guard.ts', 'server/grounding.ts'],
    icon: ShieldCheck,
  },
  {
    id: 'stream',
    step: '06',
    label: 'Stream citations',
    title: 'Open the supporting passage',
    description: 'The answer arrives in a stream. Citation links come from structured source records, so a bracketed number in the PDF cannot become a link on its own.',
    action: 'Streaming',
    doneMeta: 'SSE',
    tasks: [
      { label: 'Stream SSE answer events', meta: 'rich-text.tsx' },
      { label: 'Attach structured source IDs', meta: 'verified' },
      { label: 'Block raw PDF [1] spoofs', meta: 'safe links' },
    ],
    modules: ['client/src/rich-text.tsx'],
    icon: Radio,
  },
];

const finalRow: {
  id: string;
  label: string;
  title: string;
  description: string;
  modules: string[];
  pendingBadge: string;
  doneBadge: string;
  tasks: [Substep, Substep, Substep];
} = {
  id: 'complete',
  label: 'Completed',
  title: 'Ready to answer with citations',
  description: 'All six stages are complete. Every quote links back to its exact PDF passage, and you can click any earlier step above to review how it works.',
  modules: ['server/claim-guard.ts', 'client/src/rich-text.tsx'],
  pendingBadge: 'Final',
  doneBadge: 'Done',
  tasks: [
    { label: 'All 6 pipeline stages verified', meta: '6 / 6' },
    { label: 'Quotes matched to source pages', meta: 'exact span' },
    { label: 'Ready to answer cited follow-ups', meta: 'cited SSE' },
  ],
};

const cssVar = (vars: Record<string, string | number>): CSSProperties =>
  vars as CSSProperties;

function markInView(elements: Element[]) {
  for (const el of elements) {
    el.classList.add('is-inview');
  }
}

export function useScrollReveal(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const targets: Element[] = [];
    if (root.classList.contains('im-reveal')) targets.push(root);
    try {
      const descendants = root.querySelectorAll('.im-reveal');
      for (const el of descendants) targets.push(el);
    } catch {
      return;
    }

    if (targets.length === 0) return;

    let reducedMotion = false;
    try {
      reducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reducedMotion = false;
    }

    if (reducedMotion || typeof IntersectionObserver === 'undefined') {
      markInView(targets);
      return;
    }

    let observer: IntersectionObserver | null = null;
    try {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-inview');
              if (!entry.target.classList.contains('im-bento-card')) observer?.unobserve(entry.target);
            } else if (entry.target.classList.contains('im-bento-card')) {
              entry.target.classList.remove('is-inview');
            }
          }
        },
        { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
      );
      for (const el of targets) observer.observe(el);
    } catch {
      markInView(targets);
      observer?.disconnect();
      return;
    }

    return () => {
      observer?.disconnect();
    };
  }, [rootRef]);
}

const suites = [
  { label: 'Regression', passed: 50, total: 50 },
  { label: 'Tuning', passed: 24, total: 24 },
  { label: 'Holdout v2', passed: 22, total: 24 },
  { label: 'Holdout v1', passed: 16, total: 20 },
];

function ResultBars({ rows }: { rows: typeof suites }) {
  return (
    <div className="im-delta-group">
      {rows.map(({ label, passed, total }, index) => (
        <div className="im-delta-row" key={label} style={cssVar({ '--row': index })}>
          <span className="im-delta-label">{label}</span>
          <span className="im-delta-track" aria-hidden="true">
            <span className="im-delta-bar" style={cssVar({ '--ratio': passed / total })} />
          </span>
          <span className="im-delta-value">{passed} / {total}</span>
        </div>
      ))}
    </div>
  );
}

const benchmarkSteps = ['Answer quality', 'Holdout results', 'Tagged files', 'Follow-ups', 'Limitations'];

function useBenchmarkWheel() {
  const section = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const [wheel, setWheel] = useState(() => {
    if (['127.0.0.1', 'localhost'].includes(location.hostname) &&
        new URLSearchParams(location.search).get('preview') === 'wheel') return true;
    const choice = savedPreferences.getItem('inframind-benchmark-view');
    if (choice) return choice === 'wheel';
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      savedPreferences.setItem('inframind-benchmark-view', null);
      setWheel(!preference.matches);
    };
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const root = section.current!;
    const stage = root.querySelector<HTMLElement>('.im-benchmark-stage')!;
    const cards = Array.from(root.querySelectorAll<HTMLElement>('.im-bento-card'));
    let frame = 0;
    let previous = -1;

    function paint() {
      frame = 0;
      const stageStyle = getComputedStyle(stage);
      if (stageStyle.position !== 'sticky') {
        if (previous !== -1) cards.forEach(card => { card.inert = false; });
        previous = -1;
        return;
      }
      const travel = root.offsetHeight - stage.offsetHeight;
      const fraction = (parseFloat(stageStyle.top) - root.getBoundingClientRect().top) / travel;
      const position = Math.max(0, Math.min(1, fraction)) * (cards.length - 1);
      if (previous === position) return;
      const current = Math.round(position);
      if (Math.round(previous) !== current) setActive(current);
      previous = position;
      cards.forEach((card, index) => {
        // Give each result a short rest at the center of the wheel.
        const delta = index - position;
        const distance = Math.abs(delta);
        const t = Math.min(1, Math.max(0, (distance - 0.025) / 0.95));
        const shift = Math.sign(delta) * (t * t * (3 - 2 * t) + Math.max(0, distance - 1));
        const tilt = Math.min(1, Math.abs(shift));
        card.style.setProperty('--wheel-transform',
          `translateY(${shift * 96}%) perspective(950px) rotateX(${-Math.sign(shift) * tilt * 38}deg) scale(${1 - tilt * 0.14})`);
        card.style.setProperty('--wheel-opacity', String(Math.max(0, 1 - Math.abs(shift) * 0.78)));
        card.inert = index !== current;
      });
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    resize.observe(stage);
    window.addEventListener('scroll', schedule, { passive: true });
    paint();
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);

  function goTo(index: number) {
    const root = section.current!;
    const stage = root.querySelector<HTMLElement>('.im-benchmark-stage')!;
    const travel = root.offsetHeight - stage.offsetHeight;
    const top = window.scrollY + root.getBoundingClientRect().top - parseFloat(getComputedStyle(stage).top);
    window.scrollTo({ top: top + travel * index / (benchmarkSteps.length - 1), behavior: 'smooth' });
  }
  return { section, active, goTo, wheel, setWheel };
}

export function BenchmarkBento() {
  const { section, active, goTo, wheel, setWheel } = useBenchmarkWheel();
  const correct = suites.reduce((sum, suite) => sum + suite.passed, 0);
  const total = suites.reduce((sum, suite) => sum + suite.total, 0);
  return (
    <section ref={section} data-wheel={wheel} className="im-bento-section" id="benchmarks" aria-labelledby="im-benchmarks-title">
      <div className="im-benchmark-stage">
        <div className="im-section-head im-reveal">
          <span className="im-eyebrow">Release benchmarks · v3.1.3 final</span>
          <h2 id="im-benchmarks-title">How well did InfraMind answer?</h2>
          <p className="im-section-lead">
            On 31 December 2026, InfraMind answered 118 questions across four fixed sets
            in an isolated test with Qwen 3.5 4B.
          </p>
          <button type="button" className="im-wheel-toggle" onClick={() => {
            savedPreferences.setItem('inframind-benchmark-view', wheel ? 'grid' : 'wheel');
            setWheel(!wheel);
            section.current?.scrollIntoView({ behavior: 'instant' });
          }}>
            {wheel ? 'Show all results' : 'Enable scroll animation'}
          </button>
          <div className="im-wheel-nav" role="group" aria-label="Benchmark results">
            {benchmarkSteps.map((name, index) => (
              <button key={name} type="button" aria-current={active === index ? 'step' : undefined}
                onClick={() => goTo(index)}>{name}</button>
            ))}
          </div>
        </div>

        <div className="im-bento">
          <div className="im-bento-card im-bento-wide im-reveal">
            <div className="im-bento-top">
              <span className="im-bento-label">Correct answers</span>
              <span className="im-chip">4 test sets</span>
            </div>
            <div className="im-bento-stat">
              <span className="im-stat-value">{correct}</span>
              <span className="im-stat-unit">of {total} questions</span>
            </div>
            <p className="im-bento-note">The two holdout sets were kept out of tuning.</p>
            <ResultBars rows={suites} />
          </div>

          <div className="im-bento-card im-bento-accent im-reveal" style={cssVar({ '--i': 1 })}>
            <div className="im-bento-top">
              <span className="im-bento-label">Holdout v2 · correct answers</span>
              <span className="im-chip">RC17 → RC18</span>
            </div>
            <div className="im-bento-stat">
              <span className="im-stat-value">11 → 22</span>
              <span className="im-stat-unit">of 24</span>
            </div>
            <p className="im-bento-note">
              Direct lookups and calculations reduced model calls from 21 to 3.
              Median response time fell from <strong>24.6 s to 0.16 s</strong> on the same questions.
            </p>
            <ResultBars rows={[
              { label: 'RC17', passed: 11, total: 24 },
              { label: 'RC18', passed: 22, total: 24 },
            ]} />
          </div>

          <div className="im-bento-card im-reveal">
            <span className="im-bento-label">Tagged file lookup</span>
            <div className="im-bento-stat"><span className="im-stat-value">17 s → 0.3 s</span></div>
            <p className="im-bento-note">“Who owns releases at Alder?”</p>
            <p className="im-bento-note">The earlier build returned a table. The final build found Nadia in another passage of the tagged PDF.</p>
          </div>

          <div className="im-bento-card im-reveal" style={cssVar({ '--i': 1 })}>
            <span className="im-bento-label">Follow-up questions</span>
            <div className="im-bento-stat"><span className="im-stat-value">40 s → 0.2 s</span></div>
            <p className="im-bento-note">“What about March?”</p>
            <p className="im-bento-note">The final build kept the question about Alder and returned its March figure. All 15 turns in the follow-up test passed.</p>
          </div>

          <div className="im-bento-card im-bento-limits im-reveal" style={cssVar({ '--i': 2 })}>
            <span className="im-bento-label">Where it still struggles</span>
            <p className="im-bento-note">Six holdout answers missed the mark. The tagged lookup and March follow-up are individual examples.</p>
            <p className="im-bento-note">On the final holdout v2 run, 21 direct answers took a median of <strong>0.16 s</strong>. The three model answers took a median of <strong>17.6 s</strong>.</p>
            <div className="im-limits-links">
              <a className="im-evidence-link" href={releaseReport} target="_blank" rel="noopener noreferrer">
                Full results <ArrowUpRight size={15} aria-hidden="true" />
              </a>
              <a className="im-evidence-link" href={CASE_STUDY_URL} target="_blank" rel="noopener noreferrer">
                Case study <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function useFlowLayout(root: RefObject<HTMLElement | null>) {
  const [dims, setDims] = useState({ row: 54, branch: 114 });
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    function measure() {
      const style = getComputedStyle(el!);
      const row = Math.round(parseFloat(style.getPropertyValue('--row'))) || 54;
      const branch = Math.round(parseFloat(style.getPropertyValue('--branch'))) || 114;
      setDims(prev => (prev.row === row && prev.branch === branch ? prev : { row, branch }));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [root]);
  return dims;
}

export function ArchitecturePipeline() {
  const root = useRef<HTMLElement>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const arcRefs = useRef<(SVGCircleElement | null)[]>([]);
  const curveRefs = useRef<(SVGPathElement | null)[]>([]);
  const pulseRefs = useRef<(SVGGElement | null)[]>([]);
  const pctRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const valueRef = useRef(0);
  const lengthsRef = useRef<number[]>([]);
  const [step, setStep] = useState(0);
  const [subStep, setSubStep] = useState(0);
  const [motion, setMotion] = useState(() =>
    !matchMedia('(prefers-reduced-motion: reduce)').matches ||
    savedPreferences.getItem('inframind-benchmark-view') === 'wheel' ||
    (['localhost', '127.0.0.1'].includes(location.hostname) &&
      new URLSearchParams(location.search).get('preview') === 'wheel'));
  const dims = useFlowLayout(root);
  const active = Math.min(step, stages.length - 1);
  const finished = step === stages.length;
  const activeCopy = finished ? finalRow : stages[active];
  const finalGeom = buildBranchGeometry(dims.row, dims.branch, true);

  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setMotion(!media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  const syncVisuals = (value: number) => {
    const idx = Math.floor(value);
    const local = idx >= stages.length ? 1 : Math.max(0, Math.min(1, value - idx));
    const ringProgress = 0.08 + 0.92 * Math.min(1, local / 0.96);
    const branchT = Math.min(1, Math.max(0, (local - 0.03) / 0.90));
    const lengths = lengthsRef.current;

    for (let i = 0; i < stages.length; i++) {
      const arc = arcRefs.current[i];
      const curve = curveRefs.current[i];
      const pulse = pulseRefs.current[i];
      const pct = pctRefs.current[i];
      if (i === idx && idx < stages.length) {
        if (arc) {
          arc.style.strokeDashoffset = (NODE_CIRCUMFERENCE * (1 - ringProgress)).toFixed(2);
        }
        if (curve) {
          curve.style.strokeDashoffset = (1 - branchT).toFixed(4);
        }
        if (pulse && curve && lengths[i] > 0) {
          const pt = curve.getPointAtLength(lengths[i] * branchT);
          pulse.style.transform = `translate3d(${pt.x.toFixed(2)}px, ${pt.y.toFixed(2)}px, 0)`;
          pulse.style.opacity = branchT > 0.01 && branchT < 0.99 ? '1' : '0';
        }
        if (pct) {
          const shown = `${Math.round(ringProgress * 100)}%`;
          if (pct.textContent !== shown) pct.textContent = shown;
        }
      } else {
        if (arc) arc.style.strokeDashoffset = i < idx ? '0' : NODE_CIRCUMFERENCE.toFixed(2);
        if (curve) curve.style.strokeDashoffset = i < idx ? '0' : '1';
        if (pulse) pulse.style.opacity = '0';
      }
    }
  };

  useLayoutEffect(() => {
    const frame = root.current?.firstElementChild as HTMLElement | undefined;
    const isSticky = frame ? getComputedStyle(frame).position === 'sticky' : false;
    lengthsRef.current = curveRefs.current.map(path => (path ? path.getTotalLength() : 0));
    if (motion && isSticky) {
      syncVisuals(valueRef.current);
    } else {
      syncVisuals(step < stages.length ? step + 0.42 : stages.length);
      setSubStep(step < stages.length ? 1 : 2);
    }
  }, [step, motion, dims.row, dims.branch]);

  useEffect(() => {
    if (!motion) return;
    const section = root.current!;
    const frame = section.firstElementChild as HTMLElement;
    lengthsRef.current = curveRefs.current.map(path => (path ? path.getTotalLength() : 0));

    let raf = 0;
    let last = -1;
    function draw() {
      raf = 0;
      const travel = section.offsetHeight - frame.offsetHeight;
      if (travel <= 0 || getComputedStyle(frame).position !== 'sticky') {
        const fallback = step < stages.length ? step + 0.42 : stages.length;
        valueRef.current = fallback;
        syncVisuals(fallback);
        return;
      }
      const distance = parseFloat(getComputedStyle(frame).top) - section.getBoundingClientRect().top;
      const value = Math.min(stages.length, Math.max(0, distance / travel * (stages.length + HOLD_TAIL)));
      if (last === value) return;
      last = value;
      valueRef.current = value;
      const idx = Math.floor(value);
      const local = idx >= stages.length ? 1 : Math.max(0, Math.min(1, value - idx));
      const branchT = Math.min(1, Math.max(0, (local - 0.03) / 0.90));
      const nextSub = branchT < 0.14 ? -1 : branchT < 0.40 ? 0 : branchT < 0.66 ? 1 : 2;
      setStep(prev => (prev === idx ? prev : idx));
      setSubStep(prev => (prev === nextSub ? prev : nextSub));
      syncVisuals(value);
    }
    function schedule() {
      if (!raf) raf = requestAnimationFrame(draw);
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(section);
    observer.observe(frame);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    draw();
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(raf);
    };
  }, [motion, dims.row, dims.branch]);

  function select(index: number) {
    const clamped = Math.max(0, Math.min(stages.length, index));
    const section = root.current!;
    const frame = section.firstElementChild as HTMLElement;
    if (!motion || getComputedStyle(frame).position !== 'sticky') {
      setStep(clamped);
      setSubStep(0);
      return;
    }
    const start = scrollY + section.getBoundingClientRect().top - parseFloat(getComputedStyle(frame).top);
    const travel = section.offsetHeight - frame.offsetHeight;
    const targetValue = clamped === stages.length ? stages.length + 0.12 : clamped + 0.28;
    window.scrollTo({ top: start + travel * targetValue / (stages.length + HOLD_TAIL), behavior: 'instant' });
  }

  function navigate(event: KeyboardEvent, index: number) {
    const next: Record<string, number> = {
      ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1,
      ArrowUp: index - 1, Home: 0, End: stages.length,
    };
    if (!(event.key in next)) return;
    event.preventDefault();
    const total = stages.length + 1;
    const target = (next[event.key] + total) % total;
    tabs.current[target]?.focus({ preventScroll: true });
    select(target);
  }

  return (
    <section ref={root} className="im-arch" data-motion={motion} id="workflow" aria-labelledby="im-workflow-title">
      <div className="im-flow-frame">
        <div className="im-section-head">
          <span className="im-eyebrow">How it works</span>
          <h2 id="im-workflow-title">From raw PDF to verified quote.</h2>
          <div role="tabpanel" id="im-stage-panel" aria-labelledby={'im-tab-' + activeCopy.id}>
            <div key={activeCopy.id} className="im-flow-copy">
              <h3>{activeCopy.title}</h3>
              <p>{activeCopy.description}</p>
              <div className="im-flow-source">{activeCopy.modules.map(mod => <code key={mod}>{mod}</code>)}</div>
            </div>
          </div>
          <div className="im-flow-controls">
            <button aria-label="Previous stage" disabled={!step} onClick={() => select(step - 1)}><ArrowLeft size={16}/></button>
            <button aria-label="Next stage" disabled={finished} onClick={() => select(step + 1)}><ArrowRight size={16}/></button>
            <button onClick={() => {
              setMotion(!motion);
              requestAnimationFrame(() => root.current?.scrollIntoView({ behavior: 'instant' }));
            }}>{motion ? 'Pause scroll animation' : 'Enable scroll animation'}</button>
          </div>
        </div>
        <div className="im-flow-card">
          <div className="im-flow-head">
            <strong>Document Q&amp;A</strong>
            <span data-complete={finished}>{finished ? 'Complete' : 'InfraMind'}</span>
            <output>{step} / {stages.length}</output>
          </div>
          <div className="im-flow-list" role="tablist" aria-label="Architecture stages" aria-orientation="vertical">
            {stages.map(({ id, label, icon: Icon, action, doneMeta, tasks }, i) => {
              const state = i < step ? 'done' : i === step ? 'current' : 'pending';
              const geom = buildBranchGeometry(dims.row, dims.branch, false);
              return (
                <div className="im-flow-item" key={id} data-state={state}>
                  <button role="tab" ref={el => { tabs.current[i] = el; }} id={'im-tab-' + id}
                    aria-selected={i === step} aria-controls="im-stage-panel" tabIndex={i === step ? 0 : -1}
                    onClick={() => select(i)} onKeyDown={event => navigate(event, i)}>
                    <span className="im-flow-node" aria-hidden="true">
                      <svg className="im-flow-ring" viewBox="0 0 22 22" width="22" height="22">
                        {state === 'pending' && (
                          <circle className="im-node-dash"
                            cx="11" cy="11" r={NODE_RADIUS} fill="none"
                            strokeWidth="1.65" strokeDasharray="3.1 3.1" strokeLinecap="round" />
                        )}
                        {state === 'current' && (
                          <>
                            <circle className="im-node-track" cx="11" cy="11" r={NODE_RADIUS} fill="none" strokeWidth="1.75" />
                            <g className="im-flow-spinner">
                              <circle className="im-node-comet" cx="11" cy="11" r={NODE_RADIUS} fill="none"
                                strokeWidth="1.8" strokeDasharray="10 50" strokeLinecap="round" />
                            </g>
                            <circle
                              ref={el => { arcRefs.current[i] = el; }}
                              className="im-flow-arc"
                              cx="11" cy="11" r={NODE_RADIUS} fill="none"
                              strokeWidth="2" strokeLinecap="round"
                              strokeDasharray={NODE_CIRCUMFERENCE}
                              strokeDashoffset={NODE_CIRCUMFERENCE * 0.92}
                              transform="rotate(-90 11 11)"
                            />
                          </>
                        )}
                        {state === 'done' && (
                          <>
                            <circle className="im-node-done-bg" cx="11" cy="11" r="10.2" />
                            <path className="im-node-check" d="M6.8 11.3l2.7 2.8 5.7-6.1"
                              fill="none" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" pathLength="1" />
                          </>
                        )}
                      </svg>
                    </span>
                    <Icon className="im-flow-icon" size={16} aria-hidden="true"/>
                    <span className="im-flow-label">
                      {label}
                      {state === 'done' && <ChevronRight className="im-flow-chevron" size={14} aria-hidden="true" />}
                    </span>
                    {state === 'current' && (
                      <span className="im-flow-right">
                        <small>{action}</small>
                        <span className="im-flow-pct" ref={el => { pctRefs.current[i] = el; }}>8%</span>
                      </span>
                    )}
                    {state === 'done' && <span className="im-flow-meta">{doneMeta}</span>}
                  </button>
                  <div className="im-flow-branch" aria-hidden="true">
                    <svg className="im-flow-curve-svg" width={geom.width} height={geom.height} viewBox={`0 0 ${geom.width} ${geom.height}`}>
                      <path className="im-flow-curve-track" d={geom.d} fill="none" strokeWidth="1.6" strokeLinecap="round" />
                      <path
                        ref={el => { curveRefs.current[i] = el; }}
                        className="im-flow-curve-fill"
                        d={geom.d} fill="none" strokeWidth="2" strokeLinecap="round"
                        pathLength="1" strokeDasharray="1" strokeDashoffset="1"
                      />
                      {geom.subYs.map((cy, k) => {
                        const subState = state !== 'current'
                          ? (state === 'done' ? 'done' : 'pending')
                          : k < subStep ? 'done' : k === subStep ? 'active' : 'pending';
                        return (
                          <g key={k} className="im-sub-node" data-sub={subState}
                            style={{ transform: `translate3d(${geom.sx}px, ${cy}px, 0)` }}>
                            <circle className="im-sub-halo" r="6.5" />
                            <circle className="im-sub-dot" r="2.7" />
                          </g>
                        );
                      })}
                      <g ref={el => { pulseRefs.current[i] = el; }} className="im-flow-pulse" style={{ opacity: 0 }}>
                        <circle className="im-pulse-halo" r="4.2" />
                        <circle className="im-pulse-core" r="1.9" />
                      </g>
                    </svg>
                    <div className="im-flow-tasks">
                      {tasks.map((task, k) => {
                        const subState = state !== 'current'
                          ? (state === 'done' ? 'done' : 'pending')
                          : k < subStep ? 'done' : k === subStep ? 'active' : 'pending';
                        return (
                          <div className="im-flow-task" key={task.label} data-sub={subState}>
                            <span className="im-flow-task-label">{task.label}</span>
                            <span className="im-flow-task-meta">{task.meta}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="im-flow-item im-flow-final" data-state={finished ? 'summary' : 'pending'}>
              <button role="tab" ref={el => { tabs.current[stages.length] = el; }} id={'im-tab-' + finalRow.id}
                aria-selected={finished} aria-controls="im-stage-panel" tabIndex={finished ? 0 : -1}
                onClick={() => select(stages.length)} onKeyDown={event => navigate(event, stages.length)}>
                <span className="im-flow-node" aria-hidden="true">
                  <svg className="im-flow-ring" viewBox="0 0 22 22" width="22" height="22">
                    {!finished ? (
                      <circle className="im-node-dash is-amber"
                        cx="11" cy="11" r={NODE_RADIUS} fill="none"
                        strokeWidth="1.65" strokeDasharray="3.1 3.1" strokeLinecap="round" />
                    ) : (
                      <>
                        <circle className="im-node-done-bg" cx="11" cy="11" r="10.2" />
                        <path className="im-node-check" d="M6.8 11.3l2.7 2.8 5.7-6.1"
                          fill="none" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" pathLength="1" />
                      </>
                    )}
                  </svg>
                </span>
                <CheckCheck className="im-flow-icon" size={16} aria-hidden="true"/>
                <span className="im-flow-label">{finalRow.label}</span>
                {!finished ? (
                  <span className="im-flow-badge-amber">{finalRow.pendingBadge}</span>
                ) : (
                  <span className="im-flow-badge-done">{finalRow.doneBadge}</span>
                )}
              </button>
              <div className="im-flow-branch" aria-hidden="true">
                <svg className="im-flow-curve-svg" width={finalGeom.width} height={finalGeom.height} viewBox={`0 0 ${finalGeom.width} ${finalGeom.height}`}>
                  <path className="im-flow-curve-track" d={finalGeom.d} fill="none" strokeWidth="1.6" strokeLinecap="round" />
                  <path className="im-flow-curve-fill im-flow-final-fill" d={finalGeom.d} fill="none" strokeWidth="2" strokeLinecap="round"
                    pathLength="1" strokeDasharray="1" strokeDashoffset={finished ? 0 : 1} />
                  {finalGeom.subYs.map((cy, k) => (
                    <g key={k} className="im-sub-node" data-sub={finished ? (k === 2 ? 'active' : 'done') : 'pending'}
                      style={{ transform: `translate3d(${finalGeom.sx}px, ${cy}px, 0)` }}>
                      <circle className="im-sub-halo" r="6.5" />
                      <circle className="im-sub-dot" r="2.7" />
                    </g>
                  ))}
                </svg>
                <div className="im-flow-tasks">
                  {finalRow.tasks.map((task, k) => (
                    <div className="im-flow-task" key={task.label} data-sub={finished ? (k === 2 ? 'active' : 'done') : 'pending'}>
                      <span className="im-flow-task-label">{task.label}</span>
                      <span className="im-flow-task-meta">{task.meta}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

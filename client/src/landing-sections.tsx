import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, RefObject } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Calculator,
  FileCode2,
  FileSpreadsheet,
  FolderLock,
  Radio,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

type Stage = {
  id: string;
  step: string;
  label: string;
  title: string;
  description: string;
  modules: string[];
  invariant: string;
  icon: LucideIcon;
};

const CASE_STUDY_URL = 'https://www.rashmiranjanparija.in/case-studies/inframind';
const BENCHMARK_JSON_URL =
  'https://www.rashmiranjanparija.in/case-studies/inframind/benchmark-evidence.json';

const stages: Stage[] = [
  {
    id: 'upload',
    step: '01',
    label: 'Scoped Upload',
    title: 'Scoped Upload',
    description:
      'Isolates files and indexes by account and Space; zero-downtime swap keeps the old index searchable during rebuilds.',
    modules: ['server/spaces.ts', 'server/document-index.ts'],
    invariant:
      'A Space swap replaces the active index atomically, so queries never read half-built state or cross tenant boundaries.',
    icon: FolderLock,
  },
  {
    id: 'extract',
    step: '02',
    label: 'PDF & Table Extract',
    title: 'PDF & Table Extract',
    description:
      'Extracts multi-page text, headings, and row/column tables while retaining page numbers and reporting basis.',
    modules: ['server/pdf-layout.ts'],
    invariant:
      'Every extracted line and table cell carries its source page and reporting context forward into retrieval and citations.',
    icon: FileSpreadsheet,
  },
  {
    id: 'retrieve',
    step: '03',
    label: 'Hybrid Retrieval',
    title: 'Hybrid Retrieval',
    description:
      'Combines keyword matching with qwen3-embedding:0.6b vectors in parallel inside the caller’s selected scope.',
    modules: ['server/retrieval.ts'],
    invariant:
      'Scope filtering runs before ranking, ensuring lexical and semantic candidates only come from selected documents.',
    icon: Search,
  },
  {
    id: 'compute',
    step: '04',
    label: 'Math or Model',
    title: 'Math or Model',
    description:
      'Runs deterministic TypeScript arithmetic for table comparisons (0.13 s median) or selects evidence line IDs with qwen3.5:4b-q4_K_M.',
    modules: ['server/derived.ts', 'server/ollama.ts'],
    invariant:
      'Numeric comparisons bypass token generation entirely, eliminating LLM rounding drift and cutting table-math latency.',
    icon: Calculator,
  },
  {
    id: 'verify',
    step: '05',
    label: 'Claim Guard & Offsets',
    title: 'Claim Guard & Offsets',
    description:
      'Validates every quoted substring and character offset; abstains or marks partial when evidence falls short.',
    modules: ['server/claim-guard.ts', 'server/grounding.ts'],
    invariant:
      'No citation reaches the UI unless its exact quoted span maps back to valid character offsets in the source text.',
    icon: ShieldCheck,
  },
  {
    id: 'stream',
    step: '06',
    label: 'Cited SSE Stream',
    title: 'Cited SSE Stream',
    description:
      'Streams verified text with keyboard-accessible markers so literal [1] in a PDF can never spoof a citation link.',
    modules: ['client/src/rich-text.tsx'],
    invariant:
      'Citation tokens are resolved from structured event metadata rather than regex-parsed prose, preventing spoofed markers.',
    icon: Radio,
  },
];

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
              observer?.unobserve(entry.target);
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

export function BenchmarkBento() {
  return (
    <section
      className="im-bento-section im-reveal"
      id="benchmarks"
      aria-labelledby="im-benchmarks-title"
    >
      <div className="im-section-head">
        <span className="im-eyebrow">Verified staging results</span>
        <h2 id="im-benchmarks-title">Measured progress, limits included.</h2>
        <p className="im-section-lead">
          17 Dec 2026 staging comparison (v3.1.1 → v3.1.2), single sequential
          worker on synthetic fixtures.
        </p>
      </div>

      <div className="im-bento">
        {/* Card 1: Wide hero metric */}
        <div
          className="im-bento-card im-bento-wide im-reveal"
          style={cssVar({ '--i': 0 })}
        >
          <div className="im-bento-top">
            <span className="im-bento-label">50-question PDF suite</span>
            <span className="im-chip">+61% relative</span>
          </div>

          <div className="im-bento-stat">
            <span className="im-stat-value">23 → 37</span>
            <span className="im-stat-unit">/ 50</span>
          </div>

          <p className="im-bento-meta">
            Median latency <strong>14.54 s → 8.95 s</strong>
          </p>

          <div className="im-delta-group" aria-label="Before and after comparison">
            <div className="im-delta-row">
              <span className="im-delta-label">v3.1.1 passes</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-before"
                  style={cssVar({ '--ratio': 23 / 50 })}
                />
              </span>
              <span className="im-delta-value">23 / 50</span>
            </div>
            <div className="im-delta-row">
              <span className="im-delta-label">v3.1.2 passes</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-after"
                  style={cssVar({ '--ratio': 37 / 50 })}
                />
              </span>
              <span className="im-delta-value">37 / 50</span>
            </div>
            <div className="im-delta-row">
              <span className="im-delta-label">v3.1.1 median</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-before"
                  style={cssVar({ '--ratio': 1 })}
                />
              </span>
              <span className="im-delta-value">14.54 s</span>
            </div>
            <div className="im-delta-row">
              <span className="im-delta-label">v3.1.2 median</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-after"
                  style={cssVar({ '--ratio': 8.95 / 14.54 })}
                />
              </span>
              <span className="im-delta-value">8.95 s</span>
            </div>
          </div>
        </div>

        {/* Card 2: Accent deterministic math */}
        <div
          className="im-bento-card im-bento-accent im-reveal"
          style={cssVar({ '--i': 1 })}
        >
          <div className="im-bento-top">
            <span className="im-bento-label">Deterministic table math</span>
            <span className="im-chip">1 → 9 / 11</span>
          </div>

          <div className="im-bento-stat">
            <span className="im-stat-value">0.13 s</span>
            <span className="im-stat-unit">median</span>
          </div>

          <p className="im-bento-meta">
            Down from <strong>16.41 s</strong> · <strong>1 → 9 / 11</strong>{' '}
            passes
          </p>

          <p className="im-bento-note">
            Arithmetic moved out of the LLM into TypeScript (
            <code>server/derived.ts</code>).
          </p>
        </div>

        {/* Card 3: React typing task */}
        <div className="im-bento-card im-reveal" style={cssVar({ '--i': 2 })}>
          <div className="im-bento-top">
            <span className="im-bento-label">React typing task</span>
            <span className="im-chip">v3.1.3</span>
          </div>

          <div className="im-bento-stat">
            <span className="im-stat-value">69 ms → 12.5 ms</span>
          </div>

          <p className="im-bento-note">
            Median Chromium time with 8 Markdown replies on screen.
          </p>

          <div className="im-delta-group" aria-hidden="true">
            <div className="im-delta-row">
              <span className="im-delta-label">Before</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-before"
                  style={cssVar({ '--ratio': 1 })}
                />
              </span>
              <span className="im-delta-value">69 ms</span>
            </div>
            <div className="im-delta-row">
              <span className="im-delta-label">After</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-after"
                  style={cssVar({ '--ratio': 12.5 / 69 })}
                />
              </span>
              <span className="im-delta-value">12.5 ms</span>
            </div>
          </div>
        </div>

        {/* Card 4: 150-Q regression set */}
        <div className="im-bento-card im-reveal" style={cssVar({ '--i': 3 })}>
          <div className="im-bento-top">
            <span className="im-bento-label">150-Q regression set</span>
            <span className="im-chip">Baseline</span>
          </div>

          <div className="im-bento-stat">
            <span className="im-stat-value">91 → 108</span>
            <span className="im-stat-unit">/ 150</span>
          </div>

          <p className="im-bento-meta">
            Median latency <strong>27.66 s → 23.98 s</strong> (historical
            baseline).
          </p>

          <div className="im-delta-group" aria-hidden="true">
            <div className="im-delta-row">
              <span className="im-delta-label">Before</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-before"
                  style={cssVar({ '--ratio': 91 / 150 })}
                />
              </span>
              <span className="im-delta-value">91</span>
            </div>
            <div className="im-delta-row">
              <span className="im-delta-label">After</span>
              <span className="im-delta-track">
                <span
                  className="im-delta-bar is-after"
                  style={cssVar({ '--ratio': 108 / 150 })}
                />
              </span>
              <span className="im-delta-value">108</span>
            </div>
          </div>
        </div>

        {/* Card 5: Honest limitations */}
        <div
          className="im-bento-card im-bento-limits im-reveal"
          style={cssVar({ '--i': 4 })}
        >
          <div className="im-bento-top">
            <span className="im-bento-label">
              <AlertTriangle size={15} aria-hidden="true" />
              Honest limitations
            </span>
          </div>

          <ul className="im-limits-list">
            <li>
              <strong>13 / 50</strong> still failed on the synthetic PDF suite.
            </li>
            <li>
              4-question follow-up subset rose{' '}
              <strong>7.40 s → 16.78 s</strong>.
            </li>
            <li>Single reviewer familiar with fixtures.</li>
            <li>
              Not a measure of concurrent capacity or real-world accuracy.
            </li>
          </ul>

          <div className="im-limits-links">
            <a
              className="im-evidence-link"
              href={CASE_STUDY_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Case study
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <a
              className="im-evidence-link"
              href={BENCHMARK_JSON_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              Benchmark JSON
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

export function ArchitecturePipeline() {
  const [activeIndex, setActiveIndex] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeStage = stages[activeIndex];
  const ActiveIcon = activeStage.icon;
  const progress = activeIndex / (stages.length - 1);

  function selectAndFocus(nextIndex: number) {
    const wrapped = (nextIndex + stages.length) % stages.length;
    setActiveIndex(wrapped);
    tabRefs.current[wrapped]?.focus();
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      selectAndFocus(index + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      selectAndFocus(index - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectAndFocus(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectAndFocus(stages.length - 1);
    }
  }

  return (
    <section
      className="im-arch im-reveal"
      id="workflow"
      aria-labelledby="im-workflow-title"
    >
      <div className="im-section-head">
        <span className="im-eyebrow">How it works</span>
        <h2 id="im-workflow-title">
          Six stages from raw PDF to verified quote.
        </h2>
      </div>

      <div
        className="im-arch-rail-wrap"
        style={cssVar({ '--progress': progress })}
      >
        <div className="im-arch-connector" aria-hidden="true">
          <span className="im-arch-connector-fill" />
        </div>

        <div
          className="im-arch-rail"
          role="tablist"
          aria-label="Architecture stages"
        >
          {stages.map((stage, index) => {
            const selected = index === activeIndex;
            const passed = index < activeIndex;
            return (
              <button
                key={stage.id}
                ref={(el) => {
                  tabRefs.current[index] = el;
                }}
                type="button"
                role="tab"
                id={`im-stage-tab-${stage.id}`}
                aria-selected={selected}
                aria-controls="im-stage-panel"
                tabIndex={selected ? 0 : -1}
                className={`im-arch-node${selected ? ' is-active' : ''}${
                  passed ? ' is-complete' : ''
                }`}
                onClick={() => setActiveIndex(index)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                <span className="im-arch-step">{stage.step}</span>
                <span className="im-arch-label">{stage.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div
        id="im-stage-panel"
        role="tabpanel"
        aria-labelledby={`im-stage-tab-${activeStage.id}`}
        className="im-arch-panel"
        key={activeStage.id}
      >
        <div className="im-arch-panel-main">
          <div className="im-arch-panel-head">
            <span className="im-arch-badge">
              <ActiveIcon size={15} aria-hidden="true" />
              Stage {activeStage.step} / 06
            </span>
            <div className="im-arch-pager">
              <button
                type="button"
                className="im-arch-step-btn"
                aria-label="Previous stage"
                disabled={activeIndex === 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
              >
                <ArrowLeft size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="im-arch-step-btn"
                aria-label="Next stage"
                disabled={activeIndex === stages.length - 1}
                onClick={() =>
                  setActiveIndex((i) => Math.min(stages.length - 1, i + 1))
                }
              >
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          </div>

          <h3 className="im-arch-title">{activeStage.title}</h3>
          <p className="im-arch-desc">{activeStage.description}</p>

          <div className="im-arch-modules" aria-label="Source modules">
            <span className="im-arch-modules-label">
              <FileCode2 size={14} aria-hidden="true" />
              Source
            </span>
            {activeStage.modules.map((mod) => (
              <code key={mod} className="im-arch-code">
                {mod}
              </code>
            ))}
          </div>
        </div>

        <aside className="im-arch-invariant" aria-label="Why it matters">
          <span className="im-arch-invariant-label">Why it matters</span>
          <p>{activeStage.invariant}</p>
        </aside>
      </div>
    </section>
  );
}

import { drafts } from './storage';
import { draftKey, ExploreDemo } from './explore-demo';
import { ArchitecturePipeline, BenchmarkBento, releaseReport, useScrollReveal } from './landing-sections';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import {
  ArrowRight, ArrowUpRight, ChevronDown, ChevronRight,
  CirclePlay, Cpu, FileText, Menu, Moon, Sun, X,
} from 'lucide-react';
import { Notice } from './ui';
import '@fontsource-variable/geist';
import '@fontsource/instrument-serif/latin-400-italic.css';
import './landing.css';

const HowItWorksScroll = lazy(() => import('./landing-story').then(m => ({ default: m.HowItWorksScroll })));

function Walkthrough({ pending, dark }: { pending?: boolean; dark: boolean }) {
  const track = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(() => location.hash === '#how-it-works' ||
    !('IntersectionObserver' in window) || matchMedia('(max-height: 679px)').matches);
  useEffect(() => {
    if (ready) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setReady(true);
    }, { rootMargin: '160px 0px' });
    observer.observe(track.current!);
    return () => observer.disconnect();
  }, [ready]);

  // Keep the anchor and the CSS scroll track in place while the model loads.
  const placeholder = <section id="how-it-works" ref={track} aria-label="How InfraMind works" aria-busy="true">
    <div className="im-story-sticky" />
  </section>;
  return ready ? <Suspense fallback={placeholder}>
    <HowItWorksScroll pending={pending} dark={dark} />
  </Suspense> : placeholder;
}

export { draftKey };
export type Appearance = { dark: boolean; toggle: () => void };
type HomeProps = Appearance & {
  login: (question?: string) => void;
  error: string;
  loading?: boolean;
  localPreview?: boolean;
  signedIn?: boolean;
  team?: boolean;
  demoPending?: boolean;
};

const questions = [
  ['Can I try InfraMind without an account?', 'Yes. Run any of the nine preset questions or browse the four sample runbooks inside the live demo workspace above. Sign in to ask your own questions or upload PDFs.'],
  ['Which documents can I search?', 'The default chat searches synthetic runbooks, including a multi-page PDF. Sign in and open Spaces to upload PDF, Markdown, TXT, CSV, LOG, or JSON files and query one collection or file at a time.'],
  ['What if my documents don’t have the answer?', 'InfraMind validates every claim and character offset against the retrieved passages before answering. When evidence is missing, it marks the gap or abstains instead of guessing.'],
  ['How are table calculations verified?', 'Percentage changes and period comparisons run deterministically in TypeScript (server/derived.ts) instead of inside the language model, requiring one matching row, compatible units, and a nonzero baseline.'],
  ['Where are my questions processed?', 'Retrieval and generation run on a self-hosted Oracle Cloud server with Qwen 3.5 4B and Qwen3-Embedding 0.6B. Guest answers are temporary and never touch private uploads. You can delete saved chats from your dashboard.'],
];

const heroFacts = [
  { label: 'PDF regression', value: '50 / 50 correct' },
  { label: 'Holdout v2', value: '22 / 24 correct' },
  { label: 'Index updates', value: 'Zero-downtime swap' },
];

function Logo() {
  return <a className="im-logo" href="/" aria-label="InfraMind home">
    <svg viewBox="0 0 36 36" width="28" height="28" aria-hidden="true" fill="currentColor">
      <path d="M18 1 35 10 18 19 1 10Z" />
      <path d="m1 18 5-2.7 12 6.4 12-6.4 5 2.7-17 9Z" opacity=".82" />
      <path d="m1 26 5-2.7 12 6.4 12-6.4 5 2.7-17 9Z" opacity=".56" />
    </svg>
    <span>InfraMind</span>
  </a>;
}

export function Home({ dark, toggle, login, loading, error, localPreview, signedIn, team, demoPending }: HomeProps) {
  const [menu, setMenu] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [demoMode, setDemoMode] = useState<'preset' | 'runbook'>(() =>
    typeof location !== 'undefined' && location.hash === '#demo' ? 'runbook' : 'preset',
  );
  const rootRef = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useScrollReveal(rootRef);

  useEffect(() => {
    const syncHash = () => {
      const id = location.hash.slice(1);
      if (id === 'demo') setDemoMode('runbook');
      if (['demo', 'explore', 'how-it-works', 'benchmarks', 'workflow', 'faq'].includes(id)) {
        document.getElementById(id === 'demo' ? 'explore' : id)?.scrollIntoView();
      }
    };
    syncHash();
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 36);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  function start(question?: string) {
    if (loading) return;
    if (question && !team && !localPreview) drafts.setItem(draftKey, question);
    login(question);
  }

  return <main ref={rootRef} id="main-content" className="landing" onKeyDown={e => {
    if (e.key === 'Escape' && menu) { setMenu(false); trigger.current?.focus(); }
  }}>
    <a className="skip-link" href="#explore">Skip to demo</a>
    <header className="im-header" data-scrolled={scrolled}>
      <div className="im-nav">
        <Logo />
        <nav aria-label="Homepage" id="im-links" className={menu ? 'is-open' : ''} onClick={() => {
          if (menu) trigger.current?.focus({ preventScroll: true });
          setMenu(false);
        }}>
          <a href="#explore">Live demo</a>
          <a href="#how-it-works">How it works</a>
          <a href="#benchmarks">Benchmarks</a>
          <a href="#workflow">Architecture</a>
          <a href="#faq">FAQ</a>
        </nav>
        <div className="im-nav-actions">
          <button className="im-mode" aria-label={dark ? 'Light mode' : 'Dark mode'} onClick={toggle}>
            {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
          </button>
          <button className="im-entry" disabled={loading} onClick={() => start()}>
            {localPreview ? 'Sign in on live site' : signedIn ? 'Dashboard' : 'Sign in'}<ArrowUpRight size={15} aria-hidden="true" />
          </button>
          <button className="im-menu" ref={trigger} aria-expanded={menu} aria-label="Menu" aria-controls="im-links"
            onClick={() => setMenu(!menu)}>
            {menu ? <X size={19} aria-hidden="true" /> : <Menu size={19} aria-hidden="true" />}
          </button>
        </div>
      </div>
    </header>

    <div className="im-night">
      <div className="im-hero-backdrop" aria-hidden="true">
        <img src="/runbooks-ridge.webp" alt="" fetchPriority="high" decoding="async" />
      </div>
      <div className="im-hero-scrim" aria-hidden="true" />

      <div className="im-scene">
        <section className="im-intro" aria-labelledby="im-title">
          <a
            className="im-oss-pill im-enter-deco"
            href="https://github.com/rashmiofficial45/InfraMind"
            target="_blank"
            rel="noopener noreferrer"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
            <span>InfraMind is open source</span>
            <ChevronRight size={13} aria-hidden="true" />
          </a>

          <h1 id="im-title" className="im-enter-lead">
            <span className="im-title-line">
              Trace{' '}
              <span className="im-title-pill">
                <FileText size={24} strokeWidth={2} aria-hidden="true" />
                <span>PDFs &amp; docs</span>
              </span>
            </span>
            <span className="im-title-line">
              with{' '}
              <span className="im-title-pill is-warm">
                <Cpu size={24} strokeWidth={2} aria-hidden="true" />
                <span>Qwen 3.5</span>
              </span>{' '}
              locally.
            </span>
          </h1>

          <p className="im-enter-sub">
            Compare PDFs, verify table math and open the exact source passages behind every answer.
          </p>

          <div className="im-actions im-enter-cta">
            <button className="im-primary im-hero-cta-primary" disabled={loading} onClick={() => start()}>
              Open Copilot <ArrowRight size={17} aria-hidden="true" />
            </button>
            <a className="im-secondary im-hero-cta-secondary" href="#explore">
              <CirclePlay size={17} aria-hidden="true" />Try the demo
            </a>
          </div>

          <div className="im-hero-facts im-enter-deco" aria-label="Verified engineering highlights">
            {heroFacts.map(fact => <div key={fact.label} className="im-hero-fact">
              <span>{fact.label}</span>
              <strong>{fact.value}</strong>
            </div>)}
          </div>
          <Notice error text={error} />
        </section>
      </div>

      <div className="im-hero-window">
        <ExploreDemo
          pending={demoPending}
          start={start}
          loading={loading}
          signedIn={signedIn}
          initialMode={demoMode}
        />
      </div>
    </div>

    <Walkthrough pending={demoPending} dark={dark} />
    <BenchmarkBento />
    <ArchitecturePipeline />

    <section className="im-faq im-reveal" id="faq" aria-labelledby="im-faq-title">
      <div className="im-faq-aside">
        <span className="im-eyebrow">Details</span>
        <h2 id="im-faq-title">Common questions</h2>
        <p className="im-section-lead">How retrieval, grounding, math verification, and private storage work under the hood.</p>
      </div>
      <div className="im-faq-list">
        {questions.map(([q, a]) => <details key={q}>
          <summary><span>{q}</span><ChevronDown size={17} aria-hidden="true" /></summary>
          <p>{a}</p>
        </details>)}
      </div>
    </section>

    <section className="im-closing im-reveal" aria-labelledby="im-closing-title">
      <span className="im-eyebrow">Start investigating</span>
      <h2 id="im-closing-title">Ask a question.<br />Verify every line.</h2>
      <div className="im-closing-actions">
        <button className="im-primary" disabled={loading} onClick={() => start()}>
          Open Copilot <ArrowRight size={17} aria-hidden="true" />
        </button>
        <a className="im-closing-link" href="https://github.com/rashmiofficial45/InfraMind" target="_blank" rel="noopener noreferrer">
          View source on GitHub <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </div>
    </section>

    <footer className="im-footer">
      <div className="im-footer-brand">
        <Logo />
        <p>Citation-grounded document &amp; runbook copilot.</p>
      </div>
      <div className="im-footer-links">
        <a href="https://github.com/rashmiofficial45/InfraMind" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="https://www.rashmiranjanparija.in/case-studies/inframind" target="_blank" rel="noopener noreferrer">Case study</a>
        <a href={releaseReport} target="_blank" rel="noopener noreferrer">Benchmark report</a>
        <a href="/privacy">Privacy</a>
      </div>
      <button className="im-footer-cta" disabled={loading} onClick={() => start()}>
        Open Copilot <ArrowUpRight size={15} aria-hidden="true" />
      </button>
    </footer>
  </main>;
}

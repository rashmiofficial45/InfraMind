import { memo, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Cpu,
  FileText,
  Globe,
  HardDrive,
  Layers,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { comparisonDemoIndex, demoQuestions } from '../../shared/demo';
import type { Citation, Evidence, Turn } from '../../shared/contracts';
import { runbooks } from '../../server/samples';
import { drafts } from './storage';
import { streamChat } from './api';
import { answerMarkdown } from './answer-actions';
import { RichText } from './deferred-rich-text';
import { createTextStream, type TextStreamStore } from './stream-buffer';

const StreamReply = memo(function StreamReply({ stream }: { stream: TextStreamStore }) {
  const text = useSyncExternalStore(stream.subscribe, stream.read, stream.read);
  if (!text) return null;
  return (
    <div className="wb-stream-reply" aria-live="polite">
      <div className="wb-author">
        <Layers size={14} strokeWidth={2} aria-hidden="true" />
        <span>InfraMind</span>
        <em className="wb-typing">Streaming…</em>
      </div>
      <p className="wb-stream-text">{text}</p>
    </div>
  );
});

let richTextPreloaded = false;
function preloadRichText() {
  if (richTextPreloaded) return;
  richTextPreloaded = true;
  void import('./rich-text').catch(() => { richTextPreloaded = false; });
}

export const draftKey = 'infra-question';

const examples: Record<string, string[][]> = {
  'Resolver cache': [['Cobalt resolver', 'Open the Cobalt resolver console. Select the cache tab.']],
  'Region owners': [['Harbor east', 'The Harbor east owner is Cedar team.'], ['Harbor west', 'Harbor west is owned by Maple team.']],
  'Maintenance': [['Harbor east', 'East maintenance lasts 35 minutes.'], ['Harbor west', 'West maintenance lasts 50 minutes.']],
  'Deploy schedule': [['Harbor east', 'Harbor east deploys at 03:20 UTC on Tuesdays.']],
  'Pool comparison': [['Pine', 'The Pine database connection pool size is 36.'], ['Fern', 'The Fern database connection pool size is 18.']],
  'West owner': [['Harbor west', 'Harbor west is owned by Maple team.']],
  'Pool size': [['Pine', 'The Pine database connection pool size is 36.']],
  'East owner': [['Harbor east', 'The Harbor east owner is Cedar team.']],
};

const runbookTopics = [
  { index: 2, label: 'HTTP 502 errors', icon: Globe, question: 'How do I troubleshoot a 502 Bad Gateway error?' },
  { index: 0, label: 'High CPU usage', icon: Cpu, question: 'How do I investigate high CPU usage on Linux?' },
  { index: 1, label: 'Disk capacity', icon: HardDrive, question: 'What should I check when a filesystem is full?' },
  { index: 3, label: 'TLS certificates', icon: ShieldCheck, question: 'How do I check a TLS certificate before it expires?' },
] as const;

function HighlightedExcerpt({ text, ranges }: { text: string; ranges: Citation['ranges'] }) {
  const valid = ranges
    .map(({ start, end }) => ({ start: Math.max(0, start), end: Math.min(text.length, end) }))
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start);
  const merged: Citation['ranges'] = [];
  for (const r of valid) {
    const prev = merged.at(-1);
    if (prev && r.start <= prev.end) prev.end = Math.max(prev.end, r.end);
    else merged.push({ ...r });
  }
  if (!merged.length) return <>{text}</>;
  const parts: Array<string | { mark: string; key: number }> = [];
  let cursor = 0;
  for (const r of merged) {
    if (r.start > cursor) parts.push(text.slice(cursor, r.start));
    parts.push({ mark: text.slice(r.start, r.end), key: r.start });
    cursor = r.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return (
    <>
      {parts.map((part, i) =>
        typeof part === 'string' ? part : <mark key={part.key + '-' + i}>{part.mark}</mark>,
      )}
    </>
  );
}

function InfraMark({ size = 30 }: { size?: number }) {
  return (
    <svg viewBox="0 0 36 36" width={size} height={size} aria-hidden="true" fill="currentColor">
      <path d="M18 1 35 10 18 19 1 10Z" />
      <path d="m1 18 5-2.7 12 6.4 12-6.4 5 2.7-17 9Z" opacity=".82" />
      <path d="m1 26 5-2.7 12 6.4 12-6.4 5 2.7-17 9Z" opacity=".56" />
    </svg>
  );
}

type ExploreProps = {
  pending?: boolean;
  start?: (question?: string) => void;
  loading?: boolean;
  signedIn?: boolean;
  initialMode?: 'preset' | 'runbook';
};

export function ExploreDemo({
  pending = false,
  start,
  loading = false,
  signedIn = false,
  initialMode = 'preset',
}: ExploreProps) {
  const [mode, setMode] = useState<'preset' | 'runbook'>(initialMode);
  const [index, choose] = useState(comparisonDemoIndex);
  const [topicIndex, selectTopic] = useState(0);
  const [expanded, expand] = useState(false);
  const [message, status] = useState('');
  const streamRef = useRef<TextStreamStore | null>(null);
  if (!streamRef.current) streamRef.current = createTextStream('');
  const [turn, show] = useState<Turn>();
  const [source, inspect] = useState<Evidence>();
  const [busy, running] = useState(false);
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState(() => drafts.getItem(draftKey) || '');
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => {
    request.current?.abort();
    streamRef.current?.clear();
  }, []);
  useEffect(() => {
    if (initialMode === 'runbook') setMode('runbook');
  }, [initialMode]);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(t);
  }, [copied]);

  const item = demoQuestions[index];
  const topic = runbookTopics[topicIndex];
  const book = runbooks[topic.index];
  const bookSteps = book.text.slice(book.text.indexOf(': ') + 2).split(/(?<=\.) /);

  function reset() {
    request.current?.abort();
    request.current = null;
    running(false);
    inspect(undefined);
    setCopied(false);
    streamRef.current?.clear();
    show(undefined);
    status('');
  }

  function pickPreset(nextIndex: number) {
    setMode('preset');
    expand(false);
    if (mode !== 'preset' || index !== nextIndex) {
      reset();
      choose(nextIndex);
    }
  }

  function pickRunbook(nextTopic: number) {
    reset();
    setMode('runbook');
    selectTopic(nextTopic);
    expand(false);
  }

  async function run() {
    setMode('preset');
    reset();
    const controller = (request.current = new AbortController());
    const stream = streamRef.current!;
    running(true);
    status('Looking for evidence…');
    try {
      await streamChat(
        item,
        controller.signal,
        (event) => {
          if (controller.signal.aborted) return;
          if (event.type === 'tool') status('Checking ' + event.provider + '…');
          if (event.type === 'token') {
            status('');
            stream.push(event.text);
          }
          if (event.type === 'done') {
            status('');
            stream.flush();
            stream.clear();
            const first = event.citations?.[0]?.sourceId;
            inspect(event.sources?.find((entry) => entry.id === first));
            show({
              ...event,
              question: item.question,
              sources: event.sources ?? [],
              citations: event.citations ?? [],
            });
          }
        },
        index,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        stream.flush();
        status(error instanceof Error ? error.message : 'Try again later.');
      }
    } finally {
      if (request.current === controller) running(false);
    }
  }

  function submitDraft() {
    const question = draft.trim() || (mode === 'runbook' ? topic.question : item.question);
    start?.(question);
  }

  const activeBreadcrumb = mode === 'runbook' ? topic.label : item.label;
  const citedSources = turn?.sources.filter((entry) =>
    turn.citations?.some((c) => c.sourceId === entry.id),
  );

  return (
    <section
      className="im-explore"
      id="explore"
      aria-label="Guest demo"
    >
      <div className="im-explore-anchor" id="demo" aria-hidden="true" />
      <div className="im-explore-header">
        <h2>Free guest demo</h2>
        <p className="im-explore-lead">
          Nine live questions and four runbook guides in one workspace. No account needed.
        </p>
      </div>

      <div className="im-explore-window wb-window">
        {/* Authentic macOS Window Toolbar */}
        <div className="im-explore-bar wb-topbar" aria-hidden="true">
          <div className="wb-topbar-left">
            <span className="im-dots">
              <i />
              <i />
              <i />
            </span>
          </div>
          <div className="wb-breadcrumb">
            <Layers size={14} strokeWidth={2} />
            <strong>InfraMind</strong>
            <span>/</span>
            <span className="wb-crumb-active">{activeBreadcrumb}</span>
          </div>
          <div className="wb-topbar-right">
            <span className="im-explore-bar-meta">
              {mode === 'runbook' ? 'Sample runbook' : 'Guest session'}
            </span>
          </div>
        </div>

        {/* Unified 3-Pane macOS Application Shell */}
        <div className="wb-shell">
          {/* PANE 1: Left Navigation Rail */}
          <aside className="wb-sidebar" aria-label="Demo library">
            <div className="wb-side-group" role="group" aria-label="Sample questions">
              <span className="wb-side-label">Live presets</span>
              {demoQuestions.map(({ label }, i) => (
                <button
                  key={label}
                  type="button"
                  disabled={pending}
                  className="wb-side-btn"
                  aria-pressed={mode === 'preset' && i === index}
                  onClick={() => pickPreset(i)}
                >
                  <FileText size={14} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="wb-side-group" role="group" aria-label="Sample runbooks">
              <span className="wb-side-label">Runbook guides</span>
              {runbookTopics.map(({ label, icon: Icon }, i) => (
                <button
                  key={label}
                  type="button"
                  disabled={pending}
                  className="wb-side-btn"
                  aria-pressed={mode === 'runbook' && i === topicIndex}
                  onClick={() => pickRunbook(i)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {start && (
              <div className="wb-side-foot">
                <button
                  type="button"
                  disabled={loading}
                  className="wb-side-cta"
                  onClick={() => start()}
                >
                  <span>{signedIn ? 'Open dashboard' : 'Sign in for uploads'}</span>
                  <ArrowUp size={13} className="wb-side-arrow" aria-hidden="true" />
                </button>
              </div>
            )}
          </aside>

          {/* PANE 2: Center Thread + Composer */}
          <div className="wb-thread">
            {/* Mobile compact selectors */}
            <div className="wb-mobile-controls">
              <div className="im-demo-select-row">
                <label htmlFor="demo-question-select" className="im-demo-select-label">
                  Choose a question
                </label>
                <select
                  id="demo-question-select"
                  className="im-demo-select"
                  name="demoQuestion"
                  disabled={pending}
                  aria-label="Demo question"
                  value={index}
                  onChange={(e) => pickPreset(Number(e.target.value))}
                >
                  {demoQuestions.map(({ question, label }, i) => (
                    <option key={question} value={i}>
                      {question.length <= 20 ? question : label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="wb-mobile-topics" role="group" aria-label="Runbook topics">
                {runbookTopics.map(({ label }, i) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={mode === 'runbook' && i === topicIndex}
                    onClick={() => pickRunbook(i)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="wb-thread-scroll">
              {mode === 'preset' ? (
                <>
                  {/* Attached source file cards (Chop-inspired!) */}
                  {examples[item.label] && (
                    <div className="wb-attach-list" aria-label="Attached runbooks">
                      {examples[item.label].map(([name, quote]) => (
                        <div className="wb-attach-card" key={name}>
                          <span className="wb-attach-icon" aria-hidden="true">
                            <FileText size={15} />
                          </span>
                          <div className="wb-attach-meta">
                            <strong>{name}</strong>
                            <small>{quote}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {'history' in item && (
                    <p className="wb-history">Earlier questions · {item.history.join(' ')}</p>
                  )}

                  <p className="wb-prompt" aria-live="polite">
                    {item.question}
                  </p>

                  <div className="wb-actions">
                    <button
                      type="button"
                      className="im-demo-run"
                      disabled={busy || pending}
                      onPointerEnter={preloadRichText}
                      onFocus={preloadRichText}
                      onClick={run}
                    >
                      <Play size={14} aria-hidden="true" />
                      Run question
                    </button>
                    <button
                      type="button"
                      className="im-demo-reset"
                      disabled={pending}
                      onClick={reset}
                    >
                      {busy ? <Square size={13} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
                      {busy ? 'Cancel' : 'Reset'}
                    </button>
                  </div>

                  <p className="im-demo-status" role="status">
                    {pending ? 'Preparing demo…' : message}
                  </p>

                  {/* Resolve the lazy renderer during streaming, without parsing partial Markdown. */}
                  {busy && !turn && <>
                    <RichText text="" pending={true} />
                    <StreamReply stream={streamRef.current} />
                  </>}

                  {turn && (
                    <article className="wb-answer-card">
                      <div className="im-demo-head">
                        <div className="wb-author">
                          <Layers size={14} strokeWidth={2} aria-hidden="true" />
                          <span>InfraMind</span>
                          <strong className={'im-state im-state-' + turn.state}>{turn.state}</strong>
                        </div>
                        <button
                          type="button"
                          className="im-demo-copy"
                          aria-label="Copy demo answer"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(answerMarkdown(turn));
                              setCopied(true);
                            } catch {
                              status('Could not copy. Select the answer text to copy it manually.');
                            }
                          }}
                        >
                          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                          {copied ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <div className="im-demo-answer">
                        <RichText
                          text={turn.answer}
                          citations={turn.citations}
                          sources={turn.sources}
                          select={inspect}
                        />
                      </div>
                    </article>
                  )}

                  {!turn && !busy && !message && !pending && (
                    <p className="wb-idle-note">
                      {examples[item.label]
                        ? 'Select Run question to stream a grounded answer and open its cited source offsets on the right.'
                        : 'Try a question that leaves out the service name to verify safe abstention.'}
                    </p>
                  )}
                </>
              ) : (
                <div className="wb-runbook-reply" key={book.key}>
                  <div className="wb-attach-list">
                    <div className="wb-attach-card">
                      <span className="wb-attach-icon" aria-hidden="true">
                        <FileText size={15} />
                      </span>
                      <div className="wb-attach-meta">
                        <strong>{book.title.split(' —')[0]}</strong>
                        <small>Synthetic runbook · Prewritten grounded answer</small>
                      </div>
                    </div>
                  </div>
                  <p className="wb-prompt">{topic.question}</p>
                  <div className="wb-author">
                    <Layers size={14} strokeWidth={2} aria-hidden="true" />
                    <span>InfraMind</span>
                    <strong className="im-state im-state-answered">cited</strong>
                  </div>
                  <ol className="wb-steps">
                    {bookSteps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                  <button
                    type="button"
                    className="im-cite"
                    aria-expanded={expanded}
                    aria-controls="runbook-source"
                    onClick={() => expand(!expanded)}
                  >
                    <FileText size={14} aria-hidden="true" />
                    <span>{book.title.split(' —')[0]}</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>

            {/* Bottom Floating Composer (carries draft into Copilot!) */}
            {start && (
              <div className="wb-composer-wrap">
                <form
                  className="wb-composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitDraft();
                  }}
                >
                  <textarea
                    id="preview-question"
                    name="previewQuestion"
                    disabled={loading}
                    placeholder="Ask your own question…"
                    maxLength={2000}
                    aria-label="Your question"
                    rows={1}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        submitDraft();
                      }
                    }}
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    aria-label={signedIn ? 'Open question in Copilot' : 'Sign in to ask'}
                  >
                    <ArrowUp size={16} aria-hidden="true" />
                  </button>
                </form>
                <small className="wb-composer-note">
                  {signedIn
                    ? 'Open this draft in your dashboard.'
                    : 'Sign in to ask your own question or press Run question above for free.'}
                </small>
              </div>
            )}
          </div>

          {/* PANE 3: Right Evidence & Monitor Stage (Chop's crisp right canvas!) */}
          <aside className="wb-stage" aria-label="Source passage inspector">
            <div className="wb-stage-top">
              <span className="im-demo-pane-label">
                <FileText size={13} aria-hidden="true" />
                {mode === 'runbook' ? 'Runbook source' : 'Source inspector'}
              </span>
              {mode === 'preset' && source && (
                <span className="im-demo-source-badge">Source {source.id}</span>
              )}
              {mode === 'runbook' && (
                <span className="im-demo-source-badge">{book.title.split(' —')[0]}</span>
              )}
            </div>

            <div className="wb-monitor" aria-live="polite">
              {mode === 'runbook' ? (
                <blockquote id="runbook-source" hidden={!expanded} className="wb-quote">
                  <strong className="im-demo-source-title">
                    Source · {book.title}
                  </strong>
                  <p className="im-excerpt">{book.text}</p>
                </blockquote>
              ) : null}

              {mode === 'runbook' && !expanded && (
                <div className="wb-monitor-idle">
                  <div className="wb-idle-brand">
                    <InfraMark size={30} />
                    <span>{book.title.split(' —')[0]}</span>
                  </div>
                  <button
                    type="button"
                    className="wb-peek-btn"
                    onClick={() => expand(true)}
                  >
                    Expand cited excerpt
                  </button>
                </div>
              )}

              {mode === 'preset' && turn && (
                <div className="wb-live-evidence">
                  {!!citedSources?.length && (
                    <div className="demo-sources">
                      {citedSources.map((entry) => (
                        <button
                          type="button"
                          key={entry.id}
                          aria-pressed={entry.id === source?.id}
                          onClick={() => inspect(entry)}
                        >
                          View source {entry.id}
                        </button>
                      ))}
                    </div>
                  )}
                  {source ? (
                    <blockquote className="wb-quote">
                      <strong className="im-demo-source-title">
                        {source.title}
                        {source.page && ' · page ' + source.page}
                      </strong>
                      <p className="im-excerpt">
                        <HighlightedExcerpt
                          text={source.text}
                          ranges={(turn.citations ?? [])
                            .filter((c) => c.sourceId === source.id)
                            .flatMap((c) => c.ranges)}
                        />
                      </p>
                    </blockquote>
                  ) : (
                    <div className="wb-monitor-idle">
                      <InfraMark size={26} />
                      <p>
                        {turn.sources.length > 0
                          ? 'Choose a citation to read the exact source passage.'
                          : 'No supporting passages were cited for this answer.'}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {mode === 'preset' && !turn && (
                <div className="wb-monitor-idle">
                  <div className="wb-idle-brand">
                    <InfraMark size={32} />
                    <span>InfraMind</span>
                  </div>
                  <p>
                    {busy
                      ? message || 'Streaming grounded answer…'
                      : 'Verified passages & character offsets appear here when you run a question.'}
                  </p>
                </div>
              )}
            </div>

            {/* Bottom Stage Bar (timing waterfall for live answers) */}
            <div className="wb-stage-foot">
              {mode === 'preset' && turn?.execution ? (
                <details className="im-demo-execution">
                  <summary className="im-demo-execution-summary">
                    <Clock size={14} aria-hidden="true" />
                    <span>Execution details</span>
                    <span className="wb-foot-stat">
                      {turn.execution.elapsedMs} ms · {turn.execution.evidenceCount} candidates
                    </span>
                  </summary>
                  <div className="im-demo-execution-body">
                    <div className="im-stage-list">
                      {(() => {
                        const maxMs = Math.max(
                          1,
                          turn.execution.elapsedMs,
                          ...turn.execution.stages.map((s) => s.elapsedMs),
                        );
                        return turn.execution.stages.map((stage, i) => {
                          const ratio =
                            stage.elapsedMs > 0
                              ? Math.max(0.02, Math.min(1, stage.elapsedMs / maxMs))
                              : 0;
                          return (
                            <div className="im-stage-row" key={i}>
                              <div className="im-stage-label">
                                <span>{stage.name}</span>
                                <span className="im-stage-ms">{stage.elapsedMs} ms</span>
                              </div>
                              <span className="im-stage-track" aria-hidden="true">
                                <i style={{ '--ratio': ratio } as CSSProperties} />
                              </span>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                </details>
              ) : (
                <div className="wb-foot-hint">
                  <span>{mode === 'runbook' ? 'Synthetic runbook · Prewritten' : 'Ready · Live SSE endpoint'}</span>
                  <span>Self-hosted · Cited offsets</span>
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}

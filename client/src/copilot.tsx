import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, MouseEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, AtSign, ChevronDown, CloudUpload, Download, Mic, MicOff, Plus, CircleHelp, ListChecks, ListOrdered, ListTree, Hash, Lightbulb, MessageCircle, Scale, Slash, Table2, Text, Cpu, Database, ExternalLink, FileText, Gauge, Globe, Info, MapPin, Pencil, RotateCcw, ShieldCheck, Square, SquarePen, X, type LucideIcon } from 'lucide-react';
import type { Citation, Conversation, Evidence, Health, Incident, SpaceRecord, Turn } from '../../shared/contracts';
import type { ToolResult } from '../../shared/lookup';
import { api, ApiError, cancelChat, streamChat } from './api';
import { EvidencePanel, FileIcon, Notice, describeError } from './ui';
import type { SelectedEvidence } from './ui';
import { Button } from './ui/button';
import { FileUpload } from './space-upload';
import { ComposerMenu, type MenuItem } from './composer-menu';
import { findTrigger, matchCommands, matchFiles, promptCommands, replaceTrigger, typedTag, type Command } from './composer-commands';
import type { useSpaceFiles } from './space-files';
import { useChatDrafts, draftScopeKey } from './chat-drafts';
import { publishConversationSync, subscribeSync } from './cross-tab-sync';
import type { ChatControls } from './chat-history';
import { chatHash } from './workspace-routes';
import { savedPreferences } from './storage';
import { AnswerCopy, AnswerDownload, loadRichText, RichText, structuredMarkdown } from './deferred-rich-text';
import { CopyButton, conversationMarkdown, downloadFile, fileSlug } from './answer-actions';

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
function getSpeechRecognition(): (new () => SpeechRecognitionLike) | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as Record<string, (new () => SpeechRecognitionLike) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

function followUpChips(turn: Turn): string[] {
  if (turn.state === 'general') {
    return ['Explain more simply', 'Give a concrete example'];
  }
  if (turn.state === 'abstained' || turn.state === 'partial') {
    return ['What topics do these files cover?', 'List key facts available'];
  }
  if (turn.tool && !turn.sources.length) {
    return ['Summarize in 3 bullets', 'Turn this into a checklist'];
  }
  return ['Summarize in 3 bullets', 'List key numbers & dates', 'Any caveats or risks?'];
}

function executionSummaryLabel(turn: Turn | LiveDraft) {
  const ex = turn.execution;
  if (!ex) return 'Execution details';
  // Token counts and exact timings stay inside the details.
  const secs = (ex.elapsedMs / 1000).toFixed(ex.elapsedMs < 10_000 ? 1 : 0) + ' s';
  const stateLabel = 'state' in turn
    ? turn.state === 'abstained' ? 'Insufficient evidence'
      : turn.state === 'partial' ? 'Partial match'
      : turn.state === 'general' ? 'General reply'
      : ex.model ? 'Verified' : 'Fast path'
    : 'Running';
  return stateLabel + ' · ' + secs;
}

const prompts = [
  { text: 'High CPU usage', question: 'How do I investigate high CPU on Linux?', icon: Cpu },
  { text: 'Disk capacity', question: 'What should I check when disk usage is high?', icon: Database },
  { text: 'HTTP 502 errors', question: 'How do I troubleshoot HTTP 502 errors?', icon: Globe },
  { text: 'TLS certificates', question: 'How do I check a TLS certificate before it expires?', icon: ShieldCheck },
];

const demoPrompts = [
  { text: 'Two facts in one question', question: 'Who owns Harbor east and when does it deploy?', icon: FileText },
  { text: 'Compare maintenance windows', question: 'Which Harbor region has the longer maintenance window, and by how many minutes?', icon: Database },
  { text: 'Verify a PDF procedure', question: 'How do I check the Cobalt resolver cache?', icon: ShieldCheck },
];

const commandIcons: Record<string, LucideIcon> = {
  summarize: Text, steps: ListOrdered, checklist: ListChecks, compare: Scale, table: Table2, numbers: Hash, explain: Lightbulb,
  file: AtSign, upload: Plus, new: SquarePen, structured: ListTree, standard: Text, export: Download,
};
const starters = promptCommands.filter(item => ['summarize', 'steps', 'checklist', 'compare'].includes(item.name));

type Draft = Omit<Turn, 'state'> & { looking?: string; general?: boolean };
// One stream per request. Only the current answer subscribes to text changes.
// The workspace needs a new snapshot only when the evidence panel changes.
function replyStream(current: Draft) {
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(next: Draft) {
      current = next;
      for (const notify of listeners) notify();
    },
  };
}
type LiveDraft = Draft & { stream: ReturnType<typeof replyStream> };
const noUpdates = () => () => {};
const isGeneral = (turn: Turn | Draft) => 'state' in turn ? turn.state === 'general' : turn.general;

function canFormat(turn: Turn | Draft) {
  return !!turn.answer && !(turn.tool && !turn.sources.length) && !('state' in turn && turn.state === 'abstained');
}

function ToolAnswer({ tool, answer }: { tool: ToolResult; answer: string }) {
  const place = tool.kind === 'location';
  return <div className="tool-result">
    <div className="lookup-label">{place ? <MapPin/> : <Globe/>}
      <strong>{place ? 'Location lookup' : 'Web search'}</strong><span>{tool.provider}</span>
    </div>
    {tool.markdown ? <RichText variant="tool" text={answer}/> : <p>{answer}</p>}
    <div className="lookup-sources">
      {tool.links.filter(item => /^https:\/\//i.test(item.url)).map((item, index) =>
        <a href={item.url} key={index} target="_blank" rel="noopener noreferrer">
          {place ? 'Map · ' : ''}{item.title}<ExternalLink size={13}/>
        </a>)}
      {!place && <a href={'https://www.google.com/search?q=' + encodeURIComponent(tool.query)}
        target="_blank" rel="noopener noreferrer">Search on Google<ExternalLink size={13}/></a>}
    </div>
  </div>;
}

// Completed Markdown trees stay stable while the next question or reply changes.
const Answer = memo(function Answer({ turn: item, structured, index, onCitation }: {
  turn: Turn | LiveDraft;
  structured: boolean;
  index?: number;
  onCitation: (index: number | undefined, item: Evidence, citation?: Citation) => void;
}) {
  const stream = 'stream' in item ? item.stream : undefined;
  const turn = useSyncExternalStore<Turn | Draft>(stream?.subscribe ?? noUpdates, stream?.read ?? (() => item), () => item);
  const waiting = ('looking' in turn && turn.looking) || (!turn.answer &&
    (isGeneral(turn) ? 'Preparing your answer…' : 'Finding relevant passages…'));
  return <>
    <div className="message-answer" data-state={'state' in turn ? turn.state : undefined}>
      {'state' in turn && turn.state === 'abstained' && <Info size={17} aria-hidden="true"/>}{turn.tool && !turn.sources.length ? <ToolAnswer tool={turn.tool} answer={turn.answer}/> :
      <RichText structured={structured && canFormat(turn)} question={turn.question}
        pending={waiting ? <span className="reply-progress" role="status">{waiting}</span> : undefined}
        text={turn.answer} sources={turn.sources}
      citations={turn.citations} select={(item, citation) => {
        onCitation(index, item, citation);
      }} />}</div>
    {turn.tool && turn.sources.length > 0 && <ToolAnswer tool={turn.tool} answer=""/>}
  </>;
});

// Name the one file an answer used. Several files are listed in the sources instead.
function answerLabel(turn: Turn | Draft) {
  if (isGeneral(turn)) return 'InfraMind · General answer';
  const titles = new Set(turn.sources.map(source => source.title));
  return titles.size === 1 ? 'InfraMind · ' + [...titles][0] : titles.size ? `InfraMind · ${titles.size} files` : 'InfraMind';
}

// Marks where this visit's questions start in a chat opened from history.
function WavyDivider() {
  const id = useId();
  const wave = (part: string) => <svg aria-hidden="true" height="6">
    <defs><pattern id={id + part} width="14" height="6" patternUnits="userSpaceOnUse">
      <path d="M0 3 Q3.5 -0.5 7 3 T14 3" fill="none" stroke="currentColor"/>
    </pattern></defs><rect width="100%" height="6" fill={`url(#${id + part})`}/>
  </svg>;
  return <div className="new-divider" role="separator" aria-label="New">{wave('a')}<span>New</span>{wave('b')}</div>;
}

/** "9:36 pm" today, and the date as well for older questions. */
function askedTime(value: string) {
  const date = new Date(value), now = new Date();
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' }) + ', ' + time;
}

// Only the live Answer subscribes to token updates. Keep the rest of the transcript,
// including execution details and copy controls, out of composer keystrokes.
const Transcript = memo(function Transcript({ turns, draft, structured, historyDisabled, hasQuestion, scopePending,
  newFrom, onCitation, showEvidence, reuse, send }: {
  newFrom?: number;
  turns: Turn[];
  draft: LiveDraft | null;
  structured: boolean;
  historyDisabled: boolean;
  hasQuestion: boolean;
  scopePending: boolean;
  onCitation: (index: number | undefined, item: Evidence, citation?: Citation) => void;
  showEvidence: (index?: number) => void;
  reuse: (question: string) => void;
  send: (question: string) => void;
}) {
  return [...turns, ...(draft ? [draft] : [])].map((turn, i, all) =>
    <article className="turn" key={i}>
      {i > 0 && i === newFrom && <WavyDivider/>}
      <div className="question-row">
        {turn.scopedFile && <span className="submitted-file-tag" title={'Asked using only ' + turn.scopedFile.title}>
          <FileIcon title={turn.scopedFile.title} /><span>{turn.scopedFile.title}</span>
        </span>}
        <div className="message-question">{turn.question}</div>
        <div className="question-actions">
          <CopyButton text={turn.question} kind="question"/>
          {'state' in turn && <button type="button" className="answer-copy" aria-label="Edit question"
            title={hasQuestion ? 'Clear the message box to edit this question' : 'Edit and ask again'}
            disabled={historyDisabled || hasQuestion} onClick={() => reuse(turn.question)}><Pencil/></button>}
          {turn.askedAt && <time dateTime={turn.askedAt} title={new Date(turn.askedAt).toLocaleString()}>{askedTime(turn.askedAt)}</time>}
        </div>
      </div>
      <div className="assistant-label" data-streaming={!('state' in turn)}><span className="assistant-branch" aria-hidden="true"/><MessageCircle size={16} strokeWidth={1.75} aria-hidden="true"/><span>{answerLabel(turn)}</span></div>
      <Answer turn={turn} structured={structured} index={i < all.length - 1 ? i : undefined} onCitation={onCitation} />
      {'state' in turn && turn.state === 'partial' && <p className="muted">Only part of this question has supporting evidence.</p>}
      {turn.execution && <details className="execution-details">
        <summary>{'state' in turn && (turn.state === 'answered') ? <ShieldCheck size={14} aria-hidden="true"/> : <Gauge size={14} aria-hidden="true"/>}{executionSummaryLabel(turn)}<ChevronDown size={14} aria-hidden="true"/><span className="sr-only"> — Execution details</span></summary>
        <dl>
          <dt>Time to first text</dt><dd>{(turn.execution.firstTextMs / 1000).toFixed(2)} s</dd>
          <dt>Total delivery</dt><dd>{(turn.execution.elapsedMs / 1000).toFixed(2)} s</dd>
          {turn.execution.authMs !== undefined && <><dt>Authentication</dt><dd>{turn.execution.authMs} ms</dd></>}
          {turn.execution.gatewayQueueMs !== undefined && <><dt>Gateway queue</dt><dd>{turn.execution.gatewayQueueMs} ms</dd></>}
          <dt>Evidence candidates</dt><dd>{turn.execution.evidenceCount}</dd>
          {turn.execution.coveredParts !== undefined && <><dt>Requirements covered</dt>
            <dd>{turn.execution.coveredParts} of {turn.execution.requestedParts}</dd></>}
          {turn.execution.model && <><dt>Model</dt><dd>{turn.execution.model}</dd></>}
          {(() => {
            const gen = turn.execution.generations?.[0];
            if (!gen) return null;
            return <>
              {gen.promptTokens != null && <><dt>Prompt tokens</dt><dd>{gen.promptTokens}</dd></>}
              {gen.tokens != null && <><dt>Output tokens</dt><dd>{gen.tokens}</dd></>}
              {gen.tokensPerSecond != null && <><dt>Decode speed</dt><dd>{gen.tokensPerSecond.toFixed(2)} tok/s</dd></>}
            </>;
          })()}
        </dl>
        {(() => {
          const maxStage = Math.max(1, turn.execution.elapsedMs, ...turn.execution.stages.map(s => s.elapsedMs));
          return <ol className="stage-bars">{turn.execution.stages.map((stage, index) =>
            <li key={index}>
              <span className="stage-name">{stage.name}</span>
              <span className="stage-track" aria-hidden="true"><i style={{ width: Math.max(stage.elapsedMs > 0 ? 2 : 0, Math.round(stage.elapsedMs * 100 / maxStage)) + '%' }} /></span>
              <span className="stage-ms">{stage.elapsedMs} ms</span>
            </li>)}</ol>;
        })()}
        {turn.sources.length > 0 && <ul>{turn.sources.map(source =>
          <li key={source.id}>{source.title}{source.page ? ' · page ' + source.page : ''}</li>)}</ul>}
      </details>}
      {'state' in turn && <div className="turn-actions">
        {turn.state !== 'abstained' && <>
          <AnswerCopy turn={turn} structured={structured && canFormat(turn)}/>
          <AnswerDownload turn={turn} structured={structured && canFormat(turn)}/>
        </>}
        <Button variant="ghost" size="sm" aria-label="Regenerate answer" title="Run this question again"
          disabled={historyDisabled || scopePending} onClick={() => void send(turn.question)}>
          <RotateCcw />Retry
        </Button>
        {turn.sources.length > 0 && <Button variant="ghost" size="sm"
          onClick={() => showEvidence(i < all.length - 1 ? i : undefined)}>
          <FileText />{turn.sources.length} {turn.sources.length === 1 ? 'source' : 'sources'}
        </Button>}
      </div>}
      {'state' in turn && !draft && i === all.length - 1 && <div className="followup-chips" aria-label="Suggested follow-ups">
        {followUpChips(turn).map(chip => <button key={chip} type="button"
          disabled={historyDisabled || scopePending} onClick={() => void send(chip)}>
          {chip}
        </button>)}
      </div>}
    </article>,
  );
});

export function Copilot({ accountId, health, handoff, active, initialQuestion = '', visitor = false, space, initialFileId, initialChatId, renderWorkspace }:
  { accountId?: string; health: Health | null; handoff: { incident: Incident; nonce: number } | null; active: boolean; initialQuestion?: string; visitor?: boolean;
    space?: SpaceRecord & { library: ReturnType<typeof useSpaceFiles>; refresh: (deletedIds?: string[]) => void; onAsyncAccepted?: () => void };
    initialFileId?: string; initialChatId?: string;
    renderWorkspace: (history: ChatControls, chat: ReactNode, header: ReactNode, tools: ReactNode) => ReactNode }) {
  const [revision, setRevision] = useState(0);
  const [title, setTitle] = useState('');
  const files = space?.library.files;
  const [uploadFiles, setUploadFiles] = useState<File[] | null>(null);
  const savedDrafts = useChatDrafts();
  const blank = chatHash(!visitor, space?._id);
  const blankDraftKey = draftScopeKey(space?._id);
  // Copilot is keyed by the active space. Restore conversation-scoped fileId alongside draft text;
  // an explicit file handoff overrides the blank draft without leaking into saved chats.
  const [fileId, setFileId] = useState(() => {
    if (initialChatId) return '';
    if (space && initialFileId) return initialFileId;
    return space ? (savedDrafts.get(blankDraftKey)?.fileId ?? '') : '';
  });
  const emptySpace = !!space && files?.length === 0;
  const missingFile = !!fileId && !!files && !files.some(file => file._id === fileId);
  const scopePending = !!space && (!files || missingFile);
  const [structured, setStructured] = useState(() => savedPreferences.getItem('inframind-answer-format') === 'structured');
  function chooseFormat(value: boolean) {
    setStructured(value);
    savedPreferences.setItem('inframind-answer-format', value ? 'structured' : 'standard');
  }
  const [showSources, setShowSources] = useState(true);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [newFrom, setNewFrom] = useState<number>();
  // Never switch an existing document thread to model knowledge if its sources disappear.
  const general = emptySpace && !fileId && turns.every(isGeneral);
  const [draft, setDraft] = useState<LiveDraft | null>(null);
  const [id, setId] = useState<string>();
  const [question, setQuestion] = useState(() => {
    if (initialChatId) return '';
    // Asking about a file sets the tag only. Keep a question that was typed but not sent.
    return initialQuestion && space ? initialQuestion : savedDrafts.get(blankDraftKey)?.text ?? initialQuestion;
  });
  const [incident, setIncident] = useState<Incident | null>(null);
  const [source, setSource] = useState<SelectedEvidence | null>(null);
  const [evidenceTurn, setEvidenceTurn] = useState<number>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(Boolean(initialChatId));
  const [exportOpen, setExportOpen] = useState(false);
  const exportWrap = useRef<HTMLDivElement>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // Escape closes the menu for the trigger being typed. A new "@" or "/" opens it again.
  const [dismissed, setDismissed] = useState<string>();
  const [menuIndex, setMenuIndex] = useState(0);
  const nextCaret = useRef<number | undefined>(undefined);
  const [dragActive, setDragActive] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechAvailable = Boolean(getSpeechRecognition());
  const abort = useRef<AbortController | null>(null);
  const activeCancelId = useRef<string | undefined>(undefined);
  const loadSeqRef = useRef(0);
  const metaSeqRef = useRef(0);
  const activeIdRef = useRef(id);
  activeIdRef.current = id;
  const activeDraftKey = draftScopeKey(space?._id, id);
  const activeDraftKeyRef = useRef(activeDraftKey);
  activeDraftKeyRef.current = activeDraftKey;
  const questionRef = useRef(question);
  questionRef.current = question;
  const fileIdRef = useRef(fileId);
  fileIdRef.current = fileId;
  const spaceIdRef = useRef(space?._id);
  spaceIdRef.current = space?._id;
  const messages = useRef<HTMLDivElement>(null);
  const stickToLatest = useRef(true);
  const lastScrollTop = useRef(0);
  const [showJump, setShowJump] = useState(false);

  const lastHandoff = useRef(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const evidence = useRef<HTMLDivElement>(null);

  function scrollToEnd(region: HTMLDivElement) {
    region.scrollTop = region.scrollHeight;
    // Record the clamped position so the resulting scroll event looks like our own move.
    lastScrollTop.current = region.scrollTop;
  }

  function followLatest() {
    stickToLatest.current = true;
    setShowJump(false);
    const region = messages.current;
    if (region) scrollToEnd(region);
  }

  useLayoutEffect(() => {
    if (loadingHistory || (initialChatId && initialChatId !== id)) return;
    const key = draftScopeKey(space?._id, id);
    savedDrafts.set(key, { text: question, fileId: space ? (fileId || undefined) : undefined });
  }, [savedDrafts, space?._id, id, question, fileId, loadingHistory, initialChatId]);

  useEffect(() => {
    const onFilesChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId?: string; deletedIds?: string[] } | undefined>).detail;
      if (!detail?.deletedIds?.length) return;
      if (detail.spaceId && detail.spaceId !== spaceIdRef.current) return;
      for (const deletedId of detail.deletedIds) {
        savedDrafts.clearDeletedFileFromEmptyDrafts(deletedId, spaceIdRef.current);
        if (fileIdRef.current === deletedId && !questionRef.current.trim()) {
          setFileId('');
        }
      }
    };
    window.addEventListener('inframind:space-files-changed', onFilesChanged);
    return () => window.removeEventListener('inframind:space-files-changed', onFilesChanged);
  }, [savedDrafts]);

  useEffect(() => {
    if (!accountId) return;
    return subscribeSync(accountId, event => {
      if (event.kind !== 'conversation' || !event.conversationId || event.conversationId !== activeIdRef.current) return;
      if (event.action === 'deleted') {
        const deletedKey = draftScopeKey(spaceIdRef.current, event.conversationId);
        if (questionRef.current.trim() || fileIdRef.current) {
          savedDrafts.promote(deletedKey, blankDraftKey, { keepFileId: Boolean(spaceIdRef.current) });
        } else {
          savedDrafts.delete(deletedKey);
        }
        if (abort.current) return;
        const preservedText = questionRef.current;
        const preservedFile = spaceIdRef.current ? fileIdRef.current : '';
        if (initialChatId) location.replace(blank);
        newChat();
        setQuestion(preservedText);
        setFileId(preservedFile);
        setNotice('This conversation was deleted in another tab.');
        setRevision(value => value + 1);
        return;
      }
      if ((event.action === 'renamed' || event.action === 'updated') && !abort.current) {
        const seq = ++metaSeqRef.current;
        const targetId = event.conversationId;
        api<Conversation>('/conversations/' + targetId).then(conv => {
          if (seq !== metaSeqRef.current || activeIdRef.current !== targetId || conv.spaceId !== spaceIdRef.current) return;
          setTitle(conv.title);
        }).catch(() => {});
      }
    });
  }, [accountId, blank, blankDraftKey, initialChatId, savedDrafts]);

  function newChat() {
    setTitle('');
    setShowSources(true);
    if (active) window.scrollTo(0, 0);
    setId(undefined);
    setFileId('');
    setTurns([]);
    setNewFrom(undefined);
    setSource(null);
    setEvidenceTurn(undefined);
    setIncident(null);
    setQuestion('');
    setError('');
    setNotice('');
    stickToLatest.current = true;
    setShowJump(false);
  }

  const turnCount = turns.length + (draft ? 1 : 0);
  // An opening chat already uses the conversation layout, so the message box does not jump.
  const welcome = turnCount === 0 && !loadingHistory;
  // Safari can shrink only the visual viewport when the on-screen keyboard opens.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const panel = messages.current?.parentElement;
    if (!active || !viewport || !panel) return;
    const resize = () => {
      // Pinch zoom also reduces visual height. Only compensate for the keyboard at normal scale.
      if (viewport.scale === 1 && viewport.height < window.innerHeight - 80) {
        panel.style.setProperty('--chat-height', viewport.height + 'px');
      } else panel.style.removeProperty('--chat-height');
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      panel.style.removeProperty('--chat-height');
    };
  }, [active]);

  const composerStart = useRef<number | null>(null);
  useLayoutEffect(() => {
    const form = composer.current?.form;
    const start = composerStart.current;
    composerStart.current = null;
    if (!welcome && form && start != null && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // The form already occupies its final layout slot. Animate from its previous screen position
      // without resizing the transcript on every frame.
      const offset = start - form.getBoundingClientRect().top;
      form.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
        { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }, [welcome]);

  // Keep following streamed Markdown and late layout changes until the reader scrolls up.
  useLayoutEffect(() => {
    const region = messages.current;
    if (!active || welcome || !region) return;
    const follow = () => {
      if (stickToLatest.current) scrollToEnd(region);
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(region);
    // A streamed answer can grow inside a fixed-height scroll region without resizing the region
    // itself.
    if (region.lastElementChild) observer.observe(region.lastElementChild);
    return () => observer.disconnect();
  }, [active, welcome, turnCount]);

  useEffect(() => () => {
    abort.current?.abort();
    recognitionRef.current?.stop();
  }, []);

  useEffect(() => {
    if (!exportOpen) return;
    function dismiss(event: PointerEvent) {
      if (!exportWrap.current?.contains(event.target as Node)) setExportOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setExportOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key === '/' && !event.repeat) {
        event.preventDefault();
        composer.current?.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);

  function toggleVoice() {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const Ctor = getSpeechRecognition();
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = false;
      rec.lang = navigator.language || 'en-US';
      rec.onresult = event => {
        const transcript = Array.from(event.results).map(r => r[0]?.transcript ?? '').join(' ').trim();
        if (transcript) {
          setQuestion(prev => (prev.trim() ? prev.trim() + ' ' + transcript : transcript).slice(0, 2000));
          composer.current?.focus();
        }
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => { recognitionRef.current = null; setListening(false); };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
    }
  }

  async function exportChat(format: 'md' | 'json') {
    setExportOpen(false);
    if (!turns.length) return;
    const slug = fileSlug(title, 'inframind-chat');
    if (format === 'md') {
      try {
        const answers = structured ? await Promise.all(turns.map(turn => canFormat(turn) ? structuredMarkdown(turn, true) : undefined)) : undefined;
        downloadFile(slug + '.md', conversationMarkdown(title || 'InfraMind conversation', turns, answers), 'text/markdown;charset=utf-8');
      } catch (error) { setError(describeError(error)); }
    } else {
      downloadFile(slug + '.json', JSON.stringify({ title: title || 'InfraMind conversation', space: space?.name ?? null, exportedAt: new Date().toISOString(), turns }, null, 2), 'application/json;charset=utf-8');
    }
  }

  async function send(text: string, tagged = fileId) {
    if (!text.trim() || abort.current || loadingHistory || scopePending) return;
    if (welcome) composerStart.current = composer.current?.form?.getBoundingClientRect().top ?? null;
    composer.current?.focus({ preventScroll: true });
    const controller = new AbortController();
    const cancelId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined;
    abort.current = controller;
    activeCancelId.current = cancelId;
    setError('');
    setNotice('');
    setSource(null);
    setEvidenceTurn(undefined);
    setQuestion('');
    savedDrafts.set(draftScopeKey(space?._id, id), { text: '', fileId: space ? (tagged || undefined) : undefined });
    setShowSources(true);
    stickToLatest.current = true;
    setShowJump(false);
    const origin = location.hash;
    const startedWithoutId = !id;
    let pending: Draft = { askedAt: new Date().toISOString(), question: text, answer: '', sources: [], general };
    const stream = replyStream(pending);
    setDraft({ ...pending, stream });
    let frame: number | undefined;
    try {
      await streamChat({ question: text, general: general && !tagged || undefined, fileId: space && tagged || undefined,
        mode: 'private', style: 'auto', conversationId: id, spaceId: space?._id, incidentId: incident?._id,
        cancelId }, controller.signal, event => {
        if (event.type === 'tool') pending = { ...pending, sources: [], looking:
          (event.kind === 'location' ? 'Looking up a place with ' : 'Searching ') + event.provider + '…' };
        if (event.type === 'progress' && !pending.answer) pending = { ...pending, looking: event.message };
        if (event.type === 'sources') pending = { ...pending, sources: event.sources };
        if (event.type === 'citations') {
          pending = { ...pending, looking: undefined, tool: event.tool, citations: event.citations, sources: event.sources };
          // The final citation set can exclude a passage shown during retrieval. Close its preview
          // if it no longer belongs to the answer.
          setSource(current => current && event.sources.some(item => item.id === current.id) ? current : null);
        }
        if (event.type === 'token') pending = { ...pending, looking: undefined, answer: pending.answer + event.text };
        if (event.type === 'done') {
          if (abort.current !== controller) return;
          setId(event.conversationId);
          if (startedWithoutId && event.conversationId) {
            setTitle(text.slice(0, 80));
            savedDrafts.promote(blankDraftKey, draftScopeKey(space?._id, event.conversationId), {
              clearText: true,
              keepFileId: Boolean(space && tagged),
            });
            if (accountId) publishConversationSync(accountId, 'created', event.conversationId, space?._id);
            // Replace only the empty composer that started this request, never a later destination.
            if (origin === location.hash) {
              location.replace(chatHash(!visitor, space?._id, event.conversationId));
            }
          }
          setTurns(current => [...current, { ...pending, askedAt: event.askedAt ?? pending.askedAt, tool: event.tool, scopedFile: event.scopedFile, execution: event.execution, answer: event.answer, state: event.state,
            sources: event.sources ?? pending.sources, citations: event.citations ?? pending.citations }]);
          setIncident(null);
          setNotice(event.state === 'abstained' ? 'Copilot abstained because the evidence was insufficient.'
            : event.state === 'partial' ? 'Partial answer saved.' : 'Answer saved.');
          setRevision(value => value + 1);
          return;
        }
        // Merge SSE bursts into one render per paint. A final frame always wins.
        if (frame === undefined) frame = requestAnimationFrame(() => {
          frame = undefined;
          if (abort.current !== controller || controller.signal.aborted) return;
          if (pending.sources !== stream.read().sources) setDraft({ ...pending, stream });
          stream.publish(pending);
        });
      });
    } catch (error) {
      if (abort.current !== controller) return;
      setSource(null);
      if (general && error instanceof ApiError && error.status === 409) space?.library.reload(n => n + 1);
      // Restore the failed question for retry unless the user already started a new draft.
      setQuestion(current => current || text);
      if (controller.signal.aborted) setNotice('Generation stopped.');
      else setError(describeError(error));
    } finally {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (abort.current === controller) {
        setDraft(null);
        abort.current = null;
        activeCancelId.current = undefined;
      }
    }
  }

  function startChat() {
    if (draft || loadingHistory) return;
    if (initialChatId) location.hash = blank;
    else if (id) {
      newChat();
      const saved = savedDrafts.get(blankDraftKey);
      setQuestion(saved?.text ?? '');
      setFileId(space ? (saved?.fileId ?? '') : '');
    }
    requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
  }

  // The URL owns selection, including Back/Forward. A monotonic load token ensures an older
  // async response (or late formatter promise) never overwrites the active conversation.
  useEffect(() => {
    if (!active || (initialChatId === id && !loadingHistory)) {
      setLoadingHistory(false);
      return;
    }
    const loadSeq = ++loadSeqRef.current;
    // Browser Back can interrupt a stream even when the sidebar actions are disabled.
    abort.current?.abort();
    abort.current = null;
    setDraft(null);
    const controller = new AbortController();
    newChat();
    if (!initialChatId) {
      setLoadingHistory(false);
      const saved = savedDrafts.get(blankDraftKey);
      setQuestion(saved?.text ?? '');
      setFileId(space ? (saved?.fileId ?? '') : '');
      return;
    }
    setLoadingHistory(true);
    // Load the formatter alongside the chat. Showing answers first as placeholders moves every line.
    const formatter = loadRichText().catch(() => undefined);
    api<Conversation>('/conversations/' + initialChatId, { signal: controller.signal }).then(async conversation => {
      await formatter;
      if (controller.signal.aborted || loadSeq !== loadSeqRef.current) return;
      if (conversation._id !== initialChatId || conversation.spaceId !== space?._id) {
        throw new Error('This chat belongs to another space.');
      }
      const saved = savedDrafts.get(draftScopeKey(space?._id, conversation._id));
      setId(conversation._id);
      setTitle(conversation.title);
      setQuestion(saved?.text ?? '');
      setFileId(space ? (saved?.fileId ?? '') : '');
      setTurns(conversation.turns ?? []);
      setNewFrom(conversation.turns?.length);
    }).catch(error => {
      if (!controller.signal.aborted && loadSeq === loadSeqRef.current) setError(describeError(error));
    }).finally(() => {
      if (!controller.signal.aborted && loadSeq === loadSeqRef.current) setLoadingHistory(false);
    });
    return () => controller.abort();
  }, [initialChatId, active]);

  useEffect(() => {
    if (!active || !handoff || lastHandoff.current === handoff.nonce || draft || loadingHistory) return;
    // Consume the incident once, after history and any active reply have settled. Revisiting this
    // tab should preserve edits to the suggested question.
    lastHandoff.current = handoff.nonce;
    newChat();
    setIncident(handoff.incident);
    setQuestion('What safe troubleshooting steps should I try for this incident?');
    composer.current?.focus();
  }, [active, handoff, draft, loadingHistory]);

  function changeChat(chatId: string, updated?: Conversation) {
    if (!updated) savedDrafts.delete(draftScopeKey(space?._id, chatId));
    if (chatId === id) {
      if (updated) setTitle(updated.title);
      else {
        if (initialChatId) location.replace(blank);
        newChat();
        const saved = savedDrafts.get(blankDraftKey);
        setQuestion(saved?.text ?? '');
        setFileId(space ? (saved?.fileId ?? '') : '');
        setNotice('Conversation deleted.');
      }
    }
    setRevision(value => value + 1);
  }

  function stop(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (!abort.current || !draft) return;
    const cancelId = activeCancelId.current;
    if (cancelId) void cancelChat(cancelId);
    abort.current.abort();
    composer.current?.focus();
  }

  const revealSources = useCallback(() => {
    setShowSources(true);
    requestAnimationFrame(() => {
      // On narrow layouts the evidence panel sits below the transcript. Leave the page in place
      // when the two panels are side by side.
      if (evidence.current && evidence.current.getBoundingClientRect().top >= (messages.current?.getBoundingClientRect().bottom ?? 0)) {
        evidence.current.scrollIntoView({ block: 'start' });
      }
    });
  }, []);

  const select = useCallback((item: Evidence | null, citation?: Citation) => {
    setSource(item && { ...item, citation });
    if (item) revealSources();
  }, [revealSources]);

  const onCitation = useCallback((index: number | undefined, item: Evidence, citation?: Citation) => {
    setEvidenceTurn(index);
    select(item, citation);
  }, [select]);

  const showEvidence = useCallback((index?: number) => {
    setEvidenceTurn(index);
    select(null);
    revealSources();
  }, [select, revealSources]);

  const reuse = useCallback((text: string) => {
    setQuestion(text);
    composer.current?.focus();
  }, []);

  // Retry and suggestions must always use the currently committed scope and conversation.
  const latestSend = useRef(send);
  useLayoutEffect(() => { latestSend.current = send; });
  const resend = useCallback((text: string) => { void latestSend.current(text); }, []);

  function ask() {
    const typed = typedTag(question, readyFiles);
    if (typed) setFileId(typed.file._id);
    void send((typed?.text ?? question).trim(), typed?.file._id);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    ask();
  }

  const sources = evidenceTurn === undefined ? draft?.sources ?? turns.at(-1)?.sources ?? [] : turns[evidenceTurn]?.sources ?? [];
  const historyDisabled = Boolean(draft) || loadingHistory;
  // Files that are still being indexed cannot answer a question yet.
  const readyFiles = files?.filter(file => !file.status || file.status === 'ready') ?? [];
  const processing = (files?.length ?? 0) - readyFiles.length;
  const taggedFile = files?.find(file => file._id === fileId);

  function write(text: string, position: number) {
    setQuestion(text.slice(0, 2000));
    setCaret(position);
    nextCaret.current = position;
    composer.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (nextCaret.current === undefined) return;
    composer.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = undefined;
  });

  const typed = focused && active && !historyDisabled ? findTrigger(question, caret) : undefined;
  const trigger = typed && dismissed !== typed.kind + typed.start && (typed.kind === 'command' || files?.length) ? typed : undefined;

  function choose(insert: string) {
    if (!trigger) return;
    const next = replaceTrigger(question, trigger.start, caret, insert);
    setMenuIndex(0);
    write(next.text, next.caret);
  }

  function runCommand(command: Command) {
    if ('prompt' in command) { choose(command.prompt); return; }
    if (command.action === 'tag') { choose('@'); return; }
    choose('');
    if (command.action === 'upload') setUploadFiles([]);
    else if (command.action === 'new') startChat();
    else if (command.action === 'format') chooseFormat(!structured);
    else void exportChat('md');
  }

  const actionCommands: Command[] = [
    ...(files?.length ? [{ name: 'file', title: 'Tag a file', detail: 'Ask about one file only', action: 'tag' as const }] : []),
    ...(space && files ? [{ name: 'upload', title: 'Add files', detail: 'Upload to ' + space.name, action: 'upload' as const }] : []),
    { name: structured ? 'standard' : 'structured', title: structured ? 'Standard answers' : 'Structured answers',
      detail: structured ? 'Plain formatting' : 'Headings, callouts and steps', action: 'format' },
    ...(turns.length ? [{ name: 'export', title: 'Export chat', detail: 'Markdown for Notion', action: 'export' as const },
      { name: 'new', title: 'New chat', detail: 'Start fresh', action: 'new' as const }] : []),
  ];
  const commandItem = (group: string) => (command: Command): MenuItem => {
    const Icon = commandIcons[command.name];
    return { id: command.name, group, icon: <Icon size={16}/>, title: '/' + command.name, detail: command.detail, run: () => runCommand(command) };
  };
  const menuItems: MenuItem[] = !trigger ? [] : trigger.kind === 'file'
    ? matchFiles(readyFiles, trigger.query).map(file => ({
        id: file._id, icon: <FileIcon title={file.title}/>, title: file.title, detail: `${file.parts} ${file.parts === 1 ? 'passage' : 'passages'}`,
        run: () => { setFileId(file._id); choose(''); },
      }))
    : [...matchCommands(promptCommands, trigger.query).map(commandItem('Ask')),
      ...matchCommands(actionCommands, trigger.query).map(commandItem('Actions'))];
  // Ordinary text such as "/etc/hosts" or "@sam said" should not keep an empty menu open.
  const menuVisible = !!trigger && (menuItems.length > 0 || (trigger.kind === 'file' && !/\s/.test(trigger.query)));
  const highlighted = Math.min(menuIndex, menuItems.length - 1);

  // The buttons type the same characters, so both routes behave alike.
  function typeTrigger(character: '@' | '/') {
    if (menuVisible && trigger?.kind === (character === '@' ? 'file' : 'command')) { choose(''); return; }
    const field = composer.current;
    const position = document.activeElement === field && field ? field.selectionStart : question.length;
    const before = question.slice(0, position);
    const insert = (before && !/\s$/.test(before) ? ' ' : '') + character;
    setDismissed(undefined);
    setMenuIndex(0);
    write(before + insert + question.slice(position), position + insert.length);
  }

  function untag() {
    setFileId('');
    composer.current?.focus({ preventScroll: true });
  }

  const hasEvidence = sources.length > 0 || evidenceTurn !== undefined;
  const reserveEvidence = draft && showSources && !hasEvidence && !!turns.at(-1)?.sources.length;
  const evidenceVisible = hasEvidence && showSources;
  const chat = <div className="copilot-grid">
    <section className="chat-panel" aria-label="Copilot conversation" data-welcome={welcome} data-drag={dragActive}
      onDragOver={space && files && !historyDisabled ? event => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          if (!dragActive) setDragActive(true);
        }
      } : undefined}
      onDragLeave={space ? event => {
        if (event.currentTarget === event.target || !event.currentTarget.contains(event.relatedTarget as Node)) {
          setDragActive(false);
        }
      } : undefined}
      onDrop={space && files && !historyDisabled ? event => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDragActive(false);
          setUploadFiles(Array.from(event.dataTransfer.files));
        }
      } : undefined}>
      {dragActive && <div className="chat-drop-overlay" aria-hidden="true">
        <CloudUpload size={32} />
        <strong>Drop files to upload to {space?.name}</strong>
        <span>PDF, Markdown, TXT, CSV, LOG or JSON</span>
      </div>}
      <div className="chat-messages" ref={messages} tabIndex={0} aria-label="Conversation messages" role="region"
        onScroll={event => {
          const el = event.currentTarget;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
          // A queued scroll event can arrive after Markdown or final actions add height.
          // Only an actual move upward should interrupt following.
          const movedUp = el.scrollTop < lastScrollTop.current;
          lastScrollTop.current = el.scrollTop;
          if ((atEnd || movedUp) && atEnd !== stickToLatest.current) {
            stickToLatest.current = atEnd;
            setShowJump(!atEnd);
          }
        }}>
        {loadingHistory && <p className="chat-loading" role="status">Opening chat…</p>}
        {welcome && !loadingHistory && <div className="chat-welcome">
          <h2>{space ? 'What would you like to know?' : 'What are you investigating?'}</h2>
          {general && <p>Ask a question or add files for answers with citations.</p>}
          {!space && <p>{visitor ? "Explore sample runbooks, or open a space for your files." : "Search your runbooks and resolved incidents."}</p>}
        </div>}
        <Transcript newFrom={newFrom} turns={turns} draft={draft} structured={structured} historyDisabled={historyDisabled}
          hasQuestion={Boolean(question.trim())} scopePending={scopePending}
          onCitation={onCitation} showEvidence={showEvidence} reuse={reuse} send={resend} />
      </div>
      <div className="chat-bottom">
        {!welcome && showJump && <Button className="jump-latest" variant="outline" size="icon"
          type="button" aria-label="Scroll to bottom" title="Scroll to bottom"
          onClick={() => { followLatest(); composer.current?.focus({ preventScroll: true }); }}>
          <ArrowDown />
        </Button>}
        {space?.library.error && <div className="file-load-error">
          <Notice error text={space.library.error}/>
          <Button variant="outline" size="sm" onClick={() => space.library.reload(n => n + 1)}>Try again</Button>
        </div>}
        {missingFile && <div className="missing-file-banner" role="alert">
          <span>This tagged file is unavailable. {emptySpace ? 'Add it again or remove the tag to continue.' : 'Remove its tag to search all files, or tag another file with @.'}</span>
          <Button variant="outline" size="sm" disabled={historyDisabled} onClick={untag}>Remove tag</Button>
        </div>}
        <Notice error text={error} />
        <span className="sr-only" role="status">{notice}</span>
        {notice === 'Generation stopped.' && <p className="muted">{notice}</p>}
        {incident && <div className="incident-context"><CircleHelp size={16} /><span>{incident.title}</span>
          <Button size="sm" variant="ghost" onClick={() => setIncident(null)}>Remove</Button></div>}
        <form className="composer" onSubmit={submit}>
          {menuVisible && <ComposerMenu key={trigger!.kind} id="composer-menu" kind={trigger!.kind} label={trigger!.kind === 'file' ? 'Tag a file' : 'Commands'}
            items={menuItems} active={highlighted} setActive={setMenuIndex} empty="No matching files"
            note={trigger!.kind === 'file' && processing ? `${processing} ${processing === 1 ? 'file is' : 'files are'} still processing.` : undefined}/>}
          {fileId && files && <div className="composer-tags">
            <span className="file-tag" data-missing={!taggedFile}>
              {taggedFile ? <FileIcon title={taggedFile.title}/> : <FileText size={14} aria-hidden="true"/>}
              <span>{taggedFile?.title ?? 'File unavailable'}</span>
              <button type="button" aria-label={taggedFile ? 'Remove tag ' + taggedFile.title : 'Remove unavailable file'} title="Search all files instead"
                disabled={!!draft || loadingHistory} onClick={untag}><X size={13}/></button>
            </span>
          </div>}
          <textarea id="copilot-question-input" name="question" ref={composer} aria-label="Your question" placeholder={!space ? (welcome ? 'Ask your workspace…' : 'Ask a follow-up…') : general ? 'Ask anything, or / for commands'
              : taggedFile ? 'Ask about this file…' : welcome ? 'Ask your files. @ tags one, / for commands' : 'Ask a follow-up, @ to tag a file'} value={question} disabled={loadingHistory}
            aria-haspopup="listbox" aria-autocomplete="list"
            aria-controls={menuVisible ? 'composer-menu' : undefined}
            aria-activedescendant={menuVisible && highlighted >= 0 ? 'composer-menu-' + highlighted : undefined}
            maxLength={2000} rows={1} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            onSelect={event => setCaret(event.currentTarget.selectionStart)}
            onChange={event => {
              const { value, selectionStart } = event.target;
              const next = findTrigger(value, selectionStart);
              if (!next || next.kind + next.start !== dismissed) setDismissed(undefined);
              setQuestion(value);
              setCaret(selectionStart);
              setMenuIndex(0);
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (menuVisible && !event.shiftKey) {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setDismissed(trigger!.kind + trigger!.start);
                  return;
                }
                if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && menuItems.length) {
                  event.preventDefault();
                  const step = event.key === 'ArrowDown' ? 1 : -1;
                  setMenuIndex((highlighted + step + menuItems.length) % menuItems.length);
                  return;
                }
                if ((event.key === 'Enter' || event.key === 'Tab') && menuItems.length) {
                  event.preventDefault();
                  menuItems[highlighted].run();
                  return;
                }
              }
              if (event.key === 'Backspace' && fileId && !draft && !event.currentTarget.selectionStart && !event.currentTarget.selectionEnd) {
                event.preventDefault();
                untag();
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !draft) {
                event.preventDefault();
                ask();
              }
            }} />
          <div className="composer-send-group">
            {speechAvailable && !draft && <Button key="mic" type="button" variant="ghost" size="icon"
              className={listening ? 'mic-active' : undefined}
              onClick={toggleVoice} aria-label={listening ? 'Stop voice input' : 'Voice input'} title={listening ? 'Stop dictation' : 'Dictate question'}>
              {listening ? <MicOff /> : <Mic />}
            </Button>}
            {draft ? <Button key="stop" type="button" size="icon" onClick={stop} aria-label="Stop generation" title="Stop generation"><Square fill="currentColor" /></Button>
              : <Button key="send" size="icon" type="submit" aria-label="Send question" disabled={!question.trim() || loadingHistory || scopePending}><ArrowUp /></Button>}
          </div>
          <div className="composer-model">
            {space && <button type="button" className="add-files" aria-haspopup="dialog" aria-label="Upload files"
              disabled={!files || historyDisabled} onClick={() => setUploadFiles([])}>
              <Plus size={18}/><span aria-hidden="true">Add files</span>
            </button>}
            {!!files?.length && <button type="button" className="trigger-btn" aria-label="Tag a file" title="Tag a file (@)"
              disabled={historyDisabled} onPointerDown={event => event.preventDefault()} onClick={() => typeTrigger('@')}><AtSign size={16}/></button>}
            <button type="button" className="trigger-btn" aria-label="Commands" title="Commands (/)"
              disabled={historyDisabled} onPointerDown={event => event.preventDefault()} onClick={() => typeTrigger('/')}><Slash size={15}/></button>
            <div role="group" aria-label="Answer format" className="answer-modes">
              <button type="button" aria-pressed={!structured} onClick={() => chooseFormat(false)}>Standard</button>
              <button type="button" aria-pressed={structured} onClick={() => chooseFormat(true)}><ListTree size={15}/>Structured</button>
            </div>
            <span className="model-name" title={health?.model}>{health?.model?.replace(/^qwen([\d.]+):(\d+)b-.+$/i, 'Qwen $1 $2B') ?? 'Connecting…'}</span>
          </div>
        </form>
        {welcome && !space ? <div className="suggestions">{(visitor ? [...demoPrompts, ...prompts] : prompts).map(({ text, question: prompt, icon: Icon }) =>
          <button type="button" key={text} onClick={() => void send(prompt)}
            disabled={Boolean(incident) || loadingHistory || Boolean(question.trim())}>
            <Icon size={15} /><span>{text}</span></button>)}</div>
          : space ? <>
            {welcome && !!files?.length && <div className="starters" aria-label="Ways to start">{starters.map(item => {
              const Icon = commandIcons[item.name];
              return <button type="button" key={item.name} disabled={!!question.trim() || loadingHistory}
                onClick={() => { if ('prompt' in item) write(item.prompt, item.prompt.length); }}><Icon size={15}/>{item.title}</button>;
            })}</div>}
            <p className="composer-foot">
              {emptySpace ? <>{general ? 'General answers. Add files to ' : 'Add files to resume this chat in '}<a href={'#spaces/' + space._id} aria-label={'View files in ' + space.name}>{space.name}</a>{general && ' for cited ones.'}</>
                : <>{taggedFile ? <>Searching only {taggedFile.title} in </> : 'Searching everything in '}<a href={'#spaces/' + space._id}
                  aria-label={'View files in ' + space.name}>{space.name}</a>{!welcome && '. Check the cited evidence.'}</>}
            </p>
          </> : <p className="composer-foot">Check the cited evidence before acting.</p>}
      </div>
    </section>
    {space && uploadFiles && <FileUpload initialFiles={uploadFiles} path={space.library.path} offline={!health?.embeddingReady}
      ready={space.library.ready} refresh={space.refresh} onAsyncAccepted={space.onAsyncAccepted} dialog={{ folder: space.name, close: added => {
        setUploadFiles(null);
        if (added) composer.current?.focus({ preventScroll: true });
      }}}/>}
    {reserveEvidence && <div className="evidence-column" aria-hidden="true" />}
    {evidenceVisible && <div className="evidence-column" id="chat-evidence" ref={evidence}>
      {evidenceTurn !== undefined && <Button variant="ghost" size="sm" onClick={() => { setEvidenceTurn(undefined); select(null); }}>
        Return to latest evidence
      </Button>}
      <EvidencePanel source={source} sources={sources} select={select} />
    </div>}
  </div>;
  const tools = <>
    {turns.length > 0 && <div className="export-wrap" ref={exportWrap}>
      <Button size="icon" variant={exportOpen ? 'outline' : 'ghost'} aria-label="Export conversation"
        title="Export conversation" aria-expanded={exportOpen} onClick={() => setExportOpen(v => !v)}><Download /></Button>
      {exportOpen && <div className="export-menu" role="menu">
        <button type="button" role="menuitem" onClick={() => void exportChat('md')}>Export Markdown for Notion (.md)</button>
        <button type="button" role="menuitem" onClick={() => void exportChat('json')}>Export JSON audit (.json)</button>
      </div>}
    </div>}
    {hasEvidence && <Button size="icon" variant={evidenceVisible ? 'outline' : 'ghost'}
      aria-label={evidenceVisible ? 'Hide evidence' : 'Show evidence'} title={evidenceVisible ? 'Hide evidence' : 'Show evidence'}
      aria-expanded={evidenceVisible} onClick={() => evidenceVisible ? setShowSources(false) : revealSources()}><FileText /></Button>}
    <Button size="icon" variant="ghost" disabled={historyDisabled} title="New chat" aria-label="Start a new chat"
      onClick={startChat}><SquarePen /></Button>
  </>;
  return renderWorkspace({ currentId: id, disabled: historyDisabled, revision, newChat: startChat, onChange: changeChat }, chat,
    <strong title={title}>{loadingHistory ? 'Opening chat…' : title || 'New chat'}</strong>, tools);
}

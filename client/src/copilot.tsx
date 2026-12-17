import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, FolderOpen, CircleHelp, ListTree, Cpu, Database, ExternalLink, FileText, Globe, MapPin, Pencil, ShieldCheck, Sparkles, Square, SquarePen } from 'lucide-react';
import type { Citation, Conversation, Evidence, Health, Incident, SpaceRecord, Turn } from '../../shared/contracts';
import type { ToolResult } from '../../shared/lookup';
import { api, streamChat } from './api';
import { EvidencePanel, Notice, describeError } from './ui';
import type { SelectedEvidence } from './ui';
import { Button } from './ui/button';
import { ChatHistory } from './chat-history';
import { answerMarkdown, CopyButton } from './answer-actions';
import { RichText } from './deferred-rich-text';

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

type Draft = Omit<Turn, 'state'> & { looking?: string };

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
const Answer = memo(function Answer({ turn, structured, index, onCitation }: {
  turn: Turn | Draft;
  structured: boolean;
  index?: number;
  onCitation: (index: number | undefined, item: Evidence, citation?: Citation) => void;
}) {
  return <>
    <div className="message-answer">{turn.tool && !turn.sources.length ? <ToolAnswer tool={turn.tool} answer={turn.answer}/> :
      'looking' in turn && turn.looking ? <span className="lookup-label" role="status"><Globe/>{turn.looking}</span> :
      <RichText structured={structured && !!turn.sources.length} text={turn.answer || 'Retrieving evidence…'} sources={turn.sources}
      citations={turn.citations} select={(item, citation) => {
        onCitation(index, item, citation);
      }} />}</div>
    {turn.tool && turn.sources.length > 0 && <ToolAnswer tool={turn.tool} answer=""/>}
  </>;
});

export function Copilot({ health, handoff, active, initialQuestion = '', visitor = false, space, initialChatId, renderWorkspace }:
  { health: Health | null; handoff: { incident: Incident; nonce: number } | null; active: boolean; initialQuestion?: string; visitor?: boolean; space?: SpaceRecord; initialChatId?: string;
    renderWorkspace: (navigation: (close: () => void) => ReactNode, chat: ReactNode, header: ReactNode, tools: ReactNode) => ReactNode }) {
  const [revision, setRevision] = useState(0);
  const [title, setTitle] = useState('');
  const [files,setFiles]=useState<{_id:string;title:string}[]>([]);
  const [fileId,setFileId]=useState('');
  useEffect(()=>{
    setFiles([]);setFileId('');
    if(!space || !active)return;
    const controller=new AbortController();
    api<typeof files>('/spaces/'+space._id+'/files',{signal:controller.signal})
      .then(rows=>{if(!controller.signal.aborted)setFiles(rows)})
      .catch(e=>{if(!controller.signal.aborted)setError(describeError(e))});
    return ()=>controller.abort();
  },[space?._id,active]);
  const [structured, setStructured] = useState(false);
  const [showSources, setShowSources] = useState(true);
  const savedDrafts = useRef(new Map<string, string>());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [id, setId] = useState<string>();
  const [question, setQuestion] = useState(initialQuestion);
  const [incident, setIncident] = useState<Incident | null>(null);
  const [source, setSource] = useState<SelectedEvidence | null>(null);
  const [evidenceTurn, setEvidenceTurn] = useState<number>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const messages = useRef<HTMLDivElement>(null);
  const stickToLatest = useRef(true);
  const lastScrollTop = useRef(0);
  const [showJump, setShowJump] = useState(false);

  const lastHandoff = useRef(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const evidence = useRef<HTMLDivElement>(null);

  function scrollToEnd(region: HTMLDivElement) {
    region.scrollTop = region.scrollHeight;
    lastScrollTop.current = region.scrollTop;
  }

  function followLatest() {
    stickToLatest.current = true;
    setShowJump(false);
    const region = messages.current;
    if (region) scrollToEnd(region);
  }

  function rememberDraft() {
    if (question) savedDrafts.current.set(id ?? '', question);
    else savedDrafts.current.delete(id ?? '');
  }

  function newChat() {
    setTitle('');
    setShowSources(true);
    if (active) window.scrollTo(0, 0);
    setId(undefined);
    setTurns([]);
    setSource(null);
    setEvidenceTurn(undefined);
    setIncident(null);
    setQuestion('');
    setError('');
    setNotice('');
    stickToLatest.current = true;
    setShowJump(false);
  }

  useEffect(() => {
    if (!active || !handoff || lastHandoff.current === handoff.nonce || draft || loadingHistory) return;
    lastHandoff.current = handoff.nonce;
    rememberDraft();
    newChat();
    setIncident(handoff.incident);
    setQuestion('What safe troubleshooting steps should I try for this incident?');
    composer.current?.focus();
  }, [active, handoff, draft, loadingHistory]);

  const turnCount = turns.length + (draft ? 1 : 0);
  const welcome = turnCount === 0;
  // Safari can shrink only the visual viewport when the on-screen keyboard opens.
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const panel = messages.current?.parentElement;
    if (!active || !viewport || !panel) return;
    const resize = () => {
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
    if (region.lastElementChild) observer.observe(region.lastElementChild);
    return () => observer.disconnect();
  }, [active, welcome, turnCount]);

  useEffect(() => () => abort.current?.abort(), []);

  async function send(text: string) {
    if (!text.trim() || abort.current || loadingHistory) return;
    if (welcome) composerStart.current = composer.current?.form?.getBoundingClientRect().top ?? null;
    composer.current?.focus({ preventScroll: true });
    const controller = new AbortController();
    abort.current = controller;
    setError('');
    setNotice('');
    setSource(null);
    setEvidenceTurn(undefined);
    setQuestion('');
    savedDrafts.current.delete(id ?? '');
    setShowSources(true);
    stickToLatest.current = true;
    setShowJump(false);
    let pending: Draft = { question: text, answer: '', sources: [] };
    setDraft(pending);
    let frame: number | undefined;
    try {
      await streamChat({ question: text, fileId: space && fileId || undefined, mode: 'private', style: 'auto', conversationId: id, spaceId: space?._id, incidentId: incident?._id }, controller.signal, event => {
        if (event.type === 'tool') pending = { ...pending, sources: [], looking:
          (event.kind === 'location' ? 'Looking up a place with ' : 'Searching ') + event.provider + '…' };
        if (event.type === 'progress' && !pending.answer) pending = { ...pending, looking: event.message };
        if (event.type === 'sources') pending = { ...pending, sources: event.sources };
        if (event.type === 'citations') {
          pending = { ...pending, looking: undefined, tool: event.tool, citations: event.citations, sources: event.sources };
          setSource(current => current && event.sources.some(item => item.id === current.id) ? current : null);
        }
        if (event.type === 'token') pending = { ...pending, looking: undefined, answer: pending.answer + event.text };
        if (event.type === 'done') {
          setId(event.conversationId);
          if (!id) setTitle(text.slice(0, 80));
          setTurns(current => [...current, { ...pending, tool: event.tool, execution: event.execution, answer: event.answer, state: event.state,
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
          setDraft(pending);
        });
      });
    } catch (error) {
      setSource(null);
      setQuestion(current => current || text);
      if (controller.signal.aborted) setNotice('Generation stopped.');
      else setError(describeError(error));
    } finally {
      if (frame !== undefined) cancelAnimationFrame(frame);
      setDraft(null);
      abort.current = null;
    }
  }

  async function openChat(chat?: Pick<Conversation, '_id' | 'spaceId'>) {
    if (draft || loadingHistory) return;
    if (chat?.spaceId && !space) {
      location.hash = 'spaces/' + chat.spaceId + '/chat/' + chat._id;
      return;
    }
    if (chat && chat._id === id) { requestAnimationFrame(() => composer.current?.focus()); return; }
    rememberDraft();
    if (!chat) {
      if (initialChatId && space) location.hash = 'spaces/' + space._id + '/chat';
      newChat();
      if (id) setQuestion(savedDrafts.current.get('') ?? '');
      else savedDrafts.current.delete('');
      requestAnimationFrame(() => composer.current?.focus());
      return;
    }
    setLoadingHistory(true);
    setError('');
    try {
      const conversation = await api<Conversation>('/conversations/' + chat._id);
      if (conversation.spaceId !== space?._id) throw new Error('This chat belongs to another space.');
      newChat();
      setId(conversation._id);
      setTitle(conversation.title);
      if (space && initialChatId && initialChatId !== chat._id) location.hash = 'spaces/' + space._id + '/chat/' + chat._id;
      setQuestion(savedDrafts.current.get(conversation._id) ?? '');
      setTurns(conversation.turns ?? []);
    } catch (error) { setError(describeError(error)); }
    finally { setLoadingHistory(false); }
  }

  useEffect(() => {
    if (initialChatId) void openChat({ _id: initialChatId });
  }, [initialChatId]);

  function changeChat(chatId: string, updated?: Conversation) {
    if (!updated) savedDrafts.current.delete(chatId);
    if (chatId === id) {
      if (updated) setTitle(updated.title);
      else {
        if (initialChatId && space) location.hash = 'spaces/' + space._id + '/chat';
        newChat();
        setNotice('Conversation deleted.');
      }
    }
    setRevision(value => value + 1);
  }

  function stop(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (!abort.current || !draft) return;
    abort.current.abort();
    composer.current?.focus();
  }

  const revealSources = useCallback(() => {
    setShowSources(true);
    requestAnimationFrame(() => {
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

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(question.trim());
  }

  const sources = evidenceTurn === undefined ? draft?.sources ?? turns.at(-1)?.sources ?? [] : turns[evidenceTurn]?.sources ?? [];
  const historyDisabled = Boolean(draft) || loadingHistory;
  const hasEvidence = sources.length > 0 || evidenceTurn !== undefined;
  const reserveEvidence = draft && showSources && !hasEvidence && !!turns.at(-1)?.sources.length;
  const evidenceVisible = hasEvidence && showSources;
  const fileScope = space && files.length > 0 && <select className="file-scope" aria-label="Search files" value={fileId}
    disabled={!!draft || loadingHistory} onChange={e=>setFileId(e.target.value)}>
    <option value="">All files</option>
    {files.map(file=><option key={file._id} value={file._id}>{file.title}</option>)}
  </select>;
  const chat = <div className="copilot-grid">
    <section className="chat-panel" aria-label="Copilot conversation" data-welcome={welcome}>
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
        {welcome && <div className="chat-welcome">
          <h2>{space ? 'Ask about your files' : 'What are you investigating?'}</h2>
          {space ? <div className="chat-scope">
            <a href={'#spaces/' + space._id} aria-label={'View files in ' + space.name} title={space.name}>
              <FolderOpen size={16} /><span>{space.name}</span><ChevronRight size={14} />
            </a>
            {fileScope}
          </div> : <p>{visitor ? "Explore a sample runbook or incident." : "Search your runbooks and resolved incidents."}</p>}
        </div>}
        {[...turns, ...(draft ? [draft] : [])].map((turn, i, all) =>
          <article className="turn" key={i}>
            <div className="question-row">
              {'state' in turn && <Button variant="ghost" size="icon" aria-label="Reuse question" title="Edit in composer"
                disabled={historyDisabled || Boolean(question.trim())} onClick={() => {
                  setQuestion(turn.question);
                  composer.current?.focus();
                }}><Pencil /></Button>}
              <div className="message-question">{turn.question}</div>
            </div>
            <div className="assistant-label"><Sparkles size={16} /> InfraMind</div>
            <Answer turn={turn} structured={structured} index={i < all.length - 1 ? i : undefined} onCitation={onCitation} />
            {'state' in turn && turn.state === 'partial' && <p className="muted">Only part of this question has supporting evidence.</p>}
            {turn.execution && <details className="execution-details">
              <summary>Execution details</summary>
              <dl>
                <dt>Time to answer text</dt><dd>{(turn.execution.firstTextMs / 1000).toFixed(2)} s</dd>
                <dt>Time through answer delivery</dt><dd>{(turn.execution.elapsedMs / 1000).toFixed(2)} s</dd>
                <dt>Evidence candidates</dt><dd>{turn.execution.evidenceCount}</dd>

                {turn.execution.coveredParts !== undefined && <><dt>Requirements covered</dt>
                  <dd>{turn.execution.coveredParts} of {turn.execution.requestedParts}</dd></>}
                {turn.execution.model && <><dt>Model</dt><dd>{turn.execution.model}</dd></>}
              </dl>
              <ol>{turn.execution.stages.map((stage, index) =>
                <li key={index}>{stage.name} <span>{stage.elapsedMs} ms</span></li>)}</ol>
              {turn.sources.length > 0 && <ul>{turn.sources.map(source =>
                <li key={source.id}>{source.title}{source.page ? ' · page ' + source.page : ''}</li>)}</ul>}
            </details>}
            {'state' in turn && <div className="turn-actions">
              <CopyButton kind="answer" text={answerMarkdown(turn)}/>
              {turn.sources.length > 0 && <Button variant="ghost" size="sm"
                onClick={() => { setEvidenceTurn(i < all.length - 1 ? i : undefined); select(null); revealSources(); }}>
                <FileText />{turn.sources.length} {turn.sources.length === 1 ? 'source' : 'sources'}
              </Button>}
            </div>}
          </article>,
        )}
      </div>
      <div className="chat-bottom">
        {!welcome && showJump && <Button className="jump-latest" variant="outline" size="icon"
          type="button" aria-label="Scroll to bottom" title="Scroll to bottom"
          onClick={() => { followLatest(); composer.current?.focus({ preventScroll: true }); }}>
          <ArrowDown />
        </Button>}
        <Notice error text={error} />
        <span className="sr-only" role="status">{draft ? 'Working on your question' : notice}</span>
        {notice === 'Generation stopped.' && <p className="muted">{notice}</p>}
        {incident && <div className="incident-context"><CircleHelp size={16} /><span>{incident.title}</span>
          <Button size="sm" variant="ghost" onClick={() => setIncident(null)}>Remove</Button></div>}
        <form className="composer" onSubmit={submit}>
          <textarea ref={composer} aria-label="Your question" placeholder={!welcome ? "Ask a follow-up…" : space ? "Ask a question, summarize or compare files…" : "Ask your workspace…"} value={question} disabled={loadingHistory}
            maxLength={2000} rows={2} onChange={event => setQuestion(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !draft) {
                event.preventDefault();
                void send(question.trim());
              }
            }} />
          {draft ? <Button key="stop" type="button" size="icon" onClick={stop} aria-label="Stop generation" title="Stop generation"><Square fill="currentColor" /></Button>
            : <Button key="send" size="icon" type="submit" aria-label="Send question" disabled={!question.trim() || loadingHistory}><ArrowUp /></Button>}
          <div className="composer-model">
            <div role="group" aria-label="Answer format" className="answer-modes">
              <button type="button" aria-pressed={!structured} onClick={() => setStructured(false)}>Standard</button>
              <button type="button" aria-pressed={structured} onClick={() => setStructured(true)}><ListTree size={15}/>Structured</button>
            </div>
            {!welcome && fileScope}
            <span className="model-name" title={health?.model}>{health?.model?.replace(/^qwen([\d.]+):(\d+)b-.+$/i, 'Qwen $1 $2B') ?? 'Checking model'}</span>
          </div>
        </form>
        {welcome && !space ? <div className="suggestions">{(visitor ? [...demoPrompts, ...prompts] : prompts).map(({ text, question: prompt, icon: Icon }) =>
          <button type="button" key={text} onClick={() => void send(prompt)}
            disabled={Boolean(incident) || loadingHistory || Boolean(question.trim())}>
            <Icon size={15} /><span>{text}</span></button>)}</div>
          : <p className="composer-foot">{space && !welcome && <><a href={'#spaces/' + space._id}>View files</a> · </>}
            {space && welcome ? 'Answers use only your selected files.' : 'Check the cited evidence before acting.'}</p>}
      </div>
    </section>
    {reserveEvidence && <div className="evidence-column" aria-hidden="true" />}
    {evidenceVisible && <div className="evidence-column" id="chat-evidence" ref={evidence}>
      {evidenceTurn !== undefined && <Button variant="ghost" size="sm" onClick={() => { setEvidenceTurn(undefined); select(null); }}>
        Return to latest evidence
      </Button>}
      <EvidencePanel source={source} sources={sources} select={select} />
    </div>}
  </div>;
  const tools = <>
    {hasEvidence && <Button size="icon" variant={evidenceVisible ? 'outline' : 'ghost'}
      aria-label={evidenceVisible ? 'Hide evidence' : 'Show evidence'} title={evidenceVisible ? 'Hide evidence' : 'Show evidence'}
      aria-expanded={evidenceVisible} onClick={() => evidenceVisible ? setShowSources(false) : revealSources()}><FileText /></Button>}
    <Button size="icon" variant="ghost" disabled={historyDisabled} title="New chat" aria-label="Start a new chat"
      onClick={() => void openChat()}><SquarePen /></Button>
  </>;
  return renderWorkspace(close => <ChatHistory spaceId={space?._id} currentId={id} disabled={historyDisabled} revision={revision}
    onOpen={chat => { close(); void openChat(chat); }} onChange={changeChat} />, chat,
    <strong title={title}>{title || 'New chat'}</strong>, tools);
}

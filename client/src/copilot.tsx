import { useEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode } from 'react';
import { ArrowUp, CircleHelp, ListTree, Cpu, Database, ExternalLink, FileText, Globe, MapPin, Pencil, ShieldCheck, Sparkles, Square, SquarePen } from 'lucide-react';
import type { Citation, Conversation, Evidence, Health, Incident, SpaceRecord, Turn } from '../../shared/contracts';
import { mixedLookup, publicLookup, type LookupMode, type ToolResult } from '../../shared/lookup';
import { api, streamChat } from './api';
import { EvidencePanel, Notice, describeError } from './ui';
import type { SelectedEvidence } from './ui';
import { Button } from './ui/button';
import { ChatHistory } from './chat-history';
import { styleGroups, styleNames, type AnswerStyle } from '../../shared/answer-style';
import { answerMarkdown, CopyButton } from './answer-actions';
import { RichText } from './rich-text';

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

export function Copilot({ health, handoff, active, initialQuestion = '', visitor = false, space, initialChatId, renderWorkspace }:
  { health: Health | null; handoff: { incident: Incident; nonce: number } | null; active: boolean; initialQuestion?: string; visitor?: boolean; space?: SpaceRecord; initialChatId?: string;
    renderWorkspace: (navigation: (close: () => void) => ReactNode, chat: ReactNode, header: ReactNode, tools: ReactNode) => ReactNode }) {
  const [revision, setRevision] = useState(0);
  const [title, setTitle] = useState('');
  const [style, setStyle] = useState<AnswerStyle>('auto');
  const [showSources, setShowSources] = useState(true);
  const savedDrafts = useRef(new Map<string, string>());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [id, setId] = useState<string>();
  const [question, setQuestion] = useState(initialQuestion);
  const [mode, setMode] = useState<LookupMode>('private');
  const mixed = mixedLookup(question, mode);
  const preview = mixed ? mixed.external : publicLookup(question, mode);
  const direct = mode === 'web' || mode === 'location';
  const searchProvider = health?.searchProvider ?? 'Wikipedia';
  const [incident, setIncident] = useState<Incident | null>(null);
  const [source, setSource] = useState<SelectedEvidence | null>(null);
  const [evidenceTurn, setEvidenceTurn] = useState<number>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const messages = useRef<HTMLDivElement>(null);
  const stickToLatest = useRef(true);
  const lastHandoff = useRef(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const evidence = useRef<HTMLDivElement>(null);

  function rememberDraft() {
    if (question) savedDrafts.current.set(id ?? '', question);
    else savedDrafts.current.delete(id ?? '');
  }

  function newChat() {
    setMode('private');
    setTitle('');
    setStyle('auto');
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

  useEffect(() => {
    const region = messages.current;
    if (!region || !stickToLatest.current) return;
    const last = region.lastElementChild;
    // For long replies keep the beginning in view, including the question.
    if (last && last.clientHeight > region.clientHeight) {
      region.scrollTop += last.getBoundingClientRect().top - region.getBoundingClientRect().top - 12;
    } else region.scrollTop = region.scrollHeight;
  }, [turns, draft, active]);

  useEffect(() => () => abort.current?.abort(), []);

  async function send(text: string) {
    if (!text.trim() || abort.current || loadingHistory) return;
    if (direct && !publicLookup(text, mode)) {
      setError('Use a short public question or place name without private information.');
      return;
    }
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
    let pending: Draft = { question: text, answer: '', sources: [] };
    setDraft(pending);
    try {
      await streamChat({ question: text, mode, style, conversationId: id, spaceId: space?._id, incidentId: incident?._id }, controller.signal, event => {
        if (event.type === 'tool') pending = { ...pending, sources: [], looking:
          (event.kind === 'location' ? 'Looking up a place with ' : 'Searching ') + event.provider + '…' };
        if (event.type === 'progress' && !pending.answer) pending = { ...pending, looking: event.message };
        if (event.type === 'sources') pending = { ...pending, sources: event.sources };
        if (event.type === 'citations') {
          pending = { ...pending, looking: undefined, tool: event.tool, citations: event.citations, sources: event.sources };
          setSource(current => current && event.sources.some(item => item.id === current.id) ? current : null);
        }
        if (event.type === 'token') pending = { ...pending, answer: pending.answer + event.text };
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
        setDraft(pending);
      });
    } catch (error) {
      setSource(null);
      setQuestion(current => current || text);
      if (controller.signal.aborted) setNotice('Generation stopped.');
      else setError(describeError(error));
    } finally {
      setMode('private');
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

  function revealSources() {
    setShowSources(true);
    requestAnimationFrame(() => {
      if (evidence.current && evidence.current.getBoundingClientRect().top >= (messages.current?.getBoundingClientRect().bottom ?? 0)) {
        evidence.current.scrollIntoView({ block: 'start' });
      }
    });
  }

  function select(item: Evidence | null, citation?: Citation) {
    setSource(item && { ...item, citation });
    if (item) revealSources();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(question.trim());
  }

  const sources = evidenceTurn === undefined ? draft?.sources ?? turns.at(-1)?.sources ?? [] : turns[evidenceTurn]?.sources ?? [];
  const historyDisabled = Boolean(draft) || loadingHistory;
  const welcome = !turns.length && !draft;
  const hasEvidence = sources.length > 0 || evidenceTurn !== undefined;
  const evidenceVisible = hasEvidence && showSources;
  const chat = <div className="copilot-grid">
    <section className="chat-panel" aria-label="Copilot conversation" data-welcome={welcome}>
      <div className="chat-messages" ref={messages} tabIndex={0} aria-label="Conversation messages" role="region"
        onScroll={event => {
          const el = event.currentTarget;
          stickToLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        }}>
        {welcome && <div className="chat-welcome">
          <div className="chat-landscape" aria-hidden="true"><span /></div>
          <h2>{space ? 'Ask about your files' : 'What are you investigating?'}</h2>
          <p>{mode === 'location' ? 'Enter a city or town to see its coordinates, time zone and map.' :
            mode === 'web' ? 'Look up a public topic using ' + searchProvider + '.' :
            space ? 'Search the files in ' + space.name + '.' : visitor ? 'Ask about a sample incident or choose an online tool.' : 'Search your runbooks and resolved incidents.'}</p>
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
            <div className="message-answer">{turn.tool && !turn.sources.length ? <ToolAnswer tool={turn.tool} answer={turn.answer}/> :
              'looking' in turn && turn.looking ? <span className="lookup-label" role="status"><Globe/>{turn.looking}</span> :
              <RichText text={turn.answer || 'Retrieving evidence…'} sources={turn.sources}
              citations={turn.citations} select={(item, citation) => {
                setEvidenceTurn(i < all.length - 1 ? i : undefined);
                select(item, citation);
              }} />}</div>
            {turn.tool && turn.sources.length > 0 && <ToolAnswer tool={turn.tool} answer=""/>}
            {'state' in turn && turn.state === 'partial' && <p className="muted">Only part of this question has supporting evidence.</p>}
            {turn.execution && <details className="execution-details">
              <summary>Execution details</summary>
              <dl>
                <dt>Time to answer text</dt><dd>{(turn.execution.firstTextMs / 1000).toFixed(2)} s</dd>
                <dt>Time through answer delivery</dt><dd>{(turn.execution.elapsedMs / 1000).toFixed(2)} s</dd>
                <dt>Evidence candidates</dt><dd>{turn.execution.evidenceCount}</dd>
                <dt>Public lookups</dt><dd>{turn.execution.toolCalls}</dd>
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
              {turn.state === 'abstained' && !turn.tool && !incident && publicLookup(turn.question, 'auto') &&
                <Button variant="ghost" size="sm" disabled={historyDisabled || !!question} onClick={() => {
                  setMode(publicLookup(turn.question, 'auto')!.kind);
                  setQuestion(turn.question);
                  composer.current?.focus();
                }}><Globe/>Try online</Button>}
              {turn.sources.length > 0 && <Button variant="ghost" size="sm"
                onClick={() => { setEvidenceTurn(i < all.length - 1 ? i : undefined); select(null); revealSources(); }}>
                <FileText />{turn.sources.length} {turn.sources.length === 1 ? 'source' : 'sources'}
              </Button>}
            </div>}
          </article>,
        )}
      </div>
      <div className="chat-bottom">
        <Notice error text={error} />
        <span className="sr-only" role="status">{draft ? 'Working on your question' : notice}</span>
        {notice === 'Generation stopped.' && <p className="muted">{notice}</p>}
        {incident && <div className="incident-context"><CircleHelp size={16} /><span>{incident.title}</span>
          <Button size="sm" variant="ghost" onClick={() => setIncident(null)}>Remove</Button></div>}
        <form className="composer" onSubmit={submit}>
          <textarea ref={composer} aria-label="Your question" placeholder={mode === 'location' ? 'Enter a place, e.g. Bhubaneswar, India' : mode === 'web' ? 'Search a public topic…' : space ? "Ask a question about these files…" : "Ask about an incident or runbook…"} value={question} disabled={loadingHistory}
            maxLength={2000} rows={2} onChange={event => setQuestion(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !draft) {
                event.preventDefault();
                void send(question.trim());
              }
            }} />
          {draft ? <Button key="stop" type="button" variant="outline" onClick={stop} aria-label="Stop generation"><Square /> Stop</Button>
            : <Button key="send" size="icon" type="submit" aria-label="Send question" disabled={!question.trim() || loadingHistory}><ArrowUp /></Button>}
          <div className="composer-model">
            {!incident && <label className="lookup-choice">
              {mode === 'private' ? <ShieldCheck/> : mode === 'location' ? <MapPin/> : <Globe/>}
              <select aria-label="Answer source" disabled={!!draft || loadingHistory} value={mode} onChange={event => {
                setMode(event.target.value as LookupMode);
                setError('');
              }}>
                <option value="private">{space ? 'Files only' : 'Workspace only'}</option>
                <option value="auto">Auto · online fallback</option>
                <option value="web">Web search</option>
                <option value="location">Location</option>
              </select>
            </label>}
            <label className="lookup-choice style-choice">
              <ListTree/>
              <select aria-label="Answer style" title="Answer style" disabled={!!draft || loadingHistory}
                value={style} onChange={event => setStyle(event.target.value as AnswerStyle)}>
                {styleGroups.map(group => <optgroup key={group.name} label={group.name}>
                  {group.options.map(value => <option key={value} value={value}>{styleNames[value]}</option>)}
                </optgroup>)}
              </select>
            </label>
            <span className="model-name">{health?.model ?? 'Checking model'}</span>
          </div>
        </form>
        {mode !== 'private' && !draft && <p className="online-note">
          {mixed ? preview ? <>Public lookup will send only “{preview.query}” to {preview.kind === 'web' ? searchProvider : 'Open-Meteo'}.</> : 'Remove sensitive details from the public clause.' :
          question.trim() && !preview ? (direct ? 'Use a short public query without private details.' : 'This question will stay private.') :
            <>{mode === 'auto' ? 'If local sources are insufficient, ' : 'For this turn, '}
              {preview?.kind === 'location' || mode === 'location' ? 'Open-Meteo receives the place name.' :
                mode === 'auto' && /;\s*(?:web|location):/i.test(question) ? ' Only the explicit public clause is sent online. ' : mode === 'auto' && !preview ? 'the question may go to ' + searchProvider + ' or the place to Open-Meteo.' :
                searchProvider + ' receives this question.'} Keep private details out.</>}
        </p>}
        {welcome && !space && mode === 'private' ? <div className="suggestions">{(visitor ? [...demoPrompts, ...prompts] : prompts).map(({ text, question: prompt, icon: Icon }) =>
          <button type="button" key={text} onClick={() => void send(prompt)}
            disabled={Boolean(incident) || loadingHistory || Boolean(question.trim())}>
            <Icon size={15} /><span>{text}</span></button>)}</div>
          : <p className="composer-foot">{space && <a href={'#spaces/' + space._id}>View files</a>} {space ? '· ' : ''}Check the cited evidence before acting.</p>}
      </div>
    </section>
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

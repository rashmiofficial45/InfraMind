import { useEffect, useRef, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, CircleHelp, Cpu, Database, Globe, Plus, Sparkles, Square, Trash2 } from 'lucide-react';
import type { Conversation, Evidence, Health, Incident, Turn } from '../../shared/contracts';
import { api, streamChat } from './api';
import { EvidencePanel, Notice, describeError } from './ui';
import { Button } from './ui/button';
import { useData } from './use-data';

const prompts = [
  { text: 'Investigate high CPU on Linux', question: 'How do I investigate high CPU on Linux?', icon: Cpu },
  { text: 'Check a full filesystem', question: 'What should I check when disk usage is high?', icon: Database },
  { text: 'Troubleshoot HTTP 502 errors', question: 'How do I troubleshoot HTTP 502 errors?', icon: Globe },
];

type Draft = Omit<Turn, 'state'>;

function RenderAnswer({ text, sources, select }: { text: string; sources: Evidence[]; select: (source: Evidence) => void }) {
  function inline(value: string): ReactNode[] {
    return value.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\d+\])/g).map((piece, i) => {
      if (piece.startsWith('**') && piece.endsWith('**') && piece.length > 4) return <strong key={i}>{inline(piece.slice(2, -2))}</strong>;
      if (piece.startsWith('`') && piece.endsWith('`') && piece.length > 2) return <code key={i}>{piece.slice(1, -1)}</code>;
      const source = /^\[\d+\]$/.test(piece) ? sources.find(item => item.id === Number(piece.slice(1, -1))) : undefined;
      return source ? <button type="button" className="citation" key={i} aria-label={`Source ${source.id}: ${source.title}`}
        onClick={() => select(source)}>{source.id}</button> : piece;
    });
  }
  return <div className="message-answer">{inline(text)}</div>;
}

export function Copilot({ health, handoff, active }:
  { health: Health | null; handoff: { incident: Incident; nonce: number } | null; active: boolean }) {
  const history = useData<Conversation[]>('/conversations');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [id, setId] = useState<string>();
  const [question, setQuestion] = useState('');
  const [incident, setIncident] = useState<Incident | null>(null);
  const [source, setSource] = useState<Evidence | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const messages = useRef<HTMLDivElement>(null);
  const stickToLatest = useRef(true);
  const lastHandoff = useRef(0);
  const composer = useRef<HTMLTextAreaElement>(null);
  const evidence = useRef<HTMLDivElement>(null);

  function newChat() {
    setId(undefined);
    setTurns([]);
    setSource(null);
    setIncident(null);
    setQuestion('');
    setError('');
    setNotice('');
    stickToLatest.current = true;
  }

  useEffect(() => {
    if (!active || !handoff || lastHandoff.current === handoff.nonce || draft || loadingHistory) return;
    lastHandoff.current = handoff.nonce;
    newChat();
    setIncident(handoff.incident);
    setQuestion('What safe troubleshooting steps should I try for this incident?');
    composer.current?.focus();
  }, [active, handoff, draft, loadingHistory]);

  useEffect(() => {
    if (messages.current && stickToLatest.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [turns, draft, active]);

  useEffect(() => () => abort.current?.abort(), []);

  async function send(text: string) {
    if (!text.trim() || abort.current || loadingHistory) return;
    const controller = new AbortController();
    abort.current = controller;
    setError('');
    setNotice('');
    setSource(null);
    setQuestion('');
    stickToLatest.current = true;
    let pending: Draft = { question: text, answer: '', sources: [] };
    setDraft(pending);
    try {
      await streamChat({ question: text, conversationId: id, incidentId: incident?._id }, controller.signal, event => {
        if (event.type === 'sources') pending = { ...pending, sources: event.sources };
        if (event.type === 'token') pending = { ...pending, answer: pending.answer + event.text };
        if (event.type === 'done') {
          setId(event.conversationId);
          setTurns(current => [...current, { ...pending, answer: event.answer, state: event.state }]);
          setIncident(null);
          setNotice(event.state === 'insufficient' ? 'Search completed without evidence.' : 'Answer saved.');
          history.refresh();
          return;
        }
        setDraft(pending);
      });
    } catch (error) {
      setQuestion(text);
      if (controller.signal.aborted) setNotice('Generation stopped.');
      else setError(describeError(error));
    } finally {
      setDraft(null);
      abort.current = null;
    }
  }

  async function load(id: string) {
    if (!id) { newChat(); return; }
    setLoadingHistory(true);
    setError('');
    try {
      const conversation = await api<Conversation>('/conversations/' + id);
      newChat();
      setId(conversation._id);
      setTurns(conversation.turns ?? []);
    } catch (error) { setError(describeError(error)); }
    finally { setLoadingHistory(false); }
  }

  function stop(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (!abort.current || !draft) return;
    abort.current.abort();
    setQuestion(draft.question);
    setDraft(null);
    setNotice('Generation stopped.');
    composer.current?.focus();
  }

  async function remove() {
    if (!id || !window.confirm('Delete this saved conversation?')) return;
    setLoadingHistory(true);
    try {
      await api('/conversations/' + id, { method: 'DELETE' });
      newChat();
      history.refresh();
      setNotice('Conversation deleted.');
    } catch (error) { setError(describeError(error)); }
    finally { setLoadingHistory(false); }
  }

  function select(item: Evidence | null) {
    setSource(item);
    if (item && matchMedia('(max-width: 1080px)').matches) evidence.current?.scrollIntoView({ block: 'nearest' });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(question.trim());
  }

  const sources = draft?.sources ?? turns.at(-1)?.sources ?? [];
  return <div className="copilot-grid">
    <section className="panel chat-panel" aria-label="Copilot conversation">
      <div className="chat-toolbar">
        <div className="chat-title"><span className="small-icon"><Sparkles size={16} /></span><strong>Support assistant</strong></div>
        <div className="inline-actions">
          <select aria-label="Saved conversations" className="history-select" value={id ?? ''}
            onChange={e => void load(e.target.value)} disabled={Boolean(draft) || loadingHistory}>
            <option value="">Saved chats</option>
            {id && !history.data?.some(item => item._id === id) && <option value={id}>Current chat</option>}
            {history.data?.map(item => <option key={item._id} value={item._id}>{item.title}</option>)}
          </select>
          <Button variant="outline" size="sm" onClick={newChat} disabled={Boolean(draft) || loadingHistory}><Plus /> New chat</Button>
          {id && <Button variant="ghost" size="icon" aria-label="Delete conversation" disabled={Boolean(draft) || loadingHistory}
            onClick={() => void remove()}><Trash2 /></Button>}
        </div>
      </div>
      <div className="chat-messages" ref={messages} tabIndex={0} aria-label="Conversation messages" role="region"
        onScroll={event => {
          const el = event.currentTarget;
          stickToLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        }}>
        {!turns.length && !draft && <div className="chat-welcome"><div className="copilot-mark"><Sparkles size={28} /></div>
          <h2>What are you investigating?</h2><p>Search your runbooks and resolved incidents for troubleshooting steps you can trace to a source.</p>
          <div className="suggestions">{prompts.map(({ text, question, icon: Icon }) =>
            <button type="button" key={text} onClick={() => void send(question)} disabled={Boolean(incident) || loadingHistory}>
              <Icon size={17} /><span>{text}</span><ArrowRight size={15} /></button>)}</div>
        </div>}
        {[...turns, ...(draft ? [draft] : [])].map((turn, i, all) =>
          <article className="turn" key={i}>
            <div className="message-question">{turn.question}</div>
            <div className="assistant-label"><Sparkles size={16} /> InfraMind</div>
            <RenderAnswer text={turn.answer || 'Retrieving evidence…'} sources={turn.sources} select={select} />
            {turn.sources.length > 0 && i < all.length - 1 && <button className="text-link" type="button"
              onClick={() => select(turn.sources[0])}>Inspect past evidence <ArrowRight size={15} /></button>}
          </article>,
        )}
      </div>
      <div className="chat-bottom">
        <Notice error text={error || history.error} />
        <span className="sr-only" role="status">{draft ? 'Working on your question' : notice}</span>
        {notice === 'Generation stopped.' && <p className="muted">{notice}</p>}
        {incident && <div className="incident-context"><CircleHelp size={16} /><span>{incident.title}</span>
          <Button size="sm" variant="ghost" onClick={() => setIncident(null)}>Remove</Button></div>}
        <form className="composer" onSubmit={submit}>
          <textarea ref={composer} aria-label="Your question" placeholder="Ask about an incident or runbook…" value={question}
            maxLength={2000} rows={2} onChange={event => setQuestion(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !draft) {
                event.preventDefault();
                void send(question.trim());
              }
            }} />
          {draft ? <Button key="stop" type="button" variant="outline" onClick={stop} aria-label="Stop generation"><Square /> Stop</Button>
            : <Button key="send" size="icon" type="submit" aria-label="Send question" disabled={!question.trim() || loadingHistory}><ArrowUp /></Button>}
        </form>
        <div className="composer-foot"><span><i /> {health?.model ?? 'Checking model'}</span><span>Review suggestions before acting.</span></div>
      </div>
    </section>
    <div className="evidence-column" ref={evidence}>
      <EvidencePanel source={source} sources={sources} select={select} />
      <div className="evidence-tip"><ArrowDown size={16} /><p>Source numbers in an answer open the passage that was retrieved.</p></div>
    </div>
  </div>;
}

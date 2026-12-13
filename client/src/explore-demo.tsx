import { useEffect, useRef, useState } from 'react';
import { demoQuestions } from '../../shared/demo';
import type { Evidence, Turn } from '../../shared/contracts';
import { streamChat } from './api';
import { RichText } from './rich-text';

export function ExploreDemo() {
  const [index, choose] = useState(0);
  const [message, status] = useState('');
  const [turn, show] = useState<Turn>();
  const [source, inspect] = useState<Evidence>();
  const [busy, running] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const item = demoQuestions[index];
  function reset() {
    request.current?.abort();
    request.current = null;
    running(false);
    inspect(undefined);
    show(undefined);
    status('');
  }
  async function run() {
    reset();
    const controller = request.current = new AbortController();
    running(true);
    status('Looking for evidence…');
    let text = '';
    try {
      await streamChat(item, controller.signal, event => {
        if (controller.signal.aborted) return;
        if (event.type === 'tool') status('Checking ' + event.provider + '…');
        if (event.type === 'token') status(text += event.text);
        if (event.type === 'done') {
          status('');
          show({ ...event, question: item.question, sources: event.sources ?? [], citations: event.citations ?? [] });
        }
      }, index);
    } catch (error) {
      if (!controller.signal.aborted) status(error instanceof Error ? error.message : 'Try again later.');
    } finally {
      if (request.current === controller) running(false);
    }
  }
  return <section className="im-explore" id="explore" aria-label="Guest demo">
    <h2>Try a question</h2>
    <p>Explore synthetic runbooks without signing in. Your answers are not saved.</p>
    <select aria-label="Demo question" value={index} onChange={e => { reset(); choose(Number(e.target.value)); }}>
      {demoQuestions.map(({question}, i) => <option key={question} value={i}>{question}</option>)}
    </select>
    {'history' in item && <p>Earlier questions · {item.history.join(' ')}</p>}
    <p>{item.question}</p>
    {item.mode !== 'private' && <p>This example sends the preset public query or city names to an external provider.</p>}
    <button disabled={busy} onClick={run}>Run question</button>
    <button onClick={reset}>{busy ? 'Cancel' : 'Reset'}</button>
    <p role="status">{message}</p>
    {turn && <article>
      <strong>{turn.state}</strong>
      <RichText text={turn.answer} citations={turn.citations} sources={turn.sources} select={inspect}/>
      {source && <blockquote><strong>{source.title}{source.page && ' · page ' + source.page}</strong><p>{source.text}</p></blockquote>}
      {turn.tool?.links.map(link => <p key={link.url}><a href={link.url} rel="noopener noreferrer" target="_blank">{link.title} ↗</a></p>)}
      {turn.execution && <details><summary>Execution details</summary>
        <p>{turn.execution.elapsedMs} ms · {turn.execution.evidenceCount} candidates · {turn.execution.toolCalls} public requests</p>
        {turn.execution.stages.map((stage,i) => <p key={i}>{stage.name} · {stage.elapsedMs} ms</p>)}
      </details>}
    </article>}
  </section>;
}

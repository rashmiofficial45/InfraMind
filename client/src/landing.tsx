import { ExploreDemo } from './explore-demo';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, ArrowUpRight, ChevronDown, ChevronRight,
  CirclePlay, Cpu, FileText, Globe, HardDrive, Menu, Moon, ShieldCheck, Sparkles, Sun, X } from 'lucide-react';
import { runbooks } from '../../server/samples';
import { Notice } from './ui';
import '@fontsource-variable/geist';
import '@fontsource/instrument-serif/latin-400-italic.css';
import './landing.css';

export const draftKey = 'infra-question';
export type Appearance = { dark: boolean; toggle: () => void };
type HomeProps = Appearance & { login: (question?: string) => void; error: string; loading?: boolean; signedIn?: boolean; team?: boolean };

const topics = [
  { index: 2, label: 'HTTP 502 errors', icon: Globe, question: 'How do I troubleshoot a 502 Bad Gateway error?' },
  { index: 0, label: 'High CPU usage', icon: Cpu, question: 'How do I investigate high CPU usage on Linux?' },
  { index: 1, label: 'Disk capacity', icon: HardDrive, question: 'What should I check when a filesystem is full?' },
  { index: 3, label: 'TLS certificates', icon: ShieldCheck, question: 'How do I check a TLS certificate before it expires?' },
];

const questions = [
  ['Can I try InfraMind without an account?', 'Yes. Choose an incident in the interactive preview to explore a sample response and inspect its source. Sign in with Google, GitHub or email to ask your own questions and save chats.'],
  ['Which documents can I search?', 'The default chat searches synthetic runbooks, including a multi-page PDF. Sign in and open Spaces to upload files, search their contents and ask questions about one collection at a time.'],
  ['What if a runbook doesn’t have the answer?', 'InfraMind checks the retrieved passages before presenting an answer. When it cannot find enough evidence it says so. Always check the cited text before changing a system.'],
  ['Where are my questions processed?', 'InfraMind runs retrieval and generation on a self-hosted Oracle Cloud server using Qwen models. Chats are saved to your account. You can delete a conversation from your dashboard. Please keep private logs and credentials out of the demo.'],
];

function Logo() {
  return <a className="im-logo" href="/" aria-label="InfraMind home">
    <svg viewBox="0 0 36 36" width="34" height="34" aria-hidden="true" fill="currentColor">
      <path d="M18 1 35 10 18 19 1 10Z"/><path d="m1 18 5-2.7 12 6.4 12-6.4 5 2.7-17 9Z" opacity=".82"/>
      <path d="m1 26 5-2.7 12 6.4 12-6.4 5 2.7-17 9Z" opacity=".6"/>
    </svg>InfraMind
  </a>;
}

function WorkflowArt({step}: {step: number}) {
  return <svg aria-hidden="true" viewBox="0 0 300 146" className="im-art">
    <defs>
      <linearGradient id={'screen'+step} x2=".3" y2="1">
        <stop stopColor="#5452ad"/><stop offset="1" stopColor="#232056"/>
      </linearGradient>
    </defs>
    <rect width="300" height="146" rx="13" fill={'url(#screen'+step+')'}/>
    <g opacity=".45" stroke="#9b97fc" strokeWidth=".5">
      {[24,46,68,90,112,134].map(y=><path key={y} d={'M0 '+y+'h300'}/>)}
      {[18,40,62,84,106,128,150,172,194,216,238,260,282].map(x=><path key={x} d={'M'+x+' 0v146'}/>)}
    </g>
    <g fill="#191843" stroke="#aeaaff" strokeWidth="1.6" strokeLinejoin="round">
      {step === 1 ? <>
        <path d="M0 81h40l9-10 9 18 10-28 11 37 9-17h19m86 0h20l8-14 7 22 12-51 10 70 9-27h41" stroke="#ffbd9c" fill="none"/>
        <rect x="91" y="39" width="118" height="74" rx="8"/>
        <path d="M91 56h118M102 48h3m4 0h3m4 0h3" strokeLinecap="round"/>
        <text x="150" y="97" textAnchor="middle" fontFamily="monospace" fontSize="35" fill="#ffcfb0" stroke="none">502</text>
      </> : step === 2 ? <>
        {[-42,0,42].map(x=><g key={x} transform={'translate('+x+' 0)'}>
          <rect x="96" y="30" width="80" height="86" rx="6"/>
          <path d="M108 49h25m-25 14h55m-55 12h55m-55 12h40m-40 12h43" strokeWidth="3"/>
        </g>)}
        <circle cx="194" cy="73" r="24" stroke="#ffd1af" strokeWidth="4"/>
        <path d="M178 67h32m-32 12h22m11 12 18 18" stroke="#ffd1af" strokeWidth="5" strokeLinecap="round"/>
      </> : <>
        <rect x="66" y="27" width="168" height="92" rx="8"/>
        <path d="M82 44h39m-39 15h126m-126 33h99m-99 12h62" strokeWidth="4"/>
        <path d="M81 76h139" stroke="#ffaf86" strokeWidth="13" opacity=".3"/>
        <path d="M82 76h106m5 0h24" stroke="#ffd1af" strokeWidth="4"/>
        <circle cx="226" cy="103" r="19" fill="#ffcfaf" stroke="none"/>
        <path d="m217 103 6 6 12-13" fill="none" stroke="#27235b" strokeWidth="3"/>
      </>}
    </g>
  </svg>;
}

function Preview({ start, loading, signedIn }: {start: (question: string) => void; loading?: boolean; signedIn?: boolean}) {
  const [selected, select] = useState(0);
  const [expanded, expand] = useState(false);
  const [text, setText] = useState(() => sessionStorage.getItem(draftKey) || '');
  const topic = topics[selected];
  const book = runbooks[topic.index];
  const steps = book.text.slice(book.text.indexOf(': ') + 2).split(/(?<=\.) /);
  const submit = () => start(text.trim() || topic.question);
  return <section id="demo" aria-label="Interactive runbook preview" className="im-preview">
    <div className="im-window">
      <div className="im-bar">
        <span aria-hidden="true" className="im-dots"><i/><i/><i/></span>
        <span><Sparkles size={16}/>InfraMind Copilot</span><span>Interactive preview</span>
      </div>
      <div className="im-shell">
        <div className="im-rail">
          <h2>Sample runbooks</h2>
          <div>{topics.map(({label,icon:Icon},i) => <button key={label} aria-pressed={selected === i}
            onClick={() => {select(i); expand(false);}}><Icon size={17}/>{label}<ChevronRight size={14}/></button>)}</div>
        </div>
        <div className="im-chat">
          <div aria-live="polite" key={book.key} className="im-reply">
            <h3>{topic.question}</h3>
            <div className="im-author"><Sparkles size={17}/>InfraMind</div>
            <ol>{steps.map(step => <li key={step}>{step}</li>)}</ol>
            <button className="im-cite" aria-expanded={expanded} aria-controls="runbook-source" onClick={() => expand(!expanded)}>
              <FileText size={16}/>{book.title.split(' —')[0]}<ChevronDown size={15}/>
            </button>
            <blockquote id="runbook-source" hidden={!expanded}><strong>Source · Synthetic runbook</strong>{book.text}</blockquote>
          </div>
          <form onSubmit={e => { e.preventDefault(); submit(); }}>
            <textarea placeholder="Ask your own question…" maxLength={2000} aria-label="Your question" rows={1}
              value={text} onChange={e => setText(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
              }}/>
            <button disabled={loading} aria-label={signedIn ? 'Open question in Copilot' : 'Sign in to ask'}><ArrowUp size={19}/></button>
          </form>
          <small>{signedIn ? 'Open this draft in your dashboard.' : 'Sign in to run a live demo. Your draft will be waiting.'}</small>
        </div>
      </div>
    </div>
  </section>;
}

export function Home({dark, toggle, login, loading, error, signedIn, team}: HomeProps) {
  const [menu, setMenu] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = location.hash.slice(1);
    if (['demo','explore','workflow','faq'].includes(id)) document.getElementById(id)?.scrollIntoView();
  }, []);
  function start(question?: string) {
    if (loading) return;
    if (question && !team) sessionStorage.setItem(draftKey, question);
    login(question);
  }
  return <main className="landing" onKeyDown={e => {
    if (e.key === 'Escape' && menu) {setMenu(false); trigger.current?.focus();}
  }}>
    <header className="im-header">
        <div className="im-nav">
          <Logo/>
          <nav aria-label="Homepage" id="im-links" className={menu ? 'is-open' : ''} onClick={() => {
            if (menu) trigger.current?.focus({ preventScroll: true });
            setMenu(false);
          }}>
            <a href="#demo">Runbooks</a><a href="#workflow">How it works</a><a href="#faq">FAQ</a>
          </nav>
          <div>
            <button className="im-mode" aria-label={dark ? 'Light mode' : 'Dark mode'} onClick={toggle}>{dark ? <Sun size={19}/> : <Moon size={19}/>}</button>
            <button className="im-entry" disabled={loading} onClick={() => start()}>{signedIn ? 'Dashboard' : 'Sign in'}<ArrowUpRight size={17}/></button>
            <button className="im-menu" ref={trigger} aria-expanded={menu} aria-label="Menu" aria-controls="im-links"
              onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</button>
          </div>
        </div>
    </header>
    <div className="im-night">
      <div className="im-scene">
        <section className="im-intro" aria-labelledby="im-title">
          <h1 id="im-title">Infrastructure answers<br/><em>you can trace.</em></h1>
          <p>Turn alerts into troubleshooting steps with an AI copilot that cites the exact passage behind each answer.</p>
          <div className="im-actions">
            <button className="im-primary" disabled={loading} onClick={() => start()}>Open Copilot <ArrowRight size={18}/></button>
            <a href="#explore"><CirclePlay size={19}/>Try the demo</a>
          </div>
          <Notice error text={error}/>
        </section>
      </div>
      <ExploreDemo/>
      <Preview start={start} loading={loading} signedIn={signedIn}/>
    </div>
    <section className="im-flow" id="workflow">
      <h2>How it works</h2>
      <div className="im-process">
        <article><WorkflowArt step={1}/>
          <h3>Describe the incident</h3><p>Start with the symptom, error code or alert you see. Add context in a follow-up question.</p></article>
        <article><WorkflowArt step={2}/>
          <h3>Find the right passage</h3><p>Hybrid search looks for exact terms and related concepts across the available runbooks.</p></article>
        <article><WorkflowArt step={3}/>
          <h3>Check the evidence</h3><p>Open a citation to read the original text. If the sources fall short, InfraMind flags the gap.</p></article>
      </div>
    </section>
    <section className="im-faq" id="faq"><h2>Common questions</h2>
      <div>{questions.map(([q,a], index) => <details key={q}><summary>{q}<ChevronDown size={18}/></summary>
        <p>{team && index === 0 ? 'Yes. Choose an incident in the interactive preview to explore an answer and inspect its source. Sign in with your workspace account to save chats.' : a}</p></details>)}</div>
    </section>
    <footer><Logo/><a href="/privacy">Privacy</a>
      <button disabled={loading} onClick={() => start()}>Open Copilot <ArrowUpRight size={16}/></button></footer>
  </main>;
}

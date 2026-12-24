import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { ok, sb, publicConfig } from '../lib/supabase';
import { useAsync, useAuth, useWorkspace } from '../lib/workspace';
import type { Analysis } from '../lib/types';
import { dateTime, timeAgo } from '../lib/format';
import { TopBar } from '../components/Shell';
import { Icon } from '../components/icons';
import { Empty, ErrorBox, Loading, Markdown, Modal } from '../components/ui';
import { AiVisuals, type Visual } from '../components/AiVisuals';

const SUGGESTIONS = [
  'Summarise the current state of my infrastructure.',
  'Which sensors were the least stable over the last 24 hours?',
  'Are any devices disconnecting repeatedly?',
  'What caused the most recent critical incident?',
  'Which rooms had temperature above their warning threshold this week?'
];

interface Turn { id: string; question: string; answer: string; model?: string | null; tools?: string[]; visuals?: Visual[]; created_at: string; pending?: boolean; error?: string }

/**
 * Chat with the infrastructure assistant. Every request goes to the Echo API, which calls Groq with tools scoped to the
 * current workspace; the browser never sees the Groq key or other workspaces' data.
 */
export default function Assistant() {
  const ws = useWorkspace();
  const { session } = useAuth();
  const [params, setParams] = useSearchParams();
  const conversationId = params.get('c');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const configured = publicConfig?.ai.configured ?? false;

  // Load an existing conversation (own conversations only; the server enforces the same rule for context).
  const loaded = useAsync(async () => {
    if (!conversationId) return [] as Analysis[];
    return ok(await sb().from('ai_analyses').select('*').eq('org_id', ws.org!.id).eq('created_by', session!.user.id)
      .eq('conversation_id', conversationId).order('created_at')) as Analysis[];
  }, [conversationId, ws.org?.id]);
  useEffect(() => {
    if (!loaded.data) return;
    setTurns(prev => (prev.length && prev.some(t => t.pending) ? prev : loaded.data!.map(toTurn)));
  }, [loaded.data]);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' }); }, [turns.length, turns[turns.length - 1]?.pending]);

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || sending) return;
    const tempId = `tmp-${Date.now()}`;
    setTurns(t => [...t, { id: tempId, question: message, answer: '', pending: true, created_at: new Date().toISOString() }]);
    setInput('');
    setSending(true);
    try {
      const row = await api<Analysis>('/api/ai/chat', { body: { orgId: ws.org!.id, conversationId: conversationId ?? undefined, message } });
      setTurns(t => t.map(x => (x.id === tempId ? toTurn(row) : x)));
      if (!conversationId && row.conversation_id) setParams({ c: row.conversation_id }, { replace: true });
    } catch (e) {
      setTurns(t => t.map(x => (x.id === tempId ? { ...x, pending: false, error: e instanceof Error ? e.message : String(e) } : x)));
    } finally { setSending(false); }
  };

  const newChat = () => { setTurns([]); setParams({}); };

  return (
    <>
      <TopBar crumbs={['Assistant']}>
        <button className="btn sm" onClick={() => setHistoryOpen(true)} aria-label="History"><Icon name="clock" size={14} /><span className="hide-mobile">History</span></button>
        <button className="btn sm" onClick={newChat} disabled={!turns.length} aria-label="New conversation"><Icon name="plus" size={14} /><span className="hide-mobile">New conversation</span></button>
      </TopBar>
      <div className="page">
        <div className="chat">
          <div className="chat-log" ref={logRef} aria-live="polite">
            {!configured && <div className="notice warn" style={{ maxWidth: 820, margin: '0 auto' }}><Icon name="alert" /><div>The AI assistant is not configured. An administrator must set <code>GROQ_API_KEY</code> in the server's <code>.env</code> and restart the API. Monitoring, alerts and reports work without it.</div></div>}
            {conversationId && loaded.loading && !turns.length ? <Loading /> : loaded.error ? <ErrorBox error={loaded.error} retry={loaded.reload} /> : turns.length === 0 ? (
              <div className="ai-hero">
                <span className="ai-orb"><Icon name="spark" size={26} /></span>
                <h2>Ask about <em>{ws.org?.name}</em></h2>
                <p>Answers come from your stored telemetry, incidents and badge scans, and say when something is a hypothesis rather than a measured fact.</p>
                <div className="ai-context">
                  <span><Icon name="room" size={14} />{ws.rooms.length} rooms</span>
                  <span><Icon name="device" size={14} />{ws.devices.length} devices</span>
                  <span className={ws.incidents.length ? 'warn' : ''}><Icon name="alert" size={14} />{ws.incidents.length} open alerts</span>
                </div>
                <div className="ai-suggest">{SUGGESTIONS.map(s => <button key={s} disabled={!configured} onClick={() => send(s)}><Icon name="spark" size={14} />{s}</button>)}</div>
              </div>
            ) : turns.map(t => (
              <div key={t.id} className="stack" style={{ gap: 18 }}>
                <div className="msg"><div className="who">You</div><div className="body" style={{ whiteSpace: 'pre-wrap' }}>{t.question}</div></div>
                <div className="msg ai"><div className="who"><Icon name="spark" size={14} /></div><div className="body">
                  {t.pending ? <span className="muted"><span className="spinner" style={{ verticalAlign: -3, marginRight: 8 }} />Querying your workspace data…</span>
                    : t.error ? <div className="error-text">{t.error} <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => { setTurns(x => x.filter(y => y.id !== t.id)); void send(t.question); }}>Retry</button></div>
                      : <>
                        <div className="md"><Markdown text={t.answer} /></div>
                        <AiVisuals visuals={t.visuals} />
                        {((t.tools && t.tools.length > 0) || t.model) && <div className="muted" style={{ fontSize: 12 }}>{t.tools && t.tools.length > 0 && <>Data used: {[...new Set(t.tools)].map(x => x.replace(/_/g, ' ')).join(', ')}</>}{t.model && <span className="faint">{t.tools?.length ? ' · ' : ''}model {t.model.replace(/^.*\//, '')}</span>}</div>}
                      </>}
                </div></div>
              </div>
            ))}
          </div>
          <form className="chat-input" onSubmit={e => { e.preventDefault(); void send(input); }}>
            <textarea className="input" rows={1} style={{ resize: 'none', minHeight: 38 }} maxLength={2000} value={input} disabled={!configured}
              placeholder={configured ? 'Ask about your infrastructure…' : 'AI is not configured'} aria-label="Message"
              onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); } }} />
            <button className="btn primary" type="submit" disabled={!configured || sending || !input.trim()} aria-label="Send"><Icon name="send" size={14} /></button>
          </form>
        </div>
      </div>
      {historyOpen && <History onClose={() => setHistoryOpen(false)} onPick={c => { setTurns([]); setParams({ c }); setHistoryOpen(false); }} />}
    </>
  );
}

function toTurn(a: Analysis): Turn {
  const tools = Array.isArray(a.context?.tools) ? (a.context.tools as { tool: string }[]).map(x => x.tool) : [];
  return { id: a.id, question: a.question ?? '', answer: a.answer, model: a.model ?? null, tools, visuals: Array.isArray(a.context?.visuals) ? a.context.visuals : [], created_at: a.created_at };
}

function History({ onClose, onPick }: { onClose: () => void; onPick: (conversationId: string) => void }) {
  const ws = useWorkspace();
  const { session } = useAuth();
  const res = useAsync(async () => ok(await sb().from('ai_analyses').select('id, conversation_id, question, scope, subject_id, created_at')
    .eq('org_id', ws.org!.id).eq('created_by', session!.user.id).not('conversation_id', 'is', null)
    .order('created_at', { ascending: false }).limit(300)) as Analysis[], [ws.org?.id]);
  const convs = useMemo(() => {
    const m = new Map<string, { id: string; first: string; last: string; count: number; scope: string; subject: string | null }>();
    for (const a of [...(res.data ?? [])].reverse()) {
      const c = m.get(a.conversation_id!);
      if (c) { c.count++; c.last = a.created_at; } else m.set(a.conversation_id!, { id: a.conversation_id!, first: a.question ?? '', last: a.created_at, count: 1, scope: a.scope, subject: a.subject_id });
    }
    return [...m.values()].sort((a, b) => b.last.localeCompare(a.last));
  }, [res.data]);
  const subjectName = (scope: string, id: string | null) => (scope === 'device' ? ws.devices.find(d => d.id === id)?.name : scope === 'room' ? ws.rooms.find(r => r.id === id)?.name : null);

  return (
    <Modal drawer title="Previous conversations" onClose={onClose}>
      {res.loading ? <Loading /> : res.error ? <ErrorBox error={res.error} retry={res.reload} /> : convs.length === 0 ? <Empty title="No conversations yet" /> : (
        <ul className="list" style={{ margin: '-16px' }}>{convs.map(c => (
          <li key={c.id} className="clickable" onClick={() => onPick(c.id)}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 500 }}>{c.first || 'Conversation'}</div>
              <div className="muted" title={dateTime(c.last)}>{c.count} message{c.count === 1 ? '' : 's'} · {timeAgo(c.last)}{subjectName(c.scope, c.subject) ? ` · ${subjectName(c.scope, c.subject)}` : ''}</div>
            </div>
          </li>
        ))}</ul>
      )}
    </Modal>
  );
}

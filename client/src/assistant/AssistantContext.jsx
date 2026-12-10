import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { get, post, stream, download, local, ApiError } from '../api.js';
import { useToast } from '../ui.jsx';
import { createBrowserSTT, createServerSTT, createSpeaker, sentenceChunker, stripWakeWord, sttSupported, recorderSupported, sttErrorText } from './voice.js';

const Ctx = createContext(null);
export const useAssistant = () => useContext(Ctx);

const today = () => new Date().toLocaleDateString('sv-SE');
const hm = () => new Date().toTimeString().slice(0, 5);
const inQuiet = (start, end) => { const t = hm(); return start <= end ? t >= start && t < end : t >= start || t < end; };

export function AssistantProvider({ children }) {
  const nav = useNavigate();
  const loc = useLocation();
  const toast = useToast();
  const [settings, setSettings] = useState(null);
  const [voiceInfo, setVoiceInfo] = useState({ server_stt: false, server_tts: false, voices: [] });
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('idle');
  const [level, setLevel] = useState(0);
  const [conv, setConv] = useState(() => local.get('to-assist-conv'));
  const [messages, setMessages] = useState([]);
  const [streaming, setStreaming] = useState('');
  const [statusLabel, setStatusLabel] = useState('');
  const [cards, setCards] = useState([]);
  const [partial, setPartial] = useState('');
  const [micOn, setMicOn] = useState(false);
  const [continuous, setContinuous] = useState(false);
  const [speakOn, setSpeakOn] = useState(() => local.get('to-assist-speak') ?? true);
  const [notifications, setNotifications] = useState([]);
  const [briefing, setBriefing] = useState(null);
  const [busy, setBusy] = useState(false);
  const r = useRef({ stt: null, sttKind: null, followUntil: 0, lastActivity: Date.now(), continuous: false, mic: false, abort: null, busy: false, pausedForSpeech: false, loc: loc.pathname });
  r.current.loc = loc.pathname;
  const settingsRef = useRef(null);
  settingsRef.current = settings;
  const a = settings?.assistant || {};
  const name = a.name || 'Íris';

  const reloadSettings = useCallback(() => get('/system/settings').then(setSettings).catch(() => {}), []);
  useEffect(() => { reloadSettings(); get('/assistant/voice/info').then(setVoiceInfo).catch(() => {}); }, [reloadSettings]);

  // Contexto da tela atual (a assistente entende "deste paciente", "esse relatório").
  const context = useCallback(() => {
    const p = loc.pathname;
    const pm = p.match(/^\/pacientes\/([0-9a-f-]{36})/);
    const rm = p.match(/^\/relatorios\/([0-9a-f-]{36})/);
    return { path: p, patient_id: pm?.[1] || null, report_id: rm?.[1] || null };
  }, [loc.pathname]);

  // ---------- fala ----------
  const voiceOpts = () => ({ ...(settingsRef.current?.assistant?.voice || {}), tts: (settingsRef.current?.assistant?.voice?.tts === 'server' && !voiceInfo.server_tts) ? 'browser' : settingsRef.current?.assistant?.voice?.tts || 'browser' });
  const speakerRef = useRef(null);
  if (!speakerRef.current) {
    speakerRef.current = createSpeaker({
      getOptions: () => voiceOpts(),
      onLevel: (v) => setLevel(v),
      fetchAudio: async (text) => {
        const res = await fetch('/api/assistant/voice/speak', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'to-app' }, body: JSON.stringify({ text }) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'voz indisponível');
        return res.blob();
      },
      onState: (playing) => {
        const st = r.current;
        if (playing) {
          setStatus('speaking');
          // Evita que a assistente "ouça a si mesma": pausa o microfone enquanto fala.
          if (st.mic && st.stt) { st.pausedForSpeech = true; if (st.sttKind === 'server') st.stt.pause(); else st.stt.abort(); }
        } else {
          st.followUntil = Date.now() + (settingsRef.current?.assistant?.continuous?.followUpSeconds ?? 12) * 1000;
          if (st.mic && st.pausedForSpeech) { st.pausedForSpeech = false; if (st.sttKind === 'server') st.stt.resume(); else setTimeout(() => st.mic && st.stt?.start(), 250); }
          setStatus(st.mic ? 'listening' : st.busy ? 'thinking' : 'idle');
        }
      },
    });
  }
  const speaker = speakerRef.current;
  const stopSpeaking = useCallback(() => { speaker.stop(); }, [speaker]);

  // ---------- ações na tela ----------
  const runClientAction = useCallback((act) => {
    if (act.type === 'navigate') {
      if (act.soft && r.current.loc.startsWith('/relatorios/') && !act.to.startsWith('/relatorios/')) return;
      nav(act.to, { state: act.stage ? { stage: act.stage, t: Date.now() } : undefined });
    } else if (act.type === 'download') {
      download(act.url).catch((e) => toast(e, 'err'));
    } else if (act.type === 'generate') {
      nav(`/relatorios/${act.reportId}`, { state: { stage: 'doc', autoGenerate: Date.now(), instruction: act.instruction || '' } });
    } else if (act.type === 'refresh') {
      window.dispatchEvent(new CustomEvent('to:refresh', { detail: act.what }));
    }
  }, [nav, toast]);

  // ---------- conversa ----------
  const loadConversation = useCallback(async (id) => {
    if (!id) { setMessages([]); setCards([]); return; }
    try {
      const c = await get(`/assistant/conversations/${id}`);
      setMessages(c.messages.filter((m) => m.text));
      setCards(c.pending || []);
    } catch (e) {
      if (e.status === 404) { local.del('to-assist-conv'); setConv(null); setMessages([]); setCards([]); }
    }
  }, []);
  useEffect(() => { if (open && conv && !messages.length) loadConversation(conv); }, [open, conv]); // eslint-disable-line

  const newConversation = useCallback(() => {
    r.current.abort?.abort();
    speaker.stop();
    local.del('to-assist-conv');
    setConv(null); setMessages([]); setCards([]); setStreaming('');
  }, [speaker]);
  const openConversation = useCallback((id) => { local.set('to-assist-conv', id); setConv(id); setMessages([]); loadConversation(id); setOpen(true); }, [loadConversation]);

  const upsertCard = (card) => setCards((cs) => (cs.some((c) => c.id === card.id) ? cs.map((c) => (c.id === card.id ? { ...c, ...card } : c)) : [...cs, card]));

  const send = useCallback(async (text, { mode = 'texto' } = {}) => {
    const t = String(text || '').trim();
    if (!t) return;
    if (r.current.busy) { toast('Aguarde a resposta atual (ou toque em parar).', 'err'); return; }
    r.current.busy = true; setBusy(true);
    r.current.lastActivity = Date.now();
    speaker.stop();
    setOpen(true);
    const speakThis = mode === 'voz' && speakOn && settingsRef.current?.assistant?.voice?.tts !== 'off';
    const chunker = sentenceChunker();
    setMessages((m) => [...m, { id: `tmp-${Date.now()}`, role: 'user', text: t, mode }]);
    setStreaming(''); setStatusLabel(''); setStatus('thinking');
    const ctrl = new AbortController();
    r.current.abort = ctrl;
    let got = '';
    try {
      await stream('/assistant/chat', { text: t, conversation_id: conv, mode, context: context() }, {
        signal: ctrl.signal,
        onEvent: (ev, d) => {
          if (ev === 'meta') { setConv(d.conversation_id); local.set('to-assist-conv', d.conversation_id); }
          else if (ev === 'status') setStatusLabel(d.label);
          else if (ev === 'delta') {
            got += d.text;
            setStreaming(got); setStatusLabel('');
            if (speakThis) chunker.feed(d.text).forEach((s) => speaker.enqueue(s));
          } else if (ev === 'action') runClientAction(d);
          else if (ev === 'card') upsertCard(d);
          else if (ev === 'done') {
            if (speakThis) chunker.flush().forEach((s) => speaker.enqueue(s));
            setMessages((m) => [...m, { id: d.id, role: 'assistant', text: d.text, actions: d.actions, mode }]);
            setStreaming('');
            if (d.actions?.some((x) => x.tool === 'salvar_memoria')) window.dispatchEvent(new CustomEvent('to:refresh', { detail: 'memories' }));
          } else if (ev === 'error') {
            setMessages((m) => [...m, { id: `err-${Date.now()}`, role: 'system', text: d.error, error: true }]);
            if (speakThis) speaker.enqueue('Desculpe, não consegui concluir agora.');
          }
        },
      });
    } catch (e) {
      if (e.name !== 'AbortError') {
        setMessages((m) => [...m, { id: `err-${Date.now()}`, role: 'system', text: e.message, error: true }]);
        setStatus('error'); setTimeout(() => setStatus(r.current.mic ? 'listening' : 'idle'), 1500);
      } else if (got) setMessages((m) => [...m, { id: `int-${Date.now()}`, role: 'assistant', text: `${got} (interrompido)` }]);
      setStreaming('');
    } finally {
      r.current.busy = false; setBusy(false); r.current.abort = null;
      r.current.followUntil = Date.now() + (settingsRef.current?.assistant?.continuous?.followUpSeconds ?? 12) * 1000;
      setStatus((s) => (speaker.speaking ? 'speaking' : r.current.mic ? 'listening' : s === 'error' ? s : 'idle'));
    }
  }, [conv, context, runClientAction, speaker, speakOn, toast]);

  const interrupt = useCallback(() => { r.current.abort?.abort(); speaker.stop(); }, [speaker]);

  const confirmCard = useCallback(async (card, values = {}, via = 'clique') => {
    try {
      const out = await post(`/assistant/actions/${card.id}/confirm`, { values, via });
      upsertCard({ ...card, status: 'confirmada', result: out.resultado, error: null });
      (out.client || []).forEach(runClientAction);
      setMessages((m) => [...m, { id: `ok-${card.id}`, role: 'system', text: `✓ ${out.resultado}` }]);
      toast(out.resultado);
    } catch (e) {
      upsertCard({ ...card, error: e instanceof ApiError ? e.message : String(e) });
      toast(e, 'err');
    }
  }, [runClientAction, toast]);
  const cancelCard = useCallback(async (card) => {
    try { await post(`/assistant/actions/${card.id}/cancel`); upsertCard({ ...card, status: 'cancelada' }); }
    catch (e) { toast(e, 'err'); }
  }, [toast]);

  // ---------- microfone ----------
  const handleHeard = useCallback((text) => {
    const st = r.current;
    setPartial('');
    st.lastActivity = Date.now();
    if (st.continuous) {
      const s = settingsRef.current?.assistant || {};
      const stripped = stripWakeWord(text, s.name || 'Íris');
      const inFollow = Date.now() < st.followUntil;
      if (s.continuous?.wakeWord !== false && !inFollow && stripped == null) return; // não era com a assistente
      const msg = stripped != null ? stripped : text;
      if (!msg.trim()) { speaker.enqueue('Sim?'); return; }
      send(msg, { mode: 'voz' });
    } else {
      stopListeningRef.current();
      send(text, { mode: 'voz' });
    }
  }, [send, speaker]);
  const handleHeardRef = useRef(handleHeard);
  handleHeardRef.current = handleHeard;

  const stopListening = useCallback(() => {
    const st = r.current;
    st.mic = false; st.continuous = false; st.pausedForSpeech = false;
    if (st.stt) { if (st.sttKind === 'server') st.stt.close(); else st.stt.abort(); }
    st.stt = null;
    setMicOn(false); setContinuous(false); setPartial(''); setLevel(0);
    setStatus(speaker.speaking ? 'speaking' : st.busy ? 'thinking' : 'idle');
  }, [speaker]);
  const stopListeningRef = useRef(stopListening);
  stopListeningRef.current = stopListening;

  const startListening = useCallback(async ({ continuous: cont = false } = {}) => {
    const st = r.current;
    if (st.mic) stopListening();
    speaker.stop();
    const vs = settingsRef.current?.assistant?.voice || {};
    const onError = (code) => {
      toast(sttErrorText(code) || `Falha no reconhecimento de voz: ${code}`, 'err');
      if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(code)) stopListeningRef.current();
    };
    st.mic = true; st.continuous = cont; st.lastActivity = Date.now();
    setMicOn(true); setContinuous(cont); setStatus('listening'); setOpen(true);
    if (vs.stt === 'server' && voiceInfo.server_stt && recorderSupported()) {
      st.sttKind = 'server';
      st.stt = await createServerSTT({
        continuous: cont,
        onLevel: (v) => { if (!speaker.speaking) setLevel(v); },
        onRecording: (on) => setPartial(on ? 'ouvindo…' : ''),
        onFinal: (t) => handleHeardRef.current(t),
        onError,
        transcribe: async (blob) => {
          const fd = new FormData();
          fd.append('audio', blob, `fala.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`);
          setPartial('transcrevendo…');
          const res = await fetch('/api/assistant/voice/transcribe', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'to-app' }, body: fd });
          const d = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(d.error || 'Falha na transcrição');
          return d.text;
        },
      });
      if (!st.stt) stopListeningRef.current();
      return;
    }
    if (!sttSupported()) {
      toast('Este navegador não tem reconhecimento de voz. Use Chrome, Edge ou Safari, ou configure a voz no servidor.', 'err');
      stopListening();
      return;
    }
    st.sttKind = 'browser';
    st.stt = createBrowserSTT({
      continuous: cont, preferLocal: vs.preferLocal !== false,
      onPartial: (t) => { setPartial(t); setLevel(0.5 + Math.random() * 0.3); },
      onFinal: (t) => { setLevel(0); handleHeardRef.current(t); },
      onError,
      onFallback: () => toast('Usando o reconhecimento de voz do Chrome (o português offline não está instalado neste computador).'),
      onEnd: (stopped) => {
        // O reconhecimento do navegador encerra sozinho após silêncio: no modo contínuo, retoma.
        if (!stopped && r.current.mic && r.current.continuous && !r.current.pausedForSpeech) setTimeout(() => r.current.mic && r.current.stt?.start(), 300);
        else if (!stopped && r.current.mic && !r.current.continuous && !r.current.busy) stopListeningRef.current();
      },
    });
    st.stt.start();
  }, [speaker, stopListening, toast, voiceInfo.server_stt]);

  const toggleContinuous = useCallback(() => {
    if (r.current.continuous) stopListening();
    else startListening({ continuous: true });
  }, [startListening, stopListening]);

  // Desliga o modo contínuo após inatividade e com a tecla Esc.
  useEffect(() => {
    const t = setInterval(() => {
      const st = r.current;
      const mins = settingsRef.current?.assistant?.continuous?.autoOffMinutes ?? 10;
      if (st.mic && st.continuous && Date.now() - st.lastActivity > mins * 60000) { stopListeningRef.current(); toast('Modo de conversa contínua desligado por inatividade.'); }
    }, 15000);
    const onKey = (e) => {
      if (e.key === 'Escape' && (r.current.mic || speaker.speaking)) { stopListeningRef.current(); speaker.stop(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') { e.preventDefault(); setOpen((o) => !o); }
    };
    document.addEventListener('keydown', onKey);
    return () => { clearInterval(t); document.removeEventListener('keydown', onKey); };
  }, [speaker, toast]);
  useEffect(() => () => { stopListeningRef.current(); speaker.stop(); }, [speaker]);

  // ---------- notificações e resumo do dia ----------
  const loadNotifications = useCallback(() => get('/assistant/notifications').then((d) => {
    setNotifications(d.items);
    const p = settingsRef.current?.assistant?.proactive || {};
    if (p.browserNotifications && 'Notification' in window && Notification.permission === 'granted' && !inQuiet(p.quietStart || '20:00', p.quietEnd || '07:00')) {
      const seen = new Set(local.get('to-notif-seen') || []);
      const count = local.get('to-notif-count') || {};
      const day = today();
      for (const it of d.items) {
        if (seen.has(it.key)) continue;
        seen.add(it.key);
        if ((count[day] || 0) >= (p.maxPerDay ?? 6) || !['lembrete', 'tarefa', 'reavaliacao', 'relatorio_revisao'].includes(it.kind)) continue;
        try { new Notification(settingsRef.current?.assistant?.name || 'Assistente', { body: it.title, tag: it.key }); count[day] = (count[day] || 0) + 1; } catch { /* bloqueado */ }
      }
      local.set('to-notif-seen', [...seen].slice(-300));
      local.set('to-notif-count', { [day]: count[day] || 0 });
    }
  }).catch(() => {}), []);
  useEffect(() => {
    loadNotifications();
    const t = setInterval(loadNotifications, 120000);
    const onFocus = () => loadNotifications();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [loadNotifications]);
  useEffect(() => { const h = () => loadNotifications(); window.addEventListener('to:refresh', h); return () => window.removeEventListener('to:refresh', h); }, [loadNotifications]);

  useEffect(() => {
    if (!settings) return;
    const p = settings.assistant?.proactive || {};
    if (!p.briefing || local.get('to-briefing') === today()) return;
    get('/assistant/briefing').then((b) => {
      local.set('to-briefing', today());
      if (!b.items.length) return;
      setBriefing(b);
      if (p.spokenGreeting && speakOn) speaker.enqueue(b.text);
    }).catch(() => {});
  }, [settings]); // eslint-disable-line

  const dismissNotification = useCallback(async (key, hours) => {
    await post('/assistant/notifications/dismiss', { key, ...(hours ? { hours } : {}) }).catch((e) => toast(e, 'err'));
    setNotifications((n) => n.filter((i) => i.key !== key));
  }, [toast]);

  const setSpeak = (v) => { setSpeakOn(v); local.set('to-assist-speak', v); if (!v) speaker.stop(); };

  const value = useMemo(() => ({
    name, settings, reloadSettings, voiceInfo, open, setOpen, status, level, statusLabel, conv, messages, streaming, cards, partial, micOn, continuous, busy,
    speakOn, setSpeak, send, interrupt, stopSpeaking, startListening, stopListening, toggleContinuous, confirmCard, cancelCard,
    newConversation, openConversation, notifications, loadNotifications, dismissNotification, briefing, setBriefing, runClientAction, speaker,
  }), [name, settings, reloadSettings, voiceInfo, open, status, level, statusLabel, conv, messages, streaming, cards, partial, micOn, continuous, busy, speakOn,
    send, interrupt, stopSpeaking, startListening, stopListening, toggleContinuous, confirmCard, cancelCard, newConversation, openConversation, notifications,
    loadNotifications, dismissNotification, briefing, runClientAction, speaker]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

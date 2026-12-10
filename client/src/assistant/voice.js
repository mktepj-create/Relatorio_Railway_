// Voz no navegador: reconhecimento (Web Speech API ou servidor com detecção de fala) e síntese
// (vozes do dispositivo ou do servidor), com fila por frases para começar a falar antes de a resposta terminar.

export const sttSupported = () => typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
export const recorderSupported = () => typeof window !== 'undefined' && !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
export const ttsSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

const STT_ERRORS = {
  'not-allowed': 'O acesso ao microfone foi negado. Libere nas permissões do navegador.',
  'service-not-allowed': 'O reconhecimento de voz não está disponível neste navegador.',
  'audio-capture': 'Nenhum microfone encontrado.',
  network: 'O reconhecimento de voz do navegador precisa de internet.',
  'language-not-supported': 'Português do Brasil não está disponível para reconhecimento neste navegador.',
};
export const sttErrorText = (code) => STT_ERRORS[code] || null;

// ---------- reconhecimento pelo navegador ----------
// Chrome recente aceita reconhecimento no próprio aparelho (processLocally), mas só se o pacote de
// português estiver instalado. Sem o pacote ele recusa com "language-not-supported"; nesse caso o
// reconhecimento passa sozinho para o serviço normal do navegador, em vez de falhar.
let localUnavailable = false;

export function createBrowserSTT({ continuous, preferLocal, onPartial, onFinal, onError, onEnd, onFallback }) {
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  let stopped = false;
  let r = null;

  function make(local) {
    const rec = new R();
    rec.lang = 'pt-BR';
    rec.interimResults = true;
    rec.continuous = !!continuous;
    rec.maxAlternatives = 1;
    let usedLocal = false;
    if (local && 'processLocally' in rec) { try { rec.processLocally = true; usedLocal = true; } catch { /* sem suporte */ } }
    rec.onresult = (e) => {
      if (rec !== r) return;
      let interim = '', fin = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) fin += t; else interim += t;
      }
      if (interim) onPartial?.(interim);
      if (fin.trim()) onFinal?.(fin.trim());
    };
    rec.onerror = (e) => {
      if (rec !== r) return;
      if (usedLocal && (e.error === 'language-not-supported' || e.error === 'service-not-allowed')) {
        localUnavailable = true;
        r = make(false);
        onFallback?.();
        if (!stopped) { try { r.start(); } catch { /* já iniciado */ } }
        return;
      }
      if (e.error !== 'no-speech' && e.error !== 'aborted') onError?.(e.error);
    };
    rec.onend = () => { if (rec === r) onEnd?.(stopped); };
    return rec;
  }

  r = make(preferLocal && !localUnavailable);
  return {
    start() { stopped = false; try { r.start(); } catch { /* já iniciado */ } },
    stop() { stopped = true; try { r.stop(); } catch { /* parado */ } },
    abort() { stopped = true; try { r.abort(); } catch { /* parado */ } },
  };
}

// ---------- reconhecimento pelo servidor, com detecção de fala (VAD) ----------
export async function createServerSTT({ continuous, onLevel, onRecording, onFinal, onError, transcribe }) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    onError?.(e.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture');
    return null;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  src.connect(an);
  const data = new Float32Array(an.fftSize);
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
  let rec = null, chunks = [], speaking = false, startedAt = 0, lastVoice = 0, floor = 0.01, closed = false, paused = false, discard = false;
  const begin = () => {
    chunks = [];
    rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      const dur = Date.now() - startedAt;
      onRecording?.(false);
      if (discard) { discard = false; return; }
      if (dur < 450 || closed) return;
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      try { const text = await transcribe(blob); if (text?.trim()) onFinal?.(text.trim()); }
      catch (e) { onError?.(e.message || 'transcribe'); }
      if (!continuous) api.close();
    };
    rec.start(250);
    startedAt = Date.now();
    speaking = true;
    onRecording?.(true);
  };
  const timer = setInterval(() => {
    if (closed) return;
    an.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    const rms = Math.sqrt(sum / data.length);
    onLevel?.(Math.min(1, rms * 8));
    if (paused) return;
    if (!speaking) floor = floor * 0.95 + rms * 0.05;
    const threshold = Math.max(0.02, floor * 3);
    const now = Date.now();
    if (rms > threshold) {
      lastVoice = now;
      if (!speaking) begin();
    } else if (speaking && (now - lastVoice > 900 || now - startedAt > 30000)) {
      speaking = false;
      try { rec.stop(); } catch { /* parado */ }
    }
  }, 50);
  const api = {
    pause() { paused = true; if (speaking) { speaking = false; discard = true; try { rec.stop(); } catch { /* */ } } },
    resume() { paused = false; },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      try { if (rec?.state === 'recording') rec.stop(); } catch { /* */ }
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
      onLevel?.(0);
    },
  };
  return api;
}

// ---------- síntese ----------
export function ptVoices() {
  if (!ttsSupported()) return [];
  return speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith('pt'))
    .sort((a, b) => (b.lang === 'pt-BR') - (a.lang === 'pt-BR') || voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
}

// Prioriza vozes femininas e naturais (neurais) do pt-BR: Edge "Francisca/Thalita Online (Natural)",
// Chrome "Google português do Brasil", Safari "Luciana" — e evita as vozes antigas e robóticas.
const FEMALE = /francisca|thalita|leila|manuela|giovanna|brenda|yara|elza|leticia|let[ií]cia|luciana|fernanda|camila|vit[oó]ria|maria|google portugu[eê]s do brasil|female|feminina/i;
function voiceScore(v) {
  const n = v.name || '';
  return (/natural|neural|online|premium|enhanced|aprimorad/i.test(n) ? 4 : 0) + (FEMALE.test(n) ? 3 : 0) + (/google/i.test(n) ? 1 : 0) - (/daniel|antonio|ant[oô]nio|donato|fabio|f[aá]bio|humberto|julio|nicolau|valerio|male|masculin/i.test(n) ? 5 : 0);
}

// Texto falado: sem markdown, sem marcadores e sem URLs.
export function speakable(t) {
  return String(t || '').replace(/\*\*|__|`|#+\s/g, '').replace(/^\s*[-•*]\s+/gm, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
}

// Divide o texto em frases à medida que chega pelo streaming.
export function sentenceChunker(min = 24) {
  let buf = '';
  return {
    feed(delta) {
      buf += delta;
      const out = [];
      let m;
      const re = /[^.!?…\n]*?[.!?…]+["')\]]*(?=\s)|[^\n]+\n/g;
      let last = 0;
      while ((m = re.exec(buf))) {
        const piece = buf.slice(last, re.lastIndex);
        if (piece.trim().length >= min || /\n$/.test(piece)) { out.push(piece.trim()); last = re.lastIndex; }
      }
      buf = buf.slice(last);
      return out.filter(Boolean);
    },
    flush() { const r = buf.trim(); buf = ''; return r ? [r] : []; },
  };
}

export function createSpeaker({ getOptions, onState, onLevel, fetchAudio }) {
  const queue = [];
  let playing = false, audio = null, actx = null, levelTimer = null, prefetched = new Map(), generation = 0;
  const setPlaying = (v) => { playing = v; onState?.(v); if (!v) onLevel?.(0); };

  const nextBrowser = (text, gen) => new Promise((resolve) => {
    const o = getOptions();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'pt-BR';
    const v = ptVoices().find((x) => x.name === o.browserVoice) || ptVoices()[0];
    if (v) u.voice = v;
    u.rate = o.rate || 1;
    u.volume = o.volume ?? 1;
    let pulse = 0;
    u.onboundary = () => { pulse = 1; };
    clearInterval(levelTimer);
    levelTimer = setInterval(() => { pulse *= 0.82; onLevel?.(0.25 + pulse * 0.6 + Math.random() * 0.1); }, 60);
    // Proteção: alguns navegadores não disparam "onend"; limita pela duração estimada da frase.
    const guard = setTimeout(() => { speechSynthesis.cancel(); finish(); }, (text.length / 11) * 1000 / (u.rate || 1) + 4000);
    const finish = () => { clearTimeout(guard); clearInterval(levelTimer); resolve(); };
    u.onend = u.onerror = finish;
    if (gen !== generation) return finish();
    speechSynthesis.speak(u);
  });

  const getAudioUrl = (text) => {
    if (!prefetched.has(text)) prefetched.set(text, fetchAudio(text).then((b) => URL.createObjectURL(b)));
    return prefetched.get(text);
  };

  const nextServer = async (text, gen) => {
    const o = getOptions();
    const url = await getAudioUrl(text);
    prefetched.delete(text);
    if (gen !== generation) { URL.revokeObjectURL(url); return; }
    if (queue[0]) getAudioUrl(queue[0]).catch(() => {});
    await new Promise((resolve) => {
      audio = new Audio(url);
      audio.volume = o.volume ?? 1;
      audio.playbackRate = o.rate || 1;
      try {
        actx ||= new (window.AudioContext || window.webkitAudioContext)();
        const src = actx.createMediaElementSource(audio);
        const an = actx.createAnalyser();
        an.fftSize = 512;
        src.connect(an); an.connect(actx.destination);
        const d = new Uint8Array(an.frequencyBinCount);
        clearInterval(levelTimer);
        levelTimer = setInterval(() => { an.getByteFrequencyData(d); let s = 0; for (const x of d) s += x; onLevel?.(Math.min(1, s / d.length / 90)); }, 60);
      } catch { /* sem análise de nível */ }
      audio.onended = audio.onerror = () => { clearInterval(levelTimer); URL.revokeObjectURL(url); resolve(); };
      audio.play().catch(() => resolve());
    });
  };

  const pump = async () => {
    if (playing) return;
    setPlaying(true);
    const gen = generation;
    while (queue.length && gen === generation) {
      const text = queue.shift();
      try { if (getOptions().tts === 'server') await nextServer(text, gen); else await nextBrowser(text, gen); }
      catch { /* ignora uma frase com falha e segue */ }
    }
    if (gen === generation) setPlaying(false);
  };

  return {
    enqueue(text) {
      const t = speakable(text);
      if (!t || getOptions().tts === 'off') return;
      if (getOptions().tts === 'browser' && !ttsSupported()) return;
      queue.push(t);
      if (getOptions().tts === 'server' && queue.length === 1 && !playing) getAudioUrl(t).catch(() => {});
      pump();
    },
    stop() {
      generation++;
      queue.length = 0;
      prefetched.forEach((p) => p.then((u) => URL.revokeObjectURL(u)).catch(() => {}));
      prefetched = new Map();
      if (ttsSupported()) speechSynthesis.cancel();
      if (audio) { audio.pause(); audio = null; }
      clearInterval(levelTimer);
      setPlaying(false);
    },
    get speaking() { return playing; },
  };
}

// Palavra de ativação: aceita "Íris, ..." ou "ok Íris ..." no início da frase.
export function stripWakeWord(text, name) {
  const n = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const words = text.trim().split(/\s+/);
  const target = n(name || '');
  for (let i = 0; i < Math.min(3, words.length); i++) {
    if (n(words[i]).replace(/[^a-z0-9]/g, '') === target.replace(/[^a-z0-9]/g, '')) return words.slice(i + 1).join(' ').replace(/^[,.\s]+/, '');
  }
  return null;
}

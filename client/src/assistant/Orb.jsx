import { useEffect, useRef } from 'react';

// Núcleo visual da assistente: uma esfera de partículas que respira em repouso, se expande com a voz
// da terapeuta, acelera a órbita ao processar e pulsa com a própria fala.
const PALETTE = {
  idle: [[22, 112, 106], [79, 179, 168]],
  listening: [[18, 150, 135], [120, 230, 210]],
  thinking: [[200, 87, 47], [244, 170, 110]],
  speaking: [[22, 112, 106], [150, 225, 214]],
  error: [[180, 35, 24], [255, 140, 120]],
};

export default function Orb({ state = 'idle', level = 0, size = 160, label }) {
  const ref = useRef(null);
  const st = useRef({ state, level });
  st.current.state = state;
  st.current.level = level;

  useEffect(() => {
    const c = ref.current;
    const g = c.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = size * dpr; c.height = size * dpr;
    g.scale(dpr, dpr);
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const N = size > 100 ? 170 : 70;
    const pts = Array.from({ length: N }, (_, i) => {
      const y = 1 - (i / (N - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const t = i * 2.399963;
      return { x: Math.cos(t) * r, y, z: Math.sin(t) * r, j: Math.random() * Math.PI * 2 };
    });
    let rot = 0, lv = 0, colA = [...PALETTE.idle[0]], colB = [...PALETTE.idle[1]], raf, timer, t0 = performance.now();
    const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
    const draw = (now) => {
      const t = (now - t0) / 1000;
      const s = st.current.state;
      const [ta, tb] = PALETTE[s] || PALETTE.idle;
      colA = mix(colA, ta, 0.06); colB = mix(colB, tb, 0.06);
      lv += ((st.current.level || 0) - lv) * 0.25;
      const speed = s === 'thinking' ? 1.6 : s === 'listening' ? 0.6 : 0.25;
      rot += 0.016 * speed;
      const breathe = s === 'idle' ? Math.sin(t * 1.4) * 0.025 : 0;
      const cx = size / 2, cy = size / 2;
      const R = size * 0.3 * (1 + breathe + lv * (s === 'speaking' ? 0.22 : 0.16));
      g.clearRect(0, 0, size, size);
      const glow = g.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.6);
      glow.addColorStop(0, `rgba(${colB.map(Math.round).join(',')},0.55)`);
      glow.addColorStop(0.45, `rgba(${colA.map(Math.round).join(',')},0.22)`);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = glow;
      g.beginPath(); g.arc(cx, cy, R * 1.6, 0, Math.PI * 2); g.fill();
      const cr = Math.cos(rot), sr = Math.sin(rot), tilt = 0.42, ct = Math.cos(tilt), stl = Math.sin(tilt);
      for (const p of pts) {
        const wob = 1 + (s === 'listening' || s === 'speaking' ? Math.sin(t * 6 + p.j) * lv * 0.12 : 0);
        let x = p.x * cr - p.z * sr, z = p.x * sr + p.z * cr;
        const y = p.y * ct - z * stl; z = p.y * stl + z * ct;
        const k = (z + 1.6) / 2.6;
        g.fillStyle = `rgba(${mix(colA, colB, k).map(Math.round).join(',')},${0.25 + k * 0.7})`;
        g.beginPath(); g.arc(cx + x * R * wob, cy + y * R * wob, (size > 100 ? 1.1 : 0.8) + k * (size > 100 ? 1.9 : 1.1), 0, Math.PI * 2); g.fill();
      }
      if (s === 'thinking') {
        for (let i = 0; i < 3; i++) {
          const a = t * 2.4 + (i * Math.PI * 2) / 3;
          g.fillStyle = `rgba(${colB.map(Math.round).join(',')},0.9)`;
          g.beginPath(); g.arc(cx + Math.cos(a) * R * 1.32, cy + Math.sin(a) * R * 0.5, size > 100 ? 3 : 1.8, 0, Math.PI * 2); g.fill();
        }
      }
      const core = g.createRadialGradient(cx - R * 0.2, cy - R * 0.25, 1, cx, cy, R * 0.62);
      core.addColorStop(0, 'rgba(255,255,255,0.85)');
      core.addColorStop(1, `rgba(${colA.map(Math.round).join(',')},0)`);
      g.fillStyle = core;
      g.beginPath(); g.arc(cx, cy, R * 0.62, 0, Math.PI * 2); g.fill();
      // Com movimento reduzido, redesenha devagar (só para refletir o estado), sem animação contínua.
      if (!reduce) raf = requestAnimationFrame(draw); else timer = setTimeout(() => { raf = requestAnimationFrame(draw); }, 500);
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); };
  }, [size]);

  return <canvas ref={ref} style={{ width: size, height: size, display: 'block' }} role="img" aria-label={label || `Assistente: ${state}`} />;
}

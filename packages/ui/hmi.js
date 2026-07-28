// Runtime del HMI: cliente WebSocket, shell de pantalla, gráficos y widgets.
// Un solo módulo para minimizar peticiones en la Raspberry.
import { ST, MODE, fmt, SYSTEMS } from '/protocol/protocol.js';

export { ST, MODE, fmt, SYSTEMS };

/* ============================================================
   Bucle de animación único.
   Todo lo que se mueve se registra aquí. Nunca se re-renderiza
   la interfaz completa por frame: se tocan atributos directos.
   ============================================================ */
const tasks = new Set();
export function raf(fn) { tasks.add(fn); return () => tasks.delete(fn); }
let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  for (const t of tasks) t(dt, now);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const COLOR = {};
function loadColors() {
  for (const k of ['abismo', 'panel', 'acero', 'acero-2', 'niebla', 'hueso', 'nominal', 'alerta', 'critico', 'inerte', 'accent'])
    COLOR[k] = css('--' + k);
}

/* ============================================================
   Buffer circular para trazas
   ============================================================ */
export class Ring {
  constructor(n) { this.n = n; this.a = new Float64Array(n); this.len = 0; this.i = 0; }
  push(v) { this.a[this.i] = v; this.i = (this.i + 1) % this.n; if (this.len < this.n) this.len++; }
  at(k) { return this.a[(this.i - this.len + k + this.n * 2) % this.n]; }
  last() { return this.len ? this.at(this.len - 1) : 0; }
}

/* ============================================================
   Gráfico de tendencia en canvas.
   Canvas y no SVG: en una Pi 4 la diferencia es 60 fps vs 20.
   ============================================================ */
export class Chart {
  /**
   * @param {HTMLElement} host
   * @param {object} o  series:[{key,color,type:'line'|'area',width}], y:{min,max,auto},
   *                    bands:[{from,to,color}], lines:[{at,color,dash}], dec, unit, stack
   */
  constructor(host, o) {
    this.o = Object.assign({ points: 240, dec: 1, unit: '', pad: { l: 34, r: 8, t: 8, b: 14 } }, o);
    this.cv = document.createElement('canvas');
    this.cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    host.appendChild(this.cv);
    this.ctx = this.cv.getContext('2d');
    this.data = {};
    for (const s of this.o.series) this.data[s.key] = new Ring(this.o.points);
    this.dirty = true;
    this.acc = 0;
    new ResizeObserver(() => { this.resize(); }).observe(host);
    this.resize();
    // Redibujo a 2 Hz aunque la telemetría llegue a 5: el ojo no nota la
    // diferencia y la CPU sí.
    raf((dt) => {
      this.acc += dt;
      if (this.acc >= 0.5 && this.dirty) { this.acc = 0; this.dirty = false; this.draw(); }
    });
  }

  resize() {
    const r = this.cv.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = r.width; this.h = r.height;
    this.cv.width = Math.max(1, Math.round(r.width * dpr));
    this.cv.height = Math.max(1, Math.round(r.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.dirty = true;
  }

  push(vals) {
    for (const s of this.o.series) this.data[s.key].push(vals[s.key] ?? 0);
    this.dirty = true;
  }

  _range() {
    const y = this.o.y;
    if (!y.auto) return [y.min, y.max];
    let lo = Infinity, hi = -Infinity;
    for (const s of this.o.series) {
      const r = this.data[s.key];
      for (let i = 0; i < r.len; i++) { const v = r.at(i); if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!isFinite(lo)) return [0, 1];
    const m = (hi - lo) * 0.15 || 1;
    return [y.min != null ? y.min : lo - m, y.max != null ? y.max : hi + m];
  }

  draw() {
    const c = this.ctx, { l, r, t, b } = this.o.pad;
    const W = this.w, H = this.h;
    const pw = W - l - r, ph = H - t - b;
    if (pw <= 0 || ph <= 0) return;
    const [lo, hi] = this._range();
    const Y = (v) => t + ph - ((v - lo) / (hi - lo || 1)) * ph;
    const X = (i, n) => l + (i / Math.max(1, n - 1)) * pw;

    c.clearRect(0, 0, W, H);

    // bandas operativas
    for (const bd of this.o.bands ?? []) {
      c.fillStyle = bd.color;
      const y1 = Y(Math.min(bd.to, hi)), y2 = Y(Math.max(bd.from, lo));
      c.fillRect(l, y1, pw, Math.max(0, y2 - y1));
    }

    // rejilla
    c.strokeStyle = COLOR.acero; c.lineWidth = 1; c.globalAlpha = 0.55;
    c.beginPath();
    for (let k = 0; k <= 4; k++) { const y = t + (ph * k) / 4 + 0.5; c.moveTo(l, y); c.lineTo(l + pw, y); }
    c.stroke(); c.globalAlpha = 1;

    // líneas de referencia (límites de disparo)
    for (const ln of this.o.lines ?? []) {
      if (ln.at < lo || ln.at > hi) continue;
      c.strokeStyle = ln.color; c.lineWidth = 1;
      c.setLineDash(ln.dash ?? [4, 4]);
      c.beginPath(); c.moveTo(l, Y(ln.at) + .5); c.lineTo(l + pw, Y(ln.at) + .5); c.stroke();
      c.setLineDash([]);
    }

    // series
    const stackAcc = this.o.stack ? new Float64Array(this.o.points) : null;
    for (const s of this.o.series) {
      const ring = this.data[s.key];
      if (!ring.len) continue;
      const n = ring.len;
      const pts = new Float64Array(n * 2);
      for (let i = 0; i < n; i++) {
        let v = ring.at(i);
        if (stackAcc) { stackAcc[i] += v; v = stackAcc[i]; }
        pts[i * 2] = X(i, n); pts[i * 2 + 1] = Y(v);
      }

      // relleno primero, con su propio trazado: si se reutilizara el mismo
      // camino, el cierre hacia la base quedaría dibujado como línea.
      if (s.type === 'area') {
        c.beginPath();
        c.moveTo(pts[0], pts[1]);
        for (let i = 1; i < n; i++) c.lineTo(pts[i * 2], pts[i * 2 + 1]);
        c.lineTo(pts[(n - 1) * 2], Y(lo));
        c.lineTo(pts[0], Y(lo));
        c.closePath();
        c.fillStyle = s.color + '38';
        c.fill();
      }

      c.beginPath();
      c.moveTo(pts[0], pts[1]);
      for (let i = 1; i < n; i++) c.lineTo(pts[i * 2], pts[i * 2 + 1]);
      c.strokeStyle = s.color; c.lineWidth = s.width ?? 2;
      c.lineJoin = 'round'; c.lineCap = 'round';
      c.stroke();

      // punta viva
      if (s.dot !== false) {
        c.fillStyle = s.color;
        c.beginPath(); c.arc(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1], 2.5, 0, 6.284); c.fill();
      }
    }

    // eje Y: solo extremos, sin ruido visual
    c.fillStyle = COLOR.inerte; c.font = `11px ${css('--f-mono')}`;
    c.textAlign = 'right'; c.textBaseline = 'middle';
    c.fillText(fmtAxis(hi), l - 5, t + 5);
    c.fillText(fmtAxis(lo), l - 5, t + ph - 5);
  }
}
const fmtAxis = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)).replace('.', ',');

/* ============================================================
   Estanque
   ============================================================ */
export class Tank {
  constructor(host, { label = '', color = null, marks = 4 } = {}) {
    host.classList.add('tank');
    host.innerHTML = `
      <div class="tank__vessel">
        <div class="tank__grad">${Array.from({ length: marks }, (_, i) =>
          `<i style="top:${((i + 1) / (marks + 1)) * 100}%"></i>`).join('')}</div>
        <div class="tank__liquid"><div class="tank__wave"></div></div>
        <div class="tank__pct">––</div>
      </div>`;
    this.liq = host.querySelector('.tank__liquid');
    this.wave = host.querySelector('.tank__wave');
    this.pct = host.querySelector('.tank__pct');
    if (color) this.liq.style.setProperty('--lq', color);
    this.ph = 0;
    raf((dt) => {
      this.ph += dt * (this.speed ?? 0.5);
      this.wave.style.transform = `translateX(${Math.sin(this.ph) * 14}px)`;
    });
  }
  set(pct, state = ST.NORMAL, speed = 0.5) {
    this.liq.style.height = Math.max(0, Math.min(100, pct)) + '%';
    this.pct.textContent = fmt(pct, 0) + '%';
    this.speed = speed;
    const c = { normal: null, warn: 'var(--alerta)', alarm: 'var(--critico)', off: 'var(--inerte)', trip: 'var(--inerte)' }[state];
    if (c) this.liq.style.setProperty('--lq', c);
    else this.liq.style.removeProperty('--lq');
  }
}

/* ============================================================
   Medidor horizontal con banda normativa
   ============================================================ */
export class Meter {
  constructor(host, { name, unit, min, max, band, dec = 2 }) {
    this.o = { min, max, dec };
    const el = document.createElement('div');
    el.className = 'meter';
    const bl = band ? ((band[0] - min) / (max - min)) * 100 : 0;
    const bw = band ? ((band[1] - band[0]) / (max - min)) * 100 : 0;
    el.innerHTML = `
      <div class="meter__top">
        <span class="meter__name">${name}</span>
        <span class="meter__val">––</span>
        <span class="readout__u">${unit}</span>
      </div>
      <div class="meter__track">
        ${band ? `<div class="meter__band" style="left:${bl}%;width:${bw}%"></div>` : ''}
        <div class="meter__bar"></div>
      </div>`;
    host.appendChild(el);
    this.bar = el.querySelector('.meter__bar');
    this.val = el.querySelector('.meter__val');
  }
  set(v, state = ST.NORMAL) {
    const p = ((v - this.o.min) / (this.o.max - this.o.min)) * 100;
    this.bar.style.width = Math.max(0, Math.min(100, p)) + '%';
    const c = { normal: 'var(--nominal)', warn: 'var(--alerta)', alarm: 'var(--critico)', off: 'var(--inerte)', trip: 'var(--inerte)' }[state];
    this.bar.style.background = c;
    this.val.style.color = state === 'normal' ? 'var(--hueso)' : c;
    this.val.textContent = fmt(v, this.o.dec);
  }
}

/* ============================================================
   Cliente de telemetría: reconexión y detección de datos rancios
   ============================================================ */
export function connect({ onFrame, onCatalog, onStatus }) {
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  let ws, retry = 0, lastFrame = 0, cmdSeq = 0;

  const open = () => {
    ws = new WebSocket(url);
    ws.onopen = () => { retry = 0; onStatus?.('online'); };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'frame') { lastFrame = performance.now(); onFrame(m); }
      else if (m.t === 'catalog') onCatalog?.(m);
    };
    ws.onclose = () => { onStatus?.('offline'); retry = Math.min(retry + 1, 5); setTimeout(open, 400 * retry); };
    ws.onerror = () => ws.close();
  };
  open();

  setInterval(() => {
    if (lastFrame && performance.now() - lastFrame > 3000) onStatus?.('stale');
  }, 1000);

  return {
    cmd(action, target) {
      if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'cmd', action, target, req: `c-${++cmdSeq}` }));
    },
  };
}

/* ============================================================
   Shell: cinta, barra superior, vistas, pestañas, parada
   ============================================================ */
export function mountShell({ sys, views, root = document.body }) {
  loadColors();
  const meta = SYSTEMS[sys];
  document.documentElement.style.setProperty('--accent', meta.accent);

  const fit = document.createElement('div');
  fit.id = 'fit';
  fit.innerHTML = `
    <div class="screen" data-state="normal">
      <div class="strip"><div class="strip__fill"></div><div class="strip__pulse"></div></div>

      <header class="topbar">
        <span class="topbar__mark"></span>
        <span class="topbar__title">${meta.short}</span>
        <span class="topbar__sub">${meta.name}</span>
        <span class="topbar__spacer"></span>
        <span class="pill js-state"><span class="pill__dot"></span><span class="js-state-text">NORMAL</span></span>
        <span class="pill pill--mode js-mode">SIM</span>
        <span class="topbar__clock js-clock">--:--</span>
      </header>

      <main class="stage">
        <div class="tripbar">◼ SISTEMA DETENIDO — PARADA DE EMERGENCIA</div>
        ${views.map((v, i) => `<section class="view ${i === 0 ? 'is-active' : ''}" data-view="${v.id}"></section>`).join('')}
        <div class="confirm">
          <div class="confirm__box">
            <div class="confirm__title">Parada de emergencia</div>
            <div class="confirm__text">Se detendrán los cuatro sistemas de la maqueta.<br>El rearme se hace sistema por sistema.</div>
            <div class="confirm__count">5</div>
            <button class="confirm__btn js-abort">Abortar</button>
          </div>
        </div>
        <div class="offline">SIN CONEXIÓN CON EL SIMULADOR</div>
      </main>

      <nav class="tabs">
        ${views.map((v, i) => `<button class="tab ${i === 0 ? 'is-active' : ''}" data-tab="${v.id}">
            ${v.label}${v.id === 'alarmas' ? '<span class="tab__count js-acount" data-n="0">0</span>' : ''}
          </button>`).join('')}
        <span class="tabs__spacer"></span>
        <button class="estop js-estop"><span class="estop__fill"></span><span class="estop__label">Parada</span></button>
      </nav>
    </div>`;
  root.appendChild(fit);

  const $ = (s) => fit.querySelector(s);
  const screen = $('.screen');

  // --- escalado a la pantalla real (800x480 nativo, escala en monitores mayores)
  const fitScreen = () => {
    const k = Math.min(window.innerWidth / 800, window.innerHeight / 480);
    screen.style.transform = `scale(${k})`;
    fit.style.width = '100%'; fit.style.height = '100%';
  };
  window.addEventListener('resize', fitScreen); fitScreen();

  // --- pestañas
  fit.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      fit.querySelectorAll('.tab').forEach((b) => b.classList.toggle('is-active', b === btn));
      fit.querySelectorAll('.view').forEach((v) =>
        v.classList.toggle('is-active', v.dataset.view === btn.dataset.tab));
    });
  });

  // --- cinta de estado: late con el ritmo del proceso
  const pulse = $('.strip__pulse');
  let stripX = -140, stripRate = 120;
  raf((dt) => {
    stripX += stripRate * dt;
    if (stripX > 800) stripX = -140;
    pulse.style.transform = `translateX(${stripX}px)`;
  });

  const api = {
    el: fit,
    view: (id) => fit.querySelector(`.view[data-view="${id}"]`),
    /** ritmo de la cinta: px/s. Lo fija cada sistema con su variable característica. */
    setPulse: (pxs) => { stripRate = pxs; },
    setState(s) {
      screen.dataset.state = s;
      const map = { normal: ['NORMAL', 'normal'], warn: ['ADVERTENCIA', 'warn'], alarm: ['ALARMA', 'alarm'], trip: ['DETENIDO', 'trip'], off: ['DETENIDO', 'off'] };
      const [txt, cls] = map[s] ?? map.normal;
      $('.js-state-text').textContent = txt;
      $('.js-state').className = 'pill js-state pill--' + cls;
      const col = { normal: 'var(--nominal)', warn: 'var(--alerta)', alarm: 'var(--critico)', trip: 'var(--critico)', off: 'var(--inerte)' }[s];
      screen.style.setProperty('--st-color', col);
    },
    setMode(m) { $('.js-mode').textContent = m.toUpperCase(); },
    setClock(simSeconds) {
      const h = Math.floor(simSeconds / 3600), mn = Math.floor((simSeconds % 3600) / 60);
      $('.js-clock').textContent = `${String(h).padStart(2, '0')}:${String(mn).padStart(2, '0')}`;
    },
    setAlarmCount(n) { const e = $('.js-acount'); if (e) { e.dataset.n = n; e.textContent = n; } },
    setOffline(b) { $('.offline').classList.toggle('is-open', b); },
    onEstop: null,
    onReset: null,
    setTripped(b) {
      const btn = $('.js-estop');
      btn.classList.toggle('estop--reset', b);
      btn.querySelector('.estop__label').textContent = b ? 'Rearmar' : 'Parada';
    },
  };

  // --- botón de parada: mantener 3 s + confirmación con cuenta regresiva
  const btn = $('.js-estop');
  const fill = btn.querySelector('.estop__fill');
  let holding = false, held = 0, unhold = null;
  const HOLD = 3;

  const startHold = (e) => {
    e.preventDefault();
    if (holding) return;
    holding = true; held = 0;
    unhold = raf((dt) => {
      if (!holding) return;
      held += dt;
      fill.style.width = Math.min(100, (held / HOLD) * 100) + '%';
      if (held >= HOLD) { holding = false; unhold?.(); fill.style.width = '0%'; fire(); }
    });
  };
  const endHold = () => { holding = false; unhold?.(); fill.style.width = '0%'; };
  btn.addEventListener('pointerdown', startHold);
  btn.addEventListener('pointerup', endHold);
  btn.addEventListener('pointerleave', endHold);
  btn.addEventListener('pointercancel', endHold);

  function fire() {
    if (btn.classList.contains('estop--reset')) { api.onReset?.(); return; }
    // confirmación a pantalla completa, 5 s, abortable
    const box = $('.confirm'), cnt = box.querySelector('.confirm__count');
    let n = 5;
    box.classList.add('is-open'); cnt.textContent = n;
    const t = setInterval(() => {
      n--; cnt.textContent = n;
      if (n <= 0) { clearInterval(t); box.classList.remove('is-open'); api.onEstop?.(); }
    }, 1000);
    $('.js-abort').onclick = () => { clearInterval(t); box.classList.remove('is-open'); };
  }

  return api;
}

/* ============================================================
   Lista de alarmas
   ============================================================ */
export function renderAlarms(host, alarms, onAck) {
  if (!host._init) {
    host.innerHTML = `<div class="alarms"><div class="alarms__list" style="flex:1;overflow:hidden;display:flex;flex-direction:column;gap:6px"></div></div>`;
    host._list = host.querySelector('.alarms__list');
    host._init = true;
  }
  const list = host._list;
  if (!alarms.length) {
    list.innerHTML = `<div class="alarms__empty">SIN ALARMAS ACTIVAS</div>`;
    return;
  }
  const sig = alarms.map((a) => a.no + a.acked).join('|');
  if (list._sig === sig) return;
  list._sig = sig;
  list.innerHTML = alarms.slice(0, 6).map((a) => {
    const d = new Date(a.ts);
    const hh = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
    return `<div class="alarm-row ${a.acked ? 'is-acked' : 'is-new'}" data-prio="${a.prio}" data-id="${a.id}">
      <span class="alarm-row__no">${a.no}</span>
      <span class="alarm-row__t">${hh}</span>
      <span class="alarm-row__m">${a.msg}</span>
      <span class="alarm-row__no">${a.tag ?? ''}</span>
    </div>`;
  }).join('');
  list.querySelectorAll('.alarm-row').forEach((r) =>
    r.addEventListener('click', () => onAck?.(r.dataset.id)));
}

/** Atajo: escribe un valor con su estado en un nodo con [data-tag]. */
export function bindReadouts(root, tags) {
  root.querySelectorAll('[data-tag]').forEach((el) => {
    const t = tags[el.dataset.tag];
    if (!t) return;
    el.dataset.s = t.s; el.dataset.q = t.q;
    const v = el.querySelector('.readout__v') ?? el;
    v.textContent = typeof t.v === 'number' ? fmt(t.v, Number(el.dataset.dec ?? 1)) : t.v;
  });
}

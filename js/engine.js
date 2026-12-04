/*
 * Lysy — motor do protótipo
 * ---------------------------------------------------------------------------
 * Interpreta a prototipagem exportada do Figma (arquivo data/app.js) sobre as
 * telas SVG exportadas 1:1 (screens/<tema>/<frame>.svg) e os componentes
 * (comps/<tema>/<variante>.svg). Nada é redesenhado: o motor apenas mostra,
 * esconde, troca variantes e anima as camadas exatamente como no Figma.
 *
 * Suporta: ON_CLICK, ON_PRESS, MOUSE_DOWN/UP, AFTER_TIMEOUT, teclado;
 * NAVIGATE, OVERLAY, SWAP, BACK, CLOSE, CHANGE_TO, SET_VARIABLE, CONDITIONAL;
 * transições INSTANT, DISSOLVE, MOVE_IN/OUT, PUSH, SLIDE_IN/OUT, SMART_ANIMATE
 * com curvas cúbicas e de mola; variáveis ligadas a visibilidade, texto,
 * largura e propriedades de variantes; rolagem; tema claro/escuro.
 */
(() => {
  'use strict';
  const D = window.LYSY_DATA;
  const NS = 'http://www.w3.org/2000/svg';
  const W = 430, H = 932;
  const esc = s => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'));
  const qa = (r, s) => Array.from(r.querySelectorAll(s));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ======================================================================= variáveis
  const V = {}, VN = {};
  for (const [id, [n, , v]] of Object.entries(D.vars)) { V[id] = v; VN[n] = id; }
  const FOCUS = VN.focus;

  function truthy(v) { return v === true || (v !== false && v !== '' && v !== 0 && v !== null && v !== undefined && v !== 'false'); }
  function eq(a, b) { return a === b || (typeof a !== typeof b && String(a) === String(b)); }
  function ev(e) {
    if (Array.isArray(e)) {
      const [f, ...a] = e;
      switch (f) {
        case 'EQUALS': return eq(ev(a[0]), ev(a[1]));
        case 'NOT_EQUALS': return !eq(ev(a[0]), ev(a[1]));
        case 'NOT': return !truthy(ev(a[0]));
        case 'AND': return a.every(x => truthy(ev(x)));
        case 'OR': return a.some(x => truthy(ev(x)));
        case 'ADDITION': {
          const vs = a.map(ev);
          return vs.some(v => typeof v === 'string') ? vs.map(v => String(v ?? '')).join('') : vs.reduce((s, v) => s + Number(v), 0);
        }
        case 'SUBTRACTION': return Number(ev(a[0])) - Number(ev(a[1]));
        case 'MULTIPLICATION': return Number(ev(a[0])) * Number(ev(a[1]));
        case 'DIVISION': return Number(ev(a[0])) / Number(ev(a[1]));
        case 'GREATER_THAN': return Number(ev(a[0])) > Number(ev(a[1]));
        case 'GREATER_THAN_OR_EQUAL': return Number(ev(a[0])) >= Number(ev(a[1]));
        case 'LESS_THAN': return Number(ev(a[0])) < Number(ev(a[1]));
        case 'LESS_THAN_OR_EQUAL': return Number(ev(a[0])) <= Number(ev(a[1]));
        default: console.warn('expressão desconhecida', f); return null;
      }
    }
    if (typeof e === 'string' && e[0] === '$' && /^\$\d+:\d+$/.test(e)) return V[e.slice(1)] ?? '';
    return e;
  }
  let refreshQueued = false;
  function setV(id, val) {
    if (V[id] === val) return;
    V[id] = val;
    if (id === FOCUS) syncFocus();
    if (!refreshQueued) { refreshQueued = true; queueMicrotask(() => { refreshQueued = false; refreshAll(); }); }
  }

  // ======================================================================= índices
  const RX = {}, BOX = {}, NAMES = {};
  for (const [fid, R] of Object.entries(D.rd)) {
    const rx = RX[fid] = {}, bx = BOX[fid] = {}, nm = NAMES[fid] = {};
    for (const r of R.r || []) {
      if (!Array.isArray(r)) continue;
      bx[r[0]] = r[3]; nm[r[0]] = r[1];
      if (Array.isArray(r[4])) (rx[r[0]] = rx[r[0]] || []).push(...r[4]);
      else (rx[r[0]] = rx[r[0]] || []).push([['SPECIAL', r[4]], []]);
    }
    for (const b of R.b || []) { if (!bx[b[0]]) bx[b[0]] = b[3]; nm[b[0]] = nm[b[0]] || b[1]; }
  }
  const CHAIN = {};
  for (const [from, t, to, tr] of D.chains) if (!CHAIN[from]) CHAIN[from] = [t, to, tr];
  const COUNTDOWN_NODES = new Set(Object.values(D.special.countdown).map(c => c.node));
  const varOfSet = {};
  for (const [sid, st] of Object.entries(D.sets)) for (const vid of Object.keys(st.v)) varOfSet[vid] = sid;

  // ======================================================================= curvas
  const EASE = {
    LINEAR: 'linear', EASE_IN: 'cubic-bezier(0.42,0,1,1)', EASE_OUT: 'cubic-bezier(0,0,0.58,1)',
    EASE_IN_AND_OUT: 'cubic-bezier(0.42,0,0.58,1)', EASE_IN_BACK: 'cubic-bezier(0.3,-0.05,0.7,-0.5)',
    EASE_OUT_BACK: 'cubic-bezier(0.45,1.45,0.8,1)', EASE_IN_AND_OUT_BACK: 'cubic-bezier(0.68,-0.6,0.32,1.6)'
  };
  const SPRING = { GENTLE: [1, 100, 15], QUICK: [1, 300, 20], BOUNCY: [1, 600, 15], SLOW: [1, 80, 20] };
  const springCache = {};
  function springCss(m, k, c) {
    const key = m + ',' + k + ',' + c;
    if (springCache[key]) return springCache[key];
    const w0 = Math.sqrt(k / m), z = c / (2 * Math.sqrt(k * m));
    const f = t => {
      if (z < 1) { const wd = w0 * Math.sqrt(1 - z * z); return 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + (z * w0 / wd) * Math.sin(wd * t)); }
      return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
    };
    let T = 0.05;
    for (let t = 0; t < 10; t += 0.005) if (Math.abs(f(t) - 1) > 0.002) T = t + 0.005;
    const pts = [];
    for (let i = 0; i <= 80; i++) pts.push(f(i / 80 * T).toFixed(4));
    pts[pts.length - 1] = '1';
    return (springCache[key] = 'linear(' + pts.join(',') + ')');
  }
  function easeCss(e) {
    if (!e) return 'linear';
    if (Array.isArray(e)) {
      if (e[0] === 'cb') return `cubic-bezier(${e[1]},${e[2]},${e[3]},${e[4]})`;
      if (e[0] === 'sp') return springCss(e[1], e[2], e[3]);
    }
    if (EASE[e]) return EASE[e];
    if (SPRING[e]) return springCss(...SPRING[e]);
    return 'ease';
  }
  // transição: [tipo, direção, matchLayers, duração(s), curva]
  const T_DUR = t => (t && t[0] !== 'INSTANT' ? Math.max(0, +t[3] || 0) : 0);

  function anim(el, frames, dur, easing, delay = 0) {
    if (!el) return Promise.resolve();
    const last = frames[frames.length - 1];
    if (!(dur > 0)) { applyStyle(el, last); return Promise.resolve(); }
    let a;
    try { a = el.animate(frames, { duration: dur * 1000, easing: easing || 'linear', fill: 'both', delay: delay * 1000 }); }
    catch (err) { a = el.animate(frames, { duration: dur * 1000, easing: 'ease', fill: 'both', delay: delay * 1000 }); }
    (el._anims = el._anims || []).push(a);
    return a.finished.then(() => { applyStyle(el, last); a.cancel(); }, () => {});
  }
  function applyStyle(el, f) { for (const k in f) if (k !== 'offset' && k !== 'easing' && k !== 'composite') el.style[k] = f[k]; }
  function stopAnims(el) { if (el && el._anims) { el._anims.forEach(a => { try { a.finish(); } catch (e) {} }); el._anims = []; } }

  // ======================================================================= carregamento
  const txtCache = new Map();
  function getText(url) {
    if (!txtCache.has(url)) txtCache.set(url, fetch(url).then(r => (r.ok ? r.text() : null)).catch(() => null));
    return txtCache.get(url);
  }
  function parseSvg(text) {
    const doc = new DOMParser().parseFromString(text.replaceAll('../../img/', 'img/'), 'image/svg+xml');
    return document.importNode(doc.documentElement, true);
  }
  const fileId = id => id.replace(':', '-');
  // versão publicada (Artifact): componentes agrupados em um arquivo por tema, mesmo conteúdo SVG
  const bundles = {};
  async function compFromBundle(theme, vid) {
    if (!bundles[theme]) bundles[theme] = fetch(`comps/${theme}.json`).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
    const b = await bundles[theme];
    return b[fileId(vid)] || null;
  }
  const HAVE = { dark: new Set(D.have.dark), light: new Set(D.have.light) };
  async function compSvg(theme, vid) {
    if (D.vinfo[vid] && D.vinfo[vid].s !== vid && !HAVE[theme].has(vid)) return null; // variante sem camadas visíveis
    const t = window.LYSY_BUNDLED ? await compFromBundle(theme, vid) : await getText(`comps/${theme}/${fileId(vid)}.svg`);
    if (!t) return null;
    return parseSvg(t);
  }
  /** Insere uma variante/componente como <svg> aninhado na posição (x,y) da tela. */
  async function compNode(theme, vid, x, y, w, h) {
    const src = await compSvg(theme, vid);
    const n = document.createElementNS(NS, 'svg');
    n.setAttribute('x', x); n.setAttribute('y', y);
    const vi = D.vinfo[vid];
    n.setAttribute('width', w ?? (vi ? vi.w : 0)); n.setAttribute('height', h ?? (vi ? vi.h : 0));
    n.setAttribute('overflow', 'visible');
    n.setAttribute('class', 'comp');
    if (src) {
      n.setAttribute('viewBox', src.getAttribute('viewBox'));
      if (!w) { n.setAttribute('width', src.getAttribute('width')); n.setAttribute('height', src.getAttribute('height')); }
      while (src.firstChild) n.appendChild(src.firstChild);
    }
    return n;
  }

  // ======================================================================= texto
  const WEIGHT = { Thin: 100, 'Extra Light': 200, ExtraLight: 200, Light: 300, Regular: 400, Medium: 500, 'Semi Bold': 600, SemiBold: 600, Bold: 700, 'Extra Bold': 800, ExtraBold: 800, Black: 900 };
  const ASC = 0.96875, LH = 1.2109375;
  const TD = { f: [{ t: 'S', c: '#0f1628', a: 1 }], tx: { ch: '', fs: 15, fn: ['Inter', 'Medium'], lh: 'A', ls: ['P', 0], ta: 'LEFT', tv: 'TOP', ar: 'HEIGHT' } };
  const measureCtx = document.createElement('canvas').getContext('2d');
  function measure(str, fs, fw, ls) {
    measureCtx.font = `${fw} ${fs}px Inter`;
    return measureCtx.measureText(str).width + Math.max(0, str.length - 1) * ls;
  }
  function paint(fills) {
    const p = (fills || []).find(f => f && f.t === 'S');
    return p ? [p.c, p.a ?? 1] : ['none', 1];
  }
  function wrapLines(str, w, fs, fw, ls) {
    const out = [];
    for (const para of String(str).split('\n')) {
      const words = para.split(' ');
      let line = '';
      for (const wd of words) {
        const t = line ? line + ' ' + wd : wd;
        if (line && measure(t, fs, fw, ls) > w + 0.5) { out.push(line); line = wd; } else line = t;
      }
      out.push(line);
    }
    return out;
  }
  /** Desenha texto "vivo" (Inter) seguindo o estilo exportado do Figma. */
  function drawText(textEl, spec, value) {
    const tx = spec.tx, fs = tx.fs, fw = WEIGHT[tx.fn[1]] || 400;
    const ls = tx.ls && tx.ls[0] === 'P' ? (tx.ls[1] / 100) * fs : (tx.ls ? tx.ls[1] : 0);
    const lh = tx.lh === 'A' || !tx.lh ? LH * fs : (Array.isArray(tx.lh) ? (tx.lh[0] === 'P' ? tx.lh[1] / 100 * fs : tx.lh[1]) : tx.lh);
    const x = spec.m[4], y = spec.m[5], w = spec.w;
    let lines;
    if (tx.ar === 'HEIGHT' || tx.ar === 'NONE') lines = wrapLines(value, w, fs, fw, ls);
    else lines = String(value).split('\n');
    if (tx.ar === 'TRUNCATE') {
      let s = lines.join(' ');
      if (measure(s, fs, fw, ls) > w) { while (s && measure(s + '…', fs, fw, ls) > w) s = s.slice(0, -1); s += '…'; }
      lines = [s];
    }
    while (textEl.firstChild) textEl.removeChild(textEl.firstChild);
    textEl.setAttribute('font-family', 'Inter, sans-serif');
    textEl.setAttribute('font-weight', fw);
    textEl.setAttribute('font-size', fs);
    if (ls) textEl.setAttribute('letter-spacing', ls);
    textEl.style.fontKerning = 'normal';
    let ax = x, anchor = 'start';
    if (spec.anchor === 'C') { anchor = 'middle'; ax = x + (w || 0) / 2; }
    else if (tx.ta === 'CENTER') { anchor = 'middle'; ax = x + w / 2; }
    else if (tx.ta === 'RIGHT') { anchor = 'end'; ax = x + w; }
    textEl.setAttribute('text-anchor', anchor);
    lines.forEach((ln, i) => {
      const ts = document.createElementNS(NS, 'tspan');
      ts.setAttribute('x', ax);
      ts.setAttribute('y', y + i * lh + (lh - LH * fs) / 2 + ASC * fs);
      ts.textContent = ln;
      textEl.appendChild(ts);
    });
  }

  // ======================================================================= utilidades DOM
  function el(tag, attrs) {
    const e = document.createElementNS(NS, tag);
    if (attrs) for (const k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
    return e;
  }
  /** Garante que o nó é um <g> sem atributo transform (para receber transformações CSS). */
  function ensureG(n) {
    if (!n) return n;
    if (n.tagName === 'g' && !n.hasAttribute('transform')) return n;
    const g = el('g');
    for (const a of ['data-id', 'data-n', 'data-raw']) if (n.hasAttribute(a)) { g.setAttribute(a, n.getAttribute(a)); if (a !== 'data-n') n.removeAttribute(a); }
    n.parentNode.insertBefore(g, n);
    g.appendChild(n);
    return g;
  }
  function setVisible(n, on) { if (n) n.style.display = on ? '' : 'none'; }

  // ======================================================================= palco
  let device, viewport, keyInput, toastEl;
  const S = { theme: 'dark', base: null, overlays: [], history: [], queue: Promise.resolve(), busyNav: false };

  function setupStage() {
    device = document.getElementById('device');
    viewport = document.getElementById('viewport');
    keyInput = document.getElementById('keyinput');
    const stage = document.getElementById('stage');
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const fit = () => {
      // PWA instalado ou tela de celular: ocupa a área útil (abaixo da barra de status); no computador, moldura em tamanho real
      const full = !!window.LYSY_PWA && ((window.matchMedia && matchMedia('(display-mode: standalone)').matches) || Math.min(window.innerWidth, window.innerHeight) < 600);
      device.classList.toggle('full', full);
      if (stage) stage.classList.toggle('full', full);
      let aw = window.innerWidth, ah = window.innerHeight;
      if (full && stage) {
        // Celular: o quadro do Figma (430×932) ocupa a tela inteira, do topo (sob a barra de status, como no Figma)
        // até a borda de baixo. No iPhone instalado, a área de layout é menor que a tela, então usa a altura real da tela.
        const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
        const screenH = ios && standalone ? (window.innerWidth < window.innerHeight ? Math.max(screen.height, screen.width) : Math.min(screen.height, screen.width)) : 0;
        ah = Math.max(window.innerHeight, document.documentElement.clientHeight, screenH);
        aw = window.innerWidth;
        stage.style.height = ah + 'px';
      } else if (stage) stage.style.height = '';
      const k = full ? Math.min(aw / W, ah / H) : Math.min(aw / W, ah / H, 1);
      if ('zoom' in device.style && !ios) { device.style.zoom = String(k); device.style.transform = ''; }
      else { device.style.zoom = ''; device.style.transformOrigin = full ? 'top center' : 'center'; device.style.transform = `scale(${k})`; }
    };
    window.addEventListener('resize', fit);
    fit();
    window.addEventListener('keydown', onKeyDown, true);
    keyInput.addEventListener('input', onInput);
    keyInput.addEventListener('focus', () => setTimeout(keyboardAdjust, 350));
    keyInput.addEventListener('blur', () => setTimeout(keyboardAdjust, 50));
  }

  // ======================================================================= telas
  let screenSeq = 0;
  async function makeScreen(fid, theme) {
    const fr = D.frames[fid];
    let svg;
    if (fr && fr.synth) svg = await makeSynth(fid, theme);
    else {
      const t = await getText(`screens/${theme}/${fileId(fid)}.svg`);
      if (!t) throw new Error('tela não encontrada: ' + fid);
      svg = parseSvg(t);
    }
    const div = document.createElement('div');
    div.className = 'screen';
    div.appendChild(svg);
    const s = { fid, theme, el: div, svg, timers: [], inst: {}, texts: {}, rbind: [], shift: {}, alive: true, seq: ++screenSeq };
    s.box = BOX[fid] || {};
    s.R = D.rd[fid] || { r: [], b: [] };
    await prepare(s);
    return s;
  }
  /** Gaveta "entrando"/"saindo": mesma gaveta com o painel fora da tela (x = 430) e o fundo transparente. */
  async function makeSynth(fid, theme) {
    const t = await getText(`screens/${theme}/${fileId('1662:21665')}.svg`);
    const svg = parseSvg(t);
    const root = svg.querySelector('[data-id="1662:21665"]');
    if (root) root.setAttribute('data-id', fid);
    const panel = ensureG(svg.querySelector('[data-id="1662:21667"]'));
    if (panel) panel.style.transform = 'translate(330px,0px)';
    const dim = ensureG(svg.querySelector('[data-id="1662:21666"]'));
    if (dim) dim.style.opacity = '0';
    return svg;
  }

  function nodeEl(s, id) { return s.svg.querySelector(`[data-id="${esc(id)}"]`); }

  async function prepare(s) {
    s.defs = s.svg.querySelector('defs') || s.svg.insertBefore(el('defs'), s.svg.firstChild);
    s.root = s.svg.querySelector('[data-id]') || s.svg;
    setupScroll(s);
    await composeAromaCards(s);
    await createHiddenNodes(s);
    createHotspots(s);
    addPlayIcon(s);
    await applyBindings(s, true);
    for (const inst of ['8014:5504', '8014:5666']) if (nodeEl(s, inst)) rebuildSoundCards(s, inst);
    // "Mais sons" fica parcialmente fora da área de rolagem exportada: desenha a variante inteira
    if (s.fid === '1662:16208' && nodeEl(s, '8014:5504')) await setVariant(s, '8014:5504', desiredVariant(s, '8014:5504') || D.instMc['8014:5504'], null, true);
  }

  // ---------------------------------------------------------------- botão play/pause do player
  // A instância do Figma só traz o ícone de pausa; o componente principal tem o ícone de play
  // ligado à variável m_paused. Ele é desenhado aqui com os mesmos vetores do componente.
  function addPlayIcon(s) {
    for (const id of ['1662:16276', '1662:16513']) {
      const n = nodeEl(s, id);
      const bb = s.box[id];
      if (!n || !bb) continue;
      const g = ensureG(n);
      const pause = g.querySelector('path[stroke]');
      const color = pause ? pause.getAttribute('stroke') : '#0F1628';
      const icon = el('g', { 'data-n': 'icon/play' });
      icon.appendChild(el('path', { d: 'M0 0L11 7.5L0 15L0 0Z', transform: `translate(${bb[0] + 24.5} ${bb[1] + 20.5})`, stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }));
      g.appendChild(icon);
      s.rbind.push({ g: icon, b: { visible: '1377:2609' }, id: null });
    }
  }

  // ---------------------------------------------------------------- textos com largura automática (auto layout)
  // Tag da sessão: [Título][8px][seta]; nome da sessão: [Nome][6px][lápis], alinhados à esquerda.
  function hugLayout(s) {
    for (const b of s.R.b || []) {
      const ch = b[5] && b[5].characters;
      if (!(ch === '1469:3972' && b[1] === 'Título') && !(ch === '1274:203' && b[1] === 'Nome')) continue;
      const pos = D.pos[b[0]];
      const fid = pos && pos[1][0];
      const t = nodeEl(s, b[0]), f = fid && nodeEl(s, fid);
      if (!t || !f) continue;
      const T = t._text;
      const vis = T && T.te.style.display !== 'none' ? T.te : (T && T.outline ? T.outline[0] : t);
      let bx;
      try { bx = vis.getBBox(); } catch (e) { continue; }
      if (!bx || (!bx.width && String(V[ch] || '') !== '')) continue;
      const left = b[1] === 'Nome' ? 18 : b[3][0];
      const width = bx.width ? bx.x + bx.width - left : 0;
      const fg = ensureG(f);
      if (fg._ox === undefined) { const fb = fg.getBBox(); if (!fb.width) continue; fg._ox = fb.x; }
      const gap = b[1] === 'Nome' ? 6 : 8;
      const dx = left + width + gap - fg._ox;
      fg.style.transform = `translate(${dx}px,0px)`;
      fg._pressBase = fg.style.transform;
    }
  }

  function hugTag(s) {
    const tid = 'I3573:2294;1662:23226';
    const tag = nodeEl(s, '3573:2294'), t = nodeEl(s, tid);
    if (!tag || !t || !t._text) return;
    const outline = qa(tag, 'path[data-n="Rótulo"]').filter(e => !t.contains(e));
    const val = String(V['3573:2281'] ?? '');
    const initial = t._text.spec.tx ? t._text.spec.tx.ch : '';
    const custom = val !== initial;
    outline.forEach(o => (o.style.display = custom ? 'none' : ''));
    t.style.display = custom ? '' : 'none';
    let w = 62;
    if (custom) { const tx = t._text.spec.tx || {}; w = measure(val, tx.fs || 13, WEIGHT[(tx.fn || [])[1]] || 500, 0); }
    qa(tag, ':scope > rect, :scope > .vc rect').forEach(r => { if (r.getAttribute('rx')) r.setAttribute('width', String(Math.round((w + 26 - 1) * 100) / 100)); });
  }

  // ---------------------------------------------------------------- rolagem
  function setupScroll(s) {
    const sc = D.extra.scrollers[s.fid];
    if (!sc) return;
    const n = nodeEl(s, sc.id);
    if (!n) return;
    const clip = n.hasAttribute('clip-path') ? n : (n.querySelector('[clip-path]') || n);
    const c = el('g', { class: 'scroll-c' });
    while (clip.firstChild) c.appendChild(clip.firstChild);
    clip.appendChild(c);
    s.scroll = { g: c, y: 0, max: Math.max(0, sc.ch - sc.h), box: sc };
    if (s.fid === '1662:16585') {
      const note = D.extra.aromaNote;
      const t = el('text');
      drawText(t, { m: [1, 0, 0, 1, note.x, note.y], w: note.w, tx: { fs: note.fs, fn: ['Inter', 'Medium'], lh: 'A', ls: ['P', 0], ta: 'CENTER', ar: 'HEIGHT' } }, note.ch);
      t.setAttribute('fill', note.fill[s.theme]);
      c.appendChild(t);
    }
  }
  function scrollTo(s, y) {
    if (!s.scroll) return;
    s.scroll.y = Math.max(0, Math.min(s.scroll.max, y));
    s.scroll.g.style.transform = `translate(0px,${-s.scroll.y}px)`;
  }
  function inScroller(s, clientX, clientY) {
    if (!s.scroll) return false;
    const r = s.svg.getBoundingClientRect(), k = r.width / W;
    const x = (clientX - r.left) / k, y = (clientY - r.top) / k, b = s.scroll.box;
    return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  }

  // ---------------------------------------------------------------- cards de aroma (linhas 3-4)
  async function composeAromaCards(s) {
    if (s.fid !== '1662:16585') return;
    const A = D.extra.aromaCards;
    for (const c of A.cards) {
      const tpl = nodeEl(s, c.tpl);
      if (!tpl) continue;
      const old = nodeEl(s, c.id);
      const clone = tpl.cloneNode(true);
      clone.setAttribute('data-id', c.id);
      qa(clone, '[data-id]').forEach(e => e.removeAttribute('data-id'));
      const box = s.box[c.tpl] || [18, 260, 190.5, 237];
      const cx = box[0], cy = box[1] + c.dy;
      // ilustração
      const ill = clone.querySelector('[data-n="Ilustração"]');
      if (ill) {
        while (ill.firstChild) ill.removeChild(ill.firstChild);
        const n = await compNode(s.theme, c.illu[s.theme].replace('-', ':'), box[0] + 10, box[1] + 10, 170.5, 84);
        ill.appendChild(n);
      }
      // textos: título + caixas (mesmas posições do card-modelo)
      const texts = qa(clone, 'path[data-n="Texto"]');
      const fills = texts.map(t => [t.getAttribute('fill'), t.getAttribute('fill-opacity')]);
      texts.forEach(t => t.setAttribute('display', 'none'));
      A.text.forEach((ts, i) => {
        const t = el('text');
        drawText(t, { m: [1, 0, 0, 1, box[0] + ts.x, box[1] + ts.y], w: ts.w || 170, tx: { fs: ts.fs, fn: ['Inter', ts.fw === 600 ? 'Semi Bold' : 'Medium'], lh: 'A', ls: ['P', 0], ta: 'LEFT', ar: 'WIDTH_AND_HEIGHT' } }, c.t[i]);
        if (fills[i]) { t.setAttribute('fill', fills[i][0] || '#fff'); if (fills[i][1]) t.setAttribute('fill-opacity', fills[i][1]); }
        (texts[i] ? texts[i].parentNode : clone).appendChild(t);
      });
      const wrap = el('g', { 'data-id': c.id, 'data-n': 'Card de aroma' });
      clone.removeAttribute('data-id');
      wrap.appendChild(clone);
      wrap.style.transform = `translate(0px,${c.dy}px)`;
      // card é inserido na mesma linha da grade (logo após o card-modelo da linha seguinte)
      const holder = el('g', { 'data-id': c.id + '#h' });
      holder.appendChild(wrap);
      if (old) { old.parentNode.insertBefore(holder, old); old.remove(); }
      else tpl.parentNode.appendChild(holder);
      // posição real do card para as interações
      s.box[c.id] = [box[0], box[1], box[2], box[3]]; s.aromaShift = s.aromaShift || {}; s.aromaShift[c.id] = c.dy;
      const inner = holder.firstChild;
      inner.removeAttribute('style');
      inner.style.transform = `translate(0px,${c.dy}px)`;
    }
  }

  // ---------------------------------------------------------------- nós ocultos / dinâmicos
  function paintFor(s, id, rn, idx) {
    const lp = s.theme === 'light' ? D.lightPaints[id] : null;
    let f = rn.f, st = rn.s, mc = rn.mc;
    if (lp) {
      const o = idx === undefined ? lp : (lp.c && lp.c[idx]) || {};
      if (o.f) f = o.f; if (o.s) st = o.s; if (o.stroke) st = [{ t: 'S', c: o.stroke, a: 1 }];
    }
    return { f, s: st, mc };
  }
  async function buildRN(s, rn, id, idx) {
    const g = el('g', { 'data-n': rn.n });
    if (id) g.setAttribute('data-id', id);
    const x = rn.m[4], y = rn.m[5], w = rn.w, h = rn.h;
    const p = paintFor(s, id || s._rnParent, rn, idx);
    if (rn.v === 0) g.style.display = 'none';
    const t = rn.t;
    if (t === 'TEXT') {
      let spec = rn.TD ? Object.assign({}, TD, { m: rn.m, w, h, anchor: rn.anchor }) : Object.assign({}, rn, { f: p.f });
      if (rn.n === 'Nome' && rn.anchor === 'C') spec = Object.assign({}, spec, { anchor: undefined, m: [1, 0, 0, 1, 18, 224.5] });
      if (rn.TD && s.theme === 'light' && D.lightPaints[id] && D.lightPaints[id].f) spec.f = D.lightPaints[id].f;
      const te = el('text');
      const [c, a] = paint(spec.f || TD.f);
      te.setAttribute('fill', c); if (a !== 1) te.setAttribute('fill-opacity', a);
      drawText(te, spec, rn.tx ? rn.tx.ch : '');
      g.appendChild(te);
      g._text = { spec, te };
    } else if (t === 'RECTANGLE' || t === 'FRAME' || t === 'VECTOR') {
      if (rn.fg) {
        for (const [, d] of rn.fg) {
          const pth = el('path', { d, transform: `translate(${x} ${y})` });
          const [c, a] = paint(p.f); pth.setAttribute('fill', c); if (a !== 1) pth.setAttribute('fill-opacity', a);
          g.appendChild(pth);
        }
      } else if ((p.f && p.f.length) || (p.s && p.s.length)) {
        const [fc, fa] = paint(p.f);
        const sw = rn.sw || 0;
        const ins = rn.sa === 'INSIDE' ? sw / 2 : rn.sa === 'OUTSIDE' ? -sw / 2 : 0;
        const r = el('rect', { x: x + ins, y: y + ins, width: Math.max(0, w - 2 * ins), height: Math.max(0, h - 2 * ins), rx: rn.r ? Math.max(0, rn.r - ins) : undefined, fill: fc });
        if (fa !== 1) r.setAttribute('fill-opacity', fa);
        if (p.s && p.s.length && sw) { const [sc, sa] = paint(p.s); r.setAttribute('stroke', sc); r.setAttribute('stroke-width', sw); if (sa !== 1) r.setAttribute('stroke-opacity', sa); }
        g.appendChild(r);
      }
      if (rn.c) {
        let target = g;
        if (rn.cl) {
          const cid = 'rnclip' + (++clipSeq);
          const cp = el('clipPath', { id: cid });
          cp.appendChild(el('rect', { x, y, width: w, height: h, rx: rn.r || undefined }));
          s.defs.appendChild(cp);
          target = el('g', { 'clip-path': `url(#${cid})` });
          g.appendChild(target);
        }
        let i = 0;
        for (const c of rn.c) {
          const cid = childId(s, c);
          s._rnParent = id || s._rnParent;
          target.appendChild(await buildRN(s, c, cid, i++));
        }
      }
    } else if (t === 'INSTANCE' && (p.mc || rn.mc)) {
      g.appendChild(await compNode(s.theme, LABEL_MC[id] || rn.mc, x, y, w, h));
      if (id) s.inst[id] = rn.mc;
    } else if (t === 'ICON_EYE') {
      for (const [d, ox, oy] of D.eye.paths) g.appendChild(el('path', { d, transform: `translate(${rn.m[4] + ox} ${rn.m[5] + oy})`, stroke: s.theme === 'light' ? (D.lightPaints[s._rnParent] && D.lightPaints[s._rnParent].c ? D.lightPaints[s._rnParent].c[0].stroke : rn.stroke) : rn.stroke, 'stroke-width': D.eye.sw, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }));
    }
    if (rn.b && Object.keys(rn.b).length) s.rbind.push({ g, b: rn.b, id });
    return g;
  }
  let clipSeq = 0;
  // Instâncias ocultas cuja sobreposição de texto o Figma não expõe: "Botão primário (Iniciar)" da pausa
  // é o mesmo botão do componente 1662:23631 com o rótulo "Iniciar" (idêntico ao componente 1662:23471).
  const LABEL_MC = { '1662:15856': '1662:23471' };
  function childId(s, c) {
    // filhos de nós renderizados não têm id: casa pelo nome + posição com as reações da tela
    const rx = s.R.r || [];
    for (const r of rx) {
      if (Array.isArray(r) && r[1] === c.n && Math.abs(r[3][0] - c.m[4]) < 1.5 && Math.abs(r[3][1] - c.m[5]) < 1.5) return r[0];
    }
    for (const b of s.R.b || []) if (b[1] === c.n && Math.abs(b[3][0] - c.m[4]) < 1.5 && Math.abs(b[3][1] - c.m[5]) < 1.5) return b[0];
    return null;
  }
  function insertAt(s, id, node) {
    let pid = id, parentEl = null, before = null;
    for (let guard = 0; guard < 12 && pid; guard++) {
      const pos = D.pos[pid];
      if (!pos) break;
      const [par, sibs] = pos;
      if (!before) for (const sid of sibs) { const e = nodeEl(s, sid); if (e) { before = e; break; } }
      parentEl = par ? nodeEl(s, par) : null;
      if (parentEl || before) break;
      pid = par;
    }
    if (before && before.parentNode) before.parentNode.insertBefore(node, before);
    else if (parentEl) {
      const clip = Array.from(parentEl.children).find(c => c.hasAttribute('clip-path') && !c.hasAttribute('data-n'));
      ((parentEl === s.root && clip) ? clip : (clip && parentEl.children.length === 1 ? clip : parentEl)).appendChild(node);
    } else (s.root.querySelector('g[clip-path]') || s.root).appendChild(node);
  }
  async function createHiddenNodes(s) {
    const ids = new Set();
    for (const b of s.R.b || []) ids.add(b[0]);
    for (const r of s.R.r || []) if (Array.isArray(r)) ids.add(r[0]);
    for (const id of ids) {
      if (id === s.fid || nodeEl(s, id)) continue;
      const rn = D.render[id];
      if (rn) {
        if (id.startsWith('I')) {
          const inst = id.slice(1).split(';')[0];
          const ie = nodeEl(s, inst);
          if (!ie) continue;
          const g = await buildRN(s, rn, id);
          ensureG(ie).appendChild(g);
          continue;
        }
        s._rnParent = id;
        const g = await buildRN(s, rn, id);
        insertAt(s, id, g);
      }
    }
    // camadas internas de instâncias (id "I<instância>;<camada>"): localiza pelo nome dentro da instância
    for (const b of s.R.b || []) {
      if (!b[0].startsWith('I') || nodeEl(s, b[0])) continue;
      const ie = nodeEl(s, b[0].slice(1).split(';')[0]);
      if (!ie) continue;
      const hit = qa(ie, '[data-n]').find(e => e.getAttribute('data-n') === b[1] && !e.hasAttribute('data-id'));
      if (hit) ensureG(hit).setAttribute('data-id', b[0]);
    }
    // textos ligados a variáveis que estão no SVG como contornos: prepara o texto "vivo"
    for (const b of s.R.b || []) {
      if (!b[5] || !b[5].characters) continue;
      const n = nodeEl(s, b[0]);
      if (!n || n._textReady) continue;
      const g = ensureG(n);
      g._textReady = true;
      if (g._text) continue;
      const rn = D.render[b[0]];
      const bb = b[3];
      const spec = rn ? (rn.TD ? Object.assign({}, TD, { m: rn.m, w: rn.w, h: rn.h }) : rn) : Object.assign({}, TD, { m: [1, 0, 0, 1, bb[0], bb[1]], w: bb[2], h: bb[3] });
      const te = el('text');
      let fill = paint(spec.f || TD.f);
      if (s.theme === 'light' && D.lightPaints[b[0]] && D.lightPaints[b[0]].f) fill = paint(D.lightPaints[b[0]].f);
      const glyph = g.querySelector('path[fill]');
      if (glyph && !rn) fill = [glyph.getAttribute('fill'), +(glyph.getAttribute('fill-opacity') || 1)];
      te.setAttribute('fill', fill[0]); if (fill[1] !== 1) te.setAttribute('fill-opacity', fill[1]);
      te.style.display = 'none';
      g.appendChild(te);
      g._text = { spec, te, outline: Array.from(g.children).filter(c => c !== te), initial: b[7] ?? (spec.tx ? spec.tx.ch : '') };
    }
  }

  // ---------------------------------------------------------------- áreas de toque
  const INTERACTIVE = new Set(['ON_CLICK', 'ON_PRESS', 'MOUSE_DOWN', 'MOUSE_UP', 'ON_DRAG', 'MOUSE_ENTER', 'MOUSE_LEAVE', 'ON_HOVER']);
  function createHotspots(s) {
    const rx = RX[s.fid] || {};
    for (const [id, list] of Object.entries(rx)) {
      if (!list.some(([t]) => INTERACTIVE.has(t[0]))) continue;
      const bb = s.box[id];
      if (!bb) continue;
      if (id === s.fid) {
        const r = el('rect', { class: 'hs', x: 0, y: 0, width: W, height: H, fill: 'transparent', 'data-hs': id });
        s.root.insertBefore(r, s.root.firstChild);
        continue;
      }
      let n = nodeEl(s, id);
      if (id.startsWith('I') && !n) {
        const inst = nodeEl(s, id.slice(1).split(';')[0]);
        if (!inst) continue;
        const r = el('rect', { class: 'hs', x: bb[0], y: bb[1], width: Math.max(bb[2], 1), height: Math.max(bb[3], 1), fill: 'transparent', 'data-hs': id });
        ensureG(inst).appendChild(r);
        continue;
      }
      if (!n) {
        n = el('g', { 'data-id': id, 'data-n': (NAMES[s.fid] || {})[id] || '' });
        insertAt(s, id, n);
      }
      const g = ensureG(n);
      const r = el('rect', { class: 'hs', x: bb[0], y: bb[1], width: Math.max(bb[2], 1), height: Math.max(bb[3], 1), fill: 'transparent', 'data-hs': id });
      g.insertBefore(r, g.firstChild);
    }
    for (const z of s.R.zones || []) {
      const [first, vid, x0, y, w, h, count] = z;
      const host = nodeEl(s, first) || nodeEl(s, (D.pos[first] || [])[0]) || s.root;
      for (let i = 0; i < count; i++) {
        const r = el('rect', { class: 'hs zone', x: x0 + i * w, y, width: w, height: h, fill: 'transparent', 'data-zone': vid, 'data-val': String(i) });
        (host.tagName === 'g' ? host : host.parentNode).appendChild(r);
      }
    }
  }

  // ======================================================================= ligações (bindings)
  function desiredVariant(s, id) {
    const b = (s.R.b || []).find(x => x[0] === id);
    if (!b || !b[6] || !Object.keys(b[6]).length) return null;
    const cur = s.inst[id] || D.instMc[id];
    const sid = varOfSet[cur];
    if (!sid) return null;
    const props = Object.assign({}, D.sets[sid].v[cur]);
    for (const [k, vid] of Object.entries(b[6])) props[k] = String(V[vid]);
    for (const [vid, p] of Object.entries(D.sets[sid].v)) {
      if (Object.keys(props).every(k => p[k] === props[k])) return vid;
    }
    return null;
  }
  function textController(s, g) { return g && g._text; }
  function setTextValue(s, g, value) {
    const T = textController(s, g);
    if (!T) return;
    value = value === undefined || value === null ? '' : String(value);
    if (T.outline) {
      const useOutline = value === String(T.initial ?? '');
      T.outline.forEach(o => (o.style.display = useOutline ? '' : 'none'));
      T.te.style.display = useOutline ? 'none' : '';
      if (!useOutline && T.te._v !== value) { drawText(T.te, T.spec, value); T.te._v = value; }
    } else if (T.te._v !== value) { drawText(T.te, T.spec, value); T.te._v = value; }
  }
  async function applyBindings(s, initial) {
    if (!s.alive) return;
    for (const b of s.R.b || []) {
      const [id, , , , , props, cprops] = b;
      const n = nodeEl(s, id);
      if (!n) continue;
      if (props && props.visible !== undefined) setVisible(n.tagName === 'g' ? n : ensureG(n), truthy(V[props.visible]));
      if (props && props.characters) setTextValue(s, n, V[props.characters]);
      if (props && props.width !== undefined) {
        const r = n.querySelector('rect');
        if (r) r.setAttribute('width', Math.max(0, +V[props.width] || 0));
      }
      if (cprops && Object.keys(cprops).length) {
        const want = desiredVariant(s, id);
        const cur = s.inst[id] || D.instMc[id];
        if (want && want !== cur) await setVariant(s, id, want, null);
      }
    }
    for (const rb of s.rbind) {
      if (!rb) continue;
      if (rb.b.visible !== undefined) setVisible(rb.g, truthy(V[rb.b.visible]));
      if (rb.b.characters) setTextValue(s, rb.g, V[rb.b.characters]);
      if (rb.b.width !== undefined) { const r = rb.g.querySelector('rect'); if (r) r.setAttribute('width', Math.max(0, +V[rb.b.width] || 0)); }
    }
    hugLayout(s);
    hugTag(s);
  }
  function refreshAll() {
    for (const s of liveScreens()) applyBindings(s);
  }
  function liveScreens() { return [S.base, ...S.overlays].filter(Boolean); }

  // ======================================================================= variantes
  const PAINT_ATTRS = ['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-width', 'opacity'];
  function keyMap(root, skip) {
    const map = new Map();
    const walk = (n, prefix) => {
      const counts = {};
      for (const c of n.children) {
        if (skip && skip(c)) continue;
        const nm = c.getAttribute('data-n') || ('#' + c.tagName);
        counts[nm] = (counts[nm] || 0) + 1;
        const k = prefix + '/' + nm + '[' + counts[nm] + ']';
        map.set(k, c);
        walk(c, k);
      }
    };
    walk(root, '');
    return map;
  }
  function variantBody(svgRoot) { return svgRoot ? (svgRoot.querySelector('[data-variant]') || svgRoot.querySelector('g')) : null; }
  function contentRoot(g) {
    // conteúdo atual da instância (exclui áreas de toque e textos auxiliares)
    return g;
  }
  const skipAux = c => c.classList && (c.classList.contains('hs') || c.classList.contains('aux'));

  async function setVariant(s, id, vid, trans, force) {
    let n = nodeEl(s, id);
    if (!n || !vid) return;
    const cur = s.inst[id] || D.instMc[id];
    if (cur === vid && !force) return;
    s.inst[id] = vid;
    const g = ensureG(n);
    const bb = s.box[id] || (D.render[id] ? [D.render[id].m[4], D.render[id].m[5], D.render[id].w, D.render[id].h] : null);
    const vi = D.vinfo[vid], vc = D.vinfo[cur];
    const orig = D.instMc[id];
    const vo = D.vinfo[orig];
    const stretched = bb && vo && (Math.abs(vo.w - bb[2]) > 0.8 || Math.abs(vo.h - bb[3]) > 0.8);
    const dur = T_DUR(trans), easing = trans ? easeCss(trans[4]) : 'linear';
    const smart = trans && trans[0] === 'SMART_ANIMATE' && dur > 0;
    const donor = stretched && vid !== orig ? findDonor(s, id, vid, bb) : null;
    if (stretched && vid === orig && s.orig && s.orig[id]) {
      await variantFromDonor(s, g, id, id, bb, dur, easing);
    } else if (donor) {
      await variantFromDonor(s, g, id, donor, bb, dur, easing);
    } else if (stretched && vc && vi) {
      await variantAttrs(s, g, cur, vid, dur, easing);
    } else if (bb && vi) {
      await variantReplace(s, g, id, cur, vid, bb, smart ? dur : 0, easing, trans && trans[0] === 'DISSOLVE' ? dur : 0);
    }
    scheduleChain(s, id, vid);
    if (D.vinfo[vid] && D.vinfo[vid].s === MS_SET) rebuildSoundCards(s, id);
  }

  // ---------------------------------------------------------------- "Mais sons": cards de cada categoria
  const MS_SET = '8010:762';
  const idNum = id => +id.split(':')[1];
  function soundsOf(cat) {
    return Object.entries(D.vinfo).filter(([, v]) => v.s === MS_SET && v.p.Categoria === cat && v.p.Selecionado !== 'Nenhum').sort((a, b) => idNum(a[0]) - idNum(b[0]));
  }
  function rebuildSoundCards(s, inst) {
    const n = nodeEl(s, inst);
    const bb = s.box[inst];
    if (!n || !bb) return;
    const g = ensureG(n);
    const cur = s.inst[inst] || D.instMc[inst];
    const vi = D.vinfo[cur];
    if (!vi || vi.s !== MS_SET) return;
    qa(g, '[data-hs]').forEach(r => { if (r.getAttribute('data-hs').startsWith('I' + inst + ';')) r.remove(); });
    s.dyn = s.dyn || {};
    const rx = RX[s.fid] || {};
    const pressL = (rx['I' + inst + ';8010:623'] || []).find(([t]) => t[0] === 'ON_PRESS');
    const pressR = (rx['I' + inst + ';8010:624'] || []).find(([t]) => t[0] === 'ON_PRESS');
    soundsOf(vi.p.Categoria).forEach(([wid, w], i) => {
      const id = 'I' + inst + ';card' + i;
      const x = bb[0] + (i % 2) * 202, y = bb[1] + 31 + Math.floor(i / 2) * 80;
      s.box[id] = [x, y, 192, 70];
      const name = w.p.Selecionado;
      const sets = [['S', '8030:2', name], ['S', '8009:5418', name]];
      const click = cur === wid ? sets : [['N', 'CHANGE_TO', wid, ['SMART_ANIMATE', 0, 0, 0.4, 'BOUNCY'], 0, null, inst], ...sets];
      const list = [[['ON_CLICK'], click]];
      const pr = i % 2 ? pressR : pressL;
      if (pr) list.unshift(pr);
      s.dyn[id] = list;
      g.appendChild(el('rect', { class: 'hs', x, y, width: 192, height: 70, fill: 'transparent', 'data-hs': id }));
    });
  }

  /**
   * Conteúdo de variante visível de uma instância. Se uma troca anterior ainda está animando,
   * o conteúdo antigo dela é removido na hora, para nunca haver dois estados sobrepostos.
   */
  function currentVc(g) {
    const all = qa(g, ':scope > .vc, :scope > .flip > .vc');
    if (!all.length) return null;
    const cur = all[all.length - 1];
    all.slice(0, -1).forEach(v => v.remove());
    cur.style.opacity = '';
    return cur;
  }
  /** Conteúdo original (antes de qualquer troca) de uma instância da tela. */
  function origContent(s, id) {
    s.orig = s.orig || {};
    if (s.orig[id]) return s.orig[id];
    const n = nodeEl(s, id);
    if (!n) return null;
    const g = el('g');
    for (const c of Array.from(n.children)) if (!skipAux(c)) g.appendChild(c.cloneNode(true));
    return (s.orig[id] = g);
  }
  function findDonor(s, id, vid, bb) {
    for (const [oid, box] of Object.entries(s.box)) {
      if (oid === id || !box) continue;
      if ((D.instMc[oid]) !== vid) continue;
      if (Math.abs(box[2] - bb[2]) > 0.6 || Math.abs(box[3] - bb[3]) > 0.6) continue;
      if (!nodeEl(s, oid)) continue;
      return oid;
    }
    return null;
  }
  async function variantFromDonor(s, g, id, donorId, bb, dur, easing) {
    // guarda os originais antes de modificar
    origContent(s, id); origContent(s, donorId);
    const src = s.orig[donorId].cloneNode(true);
    qa(src, '[data-id]').forEach(e => e.removeAttribute('data-id'));
    const dx = bb[0] - s.box[donorId][0], dy = bb[1] - s.box[donorId][1];
    const sid = varOfSet[D.instMc[id]];
    const tc = D.extra.textClone[sid];
    if (tc) {
      const own = qa(s.orig[id], '[data-n]').filter(e => tc.names.includes(e.getAttribute('data-n')) && e.tagName === 'path');
      const dn = qa(src, '[data-n]').filter(e => tc.names.includes(e.getAttribute('data-n')) && e.tagName === 'path');
      dn.forEach((d, i) => {
        const o = own[i];
        if (!o) return;
        const c = o.cloneNode(true);
        c.setAttribute('fill', d.getAttribute('fill') || c.getAttribute('fill'));
        if (d.getAttribute('fill-opacity')) c.setAttribute('fill-opacity', d.getAttribute('fill-opacity')); else c.removeAttribute('fill-opacity');
        const w = el('g', { transform: `translate(${-dx} ${-dy})` });
        w.appendChild(c);
        d.parentNode.replaceChild(w, d);
      });
    }
    const nc = el('g', { class: 'vc' });
    const inner = el('g', { transform: `translate(${dx} ${dy})` });
    for (const c of Array.from(src.childNodes)) inner.appendChild(c);
    nc.appendChild(inner);
    let old = currentVc(g);
    if (!old) {
      old = el('g', { class: 'vc' });
      const kids = Array.from(g.children).filter(c => !skipAux(c));
      g.insertBefore(old, kids[0] || null);
      kids.forEach(k => old.appendChild(k));
    }
    old.parentNode.insertBefore(nc, old.nextSibling);
    if (dur > 0) await Promise.all([tween(dur, easing, k => { nc.style.opacity = String(k); old.style.opacity = String(1 - k); })]);
    nc.style.opacity = '';
    old.remove();
  }
  async function variantAttrs(s, g, cur, vid, dur, easing) {
    const [a, b] = await Promise.all([compSvg(s.theme, cur), compSvg(s.theme, vid)]);
    if (!a || !b) return;
    const ka = keyMap(variantBody(a)), kb = keyMap(variantBody(b)), ki = keyMap(g, skipAux);
    for (const [k, eb] of kb) {
      const ea = ka.get(k), ei = ki.get(k);
      if (!ei) continue;
      for (const at of PAINT_ATTRS) {
        const vb = eb.getAttribute(at), va = ea ? ea.getAttribute(at) : null;
        if (vb !== va) {
          const prop = at.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
          if (dur > 0) ei.style.transition = `${at} ${dur}s ${easing}`;
          ei.style[prop] = vb === null ? (at === 'opacity' || at.endsWith('opacity') ? '1' : '') : vb;
        }
      }
      if (ei.style.display === 'none' && ea === undefined) ei.style.display = '';
    }
    for (const [k, ea] of ka) if (!kb.has(k)) { const ei = ki.get(k); if (ei) ei.style.display = 'none'; }
  }

  async function variantReplace(s, g, id, cur, vid, bb, smartDur, easing, fadeDur) {
    const vi = D.vinfo[vid], vo = D.vinfo[cur];
    // conteúdo antigo
    let old = currentVc(g);
    if (!old) {
      old = el('g', { class: 'vc' });
      const kids = Array.from(g.children).filter(c => !skipAux(c));
      g.insertBefore(old, kids[0] || null);
      kids.forEach(k => old.appendChild(k));
      // guarda os textos originais da instância (para manter os rótulos próprios ao trocar de estado)
      const sid = varOfSet[D.instMc[id]];
      const tc = D.extra.textClone[sid];
      if (tc) g._origText = qa(old, '[data-n]').filter(e => tc.names.includes(e.getAttribute('data-n')) && e.tagName === 'path').map(e => e.cloneNode(true));
    }
    const nc = el('g', { class: 'vc' });
    const comp = await compNode(s.theme, vid, bb[0], bb[1], vi.w, vi.h);
    nc.appendChild(comp);
    // textos próprios da instância
    const sid = varOfSet[vid];
    const tc = D.extra.textClone[sid];
    if (tc && g._origText) {
      const body = variantBody(comp) || comp;
      const vt = qa(body, '[data-n]').filter(e => tc.names.includes(e.getAttribute('data-n')) && (e.tagName === 'path' || e.tagName === 'g'));
      const orig = D.instMc[id];
      const counters = {};
      vt.forEach((ve, i) => {
        const nm = ve.getAttribute('data-n');
        counters[nm] = (counters[nm] || 0) + 1;
        const o = g._origText.filter(e => e.getAttribute('data-n') === nm)[counters[nm] - 1];
        const src = ve.tagName === 'path' ? ve : ve.querySelector('path') || ve;
        const fill = src.getAttribute('fill'), fo = src.getAttribute('fill-opacity');
        if (o) {
          const cl = o.cloneNode(true);
          if (fill) cl.setAttribute('fill', fill);
          if (fo) cl.setAttribute('fill-opacity', fo); else cl.removeAttribute('fill-opacity');
          let d = [0, 0];
          const key = orig + '>' + vid;
          if (tc.delta && tc.delta[key]) d = tc.delta[key];
          if (tc.deltaByName && tc.deltaByName[nm] && tc.deltaByName[nm][key]) d = tc.deltaByName[nm][key];
          if (tc.deltaByIndex && tc.deltaByIndex[String(i)] && tc.deltaByIndex[String(i)][key]) d = tc.deltaByIndex[String(i)][key];
          const w = el('g', { 'data-n': nm });
          if (d[0] || d[1]) w.setAttribute('transform', `translate(${d[0]} ${d[1]})`);
          w.appendChild(cl);
          nc.appendChild(w);
          ve.setAttribute('display', 'none');
        } else if (sid === '1662:24477' && D.extra.faqAnswer[id] && counters[nm] === 2) {
          const st = D.extra.faqAnswerStyle;
          const t = el('text', { fill: fill || '#f4e8e6' });
          if (fo) t.setAttribute('fill-opacity', fo);
          drawText(t, { m: [1, 0, 0, 1, bb[0] + st.x, bb[1] + st.y], w: st.w, tx: { fs: st.fs, fn: ['Inter', 'Medium'], lh: 'A', ls: ['P', 0], ta: 'LEFT', ar: 'HEIGHT' } }, D.extra.faqAnswer[id]);
          const w = el('g', { 'data-n': nm });
          w.appendChild(t);
          nc.appendChild(w);
          ve.setAttribute('display', 'none');
        }
      });
    }
    g.insertBefore(nc, old.nextSibling);
    // reorganiza irmãos (auto layout) quando a altura muda
    const dh = vo && vi ? vi.h - vo.h : 0;
    if (Math.abs(dh) > 0.5) {
      reflow(s, g, dh, smartDur || fadeDur, easing);
      if (s.scroll && s.scroll.g.contains(g)) { s.scroll.max = Math.max(0, s.scroll.max + dh); scrollTo(s, s.scroll.y); }
    }
    if (smartDur > 0) await smartPair(old, nc, smartDur, easing, true);
    else if (fadeDur > 0) { await Promise.all([anim(nc, [{ opacity: 0 }, { opacity: 1 }], fadeDur, easing), anim(old, [{ opacity: 1 }, { opacity: 0 }], fadeDur, easing)]); old.remove(); }
    else old.remove();
  }

  function reflow(s, g, dh, dur, easing) {
    const parent = g.parentNode;
    let after = false;
    for (const c of Array.from(parent.children)) {
      if (c === g) { after = true; continue; }
      if (!after || !c.hasAttribute('data-id')) continue;
      const id = c.getAttribute('data-id');
      const gg = ensureG(c);
      const from = s.shift[id] || 0, to = from + dh;
      s.shift[id] = to;
      anim(gg, [{ transform: `translate(0px,${from}px)` }, { transform: `translate(0px,${to}px)` }], dur, easing);
    }
  }

  // ======================================================================= Smart Animate (pares de camadas)
  // Curvas em JS (para interpolar por atributo, igual em todos os navegadores)
  function bezierFn(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t, dX = t => (3 * ax * t + 2 * bx) * t + cx;
    return p => {
      if (p <= 0) return 0; if (p >= 1) return 1;
      let t = p;
      for (let i = 0; i < 8; i++) { const e = X(t) - p, d = dX(t); if (Math.abs(e) < 1e-5 || Math.abs(d) < 1e-6) break; t -= e / d; }
      if (t < 0 || t > 1) { let lo = 0, hi = 1; t = p; for (let i = 0; i < 30; i++) { if (X(t) < p) lo = t; else hi = t; t = (lo + hi) / 2; } }
      return Y(t);
    };
  }
  const easeFnCache = {};
  function easeFromCss(css) {
    if (easeFnCache[css]) return easeFnCache[css];
    let f = p => p;
    let m;
    if ((m = /^cubic-bezier\(([^)]+)\)/.exec(css))) { const v = m[1].split(',').map(Number); f = bezierFn(v[0], v[1], v[2], v[3]); }
    else if ((m = /^linear\((.+)\)$/.exec(css))) {
      const pts = m[1].split(',').map(Number), n = pts.length - 1;
      f = p => { if (p >= 1) return pts[n]; const x = p * n, i = Math.floor(x); return pts[i] + (pts[i + 1] - pts[i]) * (x - i); };
    }
    else if (css === 'ease') f = bezierFn(0.25, 0.1, 0.25, 1);
    else if (css === 'ease-in') f = bezierFn(0.42, 0, 1, 1);
    else if (css === 'ease-out') f = bezierFn(0, 0, 0.58, 1);
    else if (css === 'ease-in-out') f = bezierFn(0.42, 0, 0.58, 1);
    return (easeFnCache[css] = f);
  }
  function tween(dur, css, step) {
    const ease = easeFromCss(css);
    if (!(dur > 0)) { step(1); return Promise.resolve(); }
    return new Promise(res => {
      // o relógio só começa depois do primeiro quadro pintado (a primeira pintura de uma tela nova é demorada)
      // e cada quadro avança no máximo 34 ms, para o movimento nunca "pular" em aparelhos mais lentos
      let frames = 0, last = 0, elapsed = 0;
      const f = now => {
        if (frames++ < 2) { last = now; requestAnimationFrame(f); return; }
        elapsed += Math.min(34, Math.max(0, now - last));
        last = now;
        const p = Math.max(0, Math.min(1, elapsed / (dur * 1000)));
        const v = ease(p);
        step(Number.isFinite(v) ? v : p);
        if (p < 1) requestAnimationFrame(f); else res();
      };
      step(0);
      requestAnimationFrame(f);
    });
  }
  /** Elemento que recebe o atributo transform da interpolação (sem conflitar com transformações CSS). */
  function flipTarget(g) {
    if (!g.style.transform && !g.hasAttribute('transform') && g.tagName === 'g') return g;
    if (g._flip && g._flip.parentNode === g) return g._flip;
    const f = el('g', { class: 'flip' });
    while (g.firstChild) f.appendChild(g.firstChild);
    g.appendChild(f);
    return (g._flip = f);
  }
  function namedLeaves(root) {
    const out = [];
    const walk = (n, prefix) => {
      const counts = {};
      for (const c of n.children) {
        if (skipAux(c) || c.tagName === 'defs' || c.tagName === 'clipPath' || c.tagName === 'mask' || c.tagName === 'text' && !c.getAttribute('data-n')) continue;
        const nm = c.getAttribute('data-n');
        if (c.tagName === 'svg' || (!nm && c.tagName === 'g') || (c.classList && (c.classList.contains('vc') || c.classList.contains('scroll-c') || c.classList.contains('flip'))) || c.hasAttribute('data-variant')) { walk(c, prefix); continue; }
        const key0 = nm || ('#' + c.tagName);
        counts[key0] = (counts[key0] || 0) + 1;
        const k = prefix + '/' + key0 + '[' + counts[key0] + ']';
        const hasNamed = !!(c.querySelector && c.querySelector('[data-n]'));
        out.push({ k, e: c, leaf: !hasNamed });
        if (hasNamed) walk(c, k);
      }
    };
    walk(root, '');
    return out;
  }
  function rectOf(e) { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }
  function effOpacity(e, stop) {
    let o = 1;
    for (let n = e; n && n !== stop; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none') return 0;
      o *= parseFloat(cs.opacity || '1');
    }
    return o;
  }
  function fadeEl(e, from, to, dur, easing) {
    const g = ensureG(e);
    const prev = g.style.opacity;
    return tween(dur, easing, k => { g.style.opacity = String(from + (to - from) * k); }).then(() => { g.style.opacity = prev; });
  }
  /** Move/escala "b" do retângulo de "a" até a própria posição (FLIP), interpolando a opacidade. */
  function flipEl(bEl, ra, rb, oa, ob, dur, easing) {
    const g = ensureG(bEl);
    const t = flipTarget(g);
    const P = t.parentNode.getScreenCTM && t.parentNode.getScreenCTM();
    if (!P) return Promise.resolve();
    const inv = P.inverse();
    const L = (x, y) => { const p = new DOMPoint(x, y).matrixTransform(inv); return [p.x, p.y]; };
    const [ax, ay] = L(ra.x, ra.y), [ax2, ay2] = L(ra.x + ra.w, ra.y + ra.h);
    const [bx, by] = L(rb.x, rb.y), [bx2, by2] = L(rb.x + rb.w, rb.y + rb.h);
    const sx = bx2 - bx > 0.01 ? (ax2 - ax) / (bx2 - bx) : 1, sy = by2 - by > 0.01 ? (ay2 - ay) / (by2 - by) : 1;
    const tx = ax - bx * sx, ty = ay - by * sy;
    if (![sx, sy, tx, ty].every(Number.isFinite)) return Promise.resolve();
    const own = parseFloat(getComputedStyle(t).opacity || '1');
    const o0 = ob > 0 ? Math.max(0, Math.min(1, own * oa / ob)) : own;
    const prevOp = t.style.opacity;
    return tween(dur, easing, k => {
      const a = sx + (1 - sx) * k, d = sy + (1 - sy) * k, e = tx * (1 - k), f = ty * (1 - k);
      t.setAttribute('transform', `matrix(${a} 0 0 ${d} ${e} ${f})`);
      if (o0 !== own) t.style.opacity = String(o0 + (own - o0) * k);
    }).then(() => { t.removeAttribute('transform'); t.style.opacity = prevOp; });
  }
  const near = (a, b, e = 0.4) => Math.abs(a - b) <= e;
  const PAINTS = ['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-width', 'opacity'];
  function paintDiffers(a, b) {
    const pa = a.tagName === 'g' ? a.querySelector('[fill],[stroke]') || a : a;
    const pb = b.tagName === 'g' ? b.querySelector('[fill],[stroke]') || b : b;
    return PAINTS.some(k => pa.getAttribute(k) !== pb.getAttribute(k));
  }
  /**
   * Casa camadas pelo nome (como o Smart Animate do Figma): grupos que se deslocam inteiros
   * são movidos como um bloco; demais camadas são interpoladas uma a uma; camadas sem par
   * aparecem/desaparecem em fade.
   */
  function flipPairs(A, B, oldStop, newStop, dur, easing, opts = {}) {
    const amap = new Map(A.map(x => [x.k, x]));
    const bkeys = new Set(B.map(x => x.k));
    const promises = [], done = [];
    const inDone = e => done.some(d => d.contains(e));
    for (const b of B) {
      if (inDone(b.e)) continue;
      const a = amap.get(b.k);
      if (!a) {
        if (opts.noFadeIn) continue;
        const parentKey = b.k.slice(0, b.k.lastIndexOf('/'));
        if (parentKey && !amap.has(parentKey) && bkeys.has(parentKey)) continue;
        if (effOpacity(b.e, newStop) === 0) continue;
        const own = parseFloat(getComputedStyle(b.e).opacity || '1');
        promises.push(fadeEl(b.e, 0, own, dur, easing));
        done.push(b.e);
        continue;
      }
      const ra = rectOf(a.e), rb = rectOf(b.e);
      const oa = effOpacity(a.e, oldStop), ob = effOpacity(b.e, newStop);
      const same = near(ra.x, rb.x) && near(ra.y, rb.y) && near(ra.w, rb.w) && near(ra.h, rb.h);
      const opSame = Math.abs(oa - ob) < 0.01;
      if (same && opSame) {
        if (opts.hideOld && b.leaf) {
          if (paintDiffers(a.e, b.e)) {
            const own = parseFloat(getComputedStyle(b.e).opacity || '1');
            promises.push(fadeEl(b.e, 0, own, dur, easing));
            promises.push(fadeEl(a.e, parseFloat(getComputedStyle(a.e).opacity || '1'), 0, dur, easing).then(() => { a.e.style.visibility = 'hidden'; }));
          } else a.e.style.visibility = 'hidden';
        }
        continue;
      }
      if (!b.leaf) {
        // grupo que só se deslocou: move o bloco inteiro (mantém recortes e camadas internas juntos)
        if (!same && near(ra.w, rb.w, 0.6) && near(ra.h, rb.h, 0.6)) {
          promises.push(flipEl(b.e, ra, rb, oa, ob, dur, easing));
          done.push(b.e);
          if (opts.hideOld) a.e.style.visibility = 'hidden';
        }
        continue;
      }
      if (rb.w === 0 && rb.h === 0) continue;
      promises.push(flipEl(b.e, ra, rb, oa, ob, dur, easing));
      if (opts.hideOld) a.e.style.visibility = 'hidden';
    }
    return promises;
  }
  async function smartPair(oldRoot, newRoot, dur, easing, removeOld) {
    const A = namedLeaves(oldRoot), B = namedLeaves(newRoot);
    const bkeys = new Set(B.map(x => x.k));
    const promises = flipPairs(A, B, oldRoot.parentElement, newRoot.parentElement, dur, easing, { hideOld: true });
    for (const a of A) {
      if (!a.leaf || bkeys.has(a.k) || a.e.style.visibility === 'hidden') continue;
      promises.push(fadeEl(a.e, parseFloat(getComputedStyle(a.e).opacity || '1'), 0, dur, easing));
    }
    await Promise.all(promises);
    if (removeOld) oldRoot.remove();
  }

  // ======================================================================= cadeias de variantes e temporizadores
  function addTimer(s, fn, ms, repeat) {
    const h = repeat ? setInterval(() => s.alive && fn(), ms) : setTimeout(() => s.alive && fn(), ms);
    s.timers.push([h, repeat]);
    return h;
  }
  function scheduleChain(s, id, vid) {
    if (!s.started || !s.alive) return;
    const ch = CHAIN[vid];
    if (s['chain_' + id]) { clearTimeout(s['chain_' + id]); }
    if (!ch) return;
    const [t, to, tr] = ch;
    s['chain_' + id] = addTimer(s, () => setVariant(s, id, to, tr), Math.max(10, t * 1000));
  }
  function startScreen(s) {
    if (s.started) return;
    s.started = true;
    const rx = RX[s.fid] || {};
    const cd = D.special.countdown[s.fid];
    for (const [id, list] of Object.entries(rx)) {
      for (const [t, actions] of list) {
        if (t[0] !== 'AFTER_TIMEOUT') continue;
        if (COUNTDOWN_NODES.has(id)) continue;
        if (typeof actions === 'string' || !Array.isArray(actions)) continue;
        const name = (NAMES[s.fid] || {})[id] || '';
        const repeat = /^Tique/.test(name);
        if (s['to_' + id] && !repeat) continue; // reações duplicadas
        s['to_' + id] = true;
        const ms = Math.max(10, (+t[1] || 0) * 1000);
        if (repeat) addTimer(s, () => run(actions, { s, node: id, tick: true }), ms, true);
        else addTimer(s, () => run(actions, { s, node: id }), ms);
      }
    }
    // variantes com animação própria (estrelas, vinhas, cursor piscante...)
    for (const [id, mc] of Object.entries(D.instMc)) {
      if (s['to_' + id]) continue;
      const n = nodeEl(s, id);
      if (!n) continue;
      const vid = s.inst[id] || mc;
      if (CHAIN[vid]) scheduleChain(s, id, vid);
    }
    if (cd) addTimer(s, () => countdownTick(s, cd), 1000, true);
  }
  function destroyScreen(s) {
    s.alive = false;
    for (const [h, rep] of s.timers) rep ? clearInterval(h) : clearTimeout(h);
    s.timers = [];
    s.el.remove();
  }

  // ---------------------------------------------------------------- contagem regressiva (Tique)
  const K = { h: '1469:3964', m10: '1469:3965', m1: '1469:3966', s10: '1469:3967', s1: '1469:3968', clock: '1469:3969', ready: '1469:3987', nready: '1469:3988', pop: '1469:3989', warn: '1469:3990', over: '1469:3991' };
  function clockStr() {
    const h = String(V[K.h]), m = String(V[K.m10]) + String(V[K.m1]), sec = String(V[K.s10]) + String(V[K.s1]);
    return h !== '0' ? `${h}:${m}:${sec}` : `${m}:${sec}`;
  }
  function countdownTick(s, cd) {
    if (cd.gate && !truthy(V[cd.gate])) return;
    let h = +V[K.h], m10 = +V[K.m10], m1 = +V[K.m1], s10 = +V[K.s10], s1 = +V[K.s1];
    if (!(h || m10 || m1 || s10 || s1)) return;
    s1--;
    if (s1 < 0) { s1 = 9; s10--; if (s10 < 0) { s10 = 5; m1--; if (m1 < 0) { m1 = 9; m10--; if (m10 < 0) { m10 = 5; h--; } } } }
    setV(K.h, String(h)); setV(K.m10, String(m10)); setV(K.m1, String(m1)); setV(K.s10, String(s10)); setV(K.s1, String(s1));
    setV(K.clock, clockStr());
    if (!(h || m10 || m1 || s10 || s1)) run(cd.end, { s });
  }

  // ======================================================================= ações
  async function run(actions, ctx) {
    if (!Array.isArray(actions)) return;
    if (actions[0] === 'BACKMAP') actions = [actions];
    for (const a of actions) {
      if (!Array.isArray(a)) continue;
      switch (a[0]) {
        case 'S': setV(a[1], ev(a[2])); break;
        case 'C':
          for (const [cond, al] of a[1]) {
            if (cond === null || truthy(ev(cond))) { await run(al, ctx); break; }
          }
          break;
        case 'B': back(); break;
        case 'X': closeOverlay(ctx && ctx.s); break;
        case 'U': if (a[1]) window.open(a[1], '_blank'); break;
        case 'BACKMAP': backmap(a[1], a[2], ctx); break;
        case 'N': await doNav(a, ctx); break;
      }
    }
  }
  function backmap(varId, map, ctx) {
    const v = String(V[varId] ?? '');
    if (map === 'ALLPUSH') {
      if (v === '') return back();
      const dest = D.screenCode[v];
      if (dest) navigate(dest, ['PUSH', 'RIGHT', 0, 0.35, 'EASE_IN_AND_OUT'], ctx);
      return;
    }
    if (v === '') return back();
    const m = map[v];
    if (!m) return;
    const tr = m[1] === 'PUSH' ? ['PUSH', 'RIGHT', 0, 0.35, 'EASE_IN_AND_OUT'] : (Array.isArray(m[1]) ? m[1] : ['DISSOLVE', 0, 0, 0.2, 'EASE_IN_AND_OUT']);
    navigate(m[0], tr, ctx);
  }
  async function doNav(a, ctx) {
    const [, kind, dest, trans] = a;
    if (kind === 'NAVIGATE') return navigate(dest, trans, ctx);
    if (kind === 'OVERLAY') return openOverlay(dest, trans, ctx);
    if (kind === 'SWAP') return swapOverlay(dest, trans, ctx);
    if (kind === 'CHANGE_TO') {
      if (!ctx || !ctx.s || !ctx.node) return;
      if (ctx.press) return; // tratado no gesto de pressionar
      return setVariant(ctx.s, a[6] || ctx.node, dest, trans);
    }
    if (kind === 'BACK') return back();
    if (kind === 'CLOSE') return closeOverlay(ctx && ctx.s);
  }

  // ======================================================================= navegação
  function resolveDest(dest, from) {
    const cur = from || S.theme;
    if (D.l2d[dest]) return { fid: D.l2d[dest], theme: cur === 'dark' ? 'light' : 'dark' };
    return { fid: dest, theme: cur };
  }
  function navigate(dest, trans, ctx, isBack) {
    if (!isBack && typeof dest === 'string') dest = resolveDest(dest, ctx && ctx.s ? ctx.s.theme : S.theme);
    S.queue = S.queue.then(() => navigateNow(dest, trans, ctx, isBack)).catch(err => console.error(err));
    return S.queue;
  }
  async function navigateNow(dest, trans, ctx, isBack) {
    const { fid, theme } = dest;
    const from = S.base;
    if (!isBack && from) S.history.push({ fid: from.fid, theme: from.theme, trans });
    S.theme = theme;
    document.documentElement.setAttribute('data-lysy-theme', theme);
    const to = await makeScreen(fid, theme);
    const ovs = S.overlays.splice(0);
    await transition(from, to, trans, viewport, isBack);
    S.base = to;
    ovs.forEach(o => destroyScreen(o));
    if (from && from !== to) destroyScreen(from);
    startScreen(to);
  }
  function back() {
    if (S.overlays.length) return closeOverlay(S.overlays[S.overlays.length - 1]);
    const h = S.history.pop();
    if (!h) return;
    navigate({ fid: h.fid, theme: h.theme }, reverseTrans(h.trans), null, true);
  }
  function reverseTrans(t) {
    if (!t) return t;
    const opp = { LEFT: 'RIGHT', RIGHT: 'LEFT', TOP: 'BOTTOM', BOTTOM: 'TOP' };
    const r = t.slice();
    if (t[0] === 'MOVE_IN') { r[0] = 'MOVE_OUT'; r[1] = opp[t[1]]; }
    else if (t[0] === 'MOVE_OUT') { r[0] = 'MOVE_IN'; r[1] = opp[t[1]]; }
    else if (t[0] === 'SLIDE_IN') { r[0] = 'SLIDE_OUT'; r[1] = opp[t[1]]; }
    else if (t[0] === 'SLIDE_OUT') { r[0] = 'SLIDE_IN'; r[1] = opp[t[1]]; }
    else if (t[0] === 'PUSH') r[1] = opp[t[1]];
    return r;
  }
  const VEC = { LEFT: [-1, 0], RIGHT: [1, 0], TOP: [0, -1], BOTTOM: [0, 1] };
  /** Executa a transição entre duas telas (ou sobreposições) no contêiner indicado. */
  async function transition(from, to, trans, container, isBack, opts = {}) {
    const type = trans ? trans[0] : 'INSTANT';
    const dur = T_DUR(trans), easing = trans ? easeCss(trans[4]) : 'linear';
    const dir = VEC[trans && trans[1]] || [-1, 0];
    const dx = dir[0] * W, dy = dir[1] * H;
    to.el.style.zIndex = opts.z || '';
    if (type === 'MOVE_OUT' || type === 'SLIDE_OUT') {
      if (from) from.el.insertAdjacentElement('beforebegin', to.el); else container.appendChild(to.el);
    } else container.appendChild(to.el);
    if (opts.sync) await opts.sync();
    if (!from || dur <= 0 || type === 'INSTANT') return;
    const tf = (x, y) => `translate(${x}px,${y}px)`;
    switch (type) {
      case 'DISSOLVE':
        await anim(to.el, [{ opacity: 0 }, { opacity: 1 }], dur, easing);
        break;
      case 'MOVE_IN':
        await anim(to.el, [{ transform: tf(-dx, -dy) }, { transform: tf(0, 0) }], dur, easing);
        break;
      case 'MOVE_OUT':
        await anim(from.el, [{ transform: tf(0, 0) }, { transform: tf(dx, dy) }], dur, easing);
        break;
      case 'PUSH':
        await Promise.all([
          anim(to.el, [{ transform: tf(-dx, -dy) }, { transform: tf(0, 0) }], dur, easing),
          anim(from.el, [{ transform: tf(0, 0) }, { transform: tf(dx, dy) }], dur, easing)]);
        break;
      case 'SLIDE_IN':
        await Promise.all([
          anim(to.el, [{ transform: tf(-dx, -dy) }, { transform: tf(0, 0) }], dur, easing),
          anim(from.el, [{ transform: tf(0, 0) }, { transform: tf(dx * 0.3, dy * 0.3) }], dur, easing)]);
        break;
      case 'SLIDE_OUT':
        await Promise.all([
          anim(from.el, [{ transform: tf(0, 0) }, { transform: tf(dx, dy) }], dur, easing),
          anim(to.el, [{ transform: tf(-dx * 0.3, -dy * 0.3) }, { transform: tf(0, 0) }], dur, easing)]);
        break;
      case 'SMART_ANIMATE':
        await smartScreens(from, to, dur, easing);
        break;
      default:
        await anim(to.el, [{ opacity: 0 }, { opacity: 1 }], dur, easing);
    }
  }
  /** Smart Animate entre telas: camadas com o mesmo nome se movem; as demais aparecem/somem em fade. */
  async function smartScreens(from, to, dur, easing) {
    const A = namedLeaves(from.root), B = namedLeaves(to.root);
    const amap = new Map(A.map(x => [x.k, x]));
    const bkeys = new Set(B.map(x => x.k));
    const promises = [];
    // camadas que só existem na tela antiga: copiadas por cima e somem em fade
    const ghost = el('g', { class: 'ghost' });
    for (const a of A) {
      if (bkeys.has(a.k) || effOpacity(a.e, from.svg) === 0) continue;
      const parentKey = a.k.slice(0, a.k.lastIndexOf('/'));
      if (parentKey && !bkeys.has(parentKey) && amap.has(parentKey)) continue;
      ghost.appendChild(a.e.cloneNode(true));
    }
    if (ghost.childNodes.length) {
      to.root.appendChild(ghost);
      promises.push(tween(dur, easing, k => { ghost.style.opacity = String(1 - k); }).then(() => ghost.remove()));
    }
    promises.push(...flipPairs(A, B, from.svg, to.svg, dur, easing));
    if (window.LYSY_DEBUG) console.warn('smartScreens', from.fid, '->', to.fid, 'anims', promises.length);
    await Promise.all(promises);
  }

  // ---------------------------------------------------------------- sobreposições
  function openOverlay(dest, trans, ctx) {
    const R = resolveDest(dest, ctx && ctx.s ? ctx.s.theme : S.theme);
    S.queue = S.queue.then(async () => {
      const { fid, theme } = R;
      const o = await makeScreen(fid, theme);
      o.openTrans = trans;
      o.el.classList.add('overlay');
      const below = S.overlays[S.overlays.length - 1] || S.base;
      S.overlays.push(o);
      const dur = T_DUR(trans);
      viewport.appendChild(o.el);
      startScreen(o);
      if (dur > 0) {
        const t = trans[0];
        const easing = easeCss(trans[4]);
        const dir = VEC[trans[1]] || [0, 1];
        if (t === 'MOVE_IN' || t === 'PUSH' || t === 'SLIDE_IN') await anim(o.el, [{ transform: `translate(${-dir[0] * W}px,${-dir[1] * H}px)` }, { transform: 'translate(0px,0px)' }], dur, easing);
        else await anim(o.el, [{ opacity: 0 }, { opacity: 1 }], dur, easing);
      }
    }).catch(err => console.error(err));
    return S.queue;
  }
  function closeOverlay(s) {
    S.queue = S.queue.then(async () => {
      const o = s && S.overlays.includes(s) ? s : S.overlays[S.overlays.length - 1];
      if (!o) return back();
      S.overlays.splice(S.overlays.indexOf(o), 1);
      const tr = o.openTrans;
      const dur = T_DUR(tr);
      if (dur > 0 && !o.noCloseAnim) {
        const t = tr[0], easing = easeCss(tr[4]);
        const dir = VEC[tr[1]] || [0, 1];
        if (t === 'MOVE_IN' || t === 'PUSH' || t === 'SLIDE_IN') await anim(o.el, [{ transform: 'translate(0px,0px)' }, { transform: `translate(${-dir[0] * W}px,${-dir[1] * H}px)` }], dur, easing);
        else await anim(o.el, [{ opacity: 1 }, { opacity: 0 }], dur, easing);
      }
      destroyScreen(o);
    }).catch(err => console.error(err));
    return S.queue;
  }
  function swapOverlay(dest, trans, ctx) {
    const R = resolveDest(dest, ctx && ctx.s ? ctx.s.theme : S.theme);
    S.queue = S.queue.then(async () => {
      const cur = (ctx && ctx.s && S.overlays.includes(ctx.s)) ? ctx.s : S.overlays[S.overlays.length - 1];
      const { fid, theme } = R;
      const o = await makeScreen(fid, theme);
      o.el.classList.add('overlay');
      o.openTrans = cur ? cur.openTrans : trans;
      if (!cur) { S.overlays.push(o); viewport.appendChild(o.el); startScreen(o); return; }
      S.overlays[S.overlays.indexOf(cur)] = o;
      cur.el.insertAdjacentElement('afterend', o.el);
      const dur = T_DUR(trans), easing = trans ? easeCss(trans[4]) : 'linear';
      if (trans && trans[0] === 'SMART_ANIMATE' && dur > 0) {
        cur.el.style.visibility = 'hidden';
        await smartScreens(cur, o, dur, easing);
      } else if (dur > 0) await anim(o.el, [{ opacity: 0 }, { opacity: 1 }], dur, easing);
      destroyScreen(cur);
      startScreen(o);
    }).catch(err => console.error(err));
    return S.queue;
  }

  // ======================================================================= gestos
  const pressState = new Map();
  function reactionsOf(s, id) {
    if (s.dyn && s.dyn[id]) return s.dyn[id];
    const cur = s.inst[id];
    if (cur && cur !== D.instMc[id] && D.extra.vroot && D.extra.vroot[cur]) {
      const own = ((RX[s.fid] || {})[id] || []).filter(([t]) => t[0] !== 'ON_CLICK');
      return own.concat(D.extra.vroot[cur]);
    }
    return (RX[s.fid] || {})[id] || [];
  }
  function chainFor(s, target) {
    const out = [];
    let n = target.closest('[data-hs]') ? target : null;
    const first = n ? n.getAttribute('data-hs') : null;
    if (first) out.push(first);
    let p = (n && n.parentElement) ? n.parentElement.closest('[data-id]') : null;
    while (p) {
      const id = p.getAttribute('data-id');
      if (id && reactionsOf(s, id).length && !out.includes(id)) out.push(id);
      p = p.parentElement ? p.parentElement.closest('[data-id]') : null;
    }
    if (!out.includes(s.fid) && reactionsOf(s, s.fid).some(([t]) => INTERACTIVE.has(t[0]))) out.push(s.fid);
    return out;
  }
  function firstWith(s, chain, trig) {
    for (const id of chain) {
      const r = reactionsOf(s, id).filter(([t]) => t[0] === trig);
      if (r.length) return { id, actions: r.map(x => x[1]) };
    }
    return null;
  }
  function screenOf(target) {
    const div = target.closest('.screen');
    return liveScreens().find(s => s.el === div);
  }
  function pressTargetEl(s, id) {
    let n = nodeEl(s, id);
    if (!n && id.startsWith('I')) {
      // camada interna de instância: localiza pela área (bbox) dentro da instância
      const inst = nodeEl(s, id.slice(1).split(';')[0]);
      const bb = s.box[id];
      if (!inst || !bb) return null;
      const r0 = s.svg.getBoundingClientRect(), k = r0.width / W;
      let best = null, bd = 1e9;
      for (const c of qa(inst, '[data-n]')) {
        const r = c.getBoundingClientRect();
        const d = Math.abs((r.left - r0.left) / k - bb[0]) + Math.abs((r.top - r0.top) / k - bb[1] - (s.scroll ? -s.scroll.y : 0)) + Math.abs(r.width / k - bb[2]) + Math.abs(r.height / k - bb[3]);
        if (d < bd) { bd = d; best = c; }
      }
      return bd < 12 ? best : null;
    }
    return n;
  }
  function pressStart(s, id, actions) {
    for (const al of actions) {
      for (const a of al) {
        if (!Array.isArray(a) || a[0] !== 'N' || a[1] !== 'CHANGE_TO') { if (Array.isArray(a) && a[0] === 'S') setV(a[1], ev(a[2])); continue; }
        const dest = a[2], tr = a[3];
        const p = D.press[dest];
        const n = pressTargetEl(s, id);
        if (!n) continue;
        const g = ensureG(n);
        const bb = s.box[id];
        const dur = T_DUR(tr) || 0.2, easing = tr ? easeCss(tr[4]) : 'ease-out';
        if (p && bb) {
          const [, dx, dy, sx, sy, op] = p;
          const x = bb[0], y = bb[1] + (s.shift[id] || 0);
          const m = `matrix(${sx},0,0,${sy},${x + dx - x * sx},${y + dy - y * sy})`;
          stopAnims(g);
          const base = g.style.transform && g.style.transform !== 'none' && !g._pressBase ? g.style.transform : (g._pressBase || '');
          g._pressBase = base;
          g._pressTr = [dur, easing];
          anim(g, [{ transform: (base ? base + ' ' : '') + 'matrix(1,0,0,1,0,0)', opacity: 1 }, { transform: (base ? base + ' ' : '') + m, opacity: op }], dur, easing);
          pressState.set(g, true);
        } else {
          // variante "pressionada" genérica: troca e volta ao soltar
          const cur = s.inst[id] || D.instMc[id];
          g._pressRevert = [s, id, cur, tr];
          setVariant(s, id, dest, tr);
          pressState.set(g, true);
        }
      }
    }
  }
  function pressEndAll() {
    for (const [g] of pressState) {
      if (g._pressRevert) { const [s, id, cur, tr] = g._pressRevert; g._pressRevert = null; setVariant(s, id, cur, tr); continue; }
      const [dur, easing] = g._pressTr || [0.2, 'ease'];
      const base = g._pressBase || '';
      stopAnims(g);
      const curT = getComputedStyle(g).transform;
      anim(g, [{ transform: curT === 'none' ? (base || 'none') : curT, opacity: getComputedStyle(g).opacity }, { transform: (base ? base + ' ' : '') + 'matrix(1,0,0,1,0,0)', opacity: 1 }], dur, easing)
        .then(() => { g.style.transform = base; g.style.opacity = ''; });
    }
    pressState.clear();
  }

  let gesture = null;
  function onPointerDown(e) {
    const s = screenOf(e.target);
    if (!s || !s.started && !s.alive) return;
    const hs = e.target.closest('[data-hs], [data-zone]');
    gesture = { s, x: e.clientX, y: e.clientY, hs, moved: false, scroll: inScroller(s, e.clientX, e.clientY) ? s.scroll.y : null, id: e.pointerId };
    if (hs && hs.hasAttribute('data-zone')) { setV(hs.getAttribute('data-zone'), hs.getAttribute('data-val')); return; }
    if (!hs) return;
    const chain = chainFor(s, hs);
    gesture.chain = chain;
    const p = firstWith(s, chain, 'ON_PRESS');
    if (p) pressStart(s, p.id, p.actions);
    const md = firstWith(s, chain, 'MOUSE_DOWN');
    if (md) md.actions.forEach(al => run(al, { s, node: md.id }));
  }
  function onPointerMove(e) {
    if (!gesture || e.pointerId !== gesture.id) return;
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
    if (Math.hypot(dx, dy) > 8) {
      if (!gesture.moved) { gesture.moved = true; pressEndAll(); }
    }
    if (gesture.scroll !== null) {
      const k = device.getBoundingClientRect().width / W;
      scrollTo(gesture.s, gesture.scroll - dy / k);
    }
  }
  function onPointerUp(e) {
    if (!gesture || e.pointerId !== gesture.id) return;
    const g = gesture;
    gesture = null;
    pressEndAll();
    if (!g.moved && (!g.hs || !g.chain) && document.activeElement === keyInput) keyInput.blur(); // toque fora de campo fecha o teclado
    if (g.moved || !g.hs || !g.chain) return;
    if (g.hs.hasAttribute('data-zone')) return;
    const s = g.s;
    const mu = firstWith(s, g.chain, 'MOUSE_UP');
    if (mu) mu.actions.forEach(al => run(al, { s, node: mu.id }));
    const c = firstWith(s, g.chain, 'ON_CLICK');
    const wantsKeyboard = !!c && c.actions.some(al => setsFocus(al));
    if (c) c.actions.forEach(al => run(al, { s, node: c.id }));
    if (wantsKeyboard) keepFocus();
    else if (document.activeElement === keyInput) keyInput.blur();
  }
  function onWheel(e) {
    const s = screenOf(e.target) || S.base;
    if (s && inScroller(s, e.clientX, e.clientY)) { e.preventDefault(); scrollTo(s, s.scroll.y + e.deltaY); }
  }

  // ======================================================================= teclado / campos de texto
  function fieldKey() { return String(V[FOCUS] || ''); }
  function syncFocus() {
    const f = fieldKey();
    if (!f) { if (document.activeElement === keyInput) keyInput.blur(); return; }
    if (f === 'time') { keyInput.setAttribute('inputmode', 'numeric'); keyInput.value = ''; }
    else { keyInput.setAttribute('inputmode', 'text'); keyInput.value = String(V[VN['txt_' + f]] || ''); }
    try { keyInput.focus({ preventScroll: true }); } catch (e) { keyInput.focus(); }
  }
  /** A ação coloca o foco num campo (variável "focus" com um valor), ex.: tocar numa caixa de texto ou no 00:00. */
  function setsFocus(actions) {
    if (!Array.isArray(actions)) return false;
    if (actions[0] === 'BACKMAP') return false;
    return actions.some(a => Array.isArray(a) && ((a[0] === 'S' && a[1] === FOCUS && typeof a[2] === 'string' && a[2] !== '') || (a[0] === 'C' && a[1].some(([, al]) => setsFocus(al)))));
  }
  function keepFocus() {
    if (fieldKey() && document.activeElement !== keyInput) { try { keyInput.focus({ preventScroll: true }); } catch (e) { keyInput.focus(); } }
  }
  function setField(f, text) {
    const t = VN['txt_' + f];
    if (!t) return;
    setV(t, text);
    if (VN['ph_' + f]) setV(VN['ph_' + f], text === '');
    if (VN['mask_' + f]) setV(VN['mask_' + f], '•'.repeat(text.length));
  }
  function timeRecalc(fid) {
    setV(K.clock, clockStr());
    const ready = V[K.clock] !== '00:00';
    setV(K.ready, ready); setV(K.nready, !ready); setV(K.pop, false);
    if (D.special.timeEntry.limitFrames.includes(fid)) {
      const h = String(V[K.h]), m10 = +V[K.m10], m1 = String(V[K.m1]), s10 = String(V[K.s10]), s1 = String(V[K.s1]);
      const over = h !== '0' || (m10 >= 4 && m10 <= 9) || (m10 === 3 && (m1 !== '0' || s10 !== '0' || s1 !== '0'));
      setV(K.over, over); setV(K.warn, over);
    }
  }
  function timeDigit(d) {
    setV(K.h, String(V[K.m10])); setV(K.m10, String(V[K.m1])); setV(K.m1, String(V[K.s10])); setV(K.s10, String(V[K.s1])); setV(K.s1, String(d));
  }
  function timeBack() {
    setV(K.s1, String(V[K.s10])); setV(K.s10, String(V[K.m1])); setV(K.m1, String(V[K.m10])); setV(K.m10, String(V[K.h])); setV(K.h, '0');
  }
  function topScreen() { return S.overlays[S.overlays.length - 1] || S.base; }
  function focusedFieldEl() {
    const f = fieldKey();
    if (!f) return null;
    const scr = topScreen();
    if (!scr) return null;
    const ids = f === 'time' ? [K.clock] : [VN['foc_' + f], VN['txt_' + f]];
    for (const vid of ids) {
      if (!vid) continue;
      for (const b of scr.R.b || []) {
        const pr = b[5] || {};
        if (pr.visible === vid || pr.characters === vid) {
          const n = nodeEl(scr, b[0]);
          if (n) { const r = n.getBoundingClientRect(); if (r.height > 0) return n; }
        }
      }
    }
    return null;
  }
  let kbShift = 0;
  function keyboardAdjust() {
    const vv = window.visualViewport;
    const stage = document.getElementById('stage');
    if (!vv || !stage || !window.LYSY_PWA) return;
    let shift = 0;
    if (document.activeElement === keyInput && vv.height < window.innerHeight - 80) {
      const n = focusedFieldEl();
      if (n) {
        const r = n.getBoundingClientRect();
        const bottom = r.bottom + kbShift;           // posição sem o deslocamento atual
        const limit = vv.offsetTop + vv.height - 16;  // borda de cima do teclado
        if (bottom > limit) shift = Math.ceil(bottom - limit);
      }
    }
    if (shift !== kbShift) {
      kbShift = shift;
      stage.style.transition = 'transform 0.25s ease-out';
      stage.style.transform = shift ? `translateY(${-shift}px)` : '';
    }
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', keyboardAdjust);
    window.visualViewport.addEventListener('scroll', keyboardAdjust);
  }
  function onKeyDown(e) {
    const s = S.base;
    if (!s) return;
    const f = fieldKey();
    const fid = s.fid;
    if (e.key === 'Enter') {
      const h = D.special.enter[fid];
      if (h) { e.preventDefault(); run(h, { s }); }
      return;
    }
    if (f === 'time') {
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); timeDigit(e.key); timeRecalc(fid); }
      else if (e.key === 'Backspace') { e.preventDefault(); timeBack(); timeRecalc(fid); }
      else if (e.key === 'Escape') { e.preventDefault(); ['h', 'm10', 'm1', 's10', 's1'].forEach(k => setV(K[k], '0')); timeRecalc(fid); }
      return;
    }
    if (!f) return;
    if (e.key === 'Escape') { setV(FOCUS, ''); return; }
  }
  function onInput() {
    const f = fieldKey();
    const s = S.base;
    if (!f || !s) return;
    if (f === 'time') {
      const v = keyInput.value;
      const d = v.replace(/\D/g, '');
      if (d.length) { timeDigit(d[d.length - 1]); timeRecalc(s.fid); }
      keyInput.value = '';
      return;
    }
    setField(f, keyInput.value);
  }
  // Backspace no campo de tempo em teclados virtuais
  document.addEventListener('beforeinput', e => {
    if (e.target === keyInput && fieldKey() === 'time' && e.inputType === 'deleteContentBackward') { e.preventDefault(); timeBack(); timeRecalc(S.base.fid); }
  });

  // ======================================================================= início
  async function preloadAll() {
    const ids = Object.keys(D.frames).filter(f => !D.frames[f].synth);
    for (const f of ids) { await getText(`screens/${S.theme}/${fileId(f)}.svg`); }
  }
  async function boot() {
    setupStage();
    try { await Promise.all([400, 500, 600, 700, 900].map(w => document.fonts.load(`${w} 16px Inter`))); } catch (e) {}
    const vp = viewport;
    vp.addEventListener('pointerdown', onPointerDown);
    vp.addEventListener('mousedown', e => e.preventDefault());
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', () => { gesture = null; pressEndAll(); });
    vp.addEventListener('wheel', onWheel, { passive: false });
    const start = new URLSearchParams(location.search).get('frame') || D.start;
    const theme = new URLSearchParams(location.search).get('theme') || 'dark';
    S.theme = theme;
    document.documentElement.setAttribute('data-lysy-theme', theme);
    const s = await makeScreen(start, theme);
    viewport.appendChild(s.el);
    S.base = s;
    startScreen(s);
    document.getElementById('loading').remove();
    // PWA: o botão/gesto "voltar" do Android executa o Voltar da prototipagem (fecha sobreposições, volta telas)
    if (window.LYSY_PWA && history.pushState) {
      history.pushState({ lysy: 1 }, '');
      window.addEventListener('popstate', () => {
        if (S.overlays.length || S.history.length) { back(); history.pushState({ lysy: 1 }, ''); }
        else history.back();
      });
    }
    setTimeout(preloadAll, 1500);
  }
  window.LYSY = { S, V, VN, navigate: (f, t) => navigate(f, t || null), setV, run, D };
  boot().catch(err => { console.error(err); const l = document.getElementById('loading'); if (l) l.textContent = 'Erro ao carregar: ' + err.message; });
})();

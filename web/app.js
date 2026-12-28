import { html, render, useState, useEffect, useMemo, useRef } from '/vendor/htm-preact.js';

// ---------- small helpers ----------
const store = {
  all() { try { return JSON.parse(localStorage.getItem('caravan.trips')) || {}; } catch { return {}; } },
  get(rid) { return this.all()[rid] || null; },
  set(rid, v) {
    const a = this.all(); a[rid] = { ...a[rid], ...v };
    try { localStorage.setItem('caravan.trips', JSON.stringify(a)); } catch { /* private mode */ }
  },
  remove(rid) {
    const a = this.all(); delete a[rid];
    try { localStorage.setItem('caravan.trips', JSON.stringify(a)); } catch { /* private mode */ }
  },
};

const prefs = {
  get(k, d) { try { return localStorage.getItem('caravan.' + k) || d; } catch { return d; } },
  set(k, v) { try { v ? localStorage.setItem('caravan.' + k, v) : localStorage.removeItem('caravan.' + k); } catch { /* private mode */ } },
};
function applyTheme(t = prefs.get('theme', 'system')) {
  const root = document.documentElement;
  if (t === 'system') root.removeAttribute('data-theme'); else root.dataset.theme = t;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0A1222' : '#14233F');
}
applyTheme();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

async function call(method, url, body, token) {
  const headers = {};
  if (token) headers['x-member-token'] = token;
  let payload = body;
  if (body instanceof Blob) headers['content-type'] = body.type;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, { method, headers, body: payload }); }
  catch { throw new Error('No connection. Check your network and try again.'); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || 'That did not work. Try again.'), { status: res.status });
  return json;
}

const HUES = [44, 162, 12, 212, 282, 96, 332, 188, 28, 250];
const initials = (name) => name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const dayLabel = (iso) => new Date(iso + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const tsDay = (ts) => {
  const d = new Date(ts), n = new Date();
  if (d.toDateString() === n.toDateString()) return 'Today';
  n.setDate(n.getDate() - 1);
  if (d.toDateString() === n.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
};
const tsTime = (ts) => new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
function dateRange(a, b) {
  if (!a) return '';
  const f = (iso, o) => new Date(iso + 'T00:00').toLocaleDateString('en-IN', o);
  if (!b || a === b) return f(a, { day: 'numeric', month: 'short', year: 'numeric' });
  const sameMonth = a.slice(0, 7) === b.slice(0, 7);
  return `${f(a, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} to ${f(b, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}
const parseAmount = (s) => {
  const n = Math.round(parseFloat(String(s).replace(/,/g, '')) * 100);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
function splitEqual(amount, ids) {
  const shares = {};
  if (!ids.length) return shares;
  const base = Math.floor(amount / ids.length);
  let extra = amount - base * ids.length;
  for (const id of ids) { shares[id] = base + (extra > 0 ? 1 : 0); extra -= 1; }
  return shares;
}
function balancesOf(docs, members) {
  const bal = new Map(members.map((m) => [m.id, 0]));
  const add = (id, v) => bal.set(id, (bal.get(id) || 0) + v);
  for (const d of docs) {
    if (d.type === 'expense') {
      add(d.data.paidBy, d.data.amount);
      for (const [id, v] of Object.entries(d.data.shares)) add(id, -v);
    } else if (d.type === 'settlement') {
      add(d.data.from, d.data.amount);
      add(d.data.to, -d.data.amount);
    }
  }
  return bal;
}
// Fewest payments that clear everyone: match the biggest debtor with the biggest creditor.
function transfersFor(bal) {
  const debt = [], cred = [];
  for (const [id, v] of bal) { if (v < 0) debt.push([id, -v]); else if (v > 0) cred.push([id, v]); }
  const out = [];
  while (debt.length && cred.length) {
    debt.sort((a, b) => b[1] - a[1]); cred.sort((a, b) => b[1] - a[1]);
    const amt = Math.min(debt[0][1], cred[0][1]);
    out.push({ from: debt[0][0], to: cred[0][0], amount: amt });
    debt[0][1] -= amt; cred[0][1] -= amt;
    if (!debt[0][1]) debt.shift();
    if (!cred[0][1]) cred.shift();
  }
  return out;
}
async function shrink(file, max = 1800) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bmp) throw new Error(`${file.name || 'That file'} is not an image this browser can read.`);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.84));
  return { blob, w, h };
}
const CATEGORIES = [['Food', '🍜'], ['Stay', '🛏️'], ['Fuel', '⛽'], ['Transport', '🚕'], ['Tickets', '🎟️'], ['Shopping', '🛍️'], ['Other', '🧾']];
const catIcon = (c) => (CATEGORIES.find((x) => x[0] === c) || CATEGORIES[6])[1];
const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'THB', 'LKR', 'NPR', 'IDR', 'JPY', 'AUD'];
const cash = (minor, cur) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur, maximumFractionDigits: minor % 100 ? 2 : 0, minimumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);
const go = (path) => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')); };

// ---------- shared bits ----------
const Icon = ({ d, fill }) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill=${fill ? 'currentColor' : 'none'}
  stroke=${fill ? 'none' : 'currentColor'} stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d=${d} /></svg>`;
const I = {
  feed: 'M4 5h16v11H9l-5 4z', money: 'M4 7h16v11H4zM4 11h16M8 15h3',
  photos: 'M4 6h16v13H4zM4 16l5-5 4 4 3-3 4 4M15 10h.01', plan: 'M9 4 4 6v14l5-2 6 2 5-2V4l-5 2zM9 4v14M15 6v14',
  plus: 'M12 5v14M5 12h14', send: 'M4 12 20 4l-6 16-3-7z', close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5l-7 7 7 7', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5', people: 'M16 19v-1a4 4 0 0 0-8 0v1M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6',
};

function Avatar({ m, i, size }) {
  if (!m) return null;
  return html`<span class=${'avatar' + (size ? ' ' + size : '')} style=${`--h:${HUES[(i ?? 0) % HUES.length]}`} title=${m.name}>${initials(m.name)}</span>`;
}

function Sheet({ title, onClose, children }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  return html`<div class="scrim" onClick=${(e) => e.target === e.currentTarget && onClose()}>
    <section class="sheet" role="dialog" aria-modal="true" aria-label=${title}>
      <header class="sheet-head"><h2>${title}</h2>
        <button class="iconbtn" onClick=${onClose} aria-label="Close"><${Icon} d=${I.close} /></button></header>
      <div class="sheet-body">${children}</div>
    </section></div>`;
}

function Linked({ text }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((p, i) => (i % 2 ? html`<a href=${p} target="_blank" rel="noopener noreferrer">${p.replace(/^https?:\/\//, '').slice(0, 60)}</a>` : p));
}

// ---------- home ----------
function Home() {
  const trips = Object.entries(store.all()).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  const known = prefs.get('name', '') || trips[0]?.[1].you || '';
  const [open, setOpen] = useState(trips.length === 0);
  const [mode, setMode] = useState('start');
  const [more, setMore] = useState(false);
  const [f, setF] = useState({ name: '', you: known, currency: 'INR', starts: '', ends: '' });
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const body = useRef();
  const [sum, setSum] = useState(null);
  useEffect(() => {
    if (!trips.length) return;
    call('POST', '/api/summary', { trips: trips.map(([rid, t]) => ({ rid, token: t.token })) })
      .then((r) => setSum(Object.fromEntries(r.trips.map((t) => [t.rid, t])))).catch(() => {});
  }, []);
  const live = sum ? Object.values(sum).filter((t) => t.status === 'active') : [];
  // Totals are kept per currency, since rupees and dollars cannot be added together.
  const tally = (pick) => {
    const by = {};
    for (const t of live) { const v = pick(t); if (v > 0) by[t.currency] = (by[t.currency] || 0) + v; }
    return Object.entries(by).map(([cur, v]) => cash(v, cur)).join(' + ');
  };
  const owe = tally((t) => -t.balance), due = tally((t) => t.balance), spent = tally((t) => t.share);
  const mainCur = live.find((t) => t.share > 0)?.currency;
  const cats = {};
  for (const t of live) if (t.currency === mainCur) for (const [c, v] of Object.entries(t.cats)) cats[c] = (cats[c] || 0) + v;
  const topCats = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const ordered = sum ? [...trips].sort((a, b) => (sum[b[0]]?.last || 0) - (sum[a[0]]?.last || 0)) : trips;
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setErr(''); };
  const pick = (m) => { setMode(m); setErr(''); };
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      body.current?.querySelector('.slide input')?.focus({ preventScroll: true });
      body.current?.parentElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 400);
    return () => clearTimeout(t);
  }, [open, mode, more]);

  // With no trip name this is an instant trip: named after the moment, starting today.
  async function start(e) {
    e.preventDefault();
    setBusy(true); setErr('');
    const named = f.name.trim();
    const h = new Date().getHours();
    const part = h < 5 ? 'Late night' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : h < 21 ? 'Evening' : 'Night';
    const payload = named ? { ...f, name: named } : { ...f, name: `${part} outing`, starts: f.starts || today(), ends: f.ends || f.starts || today(), instant: true };
    try {
      const r = await call('POST', '/api/rooms', payload);
      if (!prefs.get('name', '')) prefs.set('name', r.member.name);
      store.set(r.room.id, { token: r.token, name: r.room.name, you: r.member.name, at: Date.now() });
      go('/t/' + r.room.id);
    } catch (x) { setErr(x.message); setBusy(false); }
  }
  async function join(e) {
    e.preventDefault();
    setErr('');
    try { go('/t/' + (await call('GET', '/api/code/' + encodeURIComponent(code.trim()))).rid); }
    catch (x) { setErr(x.message); }
  }
  return html`<main class="home">
    <div class="homebar"><button class="iconbtn" onClick=${() => go('/settings')} aria-label="Settings"><${Icon} d=${I.gear} /></button></div>
    <div class="stone">
      <div class="stone-cap"><span class="brand">Caravan</span></div>
      <div class="stone-body">
        <h1>One room for the whole trip.</h1>
        <p>Chat, photos, receipts, who owes whom, polls and the plan. Share one link and everyone is in.</p>
      </div>
    </div>
    ${spent && html`<section class="glance" aria-label="Your trips at a glance">
      <dl class="stats">
        <div><dt>You owe</dt><dd class=${owe ? 'neg' : 'dim'}>${owe || 'Nothing'}</dd></div>
        <div><dt>You get back</dt><dd class=${due ? 'pos' : 'dim'}>${due || 'Nothing'}</dd></div>
      </dl>
      <div class="glance-foot">
        <p><span>Your share across ${live.length === 1 ? 'your trip' : `${live.length} trips`}</span><strong class="num">${spent}</strong></p>
        ${topCats.length > 0 && html`<ul class="catlist" aria-label="Where most of it went">${topCats.map(([c, v]) => html`<li><span>${catIcon(c)} ${c}</span><span class="num">${cash(v, mainCur)}</span></li>`)}</ul>`}
      </div>
    </section>`}
    ${trips.length > 0 && html`<section class="block">
      <h2>Your trips</h2>
      <ul class="triplist">${ordered.map(([id, t]) => {
        const x = sum?.[id];
        const todo = x?.status === 'active' ? [
          x.requests && `${x.requests} waiting to join`,
          x.polls && `${x.polls} ${x.polls === 1 ? 'poll' : 'polls'} to vote on`,
          x.tasks && `${x.tasks} ${x.tasks === 1 ? 'task' : 'tasks'} for you`].filter(Boolean) : [];
        return html`<li><a class="tripcard" href=${'/t/' + id} onClick=${(e) => { e.preventDefault(); go('/t/' + id); }}>
          <span class="tc-head"><strong>${x?.name || t.name || 'Trip'}</strong>
            ${x?.gone ? html`<span class="stamp off">Unavailable</span>` : x?.status === 'pending' ? html`<span class="stamp wait">Waiting</span>`
              : x?.status === 'declined' ? html`<span class="stamp off">Declined</span>` : x?.ended ? html`<span class="stamp">Wrapped up</span>`
              : x?.instant ? html`<span class="stamp wait">Instant</span>` : ''}</span>
          <span class="tc-meta">${x?.status === 'active'
            ? html`<span>${dateRange(x.starts, x.ends) || 'No dates yet'}</span><span>${x.people} ${x.people === 1 ? 'person' : 'people'}</span>`
            : html`<span>as ${t.you}</span>`}</span>
          ${x?.status === 'active' && html`<span class="tc-foot">
            <span class=${'num ' + (x.balance > 0 ? 'pos' : x.balance < 0 ? 'neg' : 'dim')}>${x.balance > 0 ? `You get ${cash(x.balance, x.currency)}` : x.balance < 0 ? `You owe ${cash(-x.balance, x.currency)}` : x.total ? 'All settled' : 'No expenses yet'}</span>
            ${x.total > 0 && html`<span class="dim">Trip total ${cash(x.total, x.currency)}</span>`}</span>`}
          ${todo.length > 0 && html`<span class="tc-todo">${todo.map((line) => html`<span>${line}</span>`)}</span>`}
        </a></li>`; })}</ul>
    </section>`}

    <section class=${'launch' + (open ? ' open' : '')}>
      <button class="launch-btn" aria-expanded=${open} aria-controls="launch-body" onClick=${() => setOpen(!open)}>
        <span>Start or join a trip</span><span class="launch-plus"><${Icon} d=${I.plus} /></span></button>
      <div class="launch-body" id="launch-body" ref=${body} inert=${!open}><div class="launch-inner">
        <div class="switch" data-mode=${mode} role="tablist" aria-label="Start a trip or join one">
          <span class="switch-pill" aria-hidden="true"></span>
          <button role="tab" aria-selected=${mode === 'start'} onClick=${() => pick('start')}>Start a trip</button>
          <button role="tab" aria-selected=${mode === 'join'} onClick=${() => pick('join')}>Join with a code</button>
        </div>
        ${mode === 'start' ? html`<form class="slide from-left" key="start" onSubmit=${start}>
          <label>Trip name<input value=${f.name} onInput=${set('name')} placeholder="Leave blank to start right away" maxlength="80" /></label>
          ${!known && html`<label>Your name<input value=${f.you} onInput=${set('you')} placeholder="What the group calls you" maxlength="40" required /></label>`}
          ${more ? html`<div class="more">
              <div class="row2">
                <label>From<input type="date" value=${f.starts} onInput=${set('starts')} /></label>
                <label>To<input type="date" value=${f.ends} min=${f.starts} onInput=${set('ends')} /></label></div>
              <label>Currency<select value=${f.currency} onChange=${set('currency')}>${CURRENCIES.map((c) => html`<option value=${c} selected=${c === f.currency}>${c}</option>`)}</select></label>
            </div>`
            : html`<button type="button" class="link" onClick=${() => setMore(true)}>Add dates and currency</button>`}
          ${err && html`<p class="err" role="alert">${err}</p>`}
          <button class="btn primary" disabled=${busy}>${f.name.trim() ? 'Start trip' : 'Start instant trip'}</button>
          <p class="hint">${f.name.trim() ? 'You can add people, dates and everything else once you are in.' : 'No name needed. It opens straight away, and you can name it and add people later.'}</p>
        </form>`
        : html`<form class="slide from-right" key="join" onSubmit=${join}>
          <label>Trip code<input class="codein" value=${code} onInput=${(e) => { setCode(e.target.value); setErr(''); }} placeholder="COORG-7K2Q" autocapitalize="characters" autocomplete="off" required /></label>
          ${err && html`<p class="err" role="alert">${err}</p>`}
          <button class="btn primary">Find trip</button>
          <p class="hint">Whoever started the trip can share its code. An admin lets you in once you ask.</p>
        </form>`}
      </div></div>
    </section>
  </main>`;
}

// ---------- settings ----------
function Settings() {
  const [theme, setTheme] = useState(prefs.get('theme', 'system'));
  const [name, setName] = useState(prefs.get('name', ''));
  const [, redraw] = useState(0);
  const trips = Object.entries(store.all()).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  const pick = (t) => { prefs.set('theme', t === 'system' ? '' : t); setTheme(t); applyTheme(t); };
  return html`<main class="home">
    <header class="pagebar"><button class="iconbtn" onClick=${() => go('/')} aria-label="Back to your trips"><${Icon} d=${I.back} /></button><h1>Settings</h1></header>
    <section class="block card">
      <h2>Appearance</h2>
      <div class="seg wide" role="group" aria-label="Theme">${[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([id, label]) =>
        html`<button class=${theme === id ? 'on' : ''} aria-pressed=${theme === id} onClick=${() => pick(id)}>${label}</button>`)}</div>
      <p class="hint">System follows your phone's light or dark setting.</p>
    </section>
    <section class="block card">
      <h2>New trips</h2>
      <label>Your name<input value=${name} maxlength="40" placeholder="What groups call you" onInput=${(e) => { setName(e.target.value); prefs.set('name', e.target.value.trim()); }} /></label>
      <p class="hint">Filled in for you when you start or join a trip. Trips you are already in keep the name you chose there.</p>
    </section>
    <section class="block">
      <h2>Trips on this phone</h2>
      ${trips.length === 0 && html`<p class="hint">None yet. Start a trip or join one with a code.</p>`}
      <ul class="rows">${trips.map(([id, t]) => html`<li class="row">
        <span class="row-main"><strong>${t.name || 'Trip'}</strong><small>as ${t.you}</small></span>
        <button class="link" onClick=${() => go('/t/' + id)}>Open</button>
        <button class="link danger" onClick=${() => { if (confirm(`Forget "${t.name || 'this trip'}" on this phone? You would need to ask to join again.`)) { store.remove(id); redraw((n) => n + 1); } }}>Forget</button></li>`)}</ul>
    </section>
  </main>`;
}

// ---------- join ----------
function Gate({ room, title, children }) {
  return html`<main class="home">
    <div class="stone">
      <div class="stone-cap"><span class="brand">${room.name}</span></div>
      <div class="stone-body"><h1>${title}</h1>
        <p>${dateRange(room.starts, room.ends) || 'A trip room on Caravan'}</p></div>
    </div>
    ${children}
    <button class="link" onClick=${() => go('/')}>Go to your trips</button>
  </main>`;
}

function Join({ rid, room, onJoined }) {
  const [name, setName] = useState(prefs.get('name', '') || Object.values(store.all())[0]?.you || '');
  const [err, setErr] = useState('');
  async function join(e) {
    e.preventDefault();
    setErr('');
    try {
      const r = await call('POST', `/api/rooms/${rid}/join`, { name });
      const s = { token: r.token, name: room.name, you: r.member.name, at: Date.now() };
      store.set(rid, s);
      onJoined(s);
    } catch (x) { setErr(x.message); }
  }
  return html`<${Gate} room=${room} title="You are invited.">
    <form class="block card" onSubmit=${join}>
      <h2>Ask to join</h2>
      <label>Your name<input value=${name} onInput=${(e) => setName(e.target.value)} placeholder="What the group calls you" maxlength="40" required /></label>
      <p class="hint">A trip admin sees your name and lets you in. Use the name they know you by.</p>
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <button class="btn primary">Ask to join</button>
    </form>
  <//>`;
}

function Waiting({ rid, room, you, onReset }) {
  const declined = you.status === 'declined';
  return html`<${Gate} room=${room} title=${declined ? 'Request declined.' : 'Waiting for approval.'}>
    <div class="block card">
      ${declined
        ? html`<p>An admin declined the request from <strong>${you.name}</strong>. If that was a mistake, ask them and send a new request.</p>`
        : html`<p>Your request as <strong>${you.name}</strong> is with the trip admins. This page opens the room by itself the moment one of them approves.</p>
          <p class="hint waitdot" role="status">Still waiting</p>`}
      <button class="btn" onClick=${() => { store.remove(rid); onReset(); }}>${declined ? 'Send a new request' : 'Cancel and use another name'}</button>
    </div>
  <//>`;
}

// ---------- feed ----------
function Poll({ doc, ctx }) {
  const d = doc.data;
  const mine = d.votes[ctx.me.id] || [];
  const voters = Object.keys(d.votes).length;
  const count = (id) => Object.values(d.votes).filter((v) => v.includes(id)).length;
  const top = Math.max(1, ...d.options.map((o) => count(o.id)));
  function pick(id) {
    if (d.closed) return;
    const next = d.multi ? (mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id]) : (mine.includes(id) ? [] : [id]);
    ctx.run(() => call('POST', `${ctx.base}/docs/${doc.id}/vote`, { optionIds: next }, ctx.token));
  }
  return html`<article class="poll">
    <p class="poll-q">${d.question}</p>
    <div class="poll-opts">${d.options.map((o) => {
      const n = count(o.id);
      const who = Object.entries(d.votes).filter(([, v]) => v.includes(o.id)).map(([m]) => ctx.name(m));
      return html`<button class=${'opt' + (mine.includes(o.id) ? ' on' : '')} disabled=${d.closed} aria-pressed=${mine.includes(o.id)}
        onClick=${() => pick(o.id)} title=${who.join(', ')}>
        <span class="opt-bar" style=${`width:${(n / top) * 100}%`}></span>
        <span class="opt-label">${o.label}</span><span class="opt-n">${n || ''}</span></button>`;
    })}</div>
    <footer class="meta">
      <span class=${'stamp' + (d.closed ? ' off' : '')}>${d.closed ? 'Closed' : 'Open'}</span><span>${d.closed ? '' : d.multi ? 'Pick any, ' : 'Pick one, '}${voters} of ${ctx.members.length} voted</span>
      ${doc.by === ctx.me.id && html`<button class="link" onClick=${() => ctx.patch(doc.id, { closed: !d.closed })}>${d.closed ? 'Reopen poll' : 'Close poll'}</button>`}
      ${doc.by === ctx.me.id && html`<button class="link danger" onClick=${() => ctx.del(doc.id)}>Delete</button>`}
    </footer>
  </article>`;
}

const albumHost = (url) => {
  let h = '';
  try { h = new URL(url).hostname.replace(/^www\./, ''); } catch { return 'Album'; }
  if (/photos\.app\.goo\.gl|photos\.google\.com/.test(h)) return 'Google Photos';
  if (/icloud\.com/.test(h)) return 'iCloud';
  if (/drive\.google\.com/.test(h)) return 'Google Drive';
  if (/dropbox\.com/.test(h)) return 'Dropbox';
  if (/onedrive|1drv\.ms/.test(h)) return 'OneDrive';
  return h;
};

function FeedEntry({ it, ctx, showWho }) {
  const mine = it.by === ctx.me.id;
  const who = ctx.name(it.by);
  const d = it.data;
  let body;
  if (it.type === 'post') {
    body = html`<div class=${'bubble' + (d.kind === 'fact' ? ' fact' : '')}>
      ${d.kind === 'fact' && html`<span class="fact-tag">Trip trivia</span>`}
      <${Linked} text=${d.text} /></div>`;
  } else if (it.type === 'album') {
    body = html`<a class="ticket" href=${d.url} target="_blank" rel="noopener noreferrer">
      <span class="ticket-ico">🖼️</span>
      <span class="ticket-main"><strong>${d.title || 'Photo album'}</strong><small>Opens in ${albumHost(d.url)}</small></span></a>`;
  } else if (it.type === 'poll') {
    body = html`<${Poll} doc=${it} ctx=${ctx} />`;
  } else if (it.type === 'expense') {
    const share = d.shares[ctx.me.id] || 0;
    body = html`<button class="ticket" onClick=${() => ctx.open({ kind: 'expenseView', id: it.id })}>
      <span class="ticket-ico">${catIcon(d.category)}</span>
      <span class="ticket-main"><strong>${d.title}</strong>
        <small>${ctx.name(d.paidBy)} paid. ${share ? `Your share ${ctx.fmt(share)}` : 'You are not in this one'}</small></span>
      <span class="ticket-amt">${ctx.fmt(d.amount)}</span></button>`;
  } else {
    const line = it.type === 'settlement' ? `${ctx.name(d.from)} paid ${ctx.name(d.to)} ${ctx.fmt(d.amount)}`
      : it.type === 'todo' ? `${who} added a task: ${d.title}`
      : it.type === 'stop' ? `${who} added a stop: ${d.title}`
      : `${who} added a ride: ${d.vehicle}`;
    return html`<li class="event"><span>${line}</span>${it.type === 'settlement' && html` <span class="stamp">Paid</span>`}</li>`;
  }
  return html`<li class=${'entry' + (mine ? ' mine' : '')} style=${`--h:${HUES[Math.max(0, ctx.idx(it.by)) % HUES.length]}`}>
    ${showWho && !mine && html`<${Avatar} m=${ctx.member(it.by)} i=${ctx.idx(it.by)} size="sm" />`}
    <div class="entry-col">
      ${showWho && html`<span class="who">${who}<time>${tsTime(it.created_at)}</time></span>`}
      ${body}
      ${mine && it.type === 'post' && html`<button class="link danger tiny" onClick=${() => ctx.del(it.id)}>Delete</button>`}
    </div></li>`;
}

function Feed({ ctx }) {
  const items = ctx.docs;
  const end = useRef();
  const [text, setText] = useState('');
  const [menu, setMenu] = useState(false);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [items.length]);
  function send(e) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText('');
    ctx.add('post', { text: t });
  }
  const pick = (kind) => { setMenu(false); ctx.open({ kind }); };
  let lastDay = '', lastBy = '';
  return html`<div class="feed">
    <ol class="stream">
      ${items.length === 0 && html`<li class="empty"><h3>Nothing here yet.</h3><p>Say hello, share the album link, or add what you have already paid for.</p></li>`}
      ${items.map((it) => {
        const day = tsDay(it.created_at);
        const newDay = day !== lastDay;
        const plain = ['post', 'album', 'poll', 'expense'].includes(it.type);
        const showWho = newDay || lastBy !== it.by + (plain ? '' : '!');
        lastDay = day; lastBy = plain ? it.by : '';
        return html`${newDay && html`<li class="day" key=${'d' + it.id}><span>${day}</span></li>`}
          <${FeedEntry} key=${it.id} it=${it} ctx=${ctx} showWho=${showWho} />`;
      })}
      <li ref=${end} class="end"></li>
    </ol>
    ${!ctx.room.ended && html`<form class="composer" onSubmit=${send}>
      ${menu && html`<div class="menu" role="menu">
        <button type="button" role="menuitem" onClick=${() => pick('album')}>Photo album link</button>
        <button type="button" role="menuitem" onClick=${() => pick('expense')}>Expense</button>
        <button type="button" role="menuitem" onClick=${() => pick('poll')}>Poll</button>
        <button type="button" role="menuitem" onClick=${() => pick('fact')}>Trip trivia</button>
      </div>`}
      <button type="button" class="iconbtn add" aria-label="Add an album link, an expense, a poll or trivia" aria-expanded=${menu} onClick=${() => setMenu(!menu)}><${Icon} d=${I.plus} /></button>
      <input value=${text} onInput=${(e) => setText(e.target.value)} placeholder="Message the group, or paste a link" aria-label="Message" maxlength="4000" />
      <button class="iconbtn sendbtn" aria-label="Send message" disabled=${!text.trim()}><${Icon} d=${I.send} /></button>
    </form>`}
  </div>`;
}

// ---------- money ----------
function ExpenseSheet({ ctx, doc, preset, onClose }) {
  const src = doc?.data || preset || {};
  const everyone = ctx.members.map((m) => m.id);
  const [title, setTitle] = useState(src.title || '');
  const [amount, setAmount] = useState(src.amount ? String(src.amount / 100) : '');
  const [paidBy, setPaidBy] = useState(src.paidBy || ctx.me.id);
  const [category, setCategory] = useState(src.category || 'Food');
  const [date, setDate] = useState(src.date || today());
  const [mode, setMode] = useState(src.mode || 'equal');
  const [among, setAmong] = useState(src.shares ? Object.keys(src.shares) : src.among || everyone);
  const [exact, setExact] = useState(() => Object.fromEntries(Object.entries(src.shares || {}).map(([k, v]) => [k, String(v / 100)])));
  const [rideId, setRideId] = useState(src.rideId || '');
  const [receipt, setReceipt] = useState(src.receipt || null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rides = ctx.docs.filter((d) => d.type === 'ride');
  const total = parseAmount(amount);
  const shares = mode === 'equal' ? splitEqual(total, among)
    : Object.fromEntries(everyone.map((id) => [id, parseAmount(exact[id] || 0)]).filter(([, v]) => v > 0));
  const left = total - Object.values(shares).reduce((a, b) => a + b, 0);
  const toggle = (id) => setAmong(among.includes(id) ? among.filter((x) => x !== id) : [...among, id]);
  function chooseRide(id) {
    setRideId(id);
    const r = rides.find((x) => x.id === id);
    if (r) { setMode('equal'); setAmong(r.data.riders); }
  }
  async function attach(e) {
    const f = e.target.files[0];
    if (!f) return;
    setBusy(true); setErr('');
    try { setReceipt((await ctx.upload(f)).file); } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  async function save(e) {
    e.preventDefault();
    if (!total) return setErr('Enter an amount above zero.');
    if (mode === 'equal' && !among.length) return setErr('Pick at least one person to split between.');
    if (left !== 0) return setErr(left > 0 ? `${ctx.fmt(left)} is still unassigned.` : `The shares are ${ctx.fmt(-left)} over the total.`);
    setBusy(true); setErr('');
    const data = { title, amount: total, paidBy, category, date, mode, shares, receipt, rideId: category === 'Fuel' ? rideId || null : null };
    try {
      if (doc) await call('PATCH', `${ctx.base}/docs/${doc.id}`, { data }, ctx.token);
      else await call('POST', `${ctx.base}/docs`, { type: 'expense', data }, ctx.token);
      onClose();
    } catch (x) { setErr(x.message); setBusy(false); }
  }
  return html`<${Sheet} title=${doc ? 'Edit expense' : 'Add expense'} onClose=${onClose}>
    <form class="form" onSubmit=${save}>
      <label>What was it for<input value=${title} onInput=${(e) => setTitle(e.target.value)} placeholder="Dinner at the dhaba" maxlength="120" required /></label>
      <div class="row2">
        <label>Amount (${ctx.room.currency})<input class="num" inputmode="decimal" value=${amount} onInput=${(e) => setAmount(e.target.value)} placeholder="0" required /></label>
        <label>Paid by<select value=${paidBy} onChange=${(e) => setPaidBy(e.target.value)}>${ctx.members.map((m) => html`<option value=${m.id}>${m.id === ctx.me.id ? 'You' : m.name}</option>`)}</select></label>
      </div>
      <fieldset><legend>Category</legend><div class="chips">${CATEGORIES.map(([c, ico]) => html`<button type="button" class=${'chip' + (category === c ? ' on' : '')} aria-pressed=${category === c} onClick=${() => setCategory(c)}>${ico} ${c}</button>`)}</div></fieldset>
      ${category === 'Fuel' && rides.length > 0 && html`<label>For which ride<select value=${rideId} onChange=${(e) => chooseRide(e.target.value)}>
        <option value="">Not tied to a ride</option>${rides.map((r) => html`<option value=${r.id}>${r.data.vehicle}</option>`)}</select></label>`}
      <fieldset><legend>Split</legend>
        <div class="seg"><button type="button" class=${mode === 'equal' ? 'on' : ''} onClick=${() => setMode('equal')}>Equally</button>
          <button type="button" class=${mode === 'exact' ? 'on' : ''} onClick=${() => setMode('exact')}>Exact amounts</button></div>
        <ul class="splitlist">${ctx.members.map((m, i) => html`<li>
          <label class="check">${mode === 'equal' && html`<input type="checkbox" checked=${among.includes(m.id)} onChange=${() => toggle(m.id)} />`}
            <${Avatar} m=${m} i=${i} size="sm" /><span>${m.id === ctx.me.id ? 'You' : m.name}</span></label>
          ${mode === 'equal' ? html`<span class="num dim">${shares[m.id] ? ctx.fmt(shares[m.id]) : ''}</span>`
            : html`<input class="num small" inputmode="decimal" aria-label=${`Amount for ${m.name}`} placeholder="0" value=${exact[m.id] || ''} onInput=${(e) => setExact({ ...exact, [m.id]: e.target.value })} />`}
        </li>`)}</ul>
        ${mode === 'exact' && total > 0 && html`<p class=${'hint' + (left ? ' warn' : '')}>${left === 0 ? 'Adds up to the total.' : left > 0 ? `${ctx.fmt(left)} left to assign` : `${ctx.fmt(-left)} over the total`}</p>`}
      </fieldset>
      <div class="row2">
        <label>Date<input type="date" value=${date} onInput=${(e) => setDate(e.target.value)} /></label>
        <label>Receipt<input type="file" accept="image/*" capture="environment" onChange=${attach} /></label>
      </div>
      ${receipt && html`<div class="attached"><img src=${'/uploads/' + receipt} alt="Receipt" /><button type="button" class="link danger" onClick=${() => setReceipt(null)}>Remove receipt</button></div>`}
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <button class="btn primary" disabled=${busy}>${doc ? 'Save changes' : 'Add expense'}</button>
    </form>
  <//>`;
}

function ExpenseView({ ctx, id, onClose }) {
  const doc = ctx.docs.find((x) => x.id === id);
  if (!doc) return null;
  const d = doc.data;
  return html`<${Sheet} title=${d.title} onClose=${onClose}>
    <div class="receipt">
      <p class="receipt-total num">${ctx.fmt(d.amount)}</p>
      <p class="meta">${catIcon(d.category)} ${d.category}${d.date ? ', ' + dayLabel(d.date) : ''}. Paid by ${ctx.name(d.paidBy)}.</p>
      <ul class="lines">${Object.entries(d.shares).map(([m, v]) => html`<li><span>${ctx.name(m)}</span><span class="num">${ctx.fmt(v)}</span></li>`)}</ul>
    </div>
    ${d.receipt && html`<a class="receipt-img" href=${'/uploads/' + d.receipt} target="_blank" rel="noopener"><img src=${'/uploads/' + d.receipt} alt="Receipt photo" /></a>`}
    ${!d.receipt && html`<p class="hint">No receipt attached.</p>`}
    ${doc.by === ctx.me.id ? html`<div class="row2">
      <button class="btn" onClick=${() => ctx.open({ kind: 'expense', doc })}>Edit expense</button>
      <button class="btn danger" onClick=${() => { ctx.del(doc.id); onClose(); }}>Delete expense</button></div>`
      : html`<p class="hint">Added by ${ctx.name(doc.by)}. Only they can change it.</p>`}
  <//>`;
}

function PaymentSheet({ ctx, onClose }) {
  const others = ctx.members.filter((m) => m.id !== ctx.me.id);
  const [from, setFrom] = useState(ctx.me.id);
  const [to, setTo] = useState(others[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [err, setErr] = useState('');
  async function save(e) {
    e.preventDefault();
    try { await call('POST', `${ctx.base}/docs`, { type: 'settlement', data: { from, to, amount: parseAmount(amount) } }, ctx.token); onClose(); }
    catch (x) { setErr(x.message); }
  }
  const opts = ctx.members.map((m) => html`<option value=${m.id}>${m.id === ctx.me.id ? 'You' : m.name}</option>`);
  return html`<${Sheet} title="Record a payment" onClose=${onClose}>
    <form class="form" onSubmit=${save}>
      <p class="hint">Use this when someone has paid someone back outside the app, by UPI or cash.</p>
      <div class="row2"><label>Who paid<select value=${from} onChange=${(e) => setFrom(e.target.value)}>${opts}</select></label>
        <label>Who received<select value=${to} onChange=${(e) => setTo(e.target.value)}>${opts}</select></label></div>
      <label>Amount (${ctx.room.currency})<input class="num" inputmode="decimal" value=${amount} onInput=${(e) => setAmount(e.target.value)} placeholder="0" required /></label>
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <button class="btn primary">Record payment</button>
    </form>
  <//>`;
}

function Money({ ctx }) {
  const bal = useMemo(() => balancesOf(ctx.docs, ctx.members), [ctx.docs, ctx.members]);
  const transfers = useMemo(() => transfersFor(bal), [bal]);
  const mine = bal.get(ctx.me.id) || 0;
  const expenses = ctx.docs.filter((d) => d.type === 'expense').reverse();
  const payments = ctx.docs.filter((d) => d.type === 'settlement').reverse();
  const total = expenses.reduce((a, d) => a + d.data.amount, 0);
  const myShare = expenses.reduce((a, d) => a + (d.data.shares[ctx.me.id] || 0), 0);
  const pay = (t) => ctx.add('settlement', t);
  return html`<div class="pane">
    <section class="receipt">
      <p class="receipt-label">${mine > 0 ? 'You get back' : mine < 0 ? 'You owe' : expenses.length ? 'You are all square' : 'No expenses yet'}</p>
      ${mine !== 0 && html`<p class=${'receipt-total num ' + (mine > 0 ? 'pos' : 'neg')}>${ctx.fmt(Math.abs(mine))}</p>`}
      ${expenses.length > 0 && html`<ul class="lines">
        <li><span>Trip total</span><span class="num">${ctx.fmt(total)}</span></li>
        <li><span>Your share of it</span><span class="num">${ctx.fmt(myShare)}</span></li></ul>`}
      ${expenses.length === 0 && html`<p class="hint">Add what anyone has paid for. Caravan works out who owes whom.</p>`}
    </section>

    ${transfers.length > 0 && html`<section class="block">
      <h2>To settle up</h2>
      <ul class="rows">${transfers.map((t) => html`<li class="row">
        <span class="row-main"><strong>${ctx.name(t.from)}</strong> pays <strong>${ctx.name(t.to)}</strong></span>
        <span class="num">${ctx.fmt(t.amount)}</span>
        <button class="btn sm" onClick=${() => pay(t)}>Mark paid</button></li>`)}</ul>
      <p class="hint">The fewest payments that clear everyone. Mark one paid once the money has moved.</p>
    </section>`}
    ${transfers.length === 0 && expenses.length > 0 && html`<section class="block"><p class="allclear">Everyone is settled. Nothing is pending.</p></section>`}

    <section class="block">
      <h2>Where everyone stands</h2>
      <ul class="rows">${[...bal.keys()].map((id) => ctx.member(id)).filter((m) => m && (m.status === 'active' || bal.get(m.id))).map((m) => { const v = bal.get(m.id) || 0; return html`<li class="row">
        <${Avatar} m=${m} i=${ctx.idx(m.id)} size="sm" /><span class="row-main">${m.id === ctx.me.id ? 'You' : m.name}${m.status === 'removed' ? ' (left)' : ''}</span>
        <span class=${'num ' + (v > 0 ? 'pos' : v < 0 ? 'neg' : 'dim')}>${v > 0 ? 'gets ' : v < 0 ? 'owes ' : ''}${v ? ctx.fmt(Math.abs(v)) : 'settled'}</span></li>`; })}</ul>
    </section>

    <section class="block">
      <div class="block-head"><h2>Expenses</h2>
        ${!ctx.room.ended && html`<button class="btn sm primary" onClick=${() => ctx.open({ kind: 'expense' })}>Add expense</button>`}</div>
      <ul class="rows">${expenses.map((e) => html`<li><button class="row tap" onClick=${() => ctx.open({ kind: 'expenseView', id: e.id })}>
        <span class="ticket-ico">${catIcon(e.data.category)}</span>
        <span class="row-main"><strong>${e.data.title}</strong><small>${ctx.name(e.data.paidBy)} paid${e.data.receipt ? ', receipt attached' : ''}</small></span>
        <span class="num">${ctx.fmt(e.data.amount)}</span></button></li>`)}</ul>
    </section>

    <section class="block">
      <div class="block-head"><h2>Payments</h2><button class="btn sm" onClick=${() => ctx.open({ kind: 'payment' })}>Record a payment</button></div>
      ${payments.length === 0 && html`<p class="hint">Payments between people show up here.</p>`}
      <ul class="rows">${payments.map((p) => html`<li class="row">
        <span class="row-main">${ctx.name(p.data.from)} paid ${ctx.name(p.data.to)}<small>${tsDay(p.created_at)}, recorded by ${ctx.name(p.by)}</small></span>
        <span class="stamp">Paid</span><span class="num">${ctx.fmt(p.data.amount)}</span>
        ${p.by === ctx.me.id && html`<button class="link danger" onClick=${() => ctx.del(p.id)}>Undo</button>`}</li>`)}</ul>
    </section>
  </div>`;
}

// ---------- photos ----------
function Photos({ ctx }) {
  const [tab, setTab] = useState('albums');
  const albums = ctx.docs.filter((d) => d.type === 'album').reverse();
  const receipts = ctx.docs.filter((d) => d.type === 'expense' && d.data.receipt).reverse();
  return html`<div class="pane">
    <div class="block-head">
      <div class="seg"><button class=${tab === 'albums' ? 'on' : ''} onClick=${() => setTab('albums')}>Albums</button>
        <button class=${tab === 'receipts' ? 'on' : ''} onClick=${() => setTab('receipts')}>Receipts</button></div>
      ${tab === 'albums' && !ctx.room.ended && html`<button class="btn sm primary" onClick=${() => ctx.open({ kind: 'album' })}>Add album link</button>`}
    </div>
    ${tab === 'albums' && (albums.length ? html`<ul class="rows">${albums.map((a) => html`<li class="row">
        <span class="ticket-ico">🖼️</span>
        <a class="row-main albumlink" href=${a.data.url} target="_blank" rel="noopener noreferrer"><strong>${a.data.title || 'Photo album'}</strong>
          <small>${albumHost(a.data.url)}, added by ${ctx.name(a.by).replace('You', 'you')}</small></a>
        ${a.by === ctx.me.id && html`<button class="link danger" onClick=${() => ctx.del(a.id)}>Remove</button>`}</li>`)}</ul>`
      : html`<div class="empty"><h3>No albums yet.</h3><p>Make a shared album in Google Photos, iCloud or Drive and paste its link here. Photos stay full quality in your own account, and everyone in the trip gets one place to find them.</p></div>`)}
    ${tab === 'receipts' && (receipts.length ? html`<div class="album">${receipts.map((e) => html`<button class="pcell" onClick=${() => ctx.open({ kind: 'expenseView', id: e.id })}>
        <img src=${'/uploads/' + e.data.receipt} alt=${`Receipt for ${e.data.title}`} loading="lazy" /><span class="cap">${e.data.title}, ${ctx.fmt(e.data.amount)}</span></button>`)}</div>`
      : html`<div class="empty"><h3>No receipts yet.</h3><p>Attach a receipt photo when you add an expense and it shows up here.</p></div>`)}
  </div>`;
}

function AlbumSheet({ ctx, onClose }) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  return html`<${Sheet} title="Add album link" onClose=${onClose}>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); ctx.add('album', { url, title }).then((ok) => ok && onClose()); }}>
      <label>Album link<input type="url" inputmode="url" value=${url} onInput=${(e) => setUrl(e.target.value)} placeholder="https://photos.app.goo.gl/…" required /></label>
      <label>Name it<input value=${title} onInput=${(e) => setTitle(e.target.value)} placeholder="Day 1, Asha's camera" maxlength="80" /></label>
      <p class="hint">Check the album is shared so that anyone with the link can view it. Caravan keeps only the link, never the photos.</p>
      <button class="btn primary">Add album link</button>
    </form>
  <//>`;
}

// ---------- plan ----------
function TaskLog({ ctx, todos }) {
  const nm = (id) => (id === ctx.me.id ? 'you' : ctx.member(id)?.name || 'someone');
  const lines = todos.flatMap((t) => (t.data.log || []).map((l) => ({ ...l, title: t.data.title }))).reverse().sort((a, b) => b.at - a.at);
  if (!lines.length) return null;
  const say = (l) => {
    const task = `“${l.title}”`;
    const text = l.action === 'created' ? `${nm(l.by)} added ${task}`
      : l.action === 'assigned' ? (l.by === l.to ? `${nm(l.by)} took ${task}` : `${nm(l.by)} assigned ${task} to ${nm(l.to)}`)
      : l.action === 'unassigned' ? `${nm(l.by)} took ${task} off ${l.from === l.by ? 'their own list' : nm(l.from)}`
      : l.action === 'done' ? `${nm(l.by)} marked ${task} done`
      : l.action === 'reopened' ? `${nm(l.by)} reopened ${task}`
      : `${nm(l.by)} renamed “${l.was}” to ${task}`;
    return text[0].toUpperCase() + text.slice(1);
  };
  return html`<details class="tasklog"><summary>Task log, ${lines.length} ${lines.length === 1 ? 'entry' : 'entries'}</summary>
    <ol>${lines.map((l) => html`<li><span>${say(l)}</span><time>${tsDay(l.at)}, ${tsTime(l.at)}</time></li>`)}</ol></details>`;
}

function Plan({ ctx }) {
  const rides = ctx.docs.filter((d) => d.type === 'ride');
  const stops = ctx.docs.filter((d) => d.type === 'stop').sort((a, b) => ((a.data.day || '9') + (a.data.time || '99')).localeCompare((b.data.day || '9') + (b.data.time || '99')));
  const todos = ctx.docs.filter((d) => d.type === 'todo');
  const open = !ctx.room.ended;
  const [ride, setRide] = useState({ vehicle: '', owner: ctx.me.id, seats: 4 });
  const [stop, setStop] = useState({ title: '', day: ctx.room.starts || '', time: '' });
  const [todo, setTodo] = useState({ title: '', assignee: '' });
  const seat = (r, inn) => ctx.run(() => call('POST', `${ctx.base}/docs/${r.id}/seat`, { in: inn }, ctx.token));
  const fuelOf = (r) => ctx.docs.filter((d) => d.type === 'expense' && d.data.rideId === r.id).reduce((a, d) => a + d.data.amount, 0);
  let lastDay = null;
  return html`<div class="pane">
    <section class="block">
      <h2>Rides</h2>
      ${rides.length === 0 && html`<p class="hint">Add each car or bike going on the trip, so people can pick a seat and fuel gets split between the right riders.</p>`}
      <ul class="cards">${rides.map((r) => {
        const d = r.data, inside = d.riders.includes(ctx.me.id), fuel = fuelOf(r);
        return html`<li class="card ride">
          <div class="block-head"><div><strong class="ride-name">${d.vehicle}</strong><small>${`${d.owner === ctx.me.id ? 'Yours' : ctx.member(d.owner)?.name + "'s"}, ${d.riders.length} of ${d.seats} seats taken`}</small></div>
            ${fuel > 0 && html`<span class="num">⛽ ${ctx.fmt(fuel)}</span>`}</div>
          <div class="seats">${Array.from({ length: d.seats }, (_, i) => d.riders[i]
            ? html`<${Avatar} m=${ctx.member(d.riders[i])} i=${ctx.idx(d.riders[i])} />` : html`<span class="avatar free" aria-label="Free seat"></span>`)}</div>
          ${open && html`<div class="actions">
            ${inside ? d.owner !== ctx.me.id && html`<button class="btn sm" onClick=${() => seat(r, false)}>Leave this ride</button>`
              : d.riders.length < d.seats && html`<button class="btn sm primary" onClick=${() => seat(r, true)}>Take a seat</button>`}
            <button class="btn sm" onClick=${() => ctx.open({ kind: 'expense', preset: { title: `Fuel for ${d.vehicle}`, category: 'Fuel', rideId: r.id, among: d.riders, paidBy: d.owner } })}>Log fuel</button>
            <button class="link danger" onClick=${() => ctx.del(r.id)}>Remove</button></div>`}
        </li>`; })}</ul>
      ${open && html`<form class="inline" onSubmit=${(e) => { e.preventDefault(); ctx.add('ride', ride).then((ok) => ok && setRide({ ...ride, vehicle: '' })); }}>
        <input value=${ride.vehicle} onInput=${(e) => setRide({ ...ride, vehicle: e.target.value })} placeholder="White Creta" aria-label="Vehicle" required />
        <select value=${ride.owner} aria-label="Whose vehicle" onChange=${(e) => setRide({ ...ride, owner: e.target.value })}>${ctx.members.map((m) => html`<option value=${m.id}>${m.id === ctx.me.id ? 'Mine' : m.name + "'s"}</option>`)}</select>
        <input class="tiny-in" type="number" min="1" max="60" value=${ride.seats} aria-label="Seats" onInput=${(e) => setRide({ ...ride, seats: e.target.value })} />
        <button class="btn sm">Add ride</button></form>`}
    </section>

    <section class="block">
      <h2>Itinerary</h2>
      ${stops.length === 0 && html`<p class="hint">List the stops in order: where you are going, and when.</p>`}
      <ol class="stops">${stops.map((s) => {
        const head = s.data.day !== lastDay; lastDay = s.data.day;
        return html`${head && html`<li class="stop-day">${s.data.day ? dayLabel(s.data.day) : 'No date yet'}</li>`}
          <li class="stop"><time>${s.data.time || ''}</time><span>${s.data.title}</span>
            ${open && html`<button class="link danger" onClick=${() => ctx.del(s.id)}>Remove</button>`}</li>`; })}</ol>
      ${open && html`<form class="inline" onSubmit=${(e) => { e.preventDefault(); ctx.add('stop', stop).then((ok) => ok && setStop({ ...stop, title: '', time: '' })); }}>
        <input value=${stop.title} onInput=${(e) => setStop({ ...stop, title: e.target.value })} placeholder="Abbey Falls" aria-label="Stop" required />
        <input type="date" value=${stop.day} aria-label="Day" onInput=${(e) => setStop({ ...stop, day: e.target.value })} />
        <input type="time" value=${stop.time} aria-label="Time" onInput=${(e) => setStop({ ...stop, time: e.target.value })} />
        <button class="btn sm">Add stop</button></form>`}
    </section>

    <section class="block">
      <h2>Tasks</h2>
      ${todos.length === 0 && html`<p class="hint">Bookings to make, things to pack, who is bringing the speaker. Give each one to a person.</p>`}
      <ul class="rows">${todos.map((t) => {
        const given = [...(t.data.log || [])].reverse().find((l) => l.action === 'assigned');
        return html`<li class=${'task' + (t.data.done ? ' done' : '')}>
          <div class="row todo">
            <label class="check"><input type="checkbox" checked=${t.data.done} onChange=${() => ctx.patch(t.id, { done: !t.data.done })} /><span>${t.data.title}</span></label>
            ${t.data.done && html`<span class="stamp">Done</span>`}
            ${open && html`<button class="link danger" onClick=${() => ctx.del(t.id)}>Remove</button>`}</div>
          <div class="task-meta">
            <select aria-label=${`Who does: ${t.data.title}`} value=${t.data.assignee || ''} disabled=${!open} onChange=${(e) => ctx.patch(t.id, { assignee: e.target.value || null })}>
              <option value="">Nobody yet</option>${ctx.members.map((m) => html`<option value=${m.id}>${m.id === ctx.me.id ? 'You' : m.name}</option>`)}</select>
            <small>${!t.data.assignee ? 'Not assigned' : !given ? '' : given.by === given.to ? 'Picked it up themselves' : `Assigned by ${ctx.name(given.by).replace('You', 'you')}`}</small>
          </div></li>`; })}</ul>
      ${open && html`<form class="inline" onSubmit=${(e) => { e.preventDefault(); ctx.add('todo', { title: todo.title, assignee: todo.assignee || null }).then((ok) => ok && setTodo({ title: '', assignee: '' })); }}>
        <input value=${todo.title} onInput=${(e) => setTodo({ ...todo, title: e.target.value })} placeholder="Book the homestay" aria-label="Task" required />
        <select value=${todo.assignee} aria-label="Assign to" onChange=${(e) => setTodo({ ...todo, assignee: e.target.value })}>
          <option value="">Assign later</option>${ctx.members.map((m) => html`<option value=${m.id}>${m.id === ctx.me.id ? 'Me' : m.name}</option>`)}</select>
        <button class="btn sm">Add task</button></form>`}
      <${TaskLog} ctx=${ctx} todos=${todos} />
    </section>
  </div>`;
}

// ---------- small sheets ----------
function PollSheet({ ctx, onClose }) {
  const [question, setQ] = useState('');
  const [opts, setOpts] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const [err, setErr] = useState('');
  async function save(e) {
    e.preventDefault();
    try { await call('POST', `${ctx.base}/docs`, { type: 'poll', data: { question, multi, options: opts.map((label) => ({ label })) } }, ctx.token); onClose(); }
    catch (x) { setErr(x.message); }
  }
  return html`<${Sheet} title="Ask the group" onClose=${onClose}>
    <form class="form" onSubmit=${save}>
      <label>Question<input value=${question} onInput=${(e) => setQ(e.target.value)} placeholder="Where do we eat tonight?" maxlength="200" required /></label>
      <fieldset><legend>Options</legend>
        ${opts.map((o, i) => html`<input value=${o} aria-label=${`Option ${i + 1}`} placeholder=${`Option ${i + 1}`} maxlength="100"
          onInput=${(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />`)}
        ${opts.length < 10 && html`<button type="button" class="link" onClick=${() => setOpts([...opts, ''])}>Add another option</button>`}
      </fieldset>
      <label class="check"><input type="checkbox" checked=${multi} onChange=${() => setMulti(!multi)} /><span>Let people pick more than one</span></label>
      ${err && html`<p class="err" role="alert">${err}</p>`}
      <button class="btn primary">Post poll</button>
    </form>
  <//>`;
}

function FactSheet({ ctx, onClose }) {
  const [text, setText] = useState('');
  return html`<${Sheet} title="Trip trivia" onClose=${onClose}>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); ctx.add('post', { text, kind: 'fact' }).then((ok) => ok && onClose()); }}>
      <label>Something worth knowing<textarea rows="4" value=${text} onInput=${(e) => setText(e.target.value)} placeholder="The falls are best before 9 am, and the last ferry leaves at 5." maxlength="4000" required></textarea></label>
      <button class="btn primary">Post trivia</button>
    </form>
  <//>`;
}

function PeopleSheet({ ctx, onClose }) {
  const admin = ctx.me.role === 'admin';
  const [name, setName] = useState('');
  const [copied, setCopied] = useState(false);
  const [as, setAs] = useState({});
  const link = location.origin + '/t/' + ctx.rid;
  const post = (path, body) => ctx.run(() => call('POST', `${ctx.base}/members/${path}`, body || {}, ctx.token));
  const room = (body) => ctx.run(() => call('PATCH', ctx.base, body, ctx.token));
  async function share() {
    const text = `Join "${ctx.room.name}" on Caravan. Trip code: ${ctx.room.code}`;
    if (navigator.share) { try { await navigator.share({ title: ctx.room.name, text, url: link }); return; } catch { /* cancelled */ } }
    try { await navigator.clipboard.writeText(`${text}\n${link}`); setCopied(true); } catch { prompt('Copy this link', link); }
  }
  // Suggest matching a request to someone already added under the same name.
  const guess = (r) => ctx.members.find((m) => !m.joined && m.name.toLowerCase() === r.name.toLowerCase())?.id || '';
  return html`<${Sheet} title="People" onClose=${onClose}>
    <div class="codecard">
      <div><span class="hint">Trip code</span><strong class="code">${ctx.room.code}</strong></div>
      <button class="btn sm primary" onClick=${share}>${copied ? 'Invite copied' : 'Share invite'}</button>
    </div>
    <p class="hint">${ctx.room.open_join ? 'Anyone with the code or link joins straight away.' : 'Anyone with the code or link can ask to join. An admin approves each person.'}</p>

    ${ctx.requests.length > 0 && html`<section class="block">
      <h2>Waiting to join</h2>
      <ul class="rows">${ctx.requests.map((r) => { const pick = as[r.id] ?? guess(r); return html`<li class="req">
        <div class="row"><${Avatar} m=${r} i=${ctx.idx(r.id)} size="sm" /><span class="row-main"><strong>${r.name}</strong><small>Asked ${tsDay(r.created_at).toLowerCase()} at ${tsTime(r.created_at)}</small></span><span class="stamp wait">Waiting</span></div>
        ${admin ? html`<div class="req-actions">
          <select aria-label=${`Who is ${r.name}`} value=${pick} onChange=${(e) => setAs({ ...as, [r.id]: e.target.value })}>
            <option value="">A new person</option>
            ${ctx.members.filter((m) => m.id !== ctx.me.id).map((m) => html`<option value=${m.id}>This is ${m.name}${m.joined ? ' on a new phone' : ''}</option>`)}</select>
          <button class="btn sm primary" onClick=${() => post(`${r.id}/approve`, pick ? { as: pick } : {})}>Approve</button>
          <button class="btn sm" onClick=${() => post(`${r.id}/decline`)}>Decline</button></div>`
          : html`<p class="hint req-actions">Waiting for an admin to approve.</p>`}
      </li>`; })}</ul>
    </section>`}

    <section class="block">
      <h2>In this trip</h2>
      <ul class="rows">${ctx.members.map((m) => html`<li class="row"><${Avatar} m=${m} i=${ctx.idx(m.id)} size="sm" />
        <span class="row-main">${m.name}${m.id === ctx.me.id ? ' (you)' : ''}${m.role === 'admin' ? html` <span class="tag">Admin</span>` : ''}
          <small>${m.joined ? 'In the room' : 'Added by name, has not joined'}</small></span>
        ${admin && m.id !== ctx.me.id && html`<span class="row-actions">
          ${m.joined && html`<button class="link" onClick=${() => post(`${m.id}/role`, { role: m.role === 'admin' ? 'member' : 'admin' })}>${m.role === 'admin' ? 'Remove admin' : 'Make admin'}</button>`}
          <button class="link danger" onClick=${() => confirm(`Remove ${m.name} from this trip? Their past expenses stay.`) && post(`${m.id}/remove`)}>Remove</button></span>`}
      </li>`)}</ul>
      <form class="inline" onSubmit=${(e) => { e.preventDefault(); ctx.run(() => call('POST', `${ctx.base}/members`, { name }, ctx.token)).then((ok) => ok && setName('')); }}>
        <input value=${name} onInput=${(e) => setName(e.target.value)} placeholder="Add someone without the app" aria-label="Name" maxlength="40" required />
        <button class="btn sm">Add person</button></form>
      <p class="hint">People added by name can be part of splits. If they ask to join later, an admin can match them to this spot.</p>
    </section>

  <//>`;
}

function TripSheet({ ctx, onClose }) {
  const admin = ctx.me.role === 'admin';
  const [f, setF] = useState({ name: ctx.room.name, starts: ctx.room.starts || '', ends: ctx.room.ends || '' });
  const [mine, setMine] = useState(ctx.me.name);
  const [note, setNote] = useState('');
  const room = (body) => ctx.run(() => call('PATCH', ctx.base, body, ctx.token));
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setNote(''); };
  return html`<${Sheet} title="Trip settings" onClose=${onClose}>
    ${admin ? html`<form class="block card" onSubmit=${(e) => { e.preventDefault(); room({ name: f.name, starts: f.starts || null, ends: f.ends || null, instant: false }).then((ok) => ok && setNote('trip')); }}>
      <h2>Trip details</h2>
      ${ctx.room.instant && html`<p class="hint">This started as an instant trip with a placeholder name. Give it a proper name and dates whenever you like.</p>`}
      <label>Trip name<input value=${f.name} onInput=${set('name')} maxlength="80" required /></label>
      <div class="row2"><label>From<input type="date" value=${f.starts} onInput=${set('starts')} /></label>
        <label>To<input type="date" value=${f.ends} min=${f.starts} onInput=${set('ends')} /></label></div>
      <div class="actions"><button class="btn sm primary">Save trip details</button>${note === 'trip' && html`<span class="stamp">Saved</span>`}</div>
    </form>` : html`<p class="hint">Only trip admins can change the trip's name, dates and joining rules.</p>`}

    <form class="block card" onSubmit=${(e) => { e.preventDefault(); ctx.run(() => call('PATCH', ctx.base + '/me', { name: mine }, ctx.token)).then((ok) => { if (ok) { store.set(ctx.rid, { you: mine.trim() }); setNote('me'); } }); }}>
      <h2>Your name in this trip</h2>
      <label>Name<input value=${mine} onInput=${(e) => { setMine(e.target.value); setNote(''); }} maxlength="40" required /></label>
      <div class="actions"><button class="btn sm">Save name</button>${note === 'me' && html`<span class="stamp">Saved</span>`}</div>
    </form>

    ${admin && html`<section class="block card">
      <h2>Joining</h2>
      <label class="check"><input type="checkbox" checked=${ctx.room.open_join} onChange=${() => room({ open_join: !ctx.room.open_join })} /><span>Let anyone with the code join without approval</span></label>
      <div class="actions"><button class="btn sm" onClick=${() => confirm('Make a new code? The old code stops working. The link stays the same.') && room({ newCode: true })}>Make a new code</button>
        <span class="hint">Current code ${ctx.room.code}</span></div>
    </section>
    <section class="block card">
      <h2>${ctx.room.ended ? 'This trip is wrapped up' : 'Wrap up'}</h2>
      <p class="hint">Wrapping up freezes the room. Nothing new can be added, but payments can still be recorded until everyone is settled.</p>
      <div class="actions"><button class="btn sm" onClick=${() => room({ ended: !ctx.room.ended })}>${ctx.room.ended ? 'Reopen trip' : 'Wrap up trip'}</button></div>
    </section>`}

    <div class="actions">
      <button class="link" onClick=${() => go('/settings')}>App settings and dark mode</button>
      <button class="link danger" onClick=${() => { if (confirm('Forget this trip on this phone? You would need to ask to join again.')) { store.remove(ctx.rid); go('/'); } }}>Forget this trip on this phone</button>
    </div>
  <//>`;
}

// ---------- room ----------
function Room({ rid }) {
  const [state, setState] = useState(null);
  const [fatal, setFatal] = useState('');
  const [session, setSession] = useState(store.get(rid));
  const TABS = ['feed', 'money', 'photos', 'plan'];
  const [tab, setTabState] = useState(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'feed');
  const [sheet, setSheetState] = useState(null);
  const sheetOpen = useRef(false);
  const [toast, setToast] = useState('');
  const [offline, setOffline] = useState(false);
  const [seen, setSeen] = useState(0);
  const setTab = (id) => { setTabState(id); history.replaceState(history.state, '', id === 'feed' ? location.pathname : '#' + id); };
  // A sheet adds one step to the phone's Back button, so Back closes the sheet instead of leaving the trip.
  const setSheet = (next) => {
    if (next && !sheetOpen.current) history.pushState({ sheet: true }, '');
    if (!next && sheetOpen.current && history.state?.sheet) { history.back(); return; }
    sheetOpen.current = !!next;
    setSheetState(next);
  };
  useEffect(() => {
    const back = () => { sheetOpen.current = false; setSheetState(null); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  const docCount = state?.docs?.length || 0;
  useEffect(() => { if (tab === 'feed') setSeen(docCount); }, [tab, docCount]);
  const base = `/api/rooms/${rid}`;

  useEffect(() => {
    let live = true, first = true, es;
    setState(null);
    const load = () => call('GET', base, undefined, session?.token).then((s) => live && setState(s)).catch((x) => live && first && setFatal(x.message));
    load();
    if (session?.token) {
      es = new EventSource(`${base}/events?t=${session.token}`);
      es.onopen = () => { if (!first) load(); first = false; setOffline(false); };
      es.onerror = () => setOffline(true);
      es.onmessage = (m) => {
        const ev = JSON.parse(m.data);
        if (ev.kind === 'you') return load(); // approved, declined or removed
        setState((s) => {
          if (!s || s.preview) return s;
          if (ev.kind === 'doc') {
            const at = s.docs.findIndex((d) => d.id === ev.doc.id);
            return { ...s, docs: at < 0 ? [...s.docs, ev.doc] : s.docs.map((d) => (d.id === ev.doc.id ? ev.doc : d)) };
          }
          if (ev.kind === 'gone') return { ...s, docs: s.docs.filter((d) => d.id !== ev.id) };
          if (ev.kind === 'memberGone') return { ...s, members: s.members.filter((x) => x.id !== ev.id) };
          if (ev.kind === 'member') {
            const at = s.members.findIndex((x) => x.id === ev.member.id);
            return { ...s, members: at < 0 ? [...s.members, ev.member] : s.members.map((x) => (x.id === ev.member.id ? ev.member : x)) };
          }
          if (ev.kind === 'room') return { ...s, room: ev.room };
          return s;
        });
      };
    }
    return () => { live = false; es?.close(); };
  }, [rid, session?.token]);

  useEffect(() => { if (state) { document.title = state.room.name + ' on Caravan'; if (!state.preview) store.set(rid, { name: state.room.name }); } return () => { document.title = 'Caravan'; }; }, [state?.room.name]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 4000); return () => clearTimeout(t); }, [toast]);

  if (fatal) return html`<main class="home"><div class="block card"><h2>${fatal}</h2><p class="hint">Check the link with whoever sent it.</p><button class="btn" onClick=${() => go('/')}>Go to your trips</button></div></main>`;
  if (!state) return html`<main class="home"><p class="hint">Opening the room…</p></main>`;
  if (state.preview) {
    return state.you
      ? html`<${Waiting} rid=${rid} room=${state.room} you=${state.you} onReset=${() => setSession(null)} />`
      : html`<${Join} rid=${rid} room=${state.room} onJoined=${setSession} />`;
  }
  const me = state.members.find((m) => m.id === state.you.id) || state.you;
  const active = state.members.filter((m) => m.status === 'active');
  const requests = state.members.filter((m) => m.status === 'pending');
  const isAdmin = me.role === 'admin';

  const money = (digits) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: state.room.currency, maximumFractionDigits: digits, minimumFractionDigits: digits });
  const whole = money(0), cents = money(2);
  const run = async (fn) => {
    try { await fn(); return true; }
    catch (x) { if (x.status === 401) { store.remove(rid); setSession(null); } setToast(x.message); return false; }
  };
  const ctx = {
    rid, base, token: session.token, room: state.room, members: active, requests, docs: state.docs, me, run,
    member: (id) => state.members.find((m) => m.id === id),
    idx: (id) => state.members.findIndex((m) => m.id === id),
    name: (id) => (id === me.id ? 'You' : state.members.find((m) => m.id === id)?.name || 'Someone'),
    fmt: (minor) => (minor % 100 ? cents : whole).format(minor / 100),
    open: setSheet,
    add: (type, data) => run(() => call('POST', base + '/docs', { type, data }, session.token)),
    patch: (id, data) => run(() => call('PATCH', `${base}/docs/${id}`, { data }, session.token)),
    del: (id) => run(() => call('DELETE', `${base}/docs/${id}`, undefined, session.token)),
    upload: async (file) => {
      const { blob, w, h } = await shrink(file);
      const r = await call('POST', base + '/upload', blob, session.token);
      return { file: r.file, w, h };
    },
  };
  const close = () => setSheet(null);
  const tabs = [['feed', 'Room', I.feed], ['money', 'Money', I.money], ['photos', 'Photos', I.photos], ['plan', 'Plan', I.plan]];

  return html`<div class="shell">
    <header class="top">
      <button class="iconbtn" onClick=${() => go('/')} aria-label="All trips"><${Icon} d=${I.back} /></button>
      <div class="top-title"><h1>${state.room.name}</h1>
        <p><span class="tcode">${state.room.code}</span><span>${dateRange(state.room.starts, state.room.ends) || 'Trip room'}</span>${state.room.instant && html`<span class="stamp wait">Instant</span>`}${state.room.ended && html`<span class="stamp">Wrapped up</span>`}</p></div>
      <button class="peoplebtn" onClick=${() => setSheet({ kind: 'people' })} aria-label=${`People, ${active.length} in this trip${requests.length ? `, ${requests.length} waiting to join` : ''}`}>
        <${Icon} d=${I.people} /><span>${active.length}</span>
        ${requests.length > 0 && html`<span class="badge">${requests.length}</span>`}</button>
      <button class="iconbtn" onClick=${() => setSheet({ kind: 'trip' })} aria-label="Trip settings"><${Icon} d=${I.gear} /></button>
    </header>
    ${offline && html`<p class="banner off" role="status">Connection lost. Reconnecting…</p>`}
    ${active.length === 1 && !state.room.ended && html`<button class="banner solo" onClick=${() => setSheet({ kind: 'people' })}>
      Only you are here so far. Whoever joins later sees everything from the start. <u>Invite people</u></button>`}
    ${isAdmin && requests.length > 0 && html`<button class="banner ask" onClick=${() => setSheet({ kind: 'people' })}>
      ${requests.length === 1 ? `${requests[0].name} is asking to join.` : `${requests.length} people are asking to join.`} <u>Review</u></button>`}
    ${state.room.ended && html`<p class="banner">This trip is wrapped up. Settle what is left in Money.</p>`}
    <main class="main">
      ${tab === 'feed' && html`<${Feed} ctx=${ctx} />`}
      ${tab === 'money' && html`<${Money} ctx=${ctx} />`}
      ${tab === 'photos' && html`<${Photos} ctx=${ctx} />`}
      ${tab === 'plan' && html`<${Plan} ctx=${ctx} />`}
    </main>
    <nav class="tabs" aria-label="Sections">${tabs.map(([id, label, d]) => html`<button class=${tab === id ? 'on' : ''} aria-current=${tab === id ? 'page' : null} onClick=${() => setTab(id)}>
      <span class="tab-ico"><${Icon} d=${d} />${id === 'feed' && tab !== 'feed' && docCount > seen && html`<span class="dot" aria-label="New activity"></span>`}</span>${label}</button>`)}</nav>

    ${sheet?.kind === 'expense' && html`<${ExpenseSheet} ctx=${ctx} doc=${sheet.doc} preset=${sheet.preset} onClose=${close} />`}
    ${sheet?.kind === 'expenseView' && html`<${ExpenseView} ctx=${ctx} id=${sheet.id} onClose=${close} />`}
    ${sheet?.kind === 'payment' && html`<${PaymentSheet} ctx=${ctx} onClose=${close} />`}
    ${sheet?.kind === 'poll' && html`<${PollSheet} ctx=${ctx} onClose=${close} />`}
    ${sheet?.kind === 'fact' && html`<${FactSheet} ctx=${ctx} onClose=${close} />`}
    ${sheet?.kind === 'people' && html`<${PeopleSheet} ctx=${ctx} onClose=${close} />`}
    ${sheet?.kind === 'trip' && html`<${TripSheet} ctx=${ctx} onClose=${close} />`}
    ${sheet?.kind === 'album' && html`<${AlbumSheet} ctx=${ctx} onClose=${close} />`}
    ${toast && html`<p class="toast err" role="alert">${toast}</p>`}
  </div>`;
}

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  const m = path.match(/^\/t\/([a-z0-9]+)\/?$/);
  if (m) return html`<${Room} key=${m[1]} rid=${m[1]} />`;
  if (path === '/') return html`<${Home} />`;
  if (path === '/settings') return html`<${Settings} />`;
  return html`<main class="home"><div class="block card"><h2>This page does not exist.</h2>
    <p class="hint">The link may be mistyped. Trip links look like /t/ followed by letters and numbers.</p>
    <button class="btn" onClick=${() => go('/')}>Go to your trips</button></div></main>`;
}

render(html`<${App} />`, document.getElementById('app'));

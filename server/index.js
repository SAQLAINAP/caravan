// Caravan — one room per trip. Express + built-in SQLite + server-sent events.
import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const DATA = process.env.CARAVAN_DATA || path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const PORT = Number(process.env.PORT) || 4747;
fs.mkdirSync(UPLOADS, { recursive: true });

const db = new DatabaseSync(path.join(DATA, 'caravan.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, currency TEXT NOT NULL,
    starts TEXT, ends TEXT, ended INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL,
    token TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS docs (
    id TEXT PRIMARY KEY, room_id TEXT NOT NULL, type TEXT NOT NULL, member_id TEXT NOT NULL,
    data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS docs_room ON docs(room_id, created_at);
  CREATE INDEX IF NOT EXISTS members_room ON members(room_id);
`);

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const rid = (n = 12) => Array.from(randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join('');
const now = () => Date.now();
const clean = (s, max = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
if (!cols('rooms').has('code')) {
  db.exec('ALTER TABLE rooms ADD COLUMN code TEXT; ALTER TABLE rooms ADD COLUMN open_join INTEGER NOT NULL DEFAULT 0;');
}
if (!cols('members').has('role')) {
  db.exec(`ALTER TABLE members ADD COLUMN role TEXT NOT NULL DEFAULT 'member';
    ALTER TABLE members ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
    UPDATE members SET role = 'admin' WHERE id IN (
      SELECT id FROM members m WHERE created_at = (SELECT MIN(created_at) FROM members WHERE room_id = m.room_id));`);
}
if (!cols('rooms').has('instant')) db.exec('ALTER TABLE rooms ADD COLUMN instant INTEGER NOT NULL DEFAULT 0;');
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const codeKey = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function makeCode(name, instant) {
  const prefix = instant ? 'GO' : name.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) || 'TRIP';
  for (;;) {
    const code = `${prefix}-${Array.from(randomBytes(4), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('')}`;
    if (!db.prepare("SELECT 1 FROM rooms WHERE replace(code, '-', '') = ?").get(codeKey(code))) return code;
  }
}
for (const r of db.prepare('SELECT id, name FROM rooms WHERE code IS NULL').all()) {
  db.prepare('UPDATE rooms SET code = ? WHERE id = ?').run(makeCode(r.name), r.id);
}

db.exec("UPDATE docs SET deleted = 1 WHERE type = 'photo'"); // photos now live in linked albums

const q = {
  room: db.prepare('SELECT * FROM rooms WHERE id = ?'),
  members: db.prepare('SELECT id, name, token IS NOT NULL AS joined, role, status, created_at FROM members WHERE room_id = ? ORDER BY created_at'),
  member: db.prepare('SELECT * FROM members WHERE id = ? AND room_id = ?'),
  roomByCode: db.prepare("SELECT id FROM rooms WHERE replace(code, '-', '') = ?"),
  memberByToken: db.prepare('SELECT * FROM members WHERE room_id = ? AND token = ?'),
  memberByName: db.prepare("SELECT * FROM members WHERE room_id = ? AND lower(name) = lower(?) AND status IN ('active', 'pending')"),
  docs: db.prepare('SELECT * FROM docs WHERE room_id = ? AND deleted = 0 ORDER BY created_at'),
  doc: db.prepare('SELECT * FROM docs WHERE id = ? AND room_id = ? AND deleted = 0'),
};

const roomOut = (r) => ({ ...r, ended: !!r.ended, open_join: !!r.open_join, instant: !!r.instant });
const roomPreview = (r) => ({ id: r.id, name: r.name, starts: r.starts, ends: r.ends });
const memberOut = (m) => ({ id: m.id, name: m.name, joined: !!(m.joined ?? m.token), role: m.role, status: m.status, created_at: m.created_at });
const docOut = (d) => ({
  id: d.id, type: d.type, by: d.member_id, data: JSON.parse(d.data),
  created_at: d.created_at, updated_at: d.updated_at,
});

// ---- live updates -------------------------------------------------------
const streams = new Map(); // room id -> Set<{ res, memberId, active }>
function broadcast(roomId, event) {
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const s of streams.get(roomId) || []) if (s.active) s.res.write(line);
}
// Tell one person their own standing changed (approved, declined, removed).
function tell(roomId, memberId, patch) {
  for (const s of streams.get(roomId) || []) {
    if (s.memberId !== memberId) continue;
    Object.assign(s, patch);
    s.res.write(`data: ${JSON.stringify({ kind: 'you' })}\n\n`);
  }
}
setInterval(() => {
  for (const set of streams.values()) for (const s of set) s.res.write(': ping\n\n');
}, 25000).unref();

// ---- validation ---------------------------------------------------------
const TYPES = new Set(['post', 'album', 'expense', 'settlement', 'poll', 'todo', 'stop', 'ride']);
const SHARED = new Set(['todo', 'stop', 'ride']); // anyone in the room may edit or remove these
const fail = (msg) => Object.assign(new Error(msg), { status: 400 });
const isFile = (s) => typeof s === 'string' && /^[a-z0-9]+\/[a-z0-9]+\.(jpg|png|webp)$/.test(s);
const posInt = (n) => Number.isInteger(n) && n > 0 && n < 1e11;

function validate(type, d, memberIds) {
  const has = (id) => memberIds.has(id);
  switch (type) {
    case 'post': {
      const text = String(d.text ?? '').trim().slice(0, 4000);
      if (!text) throw fail('Write something first.');
      return { text, kind: d.kind === 'fact' ? 'fact' : 'note' };
    }
    case 'album': {
      // Photos stay wherever people already keep them; the trip only holds the link.
      const url = String(d.url ?? '').trim().slice(0, 600);
      if (!/^https?:\/\/[^\s]+\.[^\s]+$/i.test(url)) throw fail('Paste the full album link, starting with https://');
      return { url, title: clean(d.title, 80) };
    }
    case 'expense': {
      const title = clean(d.title, 120);
      if (!title) throw fail('Say what the expense was for.');
      if (!posInt(d.amount)) throw fail('Enter an amount above zero.');
      if (!has(d.paidBy)) throw fail('Pick who paid.');
      const shares = {};
      let sum = 0;
      for (const [id, v] of Object.entries(d.shares || {})) {
        if (!has(id) || !Number.isInteger(v) || v < 0) throw fail('The split has a bad entry.');
        if (v > 0) { shares[id] = v; sum += v; }
      }
      if (sum !== d.amount) throw fail('The split does not add up to the total.');
      return {
        title, amount: d.amount, paidBy: d.paidBy, shares,
        mode: d.mode === 'exact' ? 'exact' : 'equal',
        category: clean(d.category, 30) || 'Other',
        date: /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null,
        receipt: isFile(d.receipt) ? d.receipt : null,
        rideId: typeof d.rideId === 'string' ? d.rideId.slice(0, 20) : null,
        note: clean(d.note, 300),
      };
    }
    case 'settlement':
      if (!has(d.from) || !has(d.to) || d.from === d.to) throw fail('Pick two different people.');
      if (!posInt(d.amount)) throw fail('Enter an amount above zero.');
      return { from: d.from, to: d.to, amount: d.amount };
    case 'poll': {
      const question = clean(d.question, 200);
      const options = (Array.isArray(d.options) ? d.options : [])
        .map((o) => ({ id: typeof o.id === 'string' && o.id ? o.id.slice(0, 12) : rid(6), label: clean(o.label, 100) }))
        .filter((o) => o.label).slice(0, 10);
      if (!question) throw fail('Ask a question.');
      if (options.length < 2) throw fail('Add at least two options.');
      const votes = {};
      const ids = new Set(options.map((o) => o.id));
      for (const [m, v] of Object.entries(d.votes || {})) {
        if (has(m) && Array.isArray(v)) votes[m] = v.filter((x) => ids.has(x));
      }
      return { question, options, votes, multi: !!d.multi, closed: !!d.closed };
    }
    case 'todo': {
      const title = clean(d.title, 160);
      if (!title) throw fail('Name the task.');
      return { title, done: !!d.done, assignee: has(d.assignee) ? d.assignee : null, due: /^\d{4}-\d{2}-\d{2}$/.test(d.due) ? d.due : null };
    }
    case 'stop': {
      const title = clean(d.title, 160);
      if (!title) throw fail('Name the stop.');
      return {
        title, note: clean(d.note, 300),
        day: /^\d{4}-\d{2}-\d{2}$/.test(d.day) ? d.day : null,
        time: /^\d{2}:\d{2}$/.test(d.time) ? d.time : null,
      };
    }
    case 'ride': {
      const vehicle = clean(d.vehicle, 80);
      if (!vehicle) throw fail('Name the vehicle.');
      if (!has(d.owner)) throw fail('Pick whose vehicle it is.');
      const seats = Math.min(60, Math.max(1, Number.parseInt(d.seats, 10) || 4));
      const riders = [...new Set((Array.isArray(d.riders) ? d.riders : []).filter(has))];
      if (!riders.includes(d.owner)) riders.unshift(d.owner);
      return { vehicle, owner: d.owner, seats, riders, note: clean(d.note, 200) };
    }
    default:
      throw fail('Unknown item.');
  }
}

// Every change to a task is recorded by the server, so who assigned what to whom cannot be edited away.
function taskLog(old, next, by) {
  const at = now(), out = [];
  if (!old) out.push({ at, by, action: 'created' });
  if ((old?.assignee ?? null) !== next.assignee) {
    out.push(next.assignee ? { at, by, action: 'assigned', to: next.assignee } : { at, by, action: 'unassigned', from: old.assignee });
  }
  if (old && old.done !== next.done) out.push({ at, by, action: next.done ? 'done' : 'reopened' });
  if (old && old.title !== next.title) out.push({ at, by, action: 'renamed', was: old.title });
  return out;
}

// ---- app ----------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

const wrap = (fn) => (req, res) => {
  try { fn(req, res); } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Something broke on the server.' });
  }
};
function needRoom(req) {
  const room = q.room.get(req.params.rid);
  if (!room) throw Object.assign(new Error('This trip does not exist.'), { status: 404 });
  return room;
}
function needMember(req, room) {
  const token = req.get('x-member-token');
  const me = token && q.memberByToken.get(room.id, token);
  if (!me || me.status !== 'active') throw Object.assign(new Error('Join this trip first.'), { status: 401 });
  return me;
}
function needAdmin(req, room) {
  const me = needMember(req, room);
  if (me.role !== 'admin') throw Object.assign(new Error('Only a trip admin can do that.'), { status: 403 });
  return me;
}
// People who can appear in splits and past records: current members and those who have left.
const memberIdSet = (roomId) => new Set(q.members.all(roomId).filter((m) => m.status === 'active' || m.status === 'removed').map((m) => m.id));

function addMember(roomId, name, withToken, role = 'member', status = 'active') {
  const m = { id: rid(8), room_id: roomId, name, token: withToken ? rid(32) : null, role, status, created_at: now() };
  db.prepare('INSERT INTO members (id, room_id, name, token, role, status, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(m.id, m.room_id, m.name, m.token, m.role, m.status, m.created_at);
  broadcast(roomId, { kind: 'member', member: memberOut(m) });
  return m;
}

app.post('/api/rooms', wrap((req, res) => {
  const name = clean(req.body.name, 80);
  const you = clean(req.body.you, 40);
  if (!name) throw fail('Give the trip a name.');
  if (!you) throw fail('Tell us your name.');
  const date = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const room = {
    id: rid(12), name, currency: /^[A-Z]{3}$/.test(req.body.currency) ? req.body.currency : 'INR',
    starts: date(req.body.starts), ends: date(req.body.ends), ended: 0, created_at: now(),
    code: makeCode(name, req.body.instant), open_join: 0, instant: req.body.instant ? 1 : 0,
  };
  db.prepare('INSERT INTO rooms (id, name, currency, starts, ends, ended, created_at, code, instant) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(room.id, room.name, room.currency, room.starts, room.ends, 0, room.created_at, room.code, room.instant);
  const me = addMember(room.id, you, true, 'admin');
  res.json({ room: roomOut(room), member: memberOut(me), token: me.token });
}));

// One call for the home screen: where the caller stands in each trip saved on their phone.
app.post('/api/summary', wrap((req, res) => {
  const asked = (Array.isArray(req.body.trips) ? req.body.trips : []).slice(0, 60);
  const trips = asked.map((t) => {
    const rid = String(t.rid ?? '');
    const room = q.room.get(rid);
    const me = room && t.token && q.memberByToken.get(room.id, String(t.token));
    if (!room || !me || me.status === 'removed') return { rid, gone: true };
    if (me.status !== 'active') return { rid, name: room.name, status: me.status };
    const members = q.members.all(room.id);
    let total = 0, share = 0, balance = 0, polls = 0, tasks = 0, last = room.created_at;
    const cats = {};
    for (const row of q.docs.all(room.id)) {
      const d = JSON.parse(row.data);
      last = Math.max(last, row.updated_at);
      if (row.type === 'expense') {
        const mine = d.shares[me.id] || 0;
        total += d.amount; share += mine;
        balance += (d.paidBy === me.id ? d.amount : 0) - mine;
        if (mine) cats[d.category] = (cats[d.category] || 0) + mine;
      } else if (row.type === 'settlement') {
        if (d.from === me.id) balance += d.amount;
        if (d.to === me.id) balance -= d.amount;
      } else if (row.type === 'poll') {
        if (!d.closed && !d.votes[me.id]) polls += 1;
      } else if (row.type === 'todo') {
        if (!d.done && d.assignee === me.id) tasks += 1;
      }
    }
    return {
      rid, status: 'active', name: room.name, currency: room.currency, starts: room.starts, ends: room.ends,
      ended: !!room.ended, instant: !!room.instant, last, total, share, balance, cats, polls, tasks,
      people: members.filter((m) => m.status === 'active').length,
      requests: me.role === 'admin' ? members.filter((m) => m.status === 'pending').length : 0,
    };
  });
  res.json({ trips });
}));

app.get('/api/code/:code', wrap((req, res) => {
  const hit = q.roomByCode.get(codeKey(req.params.code));
  if (!hit) throw Object.assign(new Error('No trip has that code. Check it with whoever shared it.'), { status: 404 });
  res.json({ rid: hit.id });
}));

// Only approved members see inside. Everyone else gets the name and dates, nothing more.
app.get('/api/rooms/:rid', wrap((req, res) => {
  const room = needRoom(req);
  const token = req.get('x-member-token');
  const me = token && q.memberByToken.get(room.id, token);
  if (!me || me.status !== 'active') {
    const waiting = me && (me.status === 'pending' || me.status === 'declined');
    return res.json({ preview: true, room: roomPreview(room), you: waiting ? { id: me.id, name: me.name, status: me.status } : null });
  }
  res.json({
    room: roomOut(room), you: memberOut(me),
    members: q.members.all(room.id).filter((m) => m.status !== 'declined').map(memberOut),
    docs: q.docs.all(room.id).map(docOut),
  });
}));

app.patch('/api/rooms/:rid', wrap((req, res) => {
  const room = needRoom(req);
  needAdmin(req, room);
  const b = req.body;
  const name = b.name !== undefined ? clean(b.name, 80) || room.name : room.name;
  const ended = b.ended !== undefined ? (b.ended ? 1 : 0) : room.ended;
  const open = b.open_join !== undefined ? (b.open_join ? 1 : 0) : room.open_join;
  const code = b.newCode ? makeCode(name) : room.code;
  const day = (v, was) => (v === undefined ? was : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const starts = day(b.starts, room.starts), ends = day(b.ends, room.ends);
  if (starts && ends && ends < starts) throw fail('The trip cannot end before it starts.');
  const instant = b.instant !== undefined ? (b.instant ? 1 : 0) : room.instant;
  db.prepare('UPDATE rooms SET name = ?, ended = ?, open_join = ?, code = ?, starts = ?, ends = ?, instant = ? WHERE id = ?').run(name, ended, open, code, starts, ends, instant, room.id);
  const out = roomOut(q.room.get(room.id));
  broadcast(room.id, { kind: 'room', room: out });
  res.json({ room: out });
}));

// Ask to join. Unless the admins have opened the trip, this creates a request that waits for approval.
app.post('/api/rooms/:rid/join', wrap((req, res) => {
  const room = needRoom(req);
  const name = clean(req.body.name, 40);
  if (!name) throw fail('Tell us your name.');
  const same = q.memberByName.all(room.id, name);
  if (same.some((m) => m.token)) throw fail(`Someone called ${name} is already here. Add an initial so the group can tell you apart.`);
  const spot = same.find((m) => m.status === 'active'); // added by name earlier, never opened the app
  let m;
  if (room.open_join && spot) {
    m = { ...spot, token: rid(32) };
    db.prepare('UPDATE members SET token = ? WHERE id = ?').run(m.token, m.id);
    broadcast(room.id, { kind: 'member', member: memberOut(m) });
  } else {
    m = addMember(room.id, name, true, 'member', room.open_join ? 'active' : 'pending');
  }
  res.json({ member: memberOut(m), token: m.token });
}));

// Add someone who will not open the app, so they can still be part of splits.
app.post('/api/rooms/:rid/members', wrap((req, res) => {
  const room = needRoom(req);
  needMember(req, room);
  const name = clean(req.body.name, 40);
  if (!name) throw fail('Enter a name.');
  if (q.memberByName.get(room.id, name)) throw fail(`${name} is already in this trip.`);
  res.json({ member: memberOut(addMember(room.id, name, false)) });
}));

// Change the name you go by in this trip.
app.patch('/api/rooms/:rid/me', wrap((req, res) => {
  const room = needRoom(req);
  const me = needMember(req, room);
  const name = clean(req.body.name, 40);
  if (!name) throw fail('Enter a name.');
  if (q.memberByName.all(room.id, name).some((m) => m.id !== me.id)) throw fail(`Someone called ${name} is already in this trip.`);
  db.prepare('UPDATE members SET name = ? WHERE id = ?').run(name, me.id);
  const out = memberOut({ ...me, name });
  broadcast(room.id, { kind: 'member', member: out });
  res.json({ member: out });
}));

function target(req, room) {
  const m = q.member.get(req.params.mid, room.id);
  if (!m) throw Object.assign(new Error('That person is not in this trip.'), { status: 404 });
  return m;
}

// Approve a request. With `as`, the newcomer takes over an existing person's spot:
// someone added by name earlier, or a member who has moved to a new phone.
app.post('/api/rooms/:rid/members/:mid/approve', wrap((req, res) => {
  const room = needRoom(req);
  const me = needAdmin(req, room);
  const p = target(req, room);
  if (p.status !== 'pending') throw fail('That request is no longer waiting.');
  const into = req.body.as ? q.member.get(req.body.as, room.id) : null;
  if (req.body.as && (!into || into.status !== 'active' || into.id === me.id)) throw fail('Pick someone else to match them with.');
  if (into) {
    db.prepare('UPDATE members SET token = ? WHERE id = ?').run(p.token, into.id);
    db.prepare('DELETE FROM members WHERE id = ?').run(p.id);
    if (into.token) tell(room.id, into.id, { active: false }); // their old phone is signed out
    broadcast(room.id, { kind: 'memberGone', id: p.id });
    broadcast(room.id, { kind: 'member', member: memberOut({ ...into, token: p.token }) });
    tell(room.id, p.id, { active: true, memberId: into.id });
  } else {
    db.prepare("UPDATE members SET status = 'active' WHERE id = ?").run(p.id);
    broadcast(room.id, { kind: 'member', member: memberOut({ ...p, status: 'active' }) });
    tell(room.id, p.id, { active: true });
  }
  res.json({ ok: true });
}));

app.post('/api/rooms/:rid/members/:mid/decline', wrap((req, res) => {
  const room = needRoom(req);
  needAdmin(req, room);
  const p = target(req, room);
  if (p.status !== 'pending') throw fail('That request is no longer waiting.');
  db.prepare("UPDATE members SET status = 'declined' WHERE id = ?").run(p.id);
  broadcast(room.id, { kind: 'memberGone', id: p.id });
  tell(room.id, p.id, {});
  res.json({ ok: true });
}));

// Removing keeps the person's name on past expenses but signs them out of the room.
app.post('/api/rooms/:rid/members/:mid/remove', wrap((req, res) => {
  const room = needRoom(req);
  const me = needAdmin(req, room);
  const p = target(req, room);
  if (p.id === me.id) throw fail('You cannot remove yourself.');
  if (p.status !== 'active') throw fail('They are not in the trip.');
  db.prepare("UPDATE members SET status = 'removed', token = NULL, role = 'member' WHERE id = ?").run(p.id);
  broadcast(room.id, { kind: 'member', member: memberOut({ ...p, status: 'removed', role: 'member', token: null }) });
  tell(room.id, p.id, { active: false });
  res.json({ ok: true });
}));

app.post('/api/rooms/:rid/members/:mid/role', wrap((req, res) => {
  const room = needRoom(req);
  const me = needAdmin(req, room);
  const p = target(req, room);
  if (p.id === me.id) throw fail('Ask another admin to change your role.');
  if (p.status !== 'active' || !p.token) throw fail('Only people who have joined can be admins.');
  const role = req.body.role === 'admin' ? 'admin' : 'member';
  db.prepare('UPDATE members SET role = ? WHERE id = ?').run(role, p.id);
  broadcast(room.id, { kind: 'member', member: memberOut({ ...p, role }) });
  res.json({ ok: true });
}));

app.post('/api/rooms/:rid/docs', wrap((req, res) => {
  const room = needRoom(req);
  const me = needMember(req, room);
  const type = req.body.type;
  if (!TYPES.has(type)) throw fail('Unknown item.');
  if (room.ended && type !== 'settlement') throw fail('This trip is wrapped up. Reopen it to add more.');
  const data = validate(type, req.body.data || {}, memberIdSet(room.id));
  if (type === 'todo') data.log = taskLog(null, data, me.id);
  const d = { id: rid(10), room_id: room.id, type, member_id: me.id, data: JSON.stringify(data), created_at: now() };
  db.prepare('INSERT INTO docs (id, room_id, type, member_id, data, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(d.id, d.room_id, d.type, d.member_id, d.data, d.created_at, d.created_at);
  const out = docOut({ ...d, updated_at: d.created_at });
  broadcast(room.id, { kind: 'doc', doc: out });
  res.json({ doc: out });
}));

function saveDoc(room, row, data) {
  const t = now();
  db.prepare('UPDATE docs SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), t, row.id);
  const out = docOut({ ...row, data: JSON.stringify(data), updated_at: t });
  broadcast(room.id, { kind: 'doc', doc: out });
  return out;
}
function needDoc(req, room) {
  const row = q.doc.get(req.params.id, room.id);
  if (!row) throw Object.assign(new Error('That item is gone.'), { status: 404 });
  return row;
}

app.patch('/api/rooms/:rid/docs/:id', wrap((req, res) => {
  const room = needRoom(req);
  const me = needMember(req, room);
  const row = needDoc(req, room);
  if (!SHARED.has(row.type) && row.member_id !== me.id) {
    throw Object.assign(new Error('Only the person who added this can change it.'), { status: 403 });
  }
  const old = JSON.parse(row.data);
  const next = validate(row.type, { ...old, ...(req.body.data || {}) }, memberIdSet(room.id));
  if (row.type === 'todo') next.log = [...(old.log || []), ...taskLog(old, next, me.id)];
  res.json({ doc: saveDoc(room, row, next) });
}));

app.delete('/api/rooms/:rid/docs/:id', wrap((req, res) => {
  const room = needRoom(req);
  const me = needMember(req, room);
  const row = needDoc(req, room);
  if (!SHARED.has(row.type) && row.member_id !== me.id) {
    throw Object.assign(new Error('Only the person who added this can remove it.'), { status: 403 });
  }
  db.prepare('UPDATE docs SET deleted = 1, updated_at = ? WHERE id = ?').run(now(), row.id);
  broadcast(room.id, { kind: 'gone', id: row.id });
  res.json({ ok: true });
}));

app.post('/api/rooms/:rid/docs/:id/vote', wrap((req, res) => {
  const room = needRoom(req);
  const me = needMember(req, room);
  const row = needDoc(req, room);
  if (row.type !== 'poll') throw fail('Not a poll.');
  const data = JSON.parse(row.data);
  if (data.closed) throw fail('This poll is closed.');
  const valid = new Set(data.options.map((o) => o.id));
  let picks = (Array.isArray(req.body.optionIds) ? req.body.optionIds : []).filter((x) => valid.has(x));
  if (!data.multi) picks = picks.slice(0, 1);
  if (picks.length) data.votes[me.id] = picks; else delete data.votes[me.id];
  res.json({ doc: saveDoc(room, row, data) });
}));

// Hop in or out of a ride.
app.post('/api/rooms/:rid/docs/:id/seat', wrap((req, res) => {
  const room = needRoom(req);
  const me = needMember(req, room);
  const row = needDoc(req, room);
  if (row.type !== 'ride') throw fail('Not a ride.');
  const data = JSON.parse(row.data);
  const who = memberIdSet(room.id).has(req.body.memberId) ? req.body.memberId : me.id;
  const inside = data.riders.includes(who);
  if (req.body.in && !inside) {
    if (data.riders.length >= data.seats) throw fail('That ride is full.');
    data.riders.push(who);
  } else if (!req.body.in && inside) {
    if (who === data.owner) throw fail('The owner stays with the vehicle.');
    data.riders = data.riders.filter((x) => x !== who);
  }
  res.json({ doc: saveDoc(room, row, data) });
}));

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
app.post('/api/rooms/:rid/upload', express.raw({ type: Object.keys(EXT), limit: '12mb' }), wrap((req, res) => {
  const room = needRoom(req);
  needMember(req, room);
  const ext = EXT[req.get('content-type')];
  if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) throw fail('Upload a JPEG, PNG or WebP image.');
  const dir = path.join(UPLOADS, room.id);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${rid(16)}.${ext}`;
  fs.writeFileSync(path.join(dir, name), req.body);
  res.json({ file: `${room.id}/${name}` });
}));

app.get('/api/rooms/:rid/events', wrap((req, res) => {
  const room = needRoom(req);
  const me = req.query.t && q.memberByToken.get(room.id, String(req.query.t));
  if (!me || !['active', 'pending'].includes(me.status)) throw Object.assign(new Error('Join this trip first.'), { status: 401 });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  const entry = { res, memberId: me.id, active: me.status === 'active' };
  if (!streams.has(room.id)) streams.set(room.id, new Set());
  streams.get(room.id).add(entry);
  req.on('close', () => {
    const set = streams.get(room.id);
    set?.delete(entry);
    if (set && !set.size) streams.delete(room.id);
  });
}));

app.use('/uploads', express.static(UPLOADS, { maxAge: '365d', immutable: true }));
app.get('/vendor/htm-preact.js', (req, res) =>
  res.sendFile(path.join(ROOT, 'node_modules/htm/preact/standalone.module.js')));
app.use(express.static(WEB));
app.get(['/t/:rid', '/settings'], (req, res) => res.sendFile(path.join(WEB, 'index.html')));
app.use((err, req, res, next) => {
  const tooBig = err?.type === 'entity.too.large';
  res.status(tooBig ? 413 : 400).json({ error: tooBig ? 'That file is too large.' : 'Bad request.' });
});

app.listen(PORT, '0.0.0.0', () => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  console.log(`Caravan is running\n  This computer:  http://localhost:${PORT}`);
  if (lan) console.log(`  Same Wi-Fi:     http://${lan.address}:${PORT}`);
});

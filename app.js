/* 비피오 합동 비서실 — 실시간 회의실 (Nostr 공개 릴레이 기반) */
import { generateSecretKey, getPublicKey, finalizeEvent, SimplePool } from './vendor/nostr-tools.js';

/* ── 상수 ───────────────────────────────────────────── */
const KIND_ROOM = 30078;          // NIP-78 애플리케이션 데이터 (이벤트마다 고유 d 태그)
const KIND_PRESENCE = 20001;      // 휘발성 접속 알림
const CLIENT = 'beepio-secretariat';
const DEFAULT_ROOM = 'beepio-secretariat';
const RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.band',
  'wss://offchain.pub',
];
const PRESENCE_MS = 25000;
const PRESENCE_TTL = 80000;

const ROSTER = [
  { name: '조윤예', kind: 'human', note: '대표 · 운영' },
  { name: '유니스', kind: 'pickle', note: '조윤예 님 피클' },
  { name: '박종운', kind: 'human', note: '' },
  { name: '박종운 님 피클', kind: 'pickle', note: '박종운 님 보좌' },
  { name: '여영준', kind: 'human', note: '' },
  { name: '여영준 님 피클', kind: 'pickle', note: '여영준 님 보좌' },
  { name: '게스트', kind: 'guest', note: '초대 손님' },
];

/* ── 작은 도구들 ─────────────────────────────────────── */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => {
  const a = new Uint8Array(h.length / 2);
  for (let i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16);
  return a;
};
const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : toHex(crypto.getRandomValues(new Uint8Array(16))));

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtTime = (ts) =>
  new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const k = dayKey(ts);
  if (k === dayKey(now.getTime())) return '오늘';
  const y = new Date(now.getTime() - 86400000);
  if (k === dayKey(y.getTime())) return '어제';
  const days = ['일', '월', '화', '수', '목', '금', '토'];
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${days[d.getDay()]})`;
}

const initials = (name) => {
  const n = String(name || '?').replace(/\s*(님)?\s*(피클)?\s*$/u, '').trim();
  return (n || '?').slice(0, 1).toUpperCase();
};

const kindLabel = (kind) => ({ human: '사람', pickle: '피클', guest: '게스트', system: '공지' }[kind] || '참여자');

/* ── 상태 ───────────────────────────────────────────── */
const state = {
  room: DEFAULT_ROOM,
  sk: null,
  pk: '',
  events: new Map(),       // nostr event id → { ev, p }
  presence: new Map(),     // pubkey → { name, kind, at }
  conn: new Map(),         // relay url → boolean
  filter: 'all',
  decisionMode: false,
  me: { kind: 'human', name: '조윤예', note: '대표 · 운영' },
};

/* ── 방 코드 ─────────────────────────────────────────── */
function readRoom() {
  const raw = new URLSearchParams(location.search).get('room');
  if (raw && /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(raw)) return raw;
  return DEFAULT_ROOM;
}

/* ── 신원 (localStorage 키페어) ──────────────────────── */
function loadIdentity() {
  let hex = localStorage.getItem('bs.sk');
  if (!hex || hex.length !== 64) {
    hex = toHex(generateSecretKey());
    localStorage.setItem('bs.sk', hex);
  }
  state.sk = fromHex(hex);
  state.pk = getPublicKey(state.sk);
}

function loadMe() {
  const saved = localStorage.getItem('bs.me');
  const values = $$('#roleSelect option').map((o) => o.value);
  const value = saved && values.includes(saved) ? saved : values[0];
  state.me = parseRole(value);
  $('#roleSelect').value = value;
}

function parseRole(value) {
  const [kind, name, note = ''] = String(value).split('|');
  return { kind, name, note };
}

/* ── 캐시 ───────────────────────────────────────────── */
const cacheKey = () => `bs.cache.v1.${state.room}`;

function cacheSave() {
  try {
    const list = [...state.events.values()]
      .sort((a, b) => (a.p.ts || 0) - (b.p.ts || 0))
      .slice(-600)
      .map((x) => x.ev);
    localStorage.setItem(cacheKey(), JSON.stringify({ v: 1, at: Date.now(), events: list }));
  } catch (_) { /* 용량 초과는 무시 */ }
}

function cacheLoad() {
  try {
    const raw = localStorage.getItem(cacheKey());
    if (!raw) return 0;
    const data = JSON.parse(raw);
    let n = 0;
    for (const ev of data.events || []) if (ingest(ev, true)) n++;
    return n;
  } catch (_) {
    return 0;
  }
}

/* ── 이벤트 수신 ─────────────────────────────────────── */
function ingest(ev, fromCache = false) {
  if (!ev || !ev.id) return false;
  if (ev.kind === KIND_PRESENCE) {
    try {
      const p = JSON.parse(ev.content);
      if (p && p.room === state.room && p.name) {
        state.presence.set(ev.pubkey, { name: p.name, kind: p.kind || 'guest', at: Date.now(), self: ev.pubkey === state.pk });
        return true;
      }
    } catch (_) { /* 무시 */ }
    return false;
  }
  if (ev.kind !== KIND_ROOM) return false;
  if (state.events.has(ev.id)) return false;
  let p;
  try {
    p = JSON.parse(ev.content);
  } catch (_) {
    return false;
  }
  if (!p || p.v !== 1 || p.room !== state.room || !p.type) return false;
  if (!p.ts) p.ts = ev.created_at * 1000;
  state.events.set(ev.id, { ev, p, cache: fromCache });
  return true;
}

/* ── Nostr 연결 ──────────────────────────────────────── */
const pool = new SimplePool({ enablePing: true, enableReconnect: true, maxWaitForConnection: 9000 });
let sub = null;
let bootAt = Date.now();

function startNetwork() {
  const since = Math.floor(Date.now() / 1000) - 60 * 60 * 24 * 60; // 60일
  sub = pool.subscribeMany(
    RELAYS,
    { kinds: [KIND_ROOM], '#t': [state.room], since, limit: 800 },
    {
      onevent(ev) {
        if (ingest(ev)) {
          cacheSave();
          render();
        }
      },
      oneose() {
        refreshConn();
        render();
      },
      onclose() {
        refreshConn();
      },
    }
  );

  pool
    .subscribeMany(
      RELAYS,
      { kinds: [KIND_PRESENCE], '#t': [state.room], since: Math.floor(Date.now() / 1000) - 120 },
      { onevent(ev) { if (ingest(ev)) renderPeople(); } }
    );

  refreshConn();
  setInterval(refreshConn, 2500);

  // 진단용 (콘솔에서 __bs.pool.relays 상태 확인)
  window.__bs = { pool, state, RELAYS };
}

async function publishEvent(payload, { silent = false } = {}) {
  const ev = finalizeEvent(
    {
      kind: KIND_ROOM,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['d', `${state.room}:${payload.id}`],
        ['t', state.room],
        ['t', CLIENT],
        ['client', CLIENT],
      ],
      content: JSON.stringify(payload),
    },
    state.sk
  );
  ingest(ev);
  cacheSave();
  render();

  const results = await Promise.allSettled(pool.publish(RELAYS, ev));
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  refreshConn();
  if (!silent) {
    if (ok > 0) toast(`${ok}개 릴레이에 저장했습니다`);
    else toast('릴레이 응답이 없습니다 · 이 화면에는 저장됨');
  }
  return ok;
}

let presenceTimer = null;
function startPresence() {
  const beat = () => {
    try {
      const ev = finalizeEvent(
        {
          kind: KIND_PRESENCE,
          created_at: Math.floor(Date.now() / 1000),
          tags: [['t', state.room], ['client', CLIENT]],
          content: JSON.stringify({ v: 1, room: state.room, name: state.me.name, kind: state.me.kind, note: state.me.note }),
        },
        state.sk
      );
      state.presence.set(state.pk, { name: state.me.name, kind: state.me.kind, at: Date.now(), self: true });
      pool.publish(RELAYS, ev).forEach((p) => p.catch(() => {}));
    } catch (_) { /* 무시 */ }
  };
  beat();
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = setInterval(beat, PRESENCE_MS);
}

/* ── 상태 표시 ───────────────────────────────────────── */
let everConnected = false;
const relayOn = (url) => state.conn.get(url) === true || state.conn.get(`${url}/`) === true;

function refreshConn() {
  try {
    state.conn = pool.listConnectionStatus();
  } catch (_) {
    state.conn = new Map();
  }
  const total = RELAYS.length;
  const on = RELAYS.filter(relayOn).length;
  if (on > 0) everConnected = true;
  const badge = $('#liveBadge');
  const text = $('#liveText');

  if (on > 0) {
    badge.dataset.state = 'live';
    text.textContent = `Live · ${on}/${total} 릴레이`;
  } else if (everConnected || state.events.size > 0) {
    badge.dataset.state = 'connecting';
    text.textContent = '재연결 중…';
  } else {
    badge.dataset.state = 'connecting';
    text.textContent = '연결 중…';
  }

  if (on === 0 && !everConnected && state.events.size === 0 && Date.now() - bootAt > 15000) {
    badge.dataset.state = 'offline';
    text.textContent = '오프라인 · 로컬 저장';
  }
}

function renderRelayDialog() {
  refreshConn();
  const ul = $('#relayList');
  ul.innerHTML = RELAYS.map((r) => {
    const on = relayOn(r);
    return `<li class="relay-row">
      <span class="relay-dot ${on ? 'on' : ''}"></span>
      <code>${esc(r)}</code>
      <span class="relay-state ${on ? 'on' : ''}">${on ? '연결됨' : '대기'}</span>
    </li>`;
  }).join('');
}

/* ── 파생 데이터 ─────────────────────────────────────── */
function sortedEvents() {
  return [...state.events.values()].sort(
    (a, b) => (a.p.ts || 0) - (b.p.ts || 0) || String(a.ev.id).localeCompare(String(b.ev.id))
  );
}

function derive() {
  const agendas = new Map();
  const actions = new Map();
  const decisions = [];
  const toggles = [];
  const timeline = [];

  for (const rec of sortedEvents()) {
    const p = rec.p;
    if (p.type === 'agenda' && !agendas.has(p.id)) {
      agendas.set(p.id, { id: p.id, text: p.text, author: p.author, ts: p.ts, done: !!p.done });
      timeline.push({ t: 'agenda', p });
    } else if (p.type === 'action' && !actions.has(p.id)) {
      actions.set(p.id, { id: p.id, text: p.text, author: p.author, ts: p.ts, done: !!p.done });
      timeline.push({ t: 'action', p });
    } else if (p.type === 'toggle') {
      toggles.push(p);
      timeline.push({ t: 'toggle', p });
    } else if (p.type === 'decision') {
      decisions.push(p);
      timeline.push({ t: 'decision', p });
    } else if (p.type === 'msg') {
      timeline.push({ t: 'msg', p });
    } else if (p.type === 'system' || p.type === 'notice') {
      timeline.push({ t: 'system', p });
    }
  }

  for (const tg of toggles) {
    const target = tg.on === 'agenda' ? agendas.get(tg.target) : actions.get(tg.target);
    if (target) target.done = !!tg.done;
  }

  return { agendas: [...agendas.values()], actions: [...actions.values()], decisions, timeline };
}

/* ── 렌더 ───────────────────────────────────────────── */
let lastRenderCount = 0;

function render() {
  const d = derive();
  renderPeople();
  renderAgenda(d.agendas);
  renderActions(d.actions);
  renderDecisions(d.decisions);
  renderTimeline(d.timeline);
  renderBadges(d);
  lastRenderCount = d.timeline.length;
}

function isOnline(name, kind) {
  if (name === state.me.name) return true;
  for (const p of state.presence.values()) {
    if (Date.now() - p.at < PRESENCE_TTL && p.name === name) return true;
  }
  return false;
}

function renderPeople() {
  const seen = new Map();
  for (const p of state.presence.values()) {
    if (Date.now() - p.at < PRESENCE_TTL) seen.set(p.name, p);
  }
  const rows = ROSTER.map((person) => {
    const online = isOnline(person.name, person.kind) || seen.has(person.name);
    const pill = person.kind === 'pickle' ? '피클' : person.kind === 'guest' ? '게스트' : '사람';
    return `<li class="person">
      <div class="avatar ${person.kind}">${esc(initials(person.name))}<span class="dot ${online ? 'on' : ''}"></span></div>
      <div class="person-body">
        <div class="person-name">${esc(person.name)}<span class="tag ${person.kind}">${pill}</span></div>
        <div class="person-note">${esc(person.note || (person.kind === 'pickle' ? '피클 비서' : '참여자'))}</div>
      </div>
    </li>`;
  });
  $('#peopleList').innerHTML = rows.join('');
  const onlineNames = new Set([state.me.name, ...[...seen.keys()]]);
  $('#onlinePill').textContent = `${onlineNames.size}명 접속`;
}

function renderAgenda(items) {
  const list = $('#agendaList');
  const open = items.filter((i) => !i.done).length;
  $('#agendaCount').textContent = String(items.length);
  list.innerHTML = items
    .map(
      (i) => `<li class="list-item ${i.done ? 'is-done' : ''}" data-id="${esc(i.id)}" data-kind="agenda">
        <button class="check ${i.done ? 'is-done' : ''}" type="button" data-toggle="${esc(i.id)}" aria-label="안건 완료 전환" aria-pressed="${i.done}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="m5 13 4 4L19 7"/></svg>
        </button>
        <div class="list-body">
          <div class="list-text">${esc(i.text)}</div>
          <div class="list-meta">${esc(i.author?.name || '')} · ${fmtTime(i.ts)}${i.done ? ' · 완료' : ''}</div>
        </div>
      </li>`
    )
    .join('');
  $('#agendaEmpty').classList.toggle('is-hidden', items.length > 0);
  list.dataset.open = String(open);
}

function renderActions(items) {
  const list = $('#actionList');
  const open = items.filter((i) => !i.done).length;
  $('#actionCount').textContent = open > 0 ? `${open} 남음` : `${items.length}`;
  list.innerHTML = items
    .map(
      (i) => `<li class="list-item ${i.done ? 'is-done' : ''}" data-id="${esc(i.id)}">
        <button class="check ${i.done ? 'is-done' : ''}" type="button" data-toggle="${esc(i.id)}" data-on="action" aria-label="할 일 완료 전환" aria-pressed="${i.done}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="m5 13 4 4L19 7"/></svg>
        </button>
        <div class="list-body">
          <div class="list-text">${esc(i.text)}</div>
          <div class="list-meta">${esc(i.author?.name || '')} · ${fmtTime(i.ts)}${i.done ? ' · 완료' : ''}</div>
        </div>
      </li>`
    )
    .join('');
  $('#actionEmpty').classList.toggle('is-hidden', items.length > 0);
}

function renderDecisions(items) {
  $('#decisionCount').textContent = String(items.length);
  $('#decisionList').innerHTML = items
    .slice()
    .reverse()
    .map(
      (i) => `<li class="list-item">
        <div class="list-body">
          <div class="list-text">${esc(i.text)}</div>
          <div class="list-meta">${esc(i.author?.name || '')} · ${fmtTime(i.ts)}</div>
        </div>
      </li>`
    )
    .join('');
  $('#decisionEmpty').classList.toggle('is-hidden', items.length > 0);
}

function avatarHtml(author) {
  const kind = author?.kind || 'guest';
  return `<div class="avatar ${kind}">${esc(initials(author?.name))}</div>`;
}

function renderTimeline(entries) {
  const el = $('#timeline');
  const filter = state.filter;
  const visible = entries.filter((e) => {
    if (filter === 'all') return true;
    if (filter === 'talk') return e.t === 'msg';
    if (filter === 'decision') return e.t === 'decision';
    if (filter === 'work') return e.t === 'agenda' || e.t === 'action' || e.t === 'toggle';
    return true;
  });

  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  let lastDay = '';
  const html = visible
    .map((e) => {
      const p = e.p;
      const ts = p.ts || 0;
      const day = dayKey(ts);
      let out = '';
      if (day !== lastDay) {
        out += `<div class="day-divider">${esc(dayLabel(ts))}</div>`;
        lastDay = day;
      }
      return out + entryHtml(e);
    })
    .join('');

  el.innerHTML = html;
  $('#timelineEmpty').classList.toggle('is-hidden', visible.length > 0);
  if (nearBottom) el.scrollTop = el.scrollHeight;
}

function entryHtml(e) {
  const p = e.p;
  const who = p.author || { name: '공지', kind: 'system' };
  const kind = who.kind || 'human';
  const time = `<span class="msg-time">${fmtTime(p.ts)}</span>`;

  if (e.t === 'msg') {
    return `<article class="msg ${kind === 'pickle' ? 'pickle' : ''}">
      ${avatarHtml(who)}
      <div class="msg-body">
        <div class="msg-head">
          <span class="msg-name">${esc(who.name)}</span>
          <span class="tag ${kind}">${kindLabel(kind)}</span>
          ${time}
        </div>
        <div class="msg-text">${esc(p.text)}</div>
      </div>
    </article>`;
  }

  if (e.t === 'decision') {
    return `<article class="msg is-decision">
      ${avatarHtml(who)}
      <div class="msg-body">
        <div class="msg-head">
          <span class="msg-name">${esc(who.name)}</span>
          <span class="tag ${kind}">${kindLabel(kind)}</span>
          <span class="decision-flag">결정</span>
          ${time}
        </div>
        <div class="msg-text">${esc(p.text)}</div>
      </div>
    </article>`;
  }

  if (e.t === 'agenda' || e.t === 'action') {
    const label = e.t === 'agenda' ? '안건 등록' : '할 일 등록';
    return `<div class="sys">
      <span class="sys-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
      <span class="sys-text"><b>${esc(who.name)}</b> 님이 ${label} · ${esc(p.text)}</span>
      <span class="sys-time">${fmtTime(p.ts)}</span>
    </div>`;
  }

  if (e.t === 'toggle') {
    const label = p.on === 'agenda' ? '안건' : '할 일';
    const stateText = p.done ? '완료로 표시' : '미완료로 되돌림';
    return `<div class="sys">
      <span class="sys-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="m5 13 4 4L19 7"/></svg></span>
      <span class="sys-text"><b>${esc(who.name)}</b> 님이 ${label} ${p.done ? '완료' : '되돌림'}</span>
      <span class="sys-time">${fmtTime(p.ts)}</span>
    </div>`;
  }

  return `<div class="sys">
    <span class="sys-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 8v5m0 3h.01"/><circle cx="12" cy="12" r="9"/></svg></span>
    <span class="sys-text">${esc(p.text)}</span>
    <span class="sys-time">${fmtTime(p.ts)}</span>
  </div>`;
}

function renderBadges(d) {
  $('#onlinePill').textContent = `${new Set([state.me.name, ...[...state.presence.values()].filter((p) => Date.now() - p.at < PRESENCE_TTL).map((p) => p.name)]).size}명 접속`;
}

/* ── 전송 ───────────────────────────────────────────── */
function author() {
  return { name: state.me.name, kind: state.me.kind, note: state.me.note, pk: state.pk.slice(0, 8) };
}

async function sendMessage(text, asDecision = false) {
  const body = text.trim();
  if (!body) return;
  const payload = {
    v: 1,
    room: state.room,
    type: asDecision ? 'decision' : 'msg',
    id: uid(),
    text: body,
    author: author(),
    ts: Date.now(),
  };
  await publishEvent(payload);
}

async function addAgenda(text) {
  const body = text.trim();
  if (!body) return;
  await publishEvent({ v: 1, room: state.room, type: 'agenda', id: uid(), text: body, author: author(), ts: Date.now(), done: false });
}

async function addAction(text) {
  const body = text.trim();
  if (!body) return;
  await publishEvent({ v: 1, room: state.room, type: 'action', id: uid(), text: body, author: author(), ts: Date.now(), done: false });
}

async function toggleItem(target, on, done) {
  await publishEvent(
    { v: 1, room: state.room, type: 'toggle', id: uid(), target, on, done, author: author(), ts: Date.now() },
    { silent: true }
  );
}

/* ── UI 배선 ────────────────────────────────────────── */
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('is-show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('is-show'), 2200);
}

function wire() {
  $('#roomLabel').textContent = state.room;

  $('#roleSelect').addEventListener('change', (e) => {
    state.me = parseRole(e.target.value);
    localStorage.setItem('bs.me', e.target.value);
    startPresence();
    render();
    toast(`${state.me.name}(으)로 말합니다`);
  });

  const form = $('#msgForm');
  const input = $('#msgInput');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value;
    if (!text.trim()) return;
    input.value = '';
    autosize(input);
    await sendMessage(text, state.decisionMode);
    if (state.decisionMode) {
      state.decisionMode = false;
      $('#decisionToggle').setAttribute('aria-pressed', 'false');
    }
    input.focus();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  input.addEventListener('input', () => autosize(input));

  $('#decisionToggle').addEventListener('click', () => {
    state.decisionMode = !state.decisionMode;
    $('#decisionToggle').setAttribute('aria-pressed', String(state.decisionMode));
    if (state.decisionMode) toast('보내는 메시지가 결정사항으로 기록됩니다');
  });

  $('#agendaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const el = $('#agendaInput');
    const v = el.value;
    el.value = '';
    await addAgenda(v);
  });

  $('#actionForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const el = $('#actionInput');
    const v = el.value;
    el.value = '';
    await addAction(v);
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-toggle]');
    if (!btn) return;
    const id = btn.getAttribute('data-toggle');
    const on = btn.getAttribute('data-on') || 'agenda';
    const done = btn.getAttribute('aria-pressed') !== 'true';
    toggleItem(id, on, done);
  });

  $('#filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.filter;
    $$('#filters .chip').forEach((c) => {
      const active = c === chip;
      c.classList.toggle('is-active', active);
      c.setAttribute('aria-selected', String(active));
    });
    render();
  });

  $('#copyLink').addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(state.room)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast('회의실 링크를 복사했습니다');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('회의실 링크를 복사했습니다'); } catch (_) { toast(url); }
      ta.remove();
    }
  });

  $('#liveBadge').addEventListener('click', () => {
    renderRelayDialog();
    $('#relayDialog').showModal();
  });

  $('#roomChip').addEventListener('click', () => {
    $('#roomInput').value = state.room;
    $('#roomDialog').showModal();
    setTimeout(() => $('#roomInput').select(), 60);
  });

  $('#roomDialog').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) $('#roomDialog').close();
  });

  $('#roomGo').addEventListener('click', () => {
    const v = $('#roomInput').value.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(v)) {
      toast('영문·숫자·-·_ 조합 3~64자로 입력해 주세요');
      return;
    }
    location.href = `${location.pathname}?room=${encodeURIComponent(v)}`;
  });

  $('#roomInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#roomGo').click(); }
  });
}

function autosize(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}

/* ── 시작 ───────────────────────────────────────────── */
function boot() {
  state.room = readRoom();
  loadIdentity();
  loadMe();
  wire();

  const cached = cacheLoad();
  render();
  if (cached > 0) refreshConn();

  startNetwork();
  startPresence();
  setInterval(renderPeople, 5000);

  // 다른 탭/창에서 온 변경도 즉시 반영
  window.addEventListener('storage', (e) => {
    if (e.key === cacheKey() && e.newValue) {
      try {
        const data = JSON.parse(e.newValue);
        let n = 0;
        for (const ev of data.events || []) if (ingest(ev, true)) n++;
        if (n) render();
      } catch (_) { /* 무시 */ }
    }
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

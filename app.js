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

/* 기본 방에 처음부터 깔려 있는 공유 시트 (서버·시드 이벤트 없이 화면 기본값으로) */
const DEFAULT_SHEETS = {
  [DEFAULT_ROOM]: [
    {
      id: 'seed-beepio-magnetic-seeding',
      title: '비피오(BEEPIO) 마그네틱 케이스 시딩 설문(응답)',
      url: 'https://docs.google.com/spreadsheets/d/1XqBTI5U5HOMa0z-gJ78qgasA2sFC3M7cVE91APQ3EG4/edit?usp=drivesdk',
      note: '구글 드라이브 접근 권한이 있는 팀원만 열람 가능',
      seed: true,
      ts: 0,
    },
    {
      id: 'seed-daegu-popup-banksy-models',
      title: 'BEEPIO 대구팝업 뱅크시 기종수정',
      url: 'https://docs.google.com/spreadsheets/d/1U2xE7jKZOnahUl3XMpjMXz_lt6X8CSWQ2j89B_xwskc/edit?usp=drivesdk',
      note: '대구팝업 뱅크시 기종 수정표 · 구글 드라이브 권한 필요',
      seed: true,
      ts: 0,
    },
  ],
};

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

/* ── 캐릭터 아트 (2D 일러스트) ───────────────────────── */
const svgWrap = (inner, vb = '0 0 120 132') =>
  `<svg viewBox="${vb}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${inner}</svg>`;

function pickleIeung() {
  return svgWrap(`
    <defs>
      <radialGradient id="pkI" cx="34%" cy="26%" r="82%">
        <stop offset="0" stop-color="#f1e8ff"/>
        <stop offset="46%" stop-color="#cab1fd"/>
        <stop offset="100%" stop-color="#a385f2"/>
      </radialGradient>
    </defs>
    <ellipse cx="60" cy="126" rx="31" ry="5.5" fill="#3a2a63" opacity=".16"/>
    <ellipse cx="45" cy="119" rx="11" ry="6" fill="#b79bfb"/>
    <ellipse cx="75" cy="119" rx="11" ry="6" fill="#b79bfb"/>
    <ellipse cx="17" cy="86" rx="8.5" ry="11.5" fill="#bc9ffb" transform="rotate(-14 17 86)"/>
    <ellipse cx="103" cy="86" rx="8.5" ry="11.5" fill="#bc9ffb" transform="rotate(14 103 86)"/>
    <path d="M60 24c-2-9 2-15 9-17-1 8-4 14-9 17z" fill="#8ecf9b"/>
    <path d="M60 24c2-9-2-15-9-17 1 8 4 14 9 17z" fill="#a9ddb3"/>
    <path d="M60 27v-6" stroke="#8ecf9b" stroke-width="3.2" stroke-linecap="round"/>
    <circle cx="60" cy="70" r="43" fill="url(#pkI)"/>
    <circle cx="60" cy="70" r="43" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="1.5"/>
    <circle cx="60" cy="70" r="30" fill="none" stroke="#fbf7ff" stroke-opacity=".42" stroke-width="6"/>
    <ellipse cx="44" cy="45" rx="13" ry="7.5" fill="#fff" opacity=".42" transform="rotate(-28 44 45)"/>
    <ellipse cx="35" cy="82" rx="7" ry="4.4" fill="#ff9ec8" opacity=".5"/>
    <ellipse cx="85" cy="82" rx="7" ry="4.4" fill="#ff9ec8" opacity=".5"/>
    <g class="eyes">
      <ellipse cx="47" cy="70" rx="4.8" ry="5.8" fill="#3d2b66"/>
      <ellipse cx="73" cy="70" rx="4.8" ry="5.8" fill="#3d2b66"/>
      <circle cx="45.2" cy="67.8" r="1.7" fill="#fff"/>
      <circle cx="71.2" cy="67.8" r="1.7" fill="#fff"/>
    </g>
    <path d="M53.5 83q6.5 5.5 13 0" fill="none" stroke="#3d2b66" stroke-width="3" stroke-linecap="round"/>
  `);
}

function picklePi() {
  return svgWrap(`
    <defs>
      <linearGradient id="pkP" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#d3f7ec"/>
        <stop offset="55%" stop-color="#9be3d2"/>
        <stop offset="100%" stop-color="#6fcdb9"/>
      </linearGradient>
    </defs>
    <ellipse cx="60" cy="126" rx="31" ry="5.5" fill="#1e5a4e" opacity=".16"/>
    <path d="M60 28c-2-9 2-15 9-17-1 8-4 14-9 17z" fill="#8ecf9b"/>
    <path d="M60 28c2-9-2-15-9-17 1 8 4 14 9 17z" fill="#a9ddb3"/>
    <path d="M60 31v-6" stroke="#8ecf9b" stroke-width="3.2" stroke-linecap="round"/>
    <rect x="35" y="62" width="18" height="52" rx="9" fill="url(#pkP)"/>
    <rect x="67" y="62" width="18" height="52" rx="9" fill="url(#pkP)"/>
    <ellipse cx="44" cy="115" rx="11" ry="5.5" fill="#7ad3bf"/>
    <ellipse cx="76" cy="115" rx="11" ry="5.5" fill="#7ad3bf"/>
    <circle cx="26" cy="86" r="8" fill="#a7e8d9"/>
    <circle cx="94" cy="86" r="8" fill="#a7e8d9"/>
    <rect x="22" y="36" width="76" height="38" rx="19" fill="url(#pkP)"/>
    <rect x="22" y="36" width="76" height="38" rx="19" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="1.5"/>
    <ellipse cx="44" cy="42" rx="16" ry="5.5" fill="#fff" opacity=".34"/>
    <ellipse cx="34" cy="62" rx="6" ry="4" fill="#ffb3a7" opacity=".5"/>
    <ellipse cx="86" cy="62" rx="6" ry="4" fill="#ffb3a7" opacity=".5"/>
    <g class="eyes">
      <ellipse cx="48" cy="53" rx="4.6" ry="5.6" fill="#1d5348"/>
      <ellipse cx="72" cy="53" rx="4.6" ry="5.6" fill="#1d5348"/>
      <circle cx="46.2" cy="50.8" r="1.6" fill="#fff"/>
      <circle cx="70.2" cy="50.8" r="1.6" fill="#fff"/>
    </g>
    <path d="M55 63.5q5 4.4 10 0" fill="none" stroke="#1d5348" stroke-width="2.8" stroke-linecap="round"/>
  `);
}

function pickleMieum() {
  return svgWrap(`
    <defs>
      <linearGradient id="pkM" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ffeedc"/>
        <stop offset="56%" stop-color="#ffd8b2"/>
        <stop offset="100%" stop-color="#f6c094"/>
      </linearGradient>
    </defs>
    <ellipse cx="60" cy="126" rx="30" ry="5.5" fill="#7a4a1e" opacity=".16"/>
    <ellipse cx="46" cy="118" rx="11" ry="6" fill="#f5bd85"/>
    <ellipse cx="74" cy="118" rx="11" ry="6" fill="#f5bd85"/>
    <ellipse cx="19" cy="84" rx="8.5" ry="11" fill="#f7c38d" transform="rotate(-12 19 84)"/>
    <ellipse cx="101" cy="84" rx="8.5" ry="11" fill="#f7c38d" transform="rotate(12 101 84)"/>
    <path d="M60 28c-2-9 2-15 9-17-1 8-4 14-9 17z" fill="#8ecf9b"/>
    <path d="M60 28c2-9-2-15-9-17 1 8 4 14 9 17z" fill="#a9ddb3"/>
    <path d="M60 31v-6" stroke="#8ecf9b" stroke-width="3.2" stroke-linecap="round"/>
    <rect x="21" y="34" width="78" height="84" rx="27" fill="url(#pkM)"/>
    <rect x="21" y="34" width="78" height="84" rx="27" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="1.5"/>
    <rect x="34" y="47" width="52" height="58" rx="16" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="4"/>
    <ellipse cx="44" cy="42" rx="14" ry="5" fill="#fff" opacity=".36"/>
    <ellipse cx="34" cy="82" rx="6.4" ry="4.2" fill="#ff9f8f" opacity=".5"/>
    <ellipse cx="86" cy="82" rx="6.4" ry="4.2" fill="#ff9f8f" opacity=".5"/>
    <g class="eyes">
      <ellipse cx="48" cy="70" rx="4.6" ry="5.6" fill="#6b4520"/>
      <ellipse cx="72" cy="70" rx="4.6" ry="5.6" fill="#6b4520"/>
      <circle cx="46.2" cy="67.8" r="1.6" fill="#fff"/>
      <circle cx="70.2" cy="67.8" r="1.6" fill="#fff"/>
    </g>
    <path d="M53 82q7 5.4 14 0" fill="none" stroke="#6b4520" stroke-width="3" stroke-linecap="round"/>
  `);
}

const HAIR = {
  bob: (c) => `<path d="M60 20C42 20 31.5 32 31.5 49c0 8 1 15 2.6 22l8.4-1c-2-8-2.6-15-.8-21.5C44 39 51 35 60 35s16 4 18.8 13.5c1.8 6.5 1.2 13.5-.8 21.5l8.4 1C88 64 89 57 89 49 89 32 78 20 60 20Z" fill="${c}"/>
      <path d="M60 20C42 20 31.5 32 31.5 49c0 4 .3 8 .8 12C34 44 45 38 60 38s26 6 27.7 23c.5-4 .8-8 .8-12C88.5 32 78 20 60 20Z" fill="#fff" opacity=".08"/>`,
  crop: (c) => `<path d="M60 19C43.5 19 33 30.5 33 46.5c0 3.4.8 6.4 2 8.5 2.2-9.4 10.5-14 25-14s22.8 4.6 25 14c1.2-2.1 2-5.1 2-8.5C87 30.5 76.5 19 60 19Z" fill="${c}"/>
      <path d="M45 35c6-4 24-4 30 0" stroke="#fff" stroke-opacity=".14" stroke-width="3" stroke-linecap="round" fill="none"/>`,
  swept: (c) => `<path d="M60 19C44 19 33 30 33 46c0 4 1 7.5 2.2 10.5.6-9 4-14 10-17 6.5-3.3 15.5-4 24-1.5 7 2 11.5 7 14.6 18.5 1.4-3 2.2-6.5 2.2-10.5C86 30 75 19 60 19Z" fill="${c}"/>
      <path d="M43 37c8-6 23-7 33-2" stroke="#fff" stroke-opacity=".15" stroke-width="3.2" stroke-linecap="round" fill="none"/>`,
};

function humanArt(o) {
  return svgWrap(`
    <defs>
      <linearGradient id="shirt-${o.id}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${o.shirt[0]}"/>
        <stop offset="100%" stop-color="${o.shirt[1]}"/>
      </linearGradient>
    </defs>
    <ellipse cx="60" cy="132" rx="30" ry="5" fill="#2e2a3d" opacity=".12"/>
    <rect x="52" y="72" width="16" height="26" rx="8" fill="#eac4ae"/>
    <path d="M13 132C13 110 32 96 60 96s47 14 47 36Z" fill="url(#shirt-${o.id})"/>
    <path d="M30 132c1-14 6-24 12-30" stroke="#000" stroke-opacity=".05" stroke-width="7" fill="none"/>
    <ellipse cx="60" cy="52" rx="25" ry="27" fill="#f9ddc9"/>
    <ellipse cx="35.5" cy="56" rx="4.4" ry="5.4" fill="#f2cfba"/>
    <ellipse cx="84.5" cy="56" rx="4.4" ry="5.4" fill="#f2cfba"/>
    ${HAIR[o.style](o.hair)}
    ${o.earring ? '<circle cx="35.6" cy="61" r="2.1" fill="#e8c46a"/>' : ''}
    <g class="eyes">
      <ellipse cx="50.5" cy="54" rx="2.7" ry="3.3" fill="#3a3340"/>
      <ellipse cx="69.5" cy="54" rx="2.7" ry="3.3" fill="#3a3340"/>
    </g>
    <ellipse cx="43" cy="62" rx="5" ry="3.4" fill="#f2a3a3" opacity=".38"/>
    <ellipse cx="77" cy="62" rx="5" ry="3.4" fill="#f2a3a3" opacity=".38"/>
    <path d="M55.5 63.5q4.5 3.6 9 0" fill="none" stroke="#c98a76" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M48 98q12 11 24 0" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="2.6"/>
  `, '0 0 120 140');
}

/* 무대 좌석 정의 (DOM 순서 = 앞뒤 순서) */
const SEATS = [
  {
    key: 'yunye', name: '조윤예', kind: 'human', chip: '사람',
    art: () => humanArt({ id: 'a', hair: '#43302b', shirt: ['#e2ece5', '#c3d8cc'], style: 'bob', earring: true }),
  },
  { key: 'yunis', name: '유니스', kind: 'pickle', chip: 'ㅇ', art: pickleIeung },
  {
    key: 'jongun', name: '박종운', kind: 'human', chip: '사람',
    art: () => humanArt({ id: 'b', hair: '#2b2a30', shirt: ['#d7dfee', '#b9c7e0'], style: 'crop' }),
  },
  {
    key: 'youngjun', name: '여영준', kind: 'human', chip: '사람',
    art: () => humanArt({ id: 'c', hair: '#5a463a', shirt: ['#eee2da', '#dcc8bd'], style: 'swept' }),
  },
  { key: 'jongunP', name: '박종운 님 피클', short: '박종운', kind: 'pickle', chip: 'ㅍ', art: picklePi },
  { key: 'youngjunP', name: '여영준 님 피클', short: '여영준', kind: 'pickle', chip: 'ㅁ', art: pickleMieum },
];

const RECENT_MS = 12 * 60 * 1000;
const seatEls = new Map();
const bubbleTimers = new Map();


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
  if (!fromCache) noteSpeech(p);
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
  const sheets = (DEFAULT_SHEETS[state.room] || []).map((s) => ({ ...s }));
  const removedSheets = new Set();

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
    } else if (p.type === 'sheet') {
      if (typeof p.url !== 'string' || !/^https:\/\//i.test(p.url)) continue;
      if (!sheets.some((s) => s.id === p.id)) sheets.push({ ...p, seed: false });
      timeline.push({ t: 'sheet', p });
    } else if (p.type === 'sheet-remove') {
      removedSheets.add(p.target);
      timeline.push({ t: 'sheet-remove', p });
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

  return {
    agendas: [...agendas.values()],
    actions: [...actions.values()],
    decisions,
    sheets: sheets.filter((s) => !removedSheets.has(s.id)),
    timeline,
  };
}

/* ── 무대(회의실 캐릭터) ─────────────────────────────── */
function renderSeats() {
  const el = $('#seats');
  if (!el) return;
  el.innerHTML = SEATS.map(
    (s) => `<button class="seat" type="button" data-key="${s.key}" data-name="${esc(s.name)}" aria-label="${esc(
      s.name
    )}(으)로 말하기">
      <span class="bubble-wrap" aria-hidden="true"></span>
      <span class="seat-glow" aria-hidden="true"></span>
      <span class="seat-art">${s.art()}</span>
      <span class="seat-plate"><i class="seat-dot" aria-hidden="true"></i><span class="seat-name">${esc(s.name)}</span><span class="seat-name-short">${esc(
        s.short || s.name
      )}</span><em class="seat-chip ${s.kind}">${esc(s.chip)}</em><em class="seat-writing">쓰는 중</em></span>
    </button>`
  ).join('');
  seatEls.clear();
  el.querySelectorAll('.seat').forEach((b) => seatEls.set(b.dataset.name, b));
}

function setBoardNum(id, n) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = String(n);
  el.classList.toggle('is-hot', n > 0);
}

function renderStage(d) {
  if (!seatEls.size) return;
  const last = new Map();
  for (const rec of state.events.values()) {
    const p = rec.p;
    if ((p.type === 'msg' || p.type === 'decision') && p.author?.name) {
      const t = p.ts || 0;
      if (t > (last.get(p.author.name) || 0)) last.set(p.author.name, t);
    }
  }
  const now = Date.now();
  for (const s of SEATS) {
    const el = seatEls.get(s.name);
    if (!el) continue;
    const isMe = state.me.name === s.name;
    const at = last.get(s.name) || 0;
    el.classList.toggle('is-me', isMe);
    el.classList.toggle('is-recent', !isMe && !!at && now - at < RECENT_MS);
    el.classList.toggle('is-online', isOnline(s.name));
  }
  setBoardNum('boardAgenda', d.agendas.filter((a) => !a.done).length);
  setBoardNum('boardDecision', d.decisions.length);
  setBoardNum('boardAction', d.actions.filter((a) => !a.done).length);
}

function showBubble(name, text, isDecision = false) {
  const seat = seatEls.get(name);
  if (!seat) return;
  const wrap = seat.querySelector('.bubble-wrap');
  if (!wrap) return;
  const human = SEATS.find((s) => s.name === name)?.kind === 'human';
  wrap.innerHTML = `<div class="bubble ${human ? 'is-human' : ''} ${isDecision ? 'is-decision' : ''}">
      <span class="bubble-name">${esc(name)}${isDecision ? ' · 결정' : ''}</span>
      <span class="bubble-text">${esc(text)}</span>
    </div>`;
  wrap.classList.add('is-show');
  seat.classList.remove('is-pop');
  void seat.offsetWidth;
  seat.classList.add('is-pop');
  clearTimeout(seat._popTimer);
  seat._popTimer = setTimeout(() => seat.classList.remove('is-pop'), 950);
  clearTimeout(bubbleTimers.get(name));
  bubbleTimers.set(name, setTimeout(() => wrap.classList.remove('is-show'), 12000));
}

function hideBubble(name) {
  const seat = seatEls.get(name);
  if (!seat) return;
  const wrap = seat.querySelector('.bubble-wrap');
  if (wrap) wrap.classList.remove('is-show');
}

/* 실시간으로 들어온 발언만 말풍선으로 띄운다 (지난 기록 제외) */
function noteSpeech(p) {
  if (!p || (p.type !== 'msg' && p.type !== 'decision')) return;
  if (Date.now() - (p.ts || 0) > 120000) return;
  const name = p.author?.name;
  if (!name || !seatEls.has(name)) return;
  showBubble(name, p.text, p.type === 'decision');
}

function lastSpeechOf(name) {
  let out = null;
  for (const rec of sortedEvents()) {
    const p = rec.p;
    if ((p.type === 'msg' || p.type === 'decision') && p.author?.name === name) out = p;
  }
  return out;
}

function selectSeat(name) {
  const opt = $$('#roleSelect option').find((o) => parseRole(o.value).name === name);
  if (!opt) return;
  const sel = $('#roleSelect');
  if (sel.value !== opt.value) {
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    toast(`${name}(으)로 말합니다`);
  }
  const last = lastSpeechOf(name);
  if (last) showBubble(name, last.text, last.type === 'decision');
}

/* ── 렌더 ───────────────────────────────────────────── */
let lastRenderCount = 0;

function render() {
  const d = derive();
  renderPeople();
  renderAgenda(d.agendas);
  renderActions(d.actions);
  renderDecisions(d.decisions);
  renderSheets(d.sheets);
  renderTimeline(d.timeline);
  renderStage(d);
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

/* ── 공유 시트 ──────────────────────────────────────── */
function sheetHost(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch (_) {
    return 'link';
  }
}

const isGoogleSheet = (host) => host === 'docs.google.com' || host === 'sheets.google.com';

function renderSheets(items) {
  const list = $('#sheetList');
  if (!list) return;
  $('#sheetCount').textContent = String(items.length);
  list.innerHTML = items
    .map((s) => {
      const host = sheetHost(s.url);
      const google = isGoogleSheet(host);
      return `<li class="sheet-item" data-id="${esc(s.id)}">
        <a class="sheet-link" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.title)} · 새 탭에서 열기">
          <span class="sheet-icon${google ? ' is-google' : ''}" aria-hidden="true">${google
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M4 9.5h16M4 15h16M10.2 9.5v11M4 9.5l3-6h10l3 6"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l1.9-1.9a5 5 0 0 0-7.07-7.07L10.7 5.3"/><path d="M14 11a5 5 0 0 0-7.07 0l-1.9 1.9a5 5 0 0 0 7.07 7.07l1.2-1.2"/></svg>'}</span>
          <span class="sheet-body">
            <span class="sheet-title">${esc(s.title)}</span>
            ${s.note ? `<span class="sheet-note">${esc(s.note)}</span>` : ''}
            <span class="sheet-meta">
              <span class="sheet-host">${esc(host)}</span>
              ${s.seed ? '<span class="sheet-badge">기본</span>' : `<span class="sheet-author">${esc(s.author?.name || '')} · ${fmtTime(s.ts)}</span>`}
            </span>
          </span>
          <span class="sheet-open" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-8.5 8.5"/><path d="M18.5 14v4.5a1.5 1.5 0 0 1-1.5 1.5H5.5A1.5 1.5 0 0 1 4 18.5V7a1.5 1.5 0 0 1 1.5-1.5H10"/></svg>
          </span>
        </a>
        ${s.seed ? '' : `<button class="sheet-del" type="button" data-sheet-del="${esc(s.id)}" aria-label="${esc(s.title)} 목록에서 빼기" title="목록에서 빼기">✕</button>`}
      </li>`;
    })
    .join('');
  $('#sheetEmpty').classList.toggle('is-hidden', items.length > 0);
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
    if (filter === 'work') return e.t === 'agenda' || e.t === 'action' || e.t === 'toggle' || e.t === 'sheet' || e.t === 'sheet-remove';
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

  if (e.t === 'sheet') {
    return `<div class="sys">
      <span class="sys-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M4 9.5h16M4 15h16M10.2 9.5v11"/></svg></span>
      <span class="sys-text"><b>${esc(who.name)}</b> 님이 공유 시트 추가 · <a class="sys-link" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a></span>
      <span class="sys-time">${fmtTime(p.ts)}</span>
    </div>`;
  }

  if (e.t === 'sheet-remove') {
    return `<div class="sys">
      <span class="sys-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></span>
      <span class="sys-text"><b>${esc(who.name)}</b> 님이 공유 시트를 목록에서 뺐습니다</span>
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

async function addSheet(title, url, note = '') {
  await publishEvent({
    v: 1,
    room: state.room,
    type: 'sheet',
    id: uid(),
    title,
    url,
    note,
    author: author(),
    ts: Date.now(),
  });
}

async function removeSheet(target) {
  await publishEvent(
    { v: 1, room: state.room, type: 'sheet-remove', id: uid(), target, author: author(), ts: Date.now() },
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

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value;
    if (!text.trim()) return;
    const asDecision = state.decisionMode;
    input.value = '';
    autosize(input);
    if (asDecision) {
      state.decisionMode = false;
      $('#decisionToggle').setAttribute('aria-pressed', 'false');
    }
    sendMessage(text, asDecision);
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

  $('#sheetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const titleEl = $('#sheetTitle');
    const urlEl = $('#sheetUrl');
    const title = titleEl.value.trim();
    const url = normalizeSheetUrl(urlEl.value);
    if (!title) {
      toast('시트 이름을 적어 주세요');
      titleEl.focus();
      return;
    }
    if (!url) {
      toast('https:// 로 시작하는 링크를 넣어 주세요');
      urlEl.focus();
      return;
    }
    titleEl.value = '';
    urlEl.value = '';
    await addSheet(title, url);
  });

  document.addEventListener('click', (e) => {
    const del = e.target.closest('[data-sheet-del]');
    if (!del) return;
    const item = del.closest('.sheet-item');
    const name = item?.querySelector('.sheet-title')?.textContent || '이 시트';
    if (!window.confirm(`‘${name}’를 공유 시트 목록에서 뺄까요?`)) return;
    removeSheet(del.getAttribute('data-sheet-del'));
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

  $('#seats').addEventListener('click', (e) => {
    const btn = e.target.closest('.seat');
    if (!btn) return;
    selectSeat(btn.dataset.name);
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

/* 공유 시트 링크 정리: https:// 를 붙이고 구글 시트·드라이브 링크만 받는다 */
function normalizeSheetUrl(raw) {
  let v = String(raw || '').trim();
  if (!v) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`;
  let u;
  try {
    u = new URL(v);
  } catch (_) {
    return '';
  }
  if (u.protocol !== 'https:') return '';
  if (!u.hostname.includes('.') || /\s/.test(v)) return '';
  return u.toString();
}

/* ── 시작 ───────────────────────────────────────────── */
function boot() {
  state.room = readRoom();
  loadIdentity();
  loadMe();
  wire();

  if (window.matchMedia('(max-width: 900px)').matches) {
    $('#msgInput').placeholder = '메시지를 입력하세요';
  }

  const cached = cacheLoad();
  renderSeats();
  render();
  if (cached > 0) refreshConn();

  startNetwork();
  startPresence();
  setInterval(renderPeople, 5000);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

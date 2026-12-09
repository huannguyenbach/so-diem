'use strict';

const $ = (sel) => document.querySelector(sel);

const state = {
  actives: [], // các bàn đang chơi
  session: null, // bàn đang mở (tham chiếu thẳng vào dữ liệu đã lưu)
  rounds: [],
  history: [],
  editingId: null, // id ván đang sửa, null = thêm mới
  setupCount: 5,
};

/* ---------- theme ---------- */

const THEMES = [
  { id: 'light', label: 'Nền trắng' },
  { id: 'mint', label: 'Nền xanh mint' },
  { id: 'dark', label: 'Nền tối' },
];

function applyTheme(id) {
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem('sam.theme', id); } catch { /* ignore */ }
}
applyTheme(localStorage.getItem('sam.theme') || 'light');

function cycleTheme() {
  const cur = document.documentElement.dataset.theme;
  const i = THEMES.findIndex((t) => t.id === cur);
  const next = THEMES[(i + 1) % THEMES.length];
  applyTheme(next.id);
  toast(next.label);
}

/* ---------- helpers ---------- */

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

function loadJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v === null || v === undefined ? fallback : v;
  } catch { return fallback; }
}

function show(view) {
  for (const v of ['lobby', 'setup', 'game', 'history'])
    $('#view-' + v).classList.toggle('hidden', v !== view);
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
}

function totals() {
  const t = new Array(state.session.names.length).fill(0);
  for (const r of state.rounds) r.scores.forEach((v, i) => (t[i] += v));
  return t;
}

// số ván tính từ sau ván Sâm gần nhất đến ván mới nhất (chưa có Sâm thì đếm tất cả)
function sinceLastSam() {
  let idx = -1;
  state.rounds.forEach((r, i) => { if (r.is_sam) idx = i; });
  return state.rounds.length - 1 - idx;
}

/* ---------- dữ liệu: lưu ngay trên máy (localStorage) ---------- */
// cấu trúc: { v, nextId, sessions: [{ id, names, created_at, finished_at, status,
//   rounds: [{ id, round_no, scores, is_sam }] }] }

const DB_KEY = 'sam.db.v1';
const db = loadDB();

function loadDB() {
  const d = loadJSON(DB_KEY, null);
  return d && Array.isArray(d.sessions) ? d : { v: 1, nextId: 1, sessions: [] };
}

// ghi xuống bộ nhớ máy; lỗi (đầy bộ nhớ...) thì báo và ném lỗi để thao tác dừng lại
function saveDB() {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  } catch {
    throw new Error('Không ghi được dữ liệu vào máy');
  }
}

const nowISO = () => new Date().toISOString();
const findSession = (id) => db.sessions.find((s) => s.id === id);

const store = {
  actives() {
    return db.sessions
      .filter((s) => s.status === 'active')
      .sort((a, b) => b.id - a.id)
      .map((s) => ({ id: s.id, names: s.names, created_at: s.created_at, round_count: s.rounds.length }));
  },
  activeSession(id) {
    const s = findSession(id);
    if (!s || s.status !== 'active') throw new Error('Bàn này đã kết thúc hoặc không tồn tại');
    return s;
  },
  createSession(names) {
    const s = { id: db.nextId++, names, created_at: nowISO(), finished_at: null, status: 'active', rounds: [] };
    db.sessions.push(s);
    saveDB();
    return s.id;
  },
  addRound(s, scores, isSam) {
    const no = s.rounds.reduce((m, r) => Math.max(m, r.round_no), 0) + 1;
    s.rounds.push({ id: db.nextId++, round_no: no, scores, is_sam: isSam });
    saveDB();
  },
  updateRound(s, roundId, scores, isSam) {
    const r = s.rounds.find((x) => x.id === roundId);
    if (!r) throw new Error('Không tìm thấy ván');
    r.scores = scores;
    r.is_sam = isSam;
    saveDB();
  },
  // xóa ván rồi đánh số lại 1..n
  deleteRound(s, roundId) {
    s.rounds = s.rounds.filter((x) => x.id !== roundId);
    s.rounds.sort((a, b) => a.round_no - b.round_no).forEach((r, i) => (r.round_no = i + 1));
    saveDB();
  },
  // chưa có ván nào thì hủy bàn luôn, không lưu vào lịch sử
  finishSession(s) {
    if (!s.rounds.length) db.sessions = db.sessions.filter((x) => x.id !== s.id);
    else { s.status = 'finished'; s.finished_at = nowISO(); }
    saveDB();
  },
  history() {
    return db.sessions
      .filter((s) => s.status === 'finished')
      .sort((a, b) => (Date.parse(b.finished_at) || 0) - (Date.parse(a.finished_at) || 0) || b.id - a.id)
      .map((s) => {
        const totals = new Array(s.names.length).fill(0);
        let samCount = 0;
        for (const r of s.rounds) {
          r.scores.forEach((v, i) => (totals[i] += v));
          if (r.is_sam) samCount++;
        }
        return { ...s, totals, round_count: s.rounds.length, sam_count: samCount };
      });
  },
  deleteHistory(id) {
    db.sessions = db.sessions.filter((s) => !(s.id === id && s.status === 'finished'));
    saveDB();
  },
};

// nhờ trình duyệt giữ dữ liệu cố định, không tự dọn khi máy thiếu bộ nhớ
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- danh sách bàn (lobby) ---------- */

function renderLobby() {
  const list = $('#lobby-list');
  if (!state.actives.length) {
    list.innerHTML = '<p class="empty">Chưa có bàn nào đang chơi</p>';
    return;
  }
  list.innerHTML = state.actives
    .map((a) => {
      const t = new Date(a.created_at);
      const time = t.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) +
        ' · ' + t.toLocaleDateString('vi-VN');
      return `<button class="table-card" data-id="${a.id}">
        <span class="table-names">${a.names.map((n) => esc(n)).join(' · ')}</span>
        <span class="table-meta">${a.round_count} ván · bắt đầu ${time}</span>
      </button>`;
    })
    .join('');
  list.querySelectorAll('.table-card').forEach((c) =>
    c.addEventListener('click', () => openTable(Number(c.dataset.id))));
}

// nhớ bàn đang mở để lần sau mở app vào thẳng bàn đó
function openTable(id) {
  try {
    state.session = store.activeSession(id);
    state.rounds = state.session.rounds;
    localStorage.setItem('sam.currentSession', String(id));
    renderGame();
    show('game');
  } catch (e) {
    localStorage.removeItem('sam.currentSession');
    toast(e.message);
    refresh();
  }
}

$('#btn-new-table').addEventListener('click', () => { renderSetup(); show('setup'); });
$('#btn-setup-back').addEventListener('click', () => { renderLobby(); show('lobby'); });
$('#btn-lobby').addEventListener('click', () => {
  localStorage.removeItem('sam.currentSession');
  refresh();
});

/* ---------- màn hình nhập tên ---------- */

function renderSetup() {
  $('#btn-setup-back').classList.toggle('hidden', !state.actives.length);
  state.setupCount = Number(localStorage.getItem('sam.count')) === 4 ? 4 : 5;
  renderCountToggle();
  renderNameInputs(loadJSON('sam.names', []));
  renderRoster();
}

function renderCountToggle() {
  document.querySelectorAll('#count-toggle button').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.count) === state.setupCount));
}

document.querySelectorAll('#count-toggle button').forEach((b) => {
  b.addEventListener('click', () => {
    const current = [...document.querySelectorAll('#name-inputs input')].map((i) => i.value);
    state.setupCount = Number(b.dataset.count);
    renderCountToggle();
    renderNameInputs(current);
  });
});

function renderNameInputs(prefill) {
  $('#name-inputs').innerHTML = Array.from({ length: state.setupCount }, (_, i) =>
    `<input type="text" maxlength="12" placeholder="Người chơi ${i + 1}" value="${esc(prefill[i] || '')}">`
  ).join('');
  document.querySelectorAll('#name-inputs input')
    .forEach((inp) => inp.addEventListener('input', markRosterUsed));
  markRosterUsed();
}

function getRoster() {
  const r = loadJSON('sam.roster', []);
  return r.length ? r : loadJSON('sam.names', []).filter(Boolean);
}

function renderRoster() {
  const roster = getRoster();
  const wrap = $('#roster');
  if (!roster.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML =
    '<div class="roster-label">Chạm tên để chọn (giữ lâu để xóa tên):</div>' +
    '<div class="roster-chips">' +
    roster.map((n) => `<button class="roster-chip" data-name="${esc(n)}">${esc(n)}</button>`).join('') +
    '</div>';
  wrap.querySelectorAll('.roster-chip').forEach((chip) => {
    const name = chip.dataset.name;
    let timer = null, longPressed = false;
    chip.addEventListener('pointerdown', () => {
      longPressed = false;
      timer = setTimeout(() => {
        longPressed = true;
        if (confirm(`Xóa "${name}" khỏi danh sách tên quen thuộc?`)) {
          localStorage.setItem('sam.roster', JSON.stringify(getRoster().filter((x) => x !== name)));
          renderRoster();
        }
      }, 600);
    });
    const cancel = () => clearTimeout(timer);
    chip.addEventListener('pointerup', cancel);
    chip.addEventListener('pointerleave', cancel);
    chip.addEventListener('pointercancel', cancel);
    chip.addEventListener('contextmenu', (e) => e.preventDefault());
    chip.addEventListener('click', () => { if (!longPressed) tapRoster(name); });
  });
  markRosterUsed();
}

// chạm chip: điền vào ô trống đầu tiên; chạm lại thì bỏ chọn
function tapRoster(name) {
  const inputs = [...document.querySelectorAll('#name-inputs input')];
  const holder = inputs.find((i) => i.value.trim() === name);
  if (holder) holder.value = '';
  else {
    const empty = inputs.find((i) => !i.value.trim());
    if (!empty) return toast(`Đã đủ ${state.setupCount} người chơi`);
    empty.value = name;
  }
  markRosterUsed();
}

function markRosterUsed() {
  const used = new Set(
    [...document.querySelectorAll('#name-inputs input')].map((i) => i.value.trim())
  );
  document.querySelectorAll('.roster-chip').forEach((c) =>
    c.classList.toggle('used', used.has(c.dataset.name)));
}

$('#btn-start').addEventListener('click', () => {
  const names = [...document.querySelectorAll('#name-inputs input')].map((i) => i.value.trim());
  if (names.some((n) => !n)) return toast(`Nhập đủ tên ${state.setupCount} người chơi`);
  if (new Set(names).size !== names.length) return toast('Tên người chơi bị trùng');
  try {
    localStorage.setItem('sam.names', JSON.stringify(names));
    localStorage.setItem('sam.count', String(names.length));
    const roster = getRoster();
    for (const n of names) if (!roster.includes(n)) roster.push(n);
    localStorage.setItem('sam.roster', JSON.stringify(roster));
    const id = store.createSession(names);
    state.actives = store.actives();
    openTable(id);
  } catch (e) { toast(e.message); }
});

/* ---------- bảng điểm ---------- */

function renderGame() {
  const names = state.session.names;
  $('#view-game').style.setProperty('--cols', names.length);
  const t = totals();
  $('#round-count').textContent = state.rounds.length;
  $('#sam-count').textContent = '⚡' + sinceLastSam();
  $('#totals-row').innerHTML = names
    .map((n, i) =>
      `<div class="chip"><div class="chip-name">${esc(n)}</div><div class="chip-total">${t[i]}</div></div>`
    )
    .join('');
  // ván mới nhất xếp trên cùng
  const sorted = [...state.rounds].sort((a, b) => b.round_no - a.round_no);
  $('#rounds-list').innerHTML = sorted
    .map((r) => `
      <div class="round-row${r.is_sam ? ' sam' : ''}" data-id="${r.id}">
        <span class="round-no">${r.round_no}</span>
        ${r.scores.map((v) => `<span class="score${v > 0 ? ' win' : ''}">${v}</span>`).join('')}
        ${r.is_sam ? '<span class="sam-badge">⚡ SÂM</span>' : ''}
      </div>`)
    .join('');
  // chạm 1 hàng để sửa / xóa ván đó
  document.querySelectorAll('#rounds-list .round-row').forEach((row) => {
    row.addEventListener('click', () => {
      const r = state.rounds.find((x) => x.id === Number(row.dataset.id));
      if (r) openRoundModal(r);
    });
  });
  $('#rounds-list').scrollTop = 0;
}

$('#sam-count').addEventListener('click', () => {
  const hasSam = state.rounds.some((r) => r.is_sam);
  toast(hasSam
    ? `${sinceLastSam()} ván kể từ ván Sâm gần nhất`
    : `Chưa có ván Sâm — đang đếm cả ${state.rounds.length} ván`);
});

$('#btn-finish').addEventListener('click', () => {
  const n = state.rounds.length;
  const msg = n === 0
    ? 'Chưa có ván nào. Hủy bàn này?'
    : `Kết thúc bàn này (${n} ván) và lưu vào lịch sử?`;
  if (!confirm(msg)) return;
  try {
    store.finishSession(state.session);
    localStorage.removeItem('sam.currentSession');
    refresh();
  } catch (e) { toast(e.message); }
});

/* ---------- modal thêm / sửa ván ---------- */

// mỗi ô: { neg: dấu âm?, d: chuỗi chữ số } — mặc định gõ số là điểm thua (âm)
let modalVals = [];
let modalSel = 0;

function openRoundModal(round = null) {
  state.editingId = round ? round.id : null;
  $('#modal-title').textContent = round
    ? 'Sửa ván ' + round.round_no
    : 'Ván ' + (state.rounds.length + 1);
  const names = state.session.names;
  modalVals = names.map((_, i) => {
    if (!round) return { neg: true, d: '' };
    const s = round.scores[i];
    return { neg: s < 0, d: String(Math.abs(s)) };
  });
  modalSel = 0;
  $('#score-cells').style.setProperty('--cols', names.length);
  $('#chk-sam').checked = round ? round.is_sam : false;
  const del = $('#btn-delete-round');
  del.classList.toggle('hidden', !round);
  del.onclick = round
    ? () => {
        if (!confirm(`Xóa ván ${round.round_no}?`)) return;
        try {
          store.deleteRound(state.session, round.id);
          state.rounds = state.session.rounds;
          closeRoundModal();
          renderGame();
        } catch (e) { toast(e.message); }
      }
    : null;
  $('#modal-round').classList.remove('hidden');
  renderModalCells();
}

function closeRoundModal() { $('#modal-round').classList.add('hidden'); }
$('#btn-add').addEventListener('click', () => openRoundModal());
$('#btn-cancel').addEventListener('click', closeRoundModal);

const cellSigned = (v) => (v.d === '' ? null : (v.neg ? -1 : 1) * Number(v.d));

// còn đúng 1 ô trống -> ô đó sẽ được Lưu tự điền = trừ tổng các ô kia
function pendingFill() {
  const empties = modalVals.map((x, i) => (x.d === '' ? i : -1)).filter((i) => i >= 0);
  if (empties.length !== 1) return null;
  const total = modalVals.filter((x) => x.d !== '').reduce((a, x) => a + cellSigned(x), 0);
  return { idx: empties[0], val: -total };
}

function renderModalCells() {
  const names = state.session.names;
  const p = pendingFill(); // ô trống duy nhất hiện sẵn giá trị sẽ được tự điền
  $('#score-cells').innerHTML = names
    .map((n, i) => {
      const v = modalVals[i];
      let txt = '', cls = '', cellCls = '';
      if (v.d !== '') {
        txt = (v.neg ? '−' : '+') + v.d;
        if (!v.neg) { cls = ' pos'; cellCls = ' win'; }
      } else if (p && p.idx === i) {
        txt = (p.val < 0 ? '−' : '+') + Math.abs(p.val);
        cls = (p.val >= 0 ? ' pos' : '') + ' ghost';
        cellCls = (p.val >= 0 ? ' win' : '') + ' ghosted';
      }
      return `<div class="cell${cellCls}${i === modalSel ? ' sel' : ''}" data-i="${i}">
        <div class="cell-name">${esc(n)}</div>
        <div class="cell-val${cls}">${txt}</div>
      </div>`;
    })
    .join('');
  document.querySelectorAll('#score-cells .cell').forEach((c) =>
    c.addEventListener('click', () => { modalSel = Number(c.dataset.i); renderModalCells(); }));
  updateSumLine();
}

// Lưu bật khi: còn 1 ô trống (tự điền khi lưu) hoặc đủ ô và tổng = 0
function updateSumLine() {
  const el = $('#sum-line');
  const save = $('#btn-save');
  el.classList.remove('ok', 'err');
  const filled = modalVals.filter((v) => v.d !== '');
  const total = filled.reduce((a, v) => a + cellSigned(v), 0);
  const empt = modalVals.length - filled.length;
  if (empt > 1) {
    el.textContent = `Còn ${empt} ô trống`;
    save.disabled = true;
  } else if (empt === 1) {
    el.textContent = 'Tổng = 0 ✓';
    el.classList.add('ok');
    save.disabled = false;
  } else if (total !== 0) {
    el.textContent = `Lệch ${total > 0 ? '+' : ''}${total} — tổng ván phải bằng 0`;
    el.classList.add('err');
    save.disabled = true;
  } else {
    el.textContent = 'Tổng = 0 ✓';
    el.classList.add('ok');
    save.disabled = false;
  }
}

$('#numpad').addEventListener('click', (e) => {
  const k = e.target.dataset.k;
  if (!k) return;
  const v = modalVals[modalSel];
  if (k === 'del') {
    v.d = v.d.slice(0, -1);
  } else if (k === 'neg') {
    v.neg = !v.neg;
  } else {
    if (v.d.length < 4) v.d = String(Number(v.d + k)); // bỏ số 0 thừa đầu chuỗi
  }
  renderModalCells();
});

$('#btn-save').addEventListener('click', () => {
  const p = pendingFill();
  if (p) modalVals[p.idx] = { neg: p.val < 0, d: String(Math.abs(p.val)) };
  const scores = modalVals.map(cellSigned);
  if (scores.some((s) => s === null) || scores.reduce((a, b) => a + b, 0) !== 0) {
    renderModalCells();
    return;
  }
  const isSam = $('#chk-sam').checked;
  try {
    if (state.editingId) store.updateRound(state.session, state.editingId, scores, isSam);
    else store.addRound(state.session, scores, isSam);
    state.rounds = state.session.rounds;
    closeRoundModal();
    renderGame();
  } catch (e) { toast(e.message); }
});

/* ---------- lịch sử ---------- */

function openHistory() {
  state.history = store.history();
  renderHistory();
  show('history');
}
$('#btn-history').addEventListener('click', openHistory);
$('#btn-history-setup').addEventListener('click', openHistory);
$('#btn-history-lobby').addEventListener('click', openHistory);
$('#btn-theme').addEventListener('click', cycleTheme);
$('#btn-theme-setup').addEventListener('click', cycleTheme);
$('#btn-theme-lobby').addEventListener('click', cycleTheme);
$('#btn-back').addEventListener('click', () => refresh());

function renderHistory() {
  if (!state.history.length) {
    $('#history-list').innerHTML = '<p class="empty">Chưa có lịch sử</p>';
    return;
  }
  $('#history-list').innerHTML = state.history
    .map((h) => {
      const date = new Date(h.finished_at || h.created_at);
      const ds = date.toLocaleDateString('vi-VN', {
        weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric',
      });
      const ranked = h.names
        .map((n, i) => ({ n, t: h.totals[i] }))
        .sort((a, b) => b.t - a.t);
      return `<div class="hist-card" data-id="${h.id}">
        <div class="hist-head"><b>${ds}</b><span>${h.round_count} ván${h.sam_count ? ' · ' + h.sam_count + ' Sâm ⚡' : ''}</span><button class="hist-del" title="Xóa ngày chơi">🗑</button></div>
        <div class="hist-totals">${ranked
          .map((p) => `<span class="${p.t >= 0 ? 'win' : ''}">${esc(p.n)} ${p.t > 0 ? '+' : ''}${p.t}</span>`)
          .join('')}</div>
        <div class="hist-detail hidden" id="hist-detail-${h.id}"></div>
      </div>`;
    })
    .join('');
  document.querySelectorAll('.hist-card').forEach((card) => {
    card.addEventListener('click', () => toggleHistDetail(Number(card.dataset.id)));
    card.querySelector('.hist-del').addEventListener('click', (e) => {
      e.stopPropagation();
      const h = state.history.find((x) => x.id === Number(card.dataset.id));
      if (!h) return;
      const date = new Date(h.finished_at || h.created_at).toLocaleDateString('vi-VN');
      if (!confirm(`Xóa ngày chơi ${date} (${h.round_count} ván) khỏi lịch sử? Không hoàn tác được.`)) return;
      try {
        store.deleteHistory(h.id);
        toast('Đã xóa khỏi lịch sử');
        openHistory();
      } catch (err) { toast(err.message); }
    });
  });
}

function toggleHistDetail(id) {
  const el = $('#hist-detail-' + id);
  if (!el.classList.contains('hidden')) { el.classList.add('hidden'); return; }
  if (!el.innerHTML) {
    const h = state.history.find((x) => x.id === id);
    if (!h) return;
    el.style.setProperty('--cols', h.names.length);
    const sorted = [...h.rounds].sort((a, b) => b.round_no - a.round_no);
    el.innerHTML =
      `<div class="mini-head">${h.names.map((n) => `<span>${esc(n)}</span>`).join('')}</div>` +
      sorted
        .map((r) =>
          `<div class="mini-row${r.is_sam ? ' sam' : ''}"><span class="round-no">${r.round_no}</span>` +
          r.scores.map((v) => `<span class="${v > 0 ? 'win' : ''}">${v}</span>`).join('') +
          `</div>`)
        .join('');
  }
  el.classList.remove('hidden');
}

/* ---------- sao lưu / khôi phục ---------- */

function openDataModal() {
  const active = db.sessions.filter((s) => s.status === 'active').length;
  const done = db.sessions.length - active;
  const rounds = db.sessions.reduce((a, s) => a + s.rounds.length, 0);
  const last = localStorage.getItem('sam.lastBackup');
  $('#data-info').innerHTML =
    `Đang có <b>${active}</b> bàn đang chơi, <b>${done}</b> ngày trong lịch sử (<b>${rounds}</b> ván).<br>` +
    (last
      ? `Sao lưu gần nhất: <b>${new Date(last).toLocaleString('vi-VN')}</b>`
      : 'Chưa sao lưu lần nào.');
  $('#modal-data').classList.remove('hidden');
}
const closeDataModal = () => $('#modal-data').classList.add('hidden');
$('#btn-data-lobby').addEventListener('click', openDataModal);
$('#btn-data-setup').addEventListener('click', openDataModal);
$('#btn-data-close').addEventListener('click', closeDataModal);

async function exportData() {
  const payload = {
    app: 'so-diem-sam',
    version: 1,
    exported_at: nowISO(),
    db,
    prefs: {
      roster: loadJSON('sam.roster', []),
      names: loadJSON('sam.names', []),
      count: Number(localStorage.getItem('sam.count')) || 5,
    },
  };
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const fileName = `so-diem-sam-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const file = new File([blob], fileName, { type: 'application/json' });
  // điện thoại: mở bảng chia sẻ để gửi thẳng qua Zalo / Drive; không được thì tải file về
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Sao lưu Sổ điểm' });
      markBackedUp();
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return; // người dùng tự hủy
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  markBackedUp();
}

function markBackedUp() {
  localStorage.setItem('sam.lastBackup', nowISO());
  toast('Đã sao lưu');
  openDataModal();
}

// kiểm tra file sao lưu có đúng cấu trúc không, sai thì ném lỗi
function validateBackup(p) {
  const bad = () => { throw new Error('File không phải bản sao lưu Sổ điểm'); };
  if (!p || p.app !== 'so-diem-sam' || !p.db || !Array.isArray(p.db.sessions)) bad();
  let maxId = 0;
  for (const s of p.db.sessions) {
    if (!Number.isInteger(s.id) || !Array.isArray(s.names) || !Array.isArray(s.rounds)) bad();
    if (!['active', 'finished'].includes(s.status)) bad();
    maxId = Math.max(maxId, s.id);
    for (const r of s.rounds) {
      if (!Number.isInteger(r.id) || !Array.isArray(r.scores) || r.scores.length !== s.names.length) bad();
      if (!r.scores.every(Number.isInteger)) bad();
      maxId = Math.max(maxId, r.id);
    }
  }
  return maxId;
}

$('#btn-export').addEventListener('click', () => exportData().catch((e) => toast(e.message)));
$('#btn-import').addEventListener('click', () => $('#file-import').click());
$('#file-import').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const p = JSON.parse(await f.text());
    const maxId = validateBackup(p);
    const n = p.db.sessions.length;
    if (!confirm(`Khôi phục ${n} bàn/ngày chơi từ file?\nDữ liệu hiện có trên máy sẽ bị THAY THẾ hoàn toàn.`)) return;
    db.v = 1;
    // chỉ giữ các trường app dùng, thời gian đưa về dạng ISO
    const iso = (t) => (t && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString() : null);
    db.sessions = p.db.sessions.map((s) => ({
      id: s.id,
      names: s.names.map(String),
      created_at: iso(s.created_at) || nowISO(),
      finished_at: s.status === 'finished' ? iso(s.finished_at) || iso(s.created_at) || nowISO() : null,
      status: s.status,
      rounds: s.rounds
        .map((r) => ({ id: r.id, round_no: Number(r.round_no) || 0, scores: r.scores, is_sam: !!r.is_sam }))
        .sort((a, b) => a.round_no - b.round_no)
        .map((r, i) => ({ ...r, round_no: i + 1 })),
    }));
    db.nextId = Math.max(Number(p.db.nextId) || 0, maxId + 1);
    saveDB();
    if (p.prefs) {
      if (Array.isArray(p.prefs.roster)) localStorage.setItem('sam.roster', JSON.stringify(p.prefs.roster));
      if (Array.isArray(p.prefs.names)) localStorage.setItem('sam.names', JSON.stringify(p.prefs.names));
      if ([4, 5].includes(p.prefs.count)) localStorage.setItem('sam.count', String(p.prefs.count));
    }
    localStorage.removeItem('sam.currentSession');
    closeDataModal();
    toast('Đã khôi phục dữ liệu');
    refresh();
  } catch (err) {
    toast(err instanceof SyntaxError ? 'File không đọc được' : err.message);
  }
});

/* ---------- chung ---------- */

// bấm nền tối để đóng modal
for (const id of ['#modal-round', '#modal-data']) {
  const el = $(id);
  el.addEventListener('click', (e) => { if (e.target === el) el.classList.add('hidden'); });
}

function refresh() {
  state.actives = store.actives();
  const savedId = Number(localStorage.getItem('sam.currentSession')) || 0;
  if (savedId && state.actives.some((a) => a.id === savedId)) return openTable(savedId);
  localStorage.removeItem('sam.currentSession');
  if (!state.actives.length) { renderSetup(); show('setup'); }
  else { renderLobby(); show('lobby'); }
}

refresh();

/* ---------- chạy offline: service worker ---------- */

// bản mới (nếu có) được tải ngầm, lần mở app sau sẽ dùng — không tự tải lại giữa lúc đang nhập điểm
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

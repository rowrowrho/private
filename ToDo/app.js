'use strict';

const cfg = window.RHO_CONFIG || {};
const KEY_STORE = 'rho_todo_key';
const PRI = { '最優先': 4, '高': 3, '中': 2, '低': 1 };

let data = null;      // タスク・日課・勉強・買い物
let yt = null;        // YouTube予約チェック（タブを開いたときに読む）
let ytError = '';
let sched = null;     // 予定（GASの schedule）
let schedError = '';
let schedRange = 'today';
let schedLoading = false;
let schedSeq = 0;      // 古い取得が後から返ってきても上書きしないための番号
let loadSeq = 0;
let rev = null;       // 収益（GASの revenue）
let mon = null, monError = '';   // 月次収益（GASの monthly：月ごとの合計の数字だけ）
let revError = '';
let revMonth = '';
let revBusy = false;
let revFilter = 'all';   // 月間明細の絞り込み（すべて／実施済み／予約済み／キャンセル）
let filter = 'today';
let busy = false;
const prev = {};      // 完了にする前の状態（チェックを外したとき元に戻す用）

const $ = id => document.getElementById(id);

function show(msg, err = false) {
  $('status').textContent = msg || '';
  $('status').className = err ? 'err' : '';
}

function getKey() {
  try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; }
}
function setKey(v) {
  try { v ? localStorage.setItem(KEY_STORE, v) : localStorage.removeItem(KEY_STORE); } catch (e) {}
}

// GASへのリクエスト。text/plain で CORS の事前確認を避け、合言葉は本文に入れる（URLに載せない）
async function api(body) {
  const res = await fetch(cfg.GAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...body, key: getKey() })
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'エラー');
  return json.data;
}

function needLogin(msg) {
  $('app').hidden = true;
  $('login').hidden = false;
  show(msg || '合言葉を入力してください。', !!msg);
  $('key').focus();
}

const timeNow = () => new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

async function load() {
  if (!cfg.GAS_URL || cfg.GAS_URL.startsWith('PASTE_')) {
    return show('config.js に GAS のURLを設定してください。', true);
  }
  if (!getKey()) return needLogin();

  show('読み込み中…');
  const my = ++loadSeq;
  try {
    const d = await api({ action: 'list' });
    if (my !== loadSeq) return;           // もっと新しい読み込みが始まっていたら捨てる
    data = d;
    $('login').hidden = true;
    $('app').hidden = false;
    render();
    show(`スプレッドシートと同期しました（${timeNow()}）`);
    if (filter === 'youtube') loadYouTube();
    loadSchedule();
    if (filter === 'revenue') loadRevenue();
  } catch (e) {
    if (e.message === 'auth') { setKey(''); return needLogin('合言葉が違います。'); }
    show('読み込みエラー：' + e.message, true);
  }
}

async function loadYouTube() {
  ytError = '';
  yt = null;
  render();
  try {
    yt = await api({ action: 'youtube' });
  } catch (e) {
    ytError = e.message;
  }
  render();
}

/* ---------- 表示 ---------- */

const isDone = t => t.status === '完了' || t.status === '購入済み';

function cmp(a, b) {
  const pa = PRI[a.priority] || 0, pb = PRI[b.priority] || 0;
  const da = a.due || '9999', db = b.due || '9999';
  if ($('sort').value === 'due') return da < db ? -1 : da > db ? 1 : pb - pa;
  return pb - pa || (da < db ? -1 : da > db ? 1 : 0);
}

const HINTS = {
  today: ['例：明日アカペラ動画を撮る ／ カルテ完了', '「〇〇完了」で完了、それ以外はタスク追加。先頭に 明日・11/30 などで期限つき'],
  tasks: ['例：12/1 申請の書類をそろえる', '「〇〇完了」で完了、それ以外はタスク追加'],
  study: ['例：音響の基礎', 'テーマを書くと追加。「〇〇完了」で完了'],
  shop: ['例：牛乳 2本', '品名を書くと追加（後ろに数量もOK）。「〇〇買った」で購入済み']
};

function render() {
  if (!data) return;
  const t = data.today;

  $('todayLabel').textContent = new Date(t + 'T12:00:00+09:00')
    .toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
  const todayTasks = data.tasks.filter(x => !isDone(x) && (!x.due || x.due <= t));
  const left = todayTasks.length + data.routines.filter(x => !isDone(x)).length;
  $('progress').textContent =
    `未完了 ${left}件 ・ 日課の完了 ${data.routines.filter(isDone).length}/${data.routines.length}`;
  $('ring').textContent = left;

  $('sortRow').hidden = !(filter === 'today' || filter === 'tasks');
  $('cmdForm').hidden = filter === 'youtube' || filter === 'schedule' || filter === 'revenue' || filter === 'comment';
  if (HINTS[filter]) {
    $('cmd').placeholder = HINTS[filter][0];
    $('cmdHint').textContent = HINTS[filter][1] + '（先頭に「買い物 」「勉強 」でどのタブからでも追加）';
  }

  const list = $('list');
  list.replaceChildren();

  if (filter === 'youtube') return renderYouTube(list);
  if (filter === 'schedule') return renderSchedule(list);
  if (filter === 'revenue') return renderRevenue(list);
  if (filter === 'comment') return renderComment(list);
  if (filter === 'today') renderTodaySchedule(list, t);

  let groups = [];
  if (filter === 'today') {
    groups = [
      ['日課（毎日）', data.routines.slice().sort(cmp)],
      ['単発タスク（期限が今日まで・期限なし）', todayTasks.sort(cmp)]
    ];
  } else if (filter === 'tasks') {
    groups = [
      ['未完了', data.tasks.filter(x => !isDone(x)).sort(cmp)],
      ['完了済み', data.tasks.filter(isDone).sort(cmp)]
    ];
  } else if (filter === 'study') {
    groups = [
      ['これから', data.study.filter(x => !isDone(x))],
      ['完了', data.study.filter(isDone)]
    ];
  } else if (filter === 'shop') {
    groups = [
      ['買うもの', data.shop.filter(x => !isDone(x))],
      ['購入済み（最近10件）', data.shop.filter(isDone).slice(-10).reverse()]
    ];
  }

  for (const [title, items] of groups) {
    if (!items.length) continue;
    list.append(groupTitle(`${title}　${items.length}件`), ...items.map(x => row(x, t)));
  }
  if (!list.querySelector('.task')) list.append(emptyBox('まだ何もありません。下の欄から追加できます ✍️'));
}

function groupTitle(text) {
  const h = document.createElement('div');
  h.className = 'group';
  h.textContent = text;
  return h;
}

function emptyBox(text) {
  const e = document.createElement('div');
  e.className = 'empty';
  e.textContent = text;
  return e;
}

function row(x, t) {
  const el = document.createElement('article');
  el.className = 'task' + (isDone(x) ? ' is-done' : '');

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = isDone(x);
  cb.disabled = busy;
  cb.setAttribute('aria-label', x.name + 'を完了にする');
  cb.onchange = () => toggle(x, cb.checked);

  const info = document.createElement('div');
  info.className = 'info';
  const n = document.createElement('div');
  n.className = 'name';
  n.textContent = x.name + (x.qty ? '　' + x.qty : '');
  const m = document.createElement('div');
  m.className = 'meta';
  m.textContent = [x.area, x.routine ? '日課' : '', x.due ? '期限 ' + x.due : '',
    x.status, x.minutes ? x.minutes + '分' : ''].filter(Boolean).join(' · ');
  if (!x.routine && x.due && x.due < t && !isDone(x)) {
    const l = document.createElement('span');
    l.className = 'late';
    l.textContent = ' · 期限切れ';
    m.append(l);
  }
  info.append(n, m);
  if (x.memo) {
    const me = document.createElement('div');
    me.className = 'memo';
    me.textContent = x.memo;
    info.append(me);
  }
  el.append(cb, info);

  if (x.priority !== undefined) {
    const p = document.createElement('span');
    p.className = 'pri p' + (PRI[x.priority] || 0);
    p.textContent = x.priority || '通常';
    el.append(p);
  }
  return el;
}

function renderYouTube(list) {
  if (ytError) return list.append(emptyBox('YouTubeを読み込めませんでした：' + ytError));
  if (!yt) return list.append(emptyBox('YouTubeを確認中…'));
  if (!yt.channels.length) return list.append(emptyBox('「YouTube連携」シートにまだデータがありません'));
  yt.channels.forEach(c => renderChannel(list, c));
}

const mdw = at => {
  const d = new Date(at.slice(0, 10) + 'T12:00:00+09:00');
  return `${at.slice(5, 10).replace('-', '/')}（${'日月火水木金土'[d.getDay()]}）${at.slice(11)}`;
};

function renderChannel(list, c) {
  const h = document.createElement('h3');
  h.className = 'ch-title';
  h.textContent = '📺 ' + c.name;
  list.append(h);
  if (c.error) return list.append(emptyBox(c.error));

  const head = document.createElement('p');
  head.className = 'yt-head';
  const last = c.scheduled.length ? c.scheduled[c.scheduled.length - 1].at : '';
  head.textContent = (c.scheduled.length
    ? `予約 ${c.scheduled.length}本 ・ ${mdw(last)} まで予約済み`
    : '予約中の動画はありません') + `（${c.checkedAt} 確認）`;
  list.append(head);

  if (c.slots) {
    const filled = c.slots.filter(s => s.video).length;
    list.append(groupTitle(`投稿枠（${c.slotLabel}）　${filled}/${c.slots.length}枠 予約済み`));
    for (const s of c.slots) {
      const sub = s.video
        ? s.video + (s.videoAt.slice(11) !== s.at.slice(11) ? `（${s.videoAt.slice(11)} に予約）` : '') + (s.kind ? ' · ' + s.kind : '')
        : 'まだ予約されていません';
      list.append(simpleRow(mdw(s.at), sub, s.video ? ['slot-ok', '予約済み'] : ['slot-ng', '未予約']));
    }
    const extra = c.scheduled.filter(v => !c.slots.some(s => s.video === v.title && s.videoAt === v.at));
    if (extra.length) {
      list.append(groupTitle('そのほかの予約'));
      extra.forEach(v => list.append(simpleRow(v.title, mdw(v.at) + ' 公開予定' + (v.kind ? ' · ' + v.kind : ''), null, v.url)));
    }
  } else if (c.scheduled.length) {
    list.append(groupTitle('予約中の動画'));
    c.scheduled.forEach(v => list.append(simpleRow(v.title, mdw(v.at) + ' 公開予定' + (v.kind ? ' · ' + v.kind : ''), ['slot-ok', '予約済み'], v.url)));
  }

  if (c.recent.length) {
    list.append(groupTitle('最近公開した動画'));
    c.recent.forEach(v => list.append(simpleRow(v.title,
      mdw(v.at) + ' 公開' + (v.kind ? ' · ' + v.kind : '') + (v.views !== '' && v.views != null && !v.passed ? ` · ${Number(v.views).toLocaleString('ja-JP')}回再生` : ''),
      v.passed ? ['slot-ok', '公開済み（予約日経過）'] : null, v.url)));
  }
}

function simpleRow(title, meta, badge, url) {
  const el = document.createElement('article');
  el.className = 'task plain';
  const info = document.createElement('div');
  info.className = 'info';
  const n = document.createElement(url ? 'a' : 'div');
  n.className = 'name';
  n.textContent = title;
  if (url && /^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(url)) {
    n.href = url;
    n.target = '_blank';
    n.rel = 'noopener';
    n.style.color = 'inherit';
  }
  const m = document.createElement('div');
  m.className = 'meta';
  m.textContent = meta;
  info.append(n, m);
  el.append(info);
  if (badge) {
    const b = document.createElement('span');
    b.className = badge[0];
    b.textContent = badge[1];
    el.append(b);
  }
  return el;
}

/* ---------- 予定・収益（GASの schedule / revenue） ---------- */

const yen = n => '¥' + Math.round(Number(n) || 0).toLocaleString('ja-JP');
const addDays = (s, n) => ymd(new Date(new Date(s + 'T12:00:00+09:00').getTime() + n * 864e5));
const monthOf = s => s.slice(0, 7);
const monthEnd = ym => { const [y, m] = ym.split('-').map(Number); return ymd(new Date(Date.UTC(y, m, 0, 3))); };
const shiftMonth = (ym, k) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1, 3)); return ymd(d).slice(0, 7); };
const jpMonth = ym => `${Number(ym.slice(0, 4))}年${Number(ym.slice(5))}月`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

// 予定は「今月の初め〜今日から7日後（または月末）」を1回で読み、画面側で 今日／今週／今月 に絞る
async function loadSchedule() {
  if (!data) return;
  const t = data.today, ms = monthOf(t) + '-01';
  const to = [monthEnd(monthOf(t)), addDays(t, 7)].sort().pop();
  const my = ++schedSeq;
  schedLoading = true;
  render();
  try {
    const r = await api({ action: 'schedule', from: ms, to });
    if (my !== schedSeq) return;          // もっと新しい取得が始まっていたら捨てる
    sched = r;
    schedError = '';
  } catch (e) {
    if (my !== schedSeq) return;
    // 失敗しても前のデータは消さない（「予定はありません」と誤表示しないため）
    schedError = /unknown action|不明な操作/.test(e.message) ? '予定機能のGASがまだ入っていません' : e.message;
  } finally {
    if (my === schedSeq) { schedLoading = false; render(); }
  }
}

async function loadRevenue() {
  if (!data) return;
  if (!revMonth) revMonth = monthOf(data.today);
  revError = '';
  rev = null;
  render();
  monError = '';
  const monReq = mon ? null : api({ action: 'monthly' }).then(d => { mon = d; }, e => {
    mon = null; monError = /unknown action|不明な操作/.test(e.message) ? '月次収益のGASがまだ入っていません' : e.message;
  });
  try {
    rev = await api({ action: 'revenue', month: revMonth });
    if (monReq) await monReq;
  } catch (e) {
    rev = null;   // 失敗時は数字を出さない（古い数字や0円を見せない）
    revError = /unknown action|不明な操作/.test(e.message) ? '収益機能のGASがまだ入っていません' : e.message;
  }
  render();
}

async function revRun(body, okMsg) {
  if (revBusy) return;
  revBusy = true;
  render();
  show('保存中…');
  try {
    const r = await api(body);
    show(typeof okMsg === 'function' ? okMsg(r) : okMsg);
  } catch (e) {
    show('保存できませんでした：' + e.message, true);
  } finally {
    revBusy = false;
  }
  await Promise.all([loadRevenue(), loadSchedule()]);
}

const STATUS_CLS = { '確定': 's-ok', '仮予約': 's-sub', '実施済み': 's-done', '実施確認待ち': 's-wait', 'キャンセル': 's-ng', '欠席': 's-wait', '当日欠席': 's-done', '事前連絡欠席': 's-ng', '要確認': 's-wait', '台帳未登録': 's-sub' };
const TYPE_CLS = { 'EYS通常': 'k-eys', 'EYS体験': 'k-trial', 'RHO': 'k-rho', 'その他': 'k-etc' };

function inRange(it, range, t) {
  const end = it.endDate || it.date;
  if (range === 'today') return it.date <= t && end >= t;
  if (range === 'week') return end >= t && it.date <= addDays(t, 6);
  return monthOf(it.date) === monthOf(t) || monthOf(end) === monthOf(t);
}

function evRow(it) {
  const a = el('article', 'ev' + (it.status === 'キャンセル' ? ' is-cancel' : ''));
  const tm = el('div', 'ev-time');
  tm.append(el('b', '', it.allDay ? '終日' : it.start), el('span', '', it.allDay ? '' : '〜' + it.end));
  const info = el('div', 'info');
  info.append(el('div', 'name', it.title));
  const tags = el('div', 'ev-tags');
  tags.append(el('span', 'kind ' + (TYPE_CLS[it.type] || 'k-etc'), it.type));
  if (it.status) tags.append(el('span', 'st ' + (STATUS_CLS[it.status] || 's-sub'), it.status));
  if (it.service && it.status && it.status !== 'キャンセル') {
    const money = it.confirmed > 0 ? `実績 ${yen(it.confirmed)}` : it.expected > 0 ? `見込 ${yen(it.expected)}` : '';
    if (money) tags.append(el('span', 'ev-money' + (it.status === '台帳未登録' ? ' ref' : ''), money + (it.status === '台帳未登録' ? '（参考）' : '')));
  }
  info.append(tags);
  if (it.note) info.append(el('div', 'memo', it.note));
  a.append(tm, info);
  return a;
}

function schedStateNote() {
  if (schedLoading) return el('div', 'note-sub', sched ? `最新の予定を取得中…（いまの表示は ${sched.checkedAt.slice(11)} 時点）` : '予定を取得中…');
  if (schedError) return el('div', 'note-err', '予定を取得できませんでした：' + schedError + (sched ? `（表示は ${sched.checkedAt.slice(11)} 時点のもの）` : ''));
  if (sched) return el('div', 'note-sub', `${sched.checkedAt.slice(11)} に取得`);
  return null;
}

function renderTodaySchedule(list, t) {
  const box = el('section', 'today-sched');
  box.append(el('div', 'group', '今日の予定'));
  const note = schedStateNote();
  if (note) box.append(note);
  if (!sched) { /* 取得前・失敗時は「予定はありません」と出さない */ }
  else {
    const items = sched.items.filter(it => inRange(it, 'today', t) && it.status !== 'キャンセル');
    if (!items.length) box.append(el('div', 'note-sub', '今日の予定はありません'));
    items.forEach(it => box.append(evRow(it)));
  }
  list.append(box);
}

function renderSchedule(list) {
  const t = data.today;
  const seg = el('div', 'seg');
  [['today', '今日'], ['week', '今週'], ['month', '今月']].forEach(([k, label]) => {
    const b = el('button', schedRange === k ? 'active' : '', label);
    b.type = 'button';
    b.onclick = () => { schedRange = k; render(); };
    seg.append(b);
  });
  list.append(seg);
  const note = schedStateNote();
  if (note) list.append(note);
  if (!sched) return list.append(emptyBox(schedError ? '予定を表示できません（↻ 更新でもう一度）' : '予定を取得中…'));

  const items = sched.items.filter(it => inRange(it, schedRange, t));
  if (!items.length) return list.append(emptyBox('この期間の予定はありません'));
  let day = '';
  for (const it of items) {
    const d = schedRange === 'today' ? t : (it.date < t && it.endDate >= t ? t : it.date);
    if (d !== day) {
      day = d;
      list.append(groupTitle(mdw(d + ' ').trim() + (d === t ? '　今日' : '')));
    }
    list.append(evRow(it));
  }
  list.append(el('p', 'yt-head', `Googleカレンダー＋受付不可シート（${sched.checkedAt} 確認）。収益は台帳に登録されたレッスンだけ集計します`));
}

function bigCard(r) {
  const c = el('section', 'rev-hero');
  const head = el('div', 'rev-head');
  const prevB = el('button', 'rev-nav', '‹'); prevB.type = 'button'; prevB.setAttribute('aria-label', '前の月');
  const nextB = el('button', 'rev-nav', '›'); nextB.type = 'button'; nextB.setAttribute('aria-label', '次の月');
  prevB.onclick = () => { revMonth = shiftMonth(revMonth, -1); loadRevenue(); };
  nextB.onclick = () => { revMonth = shiftMonth(revMonth, 1); loadRevenue(); };
  head.append(prevB, el('span', 'rev-month', jpMonth(revMonth)), nextB);
  c.append(head);
  if (!r) return c;
  c.append(el('div', 'rev-label', '見込み合計（確定＋予定）'), el('div', 'rev-total', yen(r.all.total)));
  const three = el('div', 'rev-three');
  [['確定（実施済み）', r.all.confirmed, r.all.doneCount], ['予定（未実施）', r.all.planned, r.all.plannedCount], ['キャンセル', null, r.all.cancelCount]].forEach(([l, v, n]) => {
    const d = el('div');
    d.append(el('span', '', `${l} ${n}件`), el('b', '', v === null ? '−' : yen(v)));
    three.append(d);
  });
  c.append(three);
  return c;
}

function goalCard(r) {
  const c = el('section', 'card');
  c.append(el('div', 'group', '月収目標'));
  if (r.goal) {
    const pct = Math.round(r.all.total / r.goal * 100), pd = Math.round(r.all.confirmed / r.goal * 100);
    c.append(el('div', 'goal-line', `目標 ${yen(r.goal)} ・ 見込み ${pct}% ・ 確定 ${pd}%`));
    const bar = el('div', 'goal-bar');
    const b1 = el('span', 'g-done'); b1.style.width = Math.min(100, pd) + '%';
    const b2 = el('span', 'g-plan'); b2.style.width = Math.max(0, Math.min(100, pct) - Math.min(100, pd)) + '%';
    bar.append(b1, b2);
    c.append(bar, el('div', 'memo', `目標まであと ${yen(Math.max(0, r.goal - r.all.total))}（見込みベース）`));
  } else {
    c.append(el('div', 'memo', 'この月の目標は未設定です（途中の月は自動で決めません）'));
  }
  const f = el('form', 'form');
  const inp = el('input'); inp.type = 'number'; inp.min = '0'; inp.step = '1000'; inp.inputMode = 'numeric';
  inp.placeholder = r.goal ? String(r.goal) : '例：100000'; inp.setAttribute('aria-label', jpMonth(revMonth) + 'の目標額');
  const b = el('button', '', r.goal ? '目標を変更' : '目標を設定'); b.type = 'submit'; b.disabled = revBusy;
  f.append(inp, b);
  f.onsubmit = e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (v === '' || Number(v) < 0) return show('目標額を数字で入れてね', true);
    revRun({ action: 'setGoal', month: revMonth, amount: Number(v) }, `${jpMonth(revMonth)}の目標を ${yen(v)} にしました`);
  };
  c.append(f);
  return c;
}

function splitCard(r) {
  const c = el('section', 'card');
  c.append(el('div', 'group', '内訳'));
  [['EYS音楽教室', r.eys, 'k-eys'], ['RHOボイトレ', r.rho, 'k-rho']].forEach(([n, s, k]) => {
    const row = el('div', 'split');
    const l = el('div', 'info');
    l.append(el('div', 'name', n), el('div', 'meta', `確定 ${yen(s.confirmed)}（${s.doneCount}件） ・ 予定 ${yen(s.planned)}（${s.plannedCount}件）`));
    row.append(el('span', 'kind ' + k, n.slice(0, 3)), l, el('b', 'split-sum', yen(s.total)));
    c.append(row);
  });
  return c;
}

function trendCard(r) {
  const c = el('section', 'card');
  c.append(el('div', 'group', '月間の推移'));
  const max = Math.max(1, ...r.trend.map(x => Math.max(x.confirmed + x.planned, x.goal || 0)));
  r.trend.forEach(x => {
    const row = el('div', 'tr-row' + (x.month === revMonth ? ' cur' : ''));
    row.append(el('span', 'tr-m', `${Number(x.month.slice(5))}月`));
    const bar = el('div', 'tr-bar');
    const d = el('span', 'g-done'); d.style.width = (x.confirmed / max * 100) + '%';
    const p = el('span', 'g-plan'); p.style.width = (x.planned / max * 100) + '%';
    bar.append(d, p);
    if (x.goal) { const g = el('i', 'tr-goal'); g.style.left = Math.min(100, x.goal / max * 100) + '%'; g.title = '目標 ' + yen(x.goal); bar.append(g); }
    row.append(bar, el('span', 'tr-v', yen(x.confirmed + x.planned)));
    c.append(row);
  });
  c.append(el('div', 'legend', '濃い棒＝確定　薄い棒＝予定　縦線＝目標'));
  return c;
}

function ledgerRow(x) {
  const a = el('article', 'ev');
  const tm = el('div', 'ev-time');
  const wd = '日月火水木金土'[new Date(x.date + 'T12:00:00+09:00').getDay()];
  tm.append(el('b', '', `${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8))}(${wd})`), el('span', '', x.start));
  const info = el('div', 'info');
  info.append(el('div', 'name', `${x.service} ${x.kind}`));
  const tags = el('div', 'ev-tags');
  tags.append(el('span', 'st ' + (STATUS_CLS[x.status] || 's-sub'), x.status));
  if (x.join) tags.append(el('span', 'st s-done', '入会＋'));
  if (x.other) tags.append(el('span', 'st s-done', 'パーフェクト＋'));
  info.append(tags);
  if (x.review || x.note) info.append(el('div', 'memo', x.review || x.note));
  const acts = el('div', 'acts');
  const btn = (label, set, msg) => {
    const b = el('button', 'mini', label); b.type = 'button'; b.disabled = revBusy;
    b.onclick = () => revRun({ action: 'ledgerUpdate', id: x.id, set }, msg);
    acts.append(b);
  };
  if (x.status === '実施確認待ち') {
    btn('実施済み', { done: '実施済み' }, '実施済みにしました');
    btn('当日欠席', { done: '当日欠席' }, '当日欠席にしました（EYS通常は報酬あり）');
    btn('事前連絡の欠席', { done: '事前連絡欠席' }, '事前連絡の欠席にしました（報酬なし）');
    btn('キャンセル', { booking: 'キャンセル' }, 'キャンセルにしました');
  }
  if (x.done === '欠席') {   // 旧データの「欠席」は当日か事前かを選び直す
    btn('当日欠席', { done: '当日欠席' }, '当日欠席にしました（EYS通常は報酬あり）');
    btn('事前連絡の欠席', { done: '事前連絡欠席' }, '事前連絡の欠席にしました（報酬なし）');
  }
  if (x.service === 'EYS' && x.kind === '体験' && x.done === '実施済み') {
    btn(x.join ? '入会を取消' : '入会成立', { join: !x.join }, '入会加算を更新しました');
    btn(x.other ? 'パーフェクト取消' : 'パーフェクト', { perfect: !x.other }, 'パーフェクト加算を更新しました');
  }
  if (x.review) btn('確認済み', { clearReview: true }, '要確認を外しました');
  info.append(acts);
  a.append(tm, info);
  return a;
}

function ratesCard(r) {
  const d = el('details', 'card');
  d.append(el('summary', 'group', '単価の設定'));
  const LABEL = { 'EYS_通常': 'EYS 通常レッスン', 'EYS_体験': 'EYS 体験出席', 'EYS_入会加算': 'EYS 入会加算', 'EYS_パーフェクト加算': 'EYS パーフェクト加算', 'RHO_通常60分': 'RHO 通常60分', 'RHO_無料相談': 'RHO 無料相談' };
  r.rates.forEach(x => {
    const f = el('form', 'form rate');
    f.append(el('label', 'rate-l', LABEL[x.key] || x.key));
    const inp = el('input'); inp.type = 'number'; inp.min = '0'; inp.value = x.value; inp.inputMode = 'numeric';
    inp.setAttribute('aria-label', LABEL[x.key] || x.key);
    const b = el('button', '', '保存'); b.type = 'submit'; b.disabled = revBusy;
    f.append(inp, b);
    f.onsubmit = e => {
      e.preventDefault();
      if (inp.value === '' || Number(inp.value) < 0) return show('金額を数字で入れてね', true);
      revRun({ action: 'setRate', key: x.key, value: Number(inp.value) }, res => `${LABEL[x.key]}を ${yen(inp.value)} にしました` + (res.changed ? `（今後の未実施 ${res.changed}件も更新）` : ''));
    };
    d.append(f);
  });
  d.append(el('div', 'memo', 'EYSのランクが変わったら「EYS 通常レッスン」を変更。過去・実施済みの金額は変わりません'));
  return d;
}

// 月間レッスン明細：上の集計と同じ台帳の行を1件ずつ見せる
const DL_FILTERS = [['all', 'すべて'], ['done', '実施済み'], ['planned', '予約済み'], ['cancel', 'キャンセル']];
function dlGroup(x) {
  if (x.booking === 'キャンセル') return 'cancel';
  if (x.done === '実施済み') return 'done';
  if (x.done === '当日欠席') return Number(x.amount) > 0 ? 'done' : 'absent';   // EYS通常の当日欠席は報酬あり＝確定に入る
  if (x.done === '欠席' || x.done === '事前連絡欠席') return 'absent';
  return 'planned';
}
function dlLabel(x) {
  const g = dlGroup(x);
  if (g === 'cancel') return ['キャンセル', 's-ng'];
  if (x.done === '当日欠席') return ['当日欠席', g === 'done' ? 's-done' : 's-ng'];
  if (g === 'done') return ['実施済み', 's-done'];
  if (x.done === '事前連絡欠席') return ['事前連絡の欠席', 's-ng'];
  if (g === 'absent') return ['欠席（要選択）', 's-wait'];
  if (x.status === '実施確認待ち') return ['実施確認待ち', 's-wait'];
  return [x.status === '仮予約' ? '仮予約' : '予約済み', 's-ok'];
}
function detailCard(r) {
  const box = el('section', 'card dl');
  const rows = r.rows || [];
  box.append(el('div', 'group', `月間レッスン明細　${rows.length}件`));
  const seg = el('div', 'seg');
  DL_FILTERS.forEach(([k, label]) => {
    const n = k === 'all' ? rows.length : rows.filter(x => dlGroup(x) === k).length;
    const b = el('button', revFilter === k ? 'active' : '', `${label} ${n}`);
    b.type = 'button';
    b.onclick = () => { revFilter = k; render(); };
    seg.append(b);
  });
  box.append(seg);
  const shown = rows.filter(x => revFilter === 'all' || dlGroup(x) === revFilter);
  if (!shown.length) box.append(el('div', 'note-sub', 'この条件のレッスンはありません'));
  shown.forEach(x => {
    const g = dlGroup(x), [label, cls] = dlLabel(x);
    const row = el('div', 'dl-row dl-' + g);
    const wd = '日月火水木金土'[new Date(x.date + 'T12:00:00+09:00').getDay()];
    const when = el('div', 'dl-when');
    when.append(el('b', '', `${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8))}(${wd})`), el('span', '', `${x.start}〜${x.end}`));
    const mid = el('div', 'dl-mid');
    const type = x.service === 'EYS' ? 'EYS' + (x.kind === '体験' ? '体験' : '通常') : x.service + (x.kind === '無料相談' ? ' 無料相談' : '');
    const top = el('div', 'dl-top');
    top.append(el('span', 'kind ' + (TYPE_CLS[x.service === 'EYS' ? type : 'RHO'] || 'k-etc'), type), el('span', 'st ' + cls, label));
    const add = Number(x.add) || 0;
    mid.append(top, el('div', 'dl-sub', `基本 ${yen(x.base)}` + (add ? `　加算 ${yen(add)}` : '') + `　${x.booking}・${x.done}`));
    const amt = el('div', 'dl-amt', g === 'cancel' || g === 'absent' ? '¥0' : yen(x.amount));
    amt.append(el('small', '', g === 'done' ? '確定' : g === 'planned' ? '予定' : '対象外'));
    row.append(when, mid, amt);
    box.append(row);
  });
  // 明細の合計（キャンセル・欠席を除く）と、上の見込み合計が一致するか
  const sumAll = rows.filter(x => dlGroup(x) === 'done' || dlGroup(x) === 'planned').reduce((t, x) => t + (Number(x.amount) || 0), 0);
  const ok = sumAll === r.all.total;
  box.append(el('div', ok ? 'note-sub dl-sum' : 'note-err dl-sum',
    `明細の合計 ${yen(sumAll)}（確定＋予定）` + (ok ? '　＝ 上の見込み合計と一致' : `　⚠ 上の見込み合計 ${yen(r.all.total)} と合いません`)));
  return box;
}

function renderRevenue(list) {
  if (!revMonth) revMonth = monthOf(data.today);
  list.append(bigCard(rev));
  if (revError) return list.append(emptyBox('収益を読み込めませんでした：' + revError));
  if (!rev) return list.append(emptyBox('収益を計算中…'));

  const tools = el('div', 'rev-tools');
  const sync = el('button', 'subtle', 'カレンダーから台帳を更新'); sync.type = 'button'; sync.disabled = revBusy;
  sync.onclick = () => revRun({ action: 'revenueSync' }, r => `台帳を更新：追加 ${r.added}件・変更 ${r.updated}件・要確認 ${r.review}件`);
  tools.append(sync);
  if (rev.pending.some(x => x.kind === '通常' || x.kind === '通常60分')) {
    const bulk = el('button', 'subtle', '過ぎた通常レッスンを実施済みに'); bulk.type = 'button'; bulk.disabled = revBusy;
    bulk.onclick = () => revRun({ action: 'ledgerUpdate', bulkDonePast: true }, r => `${r.changed}件を実施済みにしました`);
    tools.append(bulk);
  }
  list.append(tools);

  list.append(monthlyCard());
  list.append(el('div', 'group', '見込み（カレンダーから推計）'));
  list.append(goalCard(rev), detailCard(rev), splitCard(rev), trendCard(rev));
  if (rev.pending.length) { list.append(groupTitle(`実施確認待ち　${rev.pending.length}件（予定収益として数えています）`)); rev.pending.forEach(x => list.append(ledgerRow(x))); }
  if ((rev.trials || []).length) { list.append(groupTitle(`EYS体験の加算（入会・パーフェクト）　${rev.trials.length}件`)); rev.trials.forEach(x => list.append(ledgerRow(x))); }
  if (rev.review.length) { list.append(groupTitle(`要確認　${rev.review.length}件`)); rev.review.forEach(x => list.append(ledgerRow(x))); }
  list.append(ratesCard(rev));
  list.append(el('p', 'yt-head', `「レッスン収益台帳」から計算（${rev.checkedAt}）。EYSの金額は推計で、公式の支払額とずれることがあります`));
}

/* ---------- 月次収益（確定売上・入金額・未入金） ---------- */
// データは「月次収益入力」タブの集計（合計の数字だけ。名前・連絡先は届かない）
function monthlyCard() {
  const c = el('section', 'card');
  c.append(el('div', 'group', `月次収益（${jpMonth(revMonth)}）`));
  if (monError) { c.append(el('div', 'memo', '月次収益を読み込めませんでした：' + monError)); return c; }
  if (!mon) { c.append(el('div', 'memo', '月次収益を計算中…')); return c; }
  const h = mon.head || [], row = (mon.rows || []).find(r => r[0] === revMonth);
  const v = name => { const i = h.indexOf(name); return row && i >= 0 ? row[i] : 0; };
  const n = x => Number(x) || 0;
  const total = el('div', 'goal-line', `確定売上 ${yen(v('合計 確定売上'))} ・ 入金 ${yen(v('合計 入金額'))} ・ 未入金 ${yen(v('合計 未入金'))}`);
  c.append(total);
  const goal = n(v('目標'));
  if (goal) {
    const pct = Math.round(n(v('合計 確定売上')) / goal * 100);
    const bar = el('div', 'goal-bar'); const b = el('span', 'g-done'); b.style.width = Math.min(100, pct) + '%'; bar.append(b);
    c.append(el('div', 'memo', `目標 ${yen(goal)} ・ 確定売上で ${pct}%`), bar);
  }
  [['RHO', 'RHOボイトレ', 'k-rho'], ['MIX', 'MIX', 'k-etc'], ['note', 'note', 'k-trial'], ['EYS', 'EYS音楽教室', 'k-eys']].forEach(([k, name, cls]) => {
    const r = el('div', 'split');
    const l = el('div', 'info');
    l.append(el('div', 'name', name), el('div', 'meta', `入金 ${yen(v(k + ' 入金額'))} ・ 未入金 ${yen(v(k + ' 未入金'))}`));
    r.append(el('span', 'kind ' + cls, k), l, el('b', 'split-sum', yen(v(k + ' 確定売上'))));
    c.append(r);
  });
  const cnt = `RHOの無料 ${n(v('RHO 無料'))}件 ・ 取消・見送り ${n(v('RHO 取消・見送り'))}件 ・ 未確定（RHO・MIX） ${n(v('未確定（RHO・MIX）'))}件`;
  c.append(el('div', 'memo', cnt));
  const rv = String(v('要確認') || '') + ((mon.review || []).length ? ' ／ ' + mon.review.join(' ／ ') : '');
  if (rv.replace(/[ ／]/g, '')) c.append(el('div', 'memo', '要確認：' + rv.replace(/^ ／ /, '')));
  c.append(el('div', 'memo', '確定売上＝その月に実施・納品して金額が確定したもの／入金＝その月に入金されたお金（入金日の月）／未入金＝確定売上のうち入金日がまだないもの。EYSは支払明細の額（下の推計とは別）'));
  c.append(el('div', 'memo', `入力：EYS・noteは台帳の「月次収益入力」タブ、RHO・MIXの入金はフォーム台帳の「入金日」（${mon.checkedAt} 集計）`));
  return c;
}

/* ---------- コメント巡回（YouTube検索をワンタップで開く） ---------- */

// 検索ワード：YouTubeは歌ってみた系、X・Threadsは悩み系
const CMT_WORDS = {
  yt: ['歌ってみた', '歌ってみた 初投稿', '歌ってみた アカペラ', '歌ってみた cover', '新人歌い手', '一発録り', '成長記録'],
  sns: ['ミックスボイス 出ない', 'ミックスボイス 無理', '高音', '歌 上手くなりたい', 'ボイトレ', 'ボイトレ 気になる']
};
const cmtGroups = () => cmtSite === 'yt'
  ? [['YouTube 検索ワード', CMT_WORDS.yt]]
  : [[(cmtSite === 'x' ? 'X' : 'Threads') + ' 検索ワード', CMT_WORDS.sns]];
// YouTube検索のフィルタ：どれも「アップロード日の新しい順」＋「動画のみ」
const CMT_RANGES = [
  ['today', '今日（24時間）', 'CAISBAgCEAE%3D', 1],
  ['week', '今週', 'CAISBAgDEAE%3D', 7],
  ['all', '指定なし', 'CAISAhAB', 0]
];
const CMT_SITES = [['yt', 'YouTube'], ['x', 'X'], ['th', 'Threads']];
const lsGet = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
let cmtRange = lsGet('rho_cmt_range', 'today');
let cmtSite = lsGet('rho_cmt_site', 'yt');

// 検索URL。Xは「最新」タブ＋返信を除く。期間は since_time（いまから24時間／7日前）で絞る
function cmtUrl(w, range) {
  if (cmtSite === 'th') return 'https://www.threads.com/search?q=' + encodeURIComponent(w) + '&serp_type=recent';
  if (cmtSite === 'x') {
    const op = range[3] ? ' since_time:' + Math.floor(Date.now() / 1000 - range[3] * 86400) : '';
    return 'https://x.com/search?q=' + encodeURIComponent(w + op + ' -filter:replies') + '&src=typed_query&f=live';
  }
  return 'https://www.youtube.com/results?search_query=' + encodeURIComponent(w) + '&sp=' + range[2];
}

// 今日開いた検索ワード（この端末だけ・YouTube／Xは別々・日付が変わるとリセット）
function cmtOpened() {
  const t = data ? data.today : '', key = 'rho_cmt_opened_' + cmtSite;
  try { const o = JSON.parse(lsGet(key, '{}')); return o.day === t ? o : { day: t, words: [] }; } catch (e) { return { day: t, words: [] }; }
}

function cmtSeg(items, cur, onPick) {
  const seg = el('div', 'seg');
  items.forEach(([k, label]) => {
    const b = el('button', cur === k ? 'active' : '', label);
    b.type = 'button';
    b.onclick = () => onPick(k);
    seg.append(b);
  });
  return seg;
}

function renderComment(list) {
  list.append(cmtSeg(CMT_SITES, cmtSite, k => { cmtSite = k; lsSet('rho_cmt_site', k); render(); }));
  if (cmtSite !== 'th') list.append(cmtSeg(CMT_RANGES, cmtRange, k => { cmtRange = k; lsSet('rho_cmt_range', k); render(); }));

  const range = CMT_RANGES.find(r => r[0] === cmtRange) || CMT_RANGES[0];
  const opened = cmtOpened();
  const groups = cmtGroups();
  const total = groups.reduce((n, g) => n + g[1].length, 0);
  const how = cmtSite === 'x' ? 'Xの検索結果を「最新」で開くよ（返信は除外）'
    : cmtSite === 'th' ? 'Threadsの検索結果を「最近」で開くよ（Threadsは期間で絞れないので新しい順だけ）'
    : 'YouTubeの検索結果を新しい順で開くよ';
  const doneCount = opened.words.filter(w => groups.some(g => g[1].includes(w))).length;
  list.append(el('p', 'yt-head', `タップで${how}。今日開いた数 ${doneCount}/${total}`));

  for (const [title, words] of groups) {
    list.append(groupTitle(`${title}　${words.length}件`));
    const grid = el('div', 'cmt-grid');
    words.forEach(w => {
      const done = opened.words.includes(w);
      const a = el('a', 'cmt' + (done ? ' is-opened' : ''));
      a.href = cmtUrl(w, range);
      a.target = '_blank';
      a.rel = 'noopener';
      a.append(el('span', 'cmt-w', w));
      if (done) a.append(el('span', 'cmt-mark', '開いた'));
      a.onclick = () => {
        a.href = cmtUrl(w, range);   // 時間で絞るので押した瞬間のURLにする
        const o = cmtOpened();
        if (!o.words.includes(w)) o.words.push(w);
        lsSet('rho_cmt_opened_' + cmtSite, JSON.stringify(o));
        setTimeout(render, 300);
      };
      grid.append(a);
    });
    list.append(grid);
  }
}

/* ---------- 書きこみ ---------- */

async function run(body, okMsg) {
  if (busy) return false;
  busy = true;
  render();
  show('保存中…');
  try {
    data = await api(body);
    show(okMsg);
    return true;
  } catch (e) {
    show('保存できませんでした：' + e.message, true);
    return false;
  } finally {
    busy = false;
    render();
  }
}

function toggle(x, done) {
  const msg = `${x.name} → ${done ? (x.row ? '購入済み' : '完了') : '戻しました'}`;
  if (x.routine) return run({ action: 'routine', id: x.id, done }, msg);
  if (x.row) return run({ action: 'shop', row: x.row, name: x.name, done }, msg);
  if (data.study.includes(x)) return run({ action: 'study', id: x.id, done }, msg);
  if (done) prev[x.id] = x.status;
  return run({ action: 'task', id: x.id, done, prev: done ? x.status : (prev[x.id] || '未着手') }, msg);
}

/* ---------- かんたん命令 ---------- */

const ymd = d => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(d);

function parseDue(text) {
  const base = new Date(data.today + 'T12:00:00+09:00');
  let m;
  if ((m = text.match(/^(今日|きょう)(まで|までに|は|に)?\s*/))) return [data.today, text.slice(m[0].length)];
  if ((m = text.match(/^(明日|あした)(まで|までに|は|に)?\s*/))) return [ymd(new Date(base.getTime() + 864e5)), text.slice(m[0].length)];
  if ((m = text.match(/^(明後日|あさって)(まで|までに|は|に)?\s*/))) return [ymd(new Date(base.getTime() + 2 * 864e5)), text.slice(m[0].length)];
  if ((m = text.match(/^(\d{1,2})[\/月](\d{1,2})日?(まで|までに|に)?\s*/))) {
    let y = Number(data.today.slice(0, 4));
    const d = `${y}-${('0' + m[1]).slice(-2)}-${('0' + m[2]).slice(-2)}`;
    return [d < data.today ? `${y + 1}${d.slice(4)}` : d, text.slice(m[0].length)];
  }
  return ['', text];
}

const DONE_RE = /^(.+?)\s*(を)?\s*(完了|終わった|おわった|できた|済み|すんだ|買った|かった)(よ|！|!|。)?$/;

async function sendCmd() {
  let text = $('cmd').value.trim();
  if (!text || !data || busy) return;

  let target = filter === 'study' ? 'study' : filter === 'shop' ? 'shop' : 'task';
  let m;
  if ((m = text.match(/^(買い物|かいもの)[:：\s]\s*/))) { target = 'shop'; text = text.slice(m[0].length); }
  else if ((m = text.match(/^勉強[:：\s]\s*/))) { target = 'study'; text = text.slice(m[0].length); }

  let ok = false;
  const done = text.match(DONE_RE);

  if (done) {
    const key = done[1].replace(/\s+/g, '');
    const pool = target === 'shop' ? data.shop : target === 'study' ? data.study : [...data.tasks, ...data.routines];
    const hits = pool.filter(x => !isDone(x) && (x.name.replace(/\s+/g, '').includes(key) || key.includes(x.name.replace(/\s+/g, ''))));
    if (hits.length === 1) ok = await toggle(hits[0], true);
    else return show(hits.length ? `候補が${hits.length}件あります（${hits.map(h => h.name).join('／')}）。もう少し詳しく書いてね` : `「${key}」に当てはまる未完了のものが見つかりません`, true);
  } else if (target === 'shop') {
    const q = text.match(/^(.+?)\s+(\d+\S*)$/);
    ok = await run({ action: 'addShop', name: q ? q[1] : text, qty: q ? q[2] : '' }, `買い物リストに追加：${q ? q[1] : text}`);
  } else if (target === 'study') {
    ok = await run({ action: 'addStudy', name: text }, `勉強リストに追加：${text}`);
  } else {
    const [due, name] = parseDue(text);
    if (!name.trim()) return show('タスク名を入れてね', true);
    ok = await run({ action: 'addTask', name: name.trim(), due }, `タスク追加：${name.trim()}${due ? '（期限 ' + due + '）' : ''}`);
  }
  if (ok) $('cmd').value = '';
}

/* ---------- 起動 ---------- */

window.addEventListener('DOMContentLoaded', () => {
  $('login').onsubmit = e => {
    e.preventDefault();
    const v = $('key').value.trim();
    if (!v) return;
    setKey(v);
    $('key').value = '';
    load();
  };
  $('logout').onclick = () => { setKey(''); data = null; yt = null; needLogin(); };
  $('reload').onclick = load;
  $('sort').onchange = render;
  $('cmdForm').onsubmit = e => { e.preventDefault(); sendCmd(); };
  document.querySelectorAll('.tabs button').forEach(b => {
    b.onclick = () => {
      filter = b.dataset.f;
      document.querySelectorAll('.tabs button').forEach(o => o.classList.toggle('active', o === b));
      if (filter === 'youtube' && !yt && !ytError) loadYouTube();
      if (filter === 'schedule' || filter === 'today') loadSchedule();   // 開くたびに最新を取り直す
      if (filter === 'revenue' && !rev && !revError) loadRevenue();
      render();
    };
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && data && !busy) load();
  });
  load();
});

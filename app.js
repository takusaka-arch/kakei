'use strict';

/* =========================================================
 * 支出管理 — 支出と、カード・引き落とし口座を管理する
 * データはユーザー（自分・家族など）ごとに、この端末のブラウザ（localStorage）に保存する。
 * Googleアカウントと連携したユーザーは、そのアカウントのGoogleドライブ（アプリ専用領域）にも自動で保存する。
 * ========================================================= */

const APP_VERSION = '2.13.1';
const STORAGE_KEY = 'kakei-data-v1'; // 最初のユーザー（自分）のデータ。以前の版のデータをそのまま引き継ぐ
const PROFILES_KEY = 'kakei-profiles';
const dataKey = (pid) => (pid === 'self' ? STORAGE_KEY : `${STORAGE_KEY}:${pid}`);

const PAYMENT_METHODS = {
  bankDebit: { label: '銀行引き落とし', icon: '🏦' },
  creditCard: { label: 'クレジットカード', icon: '💳' },
  bankTransfer: { label: '振込', icon: '🔁' },
  other: { label: 'その他', icon: '📝' },
};

const CYCLES = {
  monthly: { label: '毎月', months: 1 },
  bimonthly: { label: '2か月ごと', months: 2 },
  quarterly: { label: '3か月ごと', months: 3 },
  semiannual: { label: '半年ごと', months: 6 },
  yearly: { label: '毎年', months: 12 },
  multiyear: { label: '数年ごと', months: 12 }, // 実際の月数は years × 12
  irregular: { label: '不定期', months: 0 }, // 既定は合計・グラフに含めない。積み立て（irregularMode='reserve'）なら毎月 reserveAmount を入れる
};

const ACCOUNT_TYPES = { ordinary: '普通', checking: '当座', savings: '貯蓄' };

// 券面のプリセット色： [名前, 明るい色, 暗い色, 文字色]
const CARD_FACES = {
  teal: ['ティール', '#2bb3a8', '#0f5f59', '#fff'],
  black: ['ブラック', '#4a4a4e', '#0b0b0c', '#fff'],
  gold: ['ゴールド', '#ecd48a', '#a07c26', '#2b2108'],
  platinum: ['プラチナ', '#eef0f3', '#9aa1aa', '#1c1c1e'],
  silver: ['シルバー', '#d5d8dc', '#7d838b', '#1c1c1e'],
  blue: ['ブルー', '#4f8fe6', '#1c3f8a', '#fff'],
  navy: ['ネイビー', '#2f4a7a', '#0d1a33', '#fff'],
  red: ['レッド', '#ea5a5f', '#8e1d22', '#fff'],
  green: ['グリーン', '#4cb77a', '#1d5e3a', '#fff'],
  pink: ['ピンク', '#f5a3c2', '#b44d78', '#fff'],
  purple: ['パープル', '#9b7be0', '#4a2a8c', '#fff'],
  orange: ['オレンジ', '#f6a04d', '#b4520f', '#fff'],
};

const DEFAULT_CATEGORIES = [
  ['住居', '🏠'], ['電気', '⚡️'], ['ガス', '🔥'], ['水道', '💧'],
  ['通信費', '📱'], ['保険', '🛡️'], ['サブスク', '🎬'], ['教育', '📚'],
  ['ローン', '💴'], ['その他', '📦'],
];

const EMOJIS = [
  // 住まい・光熱・通信
  '🏠', '🏢', '🔑', '⚡️', '🔥', '💧', '📱', '🌐', '📺', '💻', '📡', '🧹',
  // お金
  '💴', '💳', '🏦', '📈', '💰', '🪙', '🧾', '🏛️', '🛡️', '🤝', '💼',
  // 交通
  '🚗', '⛽️', '🅿️', '🚃', '🚌', '🚲', '✈️',
  // 食・日用品
  '🍽️', '🛒', '🍙', '☕️', '🍺', '🧴', '🍼',
  // 健康・美容
  '🏥', '💊', '🦷', '💇', '💄', '🏋️',
  // 家族・学び
  '👶', '🧸', '🎓', '📚', '✏️', '🐾', '👔',
  // 楽しみ
  '🎬', '🎵', '🎮', '📖', '⚽️', '🧳', '🎁', '💐', '🎉', '🎂',
  // その他
  '🌱', '📰', '☁️', '🔧', '📮', '📦',
];

/* ---------- データ ---------- */

function emptyData() {
  return {
    version: 1,
    updatedAt: 0,
    categories: DEFAULT_CATEGORIES.map(([name, icon], i) => ({ id: uid(), name, icon, order: i })),
    accounts: [],
    cards: [],
    costs: [],
    shortcuts: [],
    balances: [], // 口座の残高の記録 { accountId, kind: 'ordinary'|'time', date: 'YYYY-MM-DD', amount, note }
    incomes: [], // 入金予定 { name, accountId, amount, cycle: 'monthly'|'once', day, shift, date, note }
  };
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

/* ---------- ユーザー（自分・家族など） ---------- */

function loadProfiles() {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILES_KEY));
    if (p && Array.isArray(p.list) && p.list.length) {
      if (!p.list.some((x) => x.id === p.current)) p.current = p.list[0].id;
      return p;
    }
  } catch (e) {
    console.error(e);
  }
  return { current: 'self', list: [{ id: 'self', name: '自分' }] };
}
let profiles = loadProfiles();
const profile = (pid) => profiles.list.find((x) => x.id === pid) || null;
const currentProfile = () => profile(profiles.current);
function saveProfiles() {
  localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
}

// ユーザーの色（まとめて表示のマーク・グラフに使う）
const USER_COLORS = {
  blue: ['青', '#2f7cf6'],
  orange: ['オレンジ', '#f08a24'],
  green: ['緑', '#2fa84f'],
  pink: ['ピンク', '#e0508c'],
  purple: ['紫', '#8a5cd6'],
  teal: ['青緑', '#1e9e95'],
  brown: ['茶', '#a0673a'],
  gray: ['グレー', '#7c7c84'],
};
function userColor(pid) {
  const p = profile(pid);
  if (p && USER_COLORS[p.color]) return USER_COLORS[p.color][1];
  const keys = Object.keys(USER_COLORS);
  const i = Math.max(0, profiles.list.findIndex((x) => x.id === pid));
  return USER_COLORS[keys[i % keys.length]][1];
}
// 色の丸の中に、名前の1文字目を入れたマーク
function userMark(pid) {
  const p = profile(pid);
  const ch = p ? [...p.name.trim()][0] || '?' : '?';
  return `<span class="umark" style="background:${userColor(pid)}" title="${p ? esc(p.name) : ''}">${esc(ch)}</span>`;
}

// まとめて表示（複数ユーザーの支出を1つの画面に）
// profiles.combined にまとめるユーザーの id を入れる。null なら1人ずつの表示。
const combinedPids = () => (Array.isArray(profiles.combined) ? profiles.combined.filter((pid) => profile(pid)) : []);
const isCombined = () => combinedPids().length >= 2;

// 端末に保存されているそのユーザーのデータを読む。
// 無ければ null。壊れていて読めなければ、上書きせずに控えを残して undefined。
function readStoredData(pid) {
  const raw = localStorage.getItem(dataKey(pid));
  if (!raw) return null;
  try {
    return normalize(JSON.parse(raw));
  } catch (e) {
    console.error(e);
    rescueBrokenData(pid, raw);
    return undefined;
  }
}

function loadData(pid = profiles.current) {
  const d = readStoredData(pid);
  if (d) return d;
  const fresh = emptyData();
  if (d === null) localStorage.setItem(dataKey(pid), JSON.stringify(fresh));
  return fresh;
}

/* ---------- 読めなかったデータ ---------- */

// 読めなかったデータの控えは「kakei-broken:元のキー:時刻」に残す
const BROKEN_PREFIX = 'kakei-broken:';
// 読めず、控えも取れなかった（容量不足など）ユーザー。元のデータを守るため、保存と同期を止める。
const brokenPids = new Set();
const brokenNoticePids = [];

function rescueBrokenData(pid, raw) {
  if (brokenPids.has(pid)) return;
  try {
    localStorage.setItem(`${BROKEN_PREFIX}${dataKey(pid)}:${Date.now()}`, raw);
    // 控えが取れたので、元の場所は空のデータで始め直す
    localStorage.setItem(dataKey(pid), JSON.stringify(emptyData()));
  } catch (e) {
    console.warn('rescue:', e);
    brokenPids.add(pid);
  }
  // 空のデータをGoogleドライブへ送らず、次の同期でドライブのデータを取り込むようにする
  try {
    setSyncMeta(pid, { syncedAt: null, remoteModified: null });
  } catch (e) {
    console.warn('rescue sync:', e);
  }
  if (!brokenNoticePids.includes(pid)) {
    brokenNoticePids.push(pid);
    setTimeout(showBrokenNotice, 0);
  }
}

// 保存の入口。読めない状態のユーザーには書き込まない（元のデータが消えないように）。
function writeData(pid, d) {
  if (brokenPids.has(pid)) throw new Error('このユーザーのデータが読めない状態のため、保存を止めています。設定タブの「読めなかったデータ」から対応してください。');
  localStorage.setItem(dataKey(pid), JSON.stringify(d));
}

// 読めなかったデータの一覧（控え、と控えが取れずに元の場所に残っているもの）
function brokenEntries() {
  const list = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(BROKEN_PREFIX)) continue;
    const rest = key.slice(BROKEN_PREFIX.length);
    const cut = rest.lastIndexOf(':');
    const orig = rest.slice(0, cut);
    const pid = orig === STORAGE_KEY ? 'self' : orig.slice(STORAGE_KEY.length + 1);
    list.push({ key, pid, at: Number(rest.slice(cut + 1)) || 0 });
  }
  for (const pid of brokenPids) list.push({ key: dataKey(pid), pid, at: Date.now(), inPlace: true });
  return list.sort((a, b) => b.at - a.at);
}

function brokenLabel(e) {
  const p = profile(e.pid);
  return `${p ? p.name : '削除したユーザー'}・${new Date(e.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

function exportBroken(e) {
  const raw = localStorage.getItem(e.key);
  if (raw === null) return;
  const name = (profile(e.pid)?.name || 'user').replace(/[\\/:*?"<>|\s]/g, '_');
  shareOrDownload(new Blob([raw], { type: 'text/plain' }), `kakei-broken-${name}-${new Date(e.at).toISOString().slice(0, 10)}.txt`);
}

// 起動時などに、読めなかったデータがあったことを知らせる
function showBrokenNotice() {
  if (!brokenNoticePids.length) return;
  const pids = brokenNoticePids.splice(0);
  const names = pids.map((pid) => `「${profile(pid)?.name || pid}」`).join('');
  const stuck = pids.some((pid) => brokenPids.has(pid));
  const google = pids.some((pid) => profile(pid)?.google);
  const text = `${names}のデータが壊れていて読み込めませんでした。` +
    (stuck
      ? '\nこのiPhoneの空き容量が足りず控えを取れなかったため、元のデータを残したまま、保存と同期を止めています。設定タブの「読めなかったデータ」で書き出してから「控えをすべて削除」を押すと、再開できます。'
      : '\n消さずに控えを残し、空のデータで始め直しました。控えは設定タブの「読めなかったデータ」から書き出せます。') +
    (google ? '\nGoogleと連携しているユーザーは、同期するとGoogleドライブのデータが戻ります。' : '\n書き出しておいたバックアップがあれば、設定タブの「データを読み込む」で戻せます。');
  if (!sheetEl.hidden) { alert(text); return; }
  openSheet({
    title: '読めないデータがありました',
    submitLabel: '閉じる',
    body: `<p class="footnote" style="margin-top:16px;white-space:pre-line">${esc(text)}</p>
      <div class="group"><button type="button" class="row link" data-action="broken-data">読めなかったデータを見る</button></div>`,
    onSubmit: () => {},
  });
}

function openBrokenSheet() {
  const list = brokenEntries();
  const form = openSheet({
    title: '読めなかったデータ',
    submitLabel: '閉じる',
    body: `<p class="footnote" style="margin-top:16px">壊れていて読み込めなかったデータの控えです。書き出したファイルは、修理の手がかりとして残しておけます（このアプリで読み込むことはできません）。</p>
      <div class="group">${list.length
        ? list.map((e, i) => `<div class="row"><div class="main">${esc(brokenLabel(e))}${e.inPlace ? '<div class="meta warn">保存と同期を止めています</div>' : ''}</div><button type="button" class="small-btn" data-broken="${i}">書き出す</button></div>`).join('')
        : '<div class="row muted">ありません</div>'}</div>`,
    onSubmit: () => {},
    onDelete: list.length
      ? () => {
          if (!confirm('読めなかったデータの控えをすべて削除しますか？\nこの操作は取り消せません。')) return false;
          for (const e of list) {
            localStorage.removeItem(e.key);
            if (e.inPlace) brokenPids.delete(e.pid);
          }
          if (list.some((e) => e.inPlace)) db = loadData();
          render();
          if (list.some((e) => e.inPlace)) syncAll();
          return true;
        }
      : null,
    deleteLabel: '控えをすべて削除',
  });
  form.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-broken]');
    if (b) exportBroken(list[Number(b.dataset.broken)]);
  });
}

// 読み込んだデータ（端末・Googleドライブ・バックアップファイル）を、決まった形にそろえる。
// 画面に出すidや絵文字に、変な文字（HTMLのタグなど）が入っていないかもここで確かめる。
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const cleanId = (v) => (typeof v === 'string' && ID_PATTERN.test(v) ? v : '');
function cleanIcon(v) {
  const icon = firstGrapheme(typeof v === 'string' ? v.trim() : '');
  return icon && !/[<>&"'`\s]/.test(icon) ? icon : '📦';
}

function normalize(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('データの形式が違います');
  const rows = (list) => (Array.isArray(list) ? list.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []);
  const ids = new Set();
  // id が無い・おかしい・重複しているものは新しい id にする
  const withId = (x) => {
    let id = cleanId(x.id);
    if (!id || ids.has(id)) id = uid();
    ids.add(id);
    return { ...x, id };
  };
  const refs = (x, keys) => {
    for (const k of keys) if (k in x) x[k] = cleanId(x[k]);
    return x;
  };
  const ym = (v) => (validYM(v) ? v : '');
  return {
    version: 1,
    updatedAt: Number(d.updatedAt) || 0, // 最後に変更した時刻（Googleドライブとの比べ合わせに使う）
    categories: rows(d.categories).map(withId).map((x) => ({ ...x, icon: cleanIcon(x.icon) })),
    accounts: rows(d.accounts).map(withId).map((x) => refs(x, ['appShortcutId'])),
    cards: rows(d.cards).map(withId).map((x) => {
      refs(x, ['accountId', 'appShortcutId']);
      if ('expiryYM' in x) x.expiryYM = ym(x.expiryYM);
      return x;
    }),
    costs: rows(d.costs).map(withId).map((x) => {
      refs(x, ['categoryId', 'accountId', 'cardId']);
      if ('startYM' in x) x.startYM = ym(x.startYM);
      if ('endYM' in x) x.endYM = ym(x.endYM);
      if ('priceChanges' in x) x.priceChanges = rows(x.priceChanges).filter((ch) => validYM(ch.fromYM)).map((ch) => ({ ...ch }));
      return x;
    }),
    shortcuts: rows(d.shortcuts).map(withId),
    balances: rows(d.balances).map(withId).map((x) => {
      refs(x, ['accountId']);
      x.date = validDate(x.date) ? x.date : '';
      x.amount = Number(x.amount) || 0;
      x.kind = x.kind === 'time' ? 'time' : 'ordinary'; // 普通預金・定期預金（以前の記録は普通預金）
      return x;
    }).filter((x) => x.date),
    incomes: rows(d.incomes).map(withId).map((x) => {
      refs(x, ['accountId']);
      if ('date' in x) x.date = validDate(x.date) ? x.date : '';
      x.amount = Number(x.amount) || 0;
      return x;
    }),
  };
}

let db = loadData();

// 編集画面が参照しているデータを残し、書き込みに失敗したら変更を戻す。
function save(change) {
  const previous = db;
  const previousUpdatedAt = db.updatedAt;
  const undo = Object.entries(previous).filter(([, value]) => Array.isArray(value))
    .map(([key, rows]) => [key, rows.map((row) => [row, { ...row }])]);
  change();
  db.updatedAt = Math.max(Date.now(), previousUpdatedAt + 1);
  try {
    writeData(profiles.current, db);
  } catch (e) {
    db = previous;
    for (const [key, rows] of undo) {
      db[key] = rows.map(([row, values]) => {
        for (const field of Object.keys(row)) {
          if (!Object.hasOwn(values, field)) delete row[field];
        }
        return Object.assign(row, values);
      });
    }
    db.updatedAt = previousUpdatedAt;
    console.warn('local save:', e);
    alert(brokenPids.has(profiles.current) ? e.message : 'この端末に保存できませんでした。時間をおいてもう一度お試しください。');
    return false;
  }
  schedulePush();
  render();
  if (!currentProfile().google) toast('この端末に保存済み');
  return true;
}

const byId = (list, id) => list.find((x) => x.id === id) || null;
const category = (id) => byId(db.categories, id);
const account = (id) => byId(db.accounts, id);
const card = (id) => byId(db.cards, id);
const shortcut = (id) => byId(db.shortcuts, id);
const sortedShortcuts = () => [...db.shortcuts].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
const sortedCategories = () => [...db.categories].sort((a, b) => a.order - b.order);
const sortedAccounts = () => [...db.accounts].sort((a, b) => a.bankName.localeCompare(b.bankName, 'ja'));
const sortedCards = () => [...db.cards].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
const sortedCosts = () => [...db.costs].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
// 年月は「月の通し番号」（年×12＋月−1）で扱う
const ymIndex = (y, m) => y * 12 + (m - 1);
// 「2026-4」「2026-04」の形で、月が1〜12のものだけ受け付ける（「2026-13」などは無効）
function validYM(str) {
  const m = /^(\d{4})-(\d{1,2})$/.exec(typeof str === 'string' ? str : '');
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}
const parseYM = (str) => (validYM(str) ? ymIndex(Number(str.slice(0, 4)), Number(str.slice(5))) : null);
const ymYear = (idx) => Math.floor(idx / 12);
const ymMonth = (idx) => (idx % 12) + 1;
// カードの有効期限：その月の末日まで有効。残り3か月以内（今月・来月・再来月）なら注意を出す
function cardExpiry(c) {
  const idx = parseYM(c.expiryYM);
  if (idx === null) return null;
  const left = idx - nowIndex();
  const label = `${ymYear(idx)}/${String(ymMonth(idx)).padStart(2, '0')}`;
  if (left < 0) return { level: 'expired', label, text: '期限切れ' };
  if (left <= 2) return { level: 'soon', label, text: ['今月末で期限切れ', '来月末で期限切れ', '再来月末で期限切れ'][left] };
  return { level: 'ok', label, text: '' };
}
const ymLabel = (idx) => `${ymYear(idx)}年${ymMonth(idx)}月`;
// 日付は「YYYY-MM-DD」の文字列で扱う（その端末の日付。時刻・時差は持たない）
const pad2 = (n) => String(n).padStart(2, '0');
const ymdStr = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); } // 読み込み時（normalize）にも使うので関数宣言にする
function validDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof str === 'string' ? str : '');
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= daysInMonth(Number(m[1]), Number(m[2]));
}
const todayStr = () => {
  const d = new Date();
  return ymdStr(d.getFullYear(), d.getMonth() + 1, d.getDate());
};
const dateIndex = (str) => ymIndex(Number(str.slice(0, 4)), Number(str.slice(5, 7)));
const WEEKDAYS = '日月火水木金土';
// 「12月25日（木）」。今年でなければ年も付ける
function dateLabel(str) {
  if (!validDate(str)) return '';
  const y = Number(str.slice(0, 4)), m = Number(str.slice(5, 7)), d = Number(str.slice(8));
  const w = WEEKDAYS[new Date(y, m - 1, d).getDay()];
  return `${y === new Date().getFullYear() ? '' : `${y}年`}${m}月${d}日（${w}）`;
}
const nowIndex = () => {
  const d = new Date();
  return ymIndex(d.getFullYear(), d.getMonth() + 1);
};
// その月（通し番号）が、開始年月〜終了年月の期間に入っているか
function inPeriod(cost, idx) {
  const start = parseYM(cost.startYM);
  const end = parseYM(cost.endYM);
  return (start === null || idx >= start) && (end === null || idx <= end);
}
// 今月の時点で支払っているもの（停止中・開始前・終了済みを除く）
const isCurrent = (cost) => cost.active && inPeriod(cost, nowIndex());
const activeCosts = () => sortedCosts().filter(isCurrent);

// カードの年会費を、毎年の支出として扱うための仮の項目（保存はしない）
const feeCosts = () =>
  sortedCards()
    .filter((c) => Number(c.annualFee) > 0)
    .map((c) => ({
      id: `fee-${c.id}`,
      feeOfCard: c.id,
      name: `${c.name} 年会費`,
      amount: Number(c.annualFee),
      cycle: 'yearly',
      paymentMonth: Number(c.feeMonth) || 0,
      paymentDay: Number(c.paymentDay) || 0,
      method: 'creditCard',
      cardId: c.id,
      categoryId: '',
      active: true,
      _pid: c._pid,
    }));

/* ---------- 計算・表示 ---------- */

const months = (cost) =>
  cost.cycle === 'multiyear' ? 12 * (Number(cost.years) || 1) : (CYCLES[cost.cycle] || CYCLES.monthly).months;
// 金額の変更履歴（値上がりなど）。priceChanges: [{ fromYM: '2027-04', amount, amountMax }]
// その月（通し番号、省略時は今月）に有効な金額のもとを返す。最初の変更より前は支出そのものの金額。
function priceAt(cost, idx = nowIndex()) {
  let best = cost;
  let bestFrom = -Infinity;
  for (const ch of cost.priceChanges || []) {
    const f = parseYM(ch.fromYM);
    if (f !== null && f <= idx && f > bestFrom) { best = ch; bestFrom = f; }
  }
  return best;
}
// 今月より後に予定されている、いちばん近い金額の変更
function nextPriceChange(cost, idx = nowIndex()) {
  let next = null;
  for (const ch of cost.priceChanges || []) {
    const f = parseYM(ch.fromYM);
    if (f !== null && f > idx && (!next || f < next.idx)) next = { idx: f, change: ch };
  }
  return next;
}
// 金額は { lo, hi }（最小・最大）で扱う。幅がない支出は lo と hi が同じ。
const priceRange = (cost, p) => {
  const lo = Number(p.amount) || 0;
  return { lo, hi: cost.isRange ? Math.max(Number(p.amountMax) || 0, lo) : lo };
};
const amountRange = (cost, idx) => priceRange(cost, priceAt(cost, idx));
const scale = (r, k) => ({ lo: r.lo * k, hi: r.hi * k });
const addRange = (a, b) => ({ lo: a.lo + b.lo, hi: a.hi + b.hi });
const ZERO = { lo: 0, hi: 0 };
const isIrregular = (cost) => cost.cycle === 'irregular';
// 不定期のうち「毎月積み立て」として合計に入れるもの
const isReserve = (cost) => isIrregular(cost) && cost.irregularMode === 'reserve';
// 不定期のうち合計に入れないもの
const isExcluded = (cost) => isIrregular(cost) && !isReserve(cost);
const reserveRange = (cost) => {
  const v = Math.max(0, Number(cost.reserveAmount) || 0);
  return { lo: v, hi: v };
};
const monthly = (cost) =>
  isReserve(cost) ? reserveRange(cost) : isIrregular(cost) ? ZERO : scale(amountRange(cost), 1 / months(cost));
const yearly = (cost) =>
  isReserve(cost) ? scale(reserveRange(cost), 12) : isIrregular(cost) ? ZERO : scale(amountRange(cost), 12 / months(cost));
const sumMonthly = (list) => list.reduce((s, c) => addRange(s, monthly(c)), ZERO);
const sumYearly = (list) => list.reduce((s, c) => addRange(s, yearly(c)), ZERO);

const yenFmt = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 });
const yen = (n) => yenFmt.format(Math.round(n));
// 幅のある金額は「¥3,000〜¥5,000」と表示する
const yenRange = (r) => (Math.round(r.lo) === Math.round(r.hi) ? yen(r.lo) : `${yen(r.lo)}〜${yen(r.hi)}`);
const costAmount = (cost) => yenRange(amountRange(cost));

function dayLabel(d) {
  d = Number(d) || 0;
  if (d === 0) return '未設定';
  if (d >= 31) return '末日';
  return `${d}日`;
}

const cycleLabel = (cost) =>
  cost.cycle === 'multiyear' ? `${Number(cost.years) || 1}年ごと` : (CYCLES[cost.cycle] || CYCLES.monthly).label;

// 支払月（1〜12）から、周期に合わせて支払う月の一覧を出す（例：2か月ごと・1月 → 1・3・5・7・9・11月）
function paymentMonths(cycle, month) {
  const step = (CYCLES[cycle] || CYCLES.monthly).months;
  if (!month || step <= 1 || step >= 12) return month ? [month] : [];
  const list = [];
  for (let k = 0; k < 12 / step; k++) list.push(((month - 1 + k * step) % 12) + 1);
  return list.sort((a, b) => a - b);
}

const shortDay = (d) => (Number(d) ? dayLabel(d) : '');

// 一覧に出す「いつ払うか」（例：4月27日、1・3・5・7・9・11月 27日、次回 2028年4月27日）
function scheduleText(cost) {
  const m = Number(cost.paymentMonth) || 0;
  const day = shortDay(cost.paymentDay);
  switch (cost.cycle) {
    case 'bimonthly':
    case 'quarterly':
    case 'semiannual':
      return m ? `${paymentMonths(cost.cycle, m).join('・')}月${day ? ' ' + day : ''}` : day;
    case 'yearly':
      return m ? `${m}月${day}` : day;
    case 'multiyear': {
      const y = Number(cost.nextYear) || 0;
      if (!y && !m) return day;
      return `次回 ${y ? y + '年' : ''}${m ? m + '月' : ''}${day}`;
    }
    default:
      return day;
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ログインURLは https:// のものだけ使う（javascript: などを開かないため）
function safeLoginUrl(u) {
  try {
    const url = new URL(String(u || '').trim());
    return url.protocol === 'https:' ? url.href : '';
  } catch (e) {
    return '';
  }
}

// アプリを開くURL：App Storeのリンク（https）か、アプリ専用のURL（xxxx://）。危ない種類は受け付けない
const BLOCKED_SCHEMES = ['javascript:', 'data:', 'file:', 'blob:', 'about:', 'vbscript:', 'http:'];
function safeAppUrl(u) {
  const v = String(u || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) return '';
  try {
    const url = new URL(v);
    if (BLOCKED_SCHEMES.includes(url.protocol.toLowerCase())) return '';
    return url.href;
  } catch (e) {
    return '';
  }
}

// アプリを開くURL：選んだショートカットがあればそれを実行、なければ登録したURL
const shortcutUrl = (name) => `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`;
function appHref(x) {
  const sc = x.appShortcutId ? shortcut(x.appShortcutId) : null;
  if (sc) return shortcutUrl(sc.name);
  return safeAppUrl(x.appUrl);
}

function openLinkAttrs(href) {
  // https は新しい画面で、アプリ専用URLはそのまま（iPhoneがアプリに渡す）
  return /^https:/i.test(href) ? `href="${esc(href)}" target="_blank" rel="noopener noreferrer"` : `href="${esc(href)}"`;
}

// 一覧の「ログイン」ボタン。ウェブとアプリの両方があれば、タップ時に選ぶ
function loginLink(x, kind) {
  const web = safeLoginUrl(x.loginUrl);
  const app = appHref(x);
  if (web && app) return `<button type="button" class="login-btn" data-action="login-choose" data-kind="${kind}" data-id="${esc(x.id)}">ログイン ↗</button>`;
  if (web) return `<a class="login-btn" ${openLinkAttrs(web)}>ログイン ↗</a>`;
  if (app) return `<a class="login-btn" ${openLinkAttrs(app)}>アプリ ↗</a>`;
  return '';
}

// 開く先を、人が確かめられる形で表す（例：www.smbc.co.jp）
function linkDestination(href) {
  if (!href) return '';
  try {
    const url = new URL(href);
    if (url.protocol === 'shortcuts:') {
      const name = url.searchParams.get('name');
      return name ? `ショートカット「${name}」` : 'ショートカット';
    }
    if (url.protocol === 'https:') return url.hostname === 'apps.apple.com' ? 'App Store（apps.apple.com）' : url.hostname;
    return `アプリ（${url.protocol}//）`;
  } catch (e) {
    return '';
  }
}

function openLoginChooser(x) {
  if (!x) return;
  const title = x.bankName ? accountName(x) : x.name;
  const form = openSheet({
    title: esc(title),
    submitLabel: '閉じる',
    body: `
      ${sectionTitle('ログイン方法を選ぶ')}
      <div class="group">
        <a class="row link-row" ${openLinkAttrs(safeLoginUrl(x.loginUrl))}><span class="emoji">🌐</span><div class="main"><div class="name">ウェブで開く</div><div class="meta">${esc(linkDestination(safeLoginUrl(x.loginUrl)))}</div></div><span class="chev">›</span></a>
        <a class="row link-row" ${openLinkAttrs(appHref(x))}><span class="emoji">📱</span><div class="main"><div class="name">アプリで開く</div><div class="meta">${esc(linkDestination(appHref(x)))}</div></div><span class="chev">›</span></a>
      </div>
      <p class="footnote">ログインはiPhoneのパスキー・パスワード自動入力・Face IDで行ってください。</p>`,
    onSubmit: () => {},
  });
  form.querySelectorAll('a.link-row').forEach((a) => a.addEventListener('click', () => setTimeout(closeSheet, 300)));
}

// 券面（画像があれば画像、なければプリセット色）
function cardFaceHtml(c, size = 'thumb') {
  const img = /^data:image\//.test(c.faceImage || '') ? c.faceImage : '';
  if (img) return `<div class="cardface ${size}"><img src="${esc(img)}" alt=""></div>`;
  const [, light, dark, fg] = CARD_FACES[c.faceColor] || CARD_FACES.teal;
  const style = `background:linear-gradient(135deg, ${light}, ${dark});color:${fg}`;
  if (size !== 'big') return `<div class="cardface ${size}" style="${style}"><span class="cf-chip"></span></div>`;
  return `
    <div class="cardface ${size}" style="${style}">
      <div class="cf-name">${esc(c.name || 'カード名')}</div>
      <span class="cf-chip"></span>
      <div class="cf-num">•••• •••• •••• ${esc(c.last4 || '••••')}</div>
      ${validYM(c.expiryYM) ? `<div class="cf-exp">${esc(c.expiryYM.slice(5).padStart(2, '0'))}/${esc(c.expiryYM.slice(2, 4))}</div>` : ''}
      <div class="cf-brand">${esc(c.brand || '')}</div>
    </div>`;
}

// 画像を横640pxまでに縮小して JPEG の data URL にする
function shrinkImage(blob, maxW = 640) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const im = new Image();
    im.onload = () => {
      const scale = Math.min(1, maxW / im.naturalWidth);
      const w = Math.max(1, Math.round(im.naturalWidth * scale));
      const h = Math.max(1, Math.round(im.naturalHeight * scale));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(im, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL('image/jpeg', 0.85));
    };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('画像を読み込めませんでした')); };
    im.src = url;
  });
}

// 支払い方法のマーク。カード払いはそのカードの券面を小さく出す
function methodIcon(cost) {
  if (cost.method === 'creditCard') {
    const c = card(cost.cardId);
    if (c) return cardFaceHtml(c, 'mini');
  }
  return (PAYMENT_METHODS[cost.method] || PAYMENT_METHODS.other).icon;
}

const accountName = (a) => (a ? (a.branchName ? `${a.bankName} ${a.branchName}` : a.bankName) : '');

function paymentSummary(cost) {
  switch (cost.method) {
    case 'bankDebit': {
      const a = account(cost.accountId);
      return a ? accountName(a) : '口座未設定';
    }
    case 'creditCard': {
      const c = card(cost.cardId);
      if (!c) return 'カード未設定';
      const a = account(c.accountId);
      return a ? `${c.name}（${a.bankName}）` : c.name;
    }
    default:
      return cost.detail || (PAYMENT_METHODS[cost.method] || PAYMENT_METHODS.other).label;
  }
}

function costRow(cost, { showCategory = false, child = false } = {}) {
  const cat = category(cost.categoryId);
  const schedule = scheduleText(cost);
  const cycleParts = [schedule ? `${cycleLabel(cost)} ${schedule}` : cycleLabel(cost)];
  if (isReserve(cost)) cycleParts[0] += `（毎月${yen(reserveRange(cost).lo)}積立）`;
  else if (isIrregular(cost)) cycleParts[0] += '（合計外）';
  if (!cost.active) cycleParts.push('停止中');
  const start = parseYM(cost.startYM);
  const end = parseYM(cost.endYM);
  if (end !== null && end < nowIndex()) cycleParts.push(`${ymLabel(end)}で終了`);
  else if (start !== null && start > nowIndex()) cycleParts.push(`${ymLabel(start)}から`);
  else if (end !== null) cycleParts.push(`${ymLabel(end)}まで`);
  // 金額は今月の金額（開始前は開始月、終了済みは最後の月の金額）
  const now = nowIndex();
  const ref = end !== null && end < now ? end : start !== null && start > now ? start : now;
  const next = nextPriceChange(cost, ref);
  const nextText =
    next && (end === null || next.idx <= end)
      ? `<div class="meta price-next">${ymLabel(next.idx)}から ${yenRange(priceRange(cost, next.change))}</div>`
      : '';
  return `
    <button class="row${isCurrent(cost) ? '' : ' inactive'}${child ? ' child' : ''}" data-search="${esc(searchKey(cost.name))}" data-action="${cost.feeOfCard ? 'edit-card' : 'edit-cost'}" data-id="${esc(cost.feeOfCard || cost.id)}"${cost.feeOfCard ? ' data-from="fee"' : ''}>
      <div class="main">
        <div class="name">${markOf(cost)}${esc(cost.name)}</div>
        <div class="meta">${methodIcon(cost)} ${esc(paymentSummary(cost))}${showCategory && cat ? ` ・ ${esc(cat.name)}` : ''}</div>
      </div>
      <div class="right">
        <div class="amount">${yenRange(amountRange(cost, ref))}</div>
        <div class="meta">${cycleParts.join(' ・ ')}</div>
        ${nextText}
      </div>
    </button>`;
}

function sectionTitle(left, right = '') {
  return `<div class="section-title"><span>${left}</span><span>${right}</span></div>`;
}

/* ---------- 画面 ---------- */

let currentTab = 'costs';

const TABS = {
  costs: { title: '支出', render: renderCosts, add: () => openCostSheet(null) },
  summary: { title: '支払い方法別', render: renderSummary },
  balance: { title: '残高', render: renderBalance, add: openBalanceAddMenu },
  chart: { title: '月別の支出', render: renderChart },
  wallet: { title: 'カード・口座', render: renderWallet, add: openAddMenu },
  settings: { title: '設定', render: renderSettings },
};

// そのユーザーのデータ（今開いているユーザーなら編集中の db）
const dataOf = (pid) => (pid === profiles.current ? db : peekData(pid));

// まとめて表示用に、各ユーザーのデータを1つにつなげる。
// id は「ユーザーid~元のid」にして、ユーザーをまたいでぶつからないようにする（_pid に持ち主）。
const PID_SEP = '~';
const joinId = (pid, id) => (id ? `${pid}${PID_SEP}${id}` : '');
function splitId(id) {
  const i = String(id || '').indexOf(PID_SEP);
  return i < 0 ? null : { pid: id.slice(0, i), id: id.slice(i + 1) };
}
function mergedData() {
  const out = { version: 1, updatedAt: 0, categories: [], accounts: [], cards: [], costs: [], shortcuts: [], balances: [], incomes: [] };
  for (const pid of combinedPids()) {
    const d = dataOf(pid);
    const j = (id) => joinId(pid, id);
    out.categories.push(...d.categories.map((x) => ({ ...x, id: j(x.id), _pid: pid })));
    out.shortcuts.push(...d.shortcuts.map((x) => ({ ...x, id: j(x.id), _pid: pid })));
    out.accounts.push(...d.accounts.map((x) => ({ ...x, id: j(x.id), appShortcutId: j(x.appShortcutId), _pid: pid })));
    out.cards.push(...d.cards.map((x) => ({ ...x, id: j(x.id), accountId: j(x.accountId), appShortcutId: j(x.appShortcutId), _pid: pid })));
    out.costs.push(
      ...d.costs.map((x) => ({ ...x, id: j(x.id), categoryId: j(x.categoryId), accountId: j(x.accountId), cardId: j(x.cardId), _pid: pid }))
    );
    out.balances.push(...d.balances.map((x) => ({ ...x, id: j(x.id), accountId: j(x.accountId), _pid: pid })));
    out.incomes.push(...d.incomes.map((x) => ({ ...x, id: j(x.id), accountId: j(x.accountId), _pid: pid })));
  }
  return out;
}
// 一覧の名前の前に付けるマーク（まとめて表示のときだけ）
const markOf = (x) => (x && x._pid ? userMark(x._pid) : '');

function render() {
  const tab = TABS[currentTab];
  const combined = isCombined();
  document.getElementById('title').textContent = tab.title;
  document.getElementById('actions').innerHTML = tab.add && !(combined && currentTab === 'settings')
    ? '<button class="icon-btn" data-action="add" aria-label="追加">＋</button>'
    : '';
  renderProfileButton();
  let body;
  if (combined) {
    // 表示している間だけ、db を全員分をつなげたものに差し替える
    const own = db;
    db = mergedData();
    try {
      body = currentTab === 'settings' ? renderCombinedSettings() : tab.render();
    } finally {
      db = own;
    }
  } else {
    body = tab.render();
  }
  document.getElementById('view').innerHTML = syncBanner() + body;
  if (currentTab === 'chart') updateChartBand();
  if (currentTab === 'costs') applyCostSearch();
  document.querySelectorAll('.tabbar button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === currentTab);
    if (b.dataset.tab === currentTab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

function renderCosts() {
  const costs = sortedCosts();
  const fees = feeCosts();
  if (costs.length === 0 && fees.length === 0) {
    return `<div class="empty"><div class="big">📋</div>支出がありません。<br>電気代や携帯代などを登録しましょう。<div><button type="button" class="primary-btn" data-action="add">＋ 最初の支出を追加</button></div></div>`;
  }
  const active = costs.filter(isCurrent).concat(fees);
  const irregular = active.filter(isExcluded);
  const combined = isCombined();
  let byUser = '';
  if (combined) {
    // ユーザーごとの小計
    byUser = combinedPids()
      .map((pid) => {
        const mine = active.filter((c) => c._pid === pid);
        return `<div class="row"><div class="main">${userMark(pid)}${esc(profile(pid).name)}</div><div class="right"><div class="amount">${yenRange(sumMonthly(mine))}<span class="meta"> / 月</span></div><div class="meta">年換算 ${yenRange(sumYearly(mine))}</div></div></div>`;
      })
      .join('');
  }
  let html = `
    <div class="group">
      <div class="row total"><div class="main">${combined ? '全員の月あたり' : '月あたり'}</div><div class="right amount">${yenRange(sumMonthly(active))}</div></div>
      <div class="row"><div class="main">年換算<div class="meta">今の支払いが1年続いた場合</div></div><div class="right amount">${yenRange(sumYearly(active))}</div></div>
      <div class="row"><div class="main">今後12か月の見込み<div class="meta">終了・値上げ・カードの引き落とし月を反映（${ymLabel(nowIndex())}〜${ymLabel(nowIndex() + 11)}）</div></div><div class="right amount">${yenRange(next12Total())}</div></div>
      ${byUser}
      ${irregular.length ? `<div class="row"><div class="main">不定期（合計外）<div class="meta">${irregular.length}件・1回あたりの合計</div></div><div class="right amount">${yenRange(irregular.reduce((s, c) => addRange(s, amountRange(c)), ZERO))}</div></div>` : ''}
    </div>
    <p class="footnote">月あたり・年換算は、今月の時点で支払っているものの合計です（停止中・開始前・終了済みは含みません）。毎月以外の支払いは月あたりに換算しています。今後12か月の見込みは、月別グラフの「これから12か月の合計」と同じで、銀行などから出ていく額です。不定期の支出は、毎月積み立てにしたものだけ積立額で合計に含めています。${combined ? '<br>まとめて表示しています。行をタップすると、その人のデータとして編集できます。' : ''}</p>`;

  // 同じ名前のカテゴリーは1つにまとめる（まとめて表示のとき、ユーザーごとのカテゴリーを合わせるため）
  const groups = [];
  const byName = new Map();
  for (const cat of sortedCategories()) {
    const key = combined ? trimmed(cat.name) : cat.id;
    if (!byName.has(key)) {
      const g = { title: `${esc(cat.icon)} ${esc(cat.name)}`, ids: new Set(), items: [] };
      byName.set(key, g);
      groups.push(g);
    }
    byName.get(key).ids.add(cat.id);
  }
  for (const g of groups) g.items = costs.filter((c) => g.ids.has(c.categoryId));
  groups.push({ title: '❔ 未分類', items: costs.filter((c) => !category(c.categoryId)) });
  groups.push({ title: '💳 カード年会費', items: fees });

  html += `<div class="search-box"><input type="search" id="cost-search" placeholder="🔍 名前で検索" aria-label="支出を名前で検索" autocomplete="off" value="${esc(costSearch)}"></div>`;
  for (const g of groups) {
    if (g.items.length === 0) continue;
    html += `<div class="cost-sec">${sectionTitle(g.title, `${yenRange(sumMonthly(g.items.filter(isCurrent)))} / 月`)}`;
    html += `<div class="group">${g.items.map((c) => costRow(c)).join('')}</div></div>`;
  }
  html += '<div class="empty" id="search-empty" hidden>見つかりませんでした。</div>';
  return html;
}

// 今月から12か月の間に出ていく額（月別グラフの「これから12か月の合計」と同じ計算）
function next12Total() {
  const now = nowIndex();
  let t = ZERO;
  for (const d of monthlyDebits(now, now + 11).values()) t = addRange(t, d);
  return t;
}

// 支払い方法別の表示：'monthly'（月あたり）か 'next'（来月の引き落とし見込み）
let summaryMode = 'monthly';
function summaryModeSwitch() {
  const btn = (mode, label) =>
    `<button type="button" class="small-btn${summaryMode === mode ? ' primary' : ''}" data-action="summary-mode" data-mode="${mode}" aria-pressed="${summaryMode === mode}">${label}</button>`;
  return `<div class="period-row mode-switch">${btn('monthly', '月あたり')}${btn('next', '来月の引き落とし')}</div>`;
}

// 支出一覧の名前検索。ひらがな・カタカナ、全角・半角、大文字・小文字の違いは無視する
let costSearch = '';
const searchKey = (str) =>
  String(str || '').normalize('NFKC').toLowerCase().replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60)).replace(/\s+/g, '');
function applyCostSearch() {
  const q = searchKey(costSearch);
  let any = false;
  document.querySelectorAll('#view .cost-sec').forEach((sec) => {
    let shown = 0;
    sec.querySelectorAll('.row[data-search]').forEach((row) => {
      const hit = !q || row.dataset.search.includes(q);
      row.hidden = !hit;
      if (hit) shown++;
    });
    sec.hidden = shown === 0;
    if (shown) any = true;
  });
  const empty = document.getElementById('search-empty');
  if (empty) empty.hidden = any || !q;
}

function renderSummary() {
  const costs = activeCosts().concat(feeCosts());
  if (costs.length === 0 && summaryMode === 'monthly') {
    return summaryModeSwitch() + `<div class="empty"><div class="big">📊</div>表示する支出がありません。</div>`;
  }
  if (summaryMode === 'next') return summaryModeSwitch() + renderNextDebits();
  const paidByCard = (c) => costs.filter((x) => x.method === 'creditCard' && x.cardId === c.id);

  const cardBlock = (c) => {
    const items = paidByCard(c);
    const info = [`${items.length}件`];
    if (Number(c.paymentDay)) info.push(`${dayLabel(c.paymentDay)}引き落とし`);
    return `
      <details>
        <summary class="row">
          <span class="chev">›</span>
          <div class="main"><div class="name">${markOf(c)}${cardFaceHtml(c, 'mini')} ${esc(c.name)}</div><div class="meta">${info.join(' ・ ')}</div></div>
          <div class="right amount">${yenRange(sumMonthly(items))}</div>
        </summary>
        ${items.map((x) => costRow(x, { showCategory: true, child: true })).join('')}
      </details>`;
  };

  let html = summaryModeSwitch() + `<p class="footnote" style="margin-top:0">金額は月あたりに換算しています（年払いは12で割った額）。停止中の支出は含みません。カードの行をタップすると内訳が開きます。</p>`;

  for (const a of sortedAccounts()) {
    const directs = costs.filter((x) => x.method === 'bankDebit' && x.accountId === a.id);
    const cards = sortedCards().filter((c) => c.accountId === a.id);
    if (directs.length === 0 && cards.length === 0) continue;
    const total = cards.reduce((s, c) => addRange(s, sumMonthly(paidByCard(c))), sumMonthly(directs));
    html += sectionTitle(`${markOf(a)}🏦 ${esc(accountName(a))}`, `${yenRange(total)} / 月`);
    html += `<div class="group">${directs.map((x) => costRow(x, { showCategory: true })).join('')}${cards.map(cardBlock).join('')}</div>`;
  }

  const looseCards = sortedCards().filter((c) => !account(c.accountId) && paidByCard(c).length > 0);
  if (looseCards.length) {
    html += sectionTitle('引き落とし口座が未設定のカード');
    html += `<div class="group">${looseCards.map(cardBlock).join('')}</div>`;
  }

  for (const method of ['bankTransfer', 'other']) {
    const items = costs.filter((x) => x.method === method);
    if (!items.length) continue;
    const m = PAYMENT_METHODS[method];
    html += sectionTitle(`${m.icon} ${m.label}`, `${yenRange(sumMonthly(items))} / 月`);
    html += `<div class="group">${items.map((x) => costRow(x, { showCategory: true })).join('')}</div>`;
  }

  const unassigned = costs.filter(
    (x) => (x.method === 'bankDebit' && !account(x.accountId)) || (x.method === 'creditCard' && !card(x.cardId))
  );
  if (unassigned.length) {
    html += sectionTitle('⚠️ 口座・カードが未設定', `${yenRange(sumMonthly(unassigned))} / 月`);
    html += `<div class="group">${unassigned.map((x) => costRow(x, { showCategory: true })).join('')}</div>`;
  }
  return html;
}

// 来月、どの口座からいくら引き落とされるか（月別グラフと同じ計算）
function renderNextDebits() {
  const idx = nowIndex() + 1;
  const d = monthlyDebits(idx, idx).get(idx);
  const items = d.items;
  const cardOf = (it) => (it.cost.method === 'creditCard' ? card(it.cost.cardId) : null);
  const dayOf = (it) => {
    if (it.cost.method === 'creditCard') { const c = cardOf(it); return c ? Number(c.paymentDay) || 0 : 0; }
    return Number(it.cost.paymentDay) || 0;
  };
  const sum = (list) => list.reduce((s, it) => addRange(s, it), ZERO);
  const byDay = (a, b) => (dayOf(a) || 99) - (dayOf(b) || 99) || b.hi - a.hi;
  const row = (it, child = false) => {
    const notes = [];
    const day = dayOf(it);
    notes.push(day ? `${dayLabel(day)}` : '日付未設定');
    if (it.usedIn !== null) notes.push(`${ymMonth(it.usedIn)}月利用分`);
    if (it.spread) notes.push('支払月未設定（月割り）');
    if (it.reserve) notes.push('不定期・毎月積立');
    if (it.prev) notes.push('前回分（推計）');
    const cat = category(it.cost.categoryId);
    if (cat) notes.push(esc(cat.name));
    const warn = !day || it.spread || it.prev;
    return `
      <button class="row${child ? ' child' : ''}" data-action="${it.cost.feeOfCard ? 'edit-card' : 'edit-cost'}" data-id="${esc(it.cost.feeOfCard || it.cost.id)}"${it.cost.feeOfCard ? ' data-from="fee"' : ''}>
        <div class="main">
          <div class="name">${markOf(it.cost)}${esc(it.cost.name)}</div>
          <div class="meta${warn ? ' warn' : ''}">${methodIcon(it.cost)} ${notes.join(' ・ ')}</div>
        </div>
        <div class="right amount">${yenRange(it)}</div>
      </button>`;
  };
  const cardBlock = (c, list) => {
    const info = [`${list.length}件`, Number(c.paymentDay) ? `${dayLabel(c.paymentDay)}引き落とし` : '引き落とし日未設定'];
    return `
      <details>
        <summary class="row">
          <span class="chev">›</span>
          <div class="main"><div class="name">${markOf(c)}${cardFaceHtml(c, 'mini')} ${esc(c.name)}</div><div class="meta${Number(c.paymentDay) ? '' : ' warn'}">${info.join(' ・ ')}</div></div>
          <div class="right amount">${yenRange(sum(list))}</div>
        </summary>
        ${list.sort(byDay).map((it) => row(it, true)).join('')}
      </details>`;
  };

  let html = `
    <div class="group">
      <div class="row total"><div class="main">${ymLabel(idx)}の引き落とし見込み<div class="meta">${items.length}件</div></div><div class="right amount">${yenRange(d)}</div></div>
    </div>
    <p class="footnote">月別グラフの${ymLabel(idx)}と同じ金額です。カード払いは、締め日と支払いサイクルから計算して${ymLabel(idx)}に引き落とされる分です。カードの行をタップすると内訳が開きます。</p>`;
  if (!items.length) return html + '<div class="group"><div class="row muted">来月の引き落としはありません</div></div>';

  const used = new Set();
  for (const a of sortedAccounts()) {
    const directs = items.filter((it) => it.cost.method === 'bankDebit' && it.cost.accountId === a.id);
    const cards = sortedCards()
      .filter((c) => c.accountId === a.id)
      .map((c) => [c, items.filter((it) => it.cost.method === 'creditCard' && it.cost.cardId === c.id)])
      .filter(([, list]) => list.length);
    if (!directs.length && !cards.length) continue;
    directs.forEach((it) => used.add(it));
    cards.forEach(([, list]) => list.forEach((it) => used.add(it)));
    const total = cards.reduce((s, [, list]) => addRange(s, sum(list)), sum(directs));
    html += sectionTitle(`${markOf(a)}🏦 ${esc(accountName(a))}`, yenRange(total));
    html += `<div class="group">${directs.sort(byDay).map((it) => row(it)).join('')}${cards.map(([c, list]) => cardBlock(c, list)).join('')}</div>`;
  }

  const looseCards = sortedCards()
    .filter((c) => !account(c.accountId))
    .map((c) => [c, items.filter((it) => it.cost.method === 'creditCard' && it.cost.cardId === c.id)])
    .filter(([, list]) => list.length);
  if (looseCards.length) {
    looseCards.forEach(([, list]) => list.forEach((it) => used.add(it)));
    html += sectionTitle('⚠️ 引き落とし口座が未設定のカード', yenRange(looseCards.reduce((s, [, list]) => addRange(s, sum(list)), ZERO)));
    html += `<div class="group">${looseCards.map(([c, list]) => cardBlock(c, list)).join('')}</div>`;
  }

  for (const method of ['bankTransfer', 'other']) {
    const list = items.filter((it) => it.cost.method === method);
    if (!list.length) continue;
    list.forEach((it) => used.add(it));
    const m = PAYMENT_METHODS[method];
    html += sectionTitle(`${m.icon} ${m.label}`, yenRange(sum(list)));
    html += `<div class="group">${list.sort(byDay).map((it) => row(it)).join('')}</div>`;
  }

  const unassigned = items.filter((it) => !used.has(it));
  if (unassigned.length) {
    html += sectionTitle('⚠️ 口座・カードが未設定', yenRange(sum(unassigned)));
    html += `<div class="group">${unassigned.sort(byDay).map((it) => row(it)).join('')}</div>`;
  }

  const noDay = items.filter((it) => used.has(it) && !dayOf(it));
  if (noDay.length) {
    html += sectionTitle('⚠️ 支払日が未設定', `${noDay.length}件`);
    html += `<div class="group">${noDay.sort(byDay).map((it) => row(it)).join('')}</div>`;
    html += '<p class="footnote">上の口座ごとの合計にも入っています。支払日（カードは引き落とし日）を入れると、いつまでに残高が必要か分かります。</p>';
  }
  return html;
}

/* ---------- 残高（口座の残高の記録・入金予定・見込み） ---------- */

const INCOME_SHIFTS = { before: '前の平日', after: '次の平日', none: 'ずらさない' };
// 残高の種類。入出金の見込みを計算するのは普通預金だけ（引き落とし・給与は普通預金で動く）
const DEPOSIT_KINDS = { ordinary: '普通預金', time: '定期預金' };
const sortedIncomes = () => [...db.incomes].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0) || String(a.name).localeCompare(String(b.name), 'ja'));
// 新しい順の残高の記録（同じ日なら後に記録したほうを新しいとする）
const balancesOf = (accountId, kind = 'ordinary') =>
  db.balances.filter((b) => b.accountId === accountId && (b.kind || 'ordinary') === kind).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0)));
const latestBalance = (accountId, kind = 'ordinary') => balancesOf(accountId, kind)[0] || null;

// 金額の入力（「352,000」「¥352000」「−1,000」なども受け付ける）。読めなければ NaN
function parseYen(v) {
  const s = String(v ?? '').normalize('NFKC').replace(/[,¥円\s]/g, '').replace(/^[−ー]/, '-');
  return s && /^-?\d+(\.\d+)?$/.test(s) ? Math.round(Number(s)) : NaN;
}

// 入金予定の「いつ」の表示
function incomeScheduleText(x) {
  if (x.cycle === 'once') return validDate(x.date) ? dateLabel(x.date) : '日付未設定';
  const shift = INCOME_SHIFTS[x.shift] && x.shift !== 'none' ? `（土日は${INCOME_SHIFTS[x.shift]}）` : '';
  return `毎月${dayLabel(Number(x.day) || 31)}${shift}`;
}

// 土日なら、前（または次）の平日にずらす。祝日は見ない
function shiftWeekend(y, m, d, shift) {
  const dt = new Date(y, m - 1, d);
  if (shift === 'before') while ([0, 6].includes(dt.getDay())) dt.setDate(dt.getDate() - 1);
  else if (shift === 'after') while ([0, 6].includes(dt.getDay())) dt.setDate(dt.getDate() + 1);
  return ymdStr(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}

// 入金予定が from より後〜 to まで（日付の文字列）に入る日の一覧
function incomeDates(x, from, to) {
  if (x.cycle === 'once') return validDate(x.date) && x.date > from && x.date <= to ? [x.date] : [];
  const out = [];
  // 土日をずらすと前後の月にはみ出すことがあるので、1か月広めに見る
  for (let i = dateIndex(from) - 1; i <= dateIndex(to) + 1; i++) {
    const y = ymYear(i), m = ymMonth(i);
    const d = Math.min(Number(x.day) || 31, daysInMonth(y, m));
    const date = shiftWeekend(y, m, d, x.shift || 'none');
    if (date > from && date <= to) out.push(date);
  }
  return out;
}

// その口座から from より後〜 to までに出ていく予定（口座引き落としの支出と、カードの引き落とし）
// カードは引き落とし日ごとに1件にまとめる。不定期の積み立ては実際には出ていかないので入れない。
function debitEvents(accountId, from, to) {
  const fi = dateIndex(from), ti = dateIndex(to);
  const events = [];
  const byCard = new Map();
  for (const [idx, slot] of monthlyDebits(fi, ti)) {
    const y = ymYear(idx), m = ymMonth(idx), last = daysInMonth(y, m);
    for (const it of slot.items) {
      if (it.reserve) continue;
      const cost = it.cost;
      let day = 0, c = null;
      if (cost.method === 'bankDebit') {
        if (cost.accountId !== accountId) continue;
        day = Number(cost.paymentDay) || 0;
      } else if (cost.method === 'creditCard') {
        c = card(cost.cardId);
        if (!c || c.accountId !== accountId) continue;
        day = Number(c.paymentDay) || 0;
      } else continue;
      const date = ymdStr(y, m, day ? Math.min(day, last) : last); // 日付未設定はその月の末日に置く
      if (date <= from || date > to) continue;
      const est = !!(it.spread || it.prev);
      if (c) {
        const key = `${c.id}|${date}`;
        let ev = byCard.get(key);
        if (!ev) {
          ev = { date, kind: 'out', name: `${c.name} 引き落とし`, lo: 0, hi: 0, card: c, count: 0, est: false, noDay: !day };
          byCard.set(key, ev);
          events.push(ev);
        }
        ev.lo += it.lo; ev.hi += it.hi; ev.count++; ev.est = ev.est || est;
      } else {
        events.push({ date, kind: 'out', name: cost.name, lo: it.lo, hi: it.hi, cost, est, noDay: !day });
      }
    }
  }
  return events;
}

// 口座の残高の見込み。最新の記録から、入金予定を足し、引き落とし予定を引いていく。
// 記録した日の入出金は、記録した残高に入っているものとする。同じ日は入金を先に数える。
function balanceProjection(accountId, to) {
  const snap = latestBalance(accountId);
  if (!snap) return null;
  const events = [];
  for (const x of db.incomes) {
    if (x.accountId !== accountId) continue;
    for (const date of incomeDates(x, snap.date, to)) events.push({ date, kind: 'in', name: x.name || '入金', lo: Number(x.amount) || 0, hi: Number(x.amount) || 0, income: x });
  }
  events.push(...debitEvents(accountId, snap.date, to));
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === b.kind ? 0 : a.kind === 'in' ? -1 : 1));
  let bal = { lo: Number(snap.amount) || 0, hi: Number(snap.amount) || 0 };
  let min = { ...bal, date: snap.date };
  for (const ev of events) {
    bal = ev.kind === 'in' ? { lo: bal.lo + ev.lo, hi: bal.hi + ev.hi } : { lo: bal.lo - ev.hi, hi: bal.hi - ev.lo };
    ev.after = bal;
    if (bal.lo < min.lo) min = { ...bal, date: ev.date };
  }
  // 日付 d の終わりの時点の残高
  const at = (d) => {
    let r = { lo: Number(snap.amount) || 0, hi: Number(snap.amount) || 0 };
    for (const ev of events) if (ev.date <= d) r = ev.after;
    return r;
  };
  return { snap, events, at, min, end: bal };
}

// 残高の範囲（支出に幅があると幅が出る）。マイナスは赤
function balanceHtml(r) {
  const neg = Math.round(r.lo) < 0;
  return `<span class="${neg ? 'neg' : ''}">${yenRange(r)}</span>`;
}

/* ---------- 残高予想のグラフ（口座ごと・月別の最小〜最大） ---------- */

let balChartAcc = null; // 'all'（合計）か口座の id。null は自動で選ぶ
let balChartMonths = 3; // 表示する月数（今月から）
let balChartSel = null; // タップした月
const BAL_CHART_PERIODS = [[1, '1か月'], [3, '3か月'], [6, '6か月'], [12, '1年']];

// 1つ以上の口座の普通預金の見込みをまとめる。at(d) は日付 d の終わりの残高（口座の合計）
function balanceSeries(projections) {
  const events = [];
  for (const { a, p } of projections) for (const ev of p.events) events.push({ ...ev, acc: a });
  events.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.kind === y.kind ? 0 : x.kind === 'in' ? -1 : 1));
  const at = (d) => projections.reduce((t, { p }) => addRange(t, p.at(d)), { lo: 0, hi: 0 });
  return { events, at };
}

// 月ごとの残高の最小・最大（今月は今日から）。日の終わりの残高で比べる
function balanceMonths(series, from, to, today) {
  const out = new Map();
  for (let i = from; i <= to; i++) {
    const y = ymYear(i), m = ymMonth(i);
    const first = ymdStr(y, m, 1), last = ymdStr(y, m, daysInMonth(y, m));
    const start = today > first ? today : first;
    const evs = series.events.filter((ev) => ev.date >= start && ev.date <= last);
    const dates = [start, ...new Set(evs.map((ev) => ev.date))];
    let min = null, max = null;
    for (const d of dates) {
      const r = series.at(d);
      if (!min || r.lo < min.lo) min = { ...r, date: d };
      if (!max || r.hi > max.hi) max = { ...r, date: d };
    }
    out.set(i, { min, max, end: series.at(last), events: evs.filter((ev) => ev.date > start || start === first) });
  }
  return out;
}

const signedShortYen = (v) => (v < 0 ? `−${shortYen(-v)}` : shortYen(v));

function balanceChartHtml(accounts) {
  const today = todayStr();
  const now = nowIndex();
  const to = now + 11;
  const horizon = ymdStr(ymYear(to), ymMonth(to), daysInMonth(ymYear(to), ymMonth(to)));
  const withRec = accounts.map((a) => ({ a, p: balanceProjection(a.id, horizon) })).filter((x) => x.p);
  if (!withRec.length) return '';
  if (balChartAcc !== 'all' && !withRec.some((x) => x.a.id === balChartAcc)) balChartAcc = withRec.length >= 2 ? 'all' : withRec[0].a.id;
  if (balChartAcc === 'all' && withRec.length < 2) balChartAcc = withRec[0].a.id;
  const target = balChartAcc === 'all' ? withRec : withRec.filter((x) => x.a.id === balChartAcc);
  const series = balanceSeries(target);
  const last = now + balChartMonths - 1;
  const months = balanceMonths(series, now, last, today);
  const list = [...months.keys()];
  if (balChartSel === null || balChartSel < now || balChartSel > last) balChartSel = now;

  // 目盛り（マイナスもあり得る）
  const lowV = Math.min(0, ...list.map((i) => months.get(i).min.lo));
  const highV = Math.max(0, ...list.map((i) => months.get(i).max.hi));
  const { step } = niceScale(highV - lowV || 1);
  const yMin = Math.floor(lowV / step) * step;
  const yMax = Math.max(Math.ceil(highV / step) * step, yMin + step);

  const W = 360, H = 210, left = 38, right = 4, top = 10, bottom = 34;
  const plotW = W - left - right, plotH = H - top - bottom;
  const slot = plotW / list.length;
  const barW = Math.min(48, Math.max(6, slot * 0.6));
  const y = (v) => top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

  let svg = `<svg class="chart bal-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="月ごとの残高の最小と最大の棒グラフ">`;
  // 最小〜最大の幅の斜線
  svg += '<defs>' + ['now', 'future', 'neg'].map((k) =>
    `<pattern id="bal-rng-${k}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="rng-bg ${k}" width="4" height="4"/><rect class="rng-line ${k}" width="1.5" height="4"/></pattern>`
  ).join('') + '</defs>';
  for (let v = yMin; v <= yMax + 0.5; v += step) {
    const yy = y(v);
    svg += `<line class="grid" x1="${left}" x2="${W - right}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text class="axis${v < 0 ? ' neg-axis' : ''}" x="${left - 4}" y="${yy + 3}" text-anchor="end">${v === 0 ? '0' : signedShortYen(v)}</text>`;
  }
  list.forEach((i, n) => {
    const d = months.get(i);
    const x = left + n * slot + (slot - barW) / 2;
    const cls = i === now ? 'now' : 'future';
    const lo = d.min.lo, hi = d.max.hi;
    // v0〜v1 の四角（高さが 0.5px 未満なら描かない）
    const box = (v0, v1, c) => {
      const ya = y(Math.max(v0, v1)), yb = y(Math.min(v0, v1));
      return yb - ya < 0.5 ? '' : `<rect class="${c}" x="${x}" y="${ya}" width="${barW}" height="${yb - ya}"/>`;
    };
    // 0円〜いちばん少ない残高は濃い色（マイナスなら赤）
    svg += lo >= 0 ? box(0, lo, `bar ${cls}`) : box(0, lo, 'bar negbar');
    // いちばん少ない〜いちばん多い残高は斜線（0円より下の部分は赤い斜線）
    if (hi > lo) {
      if (lo < 0) svg += box(lo, Math.min(hi, 0), 'bal-rng neg');
      if (hi > 0) svg += box(Math.max(lo, 0), hi, `bal-rng ${cls}`);
    }
    // 残高が0円ちょうどで動かないときも、月が分かるように細い線を引く
    if (Math.abs(y(lo) - y(0)) < 0.5 && Math.abs(y(hi) - y(0)) < 0.5) svg += `<rect class="bar ${cls}" x="${x}" y="${y(0) - 1}" width="${barW}" height="2"/>`;
    if (i === balChartSel) svg += `<path class="marker" d="M${x + barW / 2 - 4},${H - bottom + 6} h8 l-4,-5 z"/>`;
    const m = ymMonth(i);
    const every = list.length <= 6 || n % 2 === 0 || i === balChartSel || m === 1;
    const cx = left + n * slot + slot / 2;
    if (every) svg += `<text class="axis${i === now ? ' now-label' : ''}" x="${cx}" y="${H - bottom + 17}" text-anchor="middle">${m}月</text>`;
    // 年は左端と1月の下に出す（左端のすぐ右が1月なら左端には出さない）
    if (m === 1 || (n === 0 && !(list.length > 1 && m === 12))) svg += `<text class="axis" x="${cx}" y="${H - 3}" text-anchor="middle">${ymYear(i)}</text>`;
    svg += `<rect class="hit" data-action="bal-select-month" data-idx="${i}" x="${left + n * slot}" y="${top}" width="${slot}" height="${plotH + 22}"><title>${ymLabel(i)} 最小 ${yen(lo)} ・ 最大 ${yen(hi)}</title></rect>`;
  });
  if (yMin < 0) svg += `<line class="baseline zero" x1="${left}" x2="${W - right}" y1="${y(0)}" y2="${y(0)}"/>`;
  else svg += `<line class="baseline" x1="${left}" x2="${W - right}" y1="${y(0)}" y2="${y(0)}"/>`;
  svg += '</svg>';

  const accBtn = (id, label) =>
    `<button type="button" class="small-btn${balChartAcc === id ? ' primary' : ''}" data-action="bal-chart-acc" data-acc="${esc(id)}" aria-pressed="${balChartAcc === id}">${label}</button>`;
  const perBtn = ([n, label]) =>
    `<button type="button" class="small-btn${balChartMonths === n ? ' primary' : ''}" data-action="bal-chart-period" data-n="${n}" aria-pressed="${balChartMonths === n}">${label}</button>`;

  const sel = months.get(balChartSel);
  const showAcc = balChartAcc === 'all';
  let html = sectionTitle('残高の見込み（グラフ）', '普通預金');
  html += `<div class="group period-card">
    <div class="period-row bal-acc-row">${withRec.length >= 2 ? accBtn('all', '合計') : ''}${withRec.map(({ a }) => accBtn(a.id, `${markOf(a)}${esc(accountName(a))}`)).join('')}</div>
    <div class="period-row">${BAL_CHART_PERIODS.map(perBtn).join('')}</div>
  </div>`;
  html += `<div class="group chart-card">${svg}
    <div class="legend"><span><i class="sw now"></i>いちばん少ない残高まで</span><span><i class="sw bal-rng"></i>いちばん多い残高までの幅</span>${list.some((i) => months.get(i).min.lo < 0) ? '<span><i class="sw negbar"></i>マイナス（足りない）</span>' : ''}</div>
  </div>`;
  // タップした月の内訳
  html += `<div class="group" style="margin-top:8px">
    <div class="row total"><div class="main">${ymLabel(balChartSel)}の残高${balChartSel === now ? '<div class="meta">今日から月末まで</div>' : ''}</div></div>
    <div class="row child"><div class="main">いちばん少ない<div class="meta">${dateLabel(sel.min.date)}</div></div><div class="right amount">${balanceHtml(sel.min)}</div></div>
    <div class="row child"><div class="main">いちばん多い<div class="meta">${dateLabel(sel.max.date)}</div></div><div class="right amount">${balanceHtml(sel.max)}</div></div>
    <div class="row child"><div class="main">月末</div><div class="right amount">${balanceHtml(sel.end)}</div></div>`;
  if (!sel.events.length) html += '<div class="row muted">この月の入出金の予定はありません</div>';
  for (const ev of sel.events) {
    const notes = [dateLabel(ev.date)];
    if (showAcc) notes.push(`🏦 ${esc(accountName(ev.acc))}`);
    if (ev.noDay) notes.push('日付未設定（月末で計算）');
    if (ev.est) notes.push('推計');
    if (ev.card && ev.count) notes.push(`${ev.count}件`);
    const action = ev.income ? `data-action="edit-income" data-id="${esc(ev.income.id)}"` : ev.card ? `data-action="edit-card" data-id="${esc(ev.card.id)}"` : ev.cost.feeOfCard ? `data-action="edit-card" data-id="${esc(ev.cost.feeOfCard)}" data-from="fee"` : `data-action="edit-cost" data-id="${esc(ev.cost.id)}"`;
    html += `<button class="row child" ${action}>
      <div class="main"><div class="name">${ev.kind === 'in' ? '⬆︎' : '⬇︎'} ${esc(ev.name)}</div><div class="meta${ev.noDay || ev.est ? ' warn' : ''}">${notes.join(' ・ ')}</div></div>
      <div class="right"><div class="amount ${ev.kind === 'in' ? 'pos' : ''}">${ev.kind === 'in' ? '＋' : '−'}${yenRange(ev)}</div>${showAcc ? '' : `<div class="meta">残高 ${balanceHtml(ev.after)}</div>`}</div>
    </button>`;
  }
  html += '</div>';
  return html;
}

function renderBalance() {
  const accounts = sortedAccounts();
  if (!accounts.length) {
    return `<div class="empty"><div class="big">💰</div>銀行口座が登録されていません。<br>「カード・口座」タブで口座を登録すると、残高を記録できます。<div><button type="button" class="primary-btn" data-action="add-account">＋ 銀行口座を追加</button></div></div>`;
  }
  const today = todayStr();
  const now = nowIndex();
  const horizon = ymdStr(ymYear(now + 1), ymMonth(now + 1), daysInMonth(ymYear(now + 1), ymMonth(now + 1))); // 来月末
  let html = balanceChartHtml(accounts);
  let body = '';
  const totals = { ordinary: { lo: 0, hi: 0 }, time: 0, n: 0 };

  for (const a of accounts) {
    const p = balanceProjection(a.id, horizon);
    const tb = latestBalance(a.id, 'time');
    body += sectionTitle(`${markOf(a)}🏦 ${esc(accountName(a))}`);
    body += '<div class="group">';
    if (!p && !tb) {
      body += `<div class="row muted">残高がまだ記録されていません</div>
        <button class="row link" data-action="add-balance" data-account="${esc(a.id)}">＋ 残高を記録</button></div>`;
      continue;
    }
    totals.n++;
    let nowBal = null;
    if (p) {
      nowBal = p.at(today);
      totals.ordinary = addRange(totals.ordinary, nowBal);
      const moved = p.events.some((ev) => ev.date <= today);
      body += `<div class="row total"><div class="main">普通預金（今の見込み）<div class="meta">${moved ? `${dateLabel(p.snap.date)}の ${yen(p.snap.amount)} から計算` : `${dateLabel(p.snap.date)}記録`}</div></div><div class="right amount">${balanceHtml(nowBal)}</div></div>`;
      const nextIn = p.events.find((ev) => ev.kind === 'in' && ev.date > today);
      if (nextIn) {
        const dayBefore = (() => { const [y, m, d] = nextIn.date.split('-').map(Number); const dt = new Date(y, m - 1, d - 1); return ymdStr(dt.getFullYear(), dt.getMonth() + 1, dt.getDate()); })();
        body += `<div class="row child"><div class="main">${esc(nextIn.name)}の前日<div class="meta">${dateLabel(dayBefore)}</div></div><div class="right amount">${balanceHtml(p.at(dayBefore))}</div></div>`;
        body += `<div class="row child"><div class="main">${esc(nextIn.name)}の入金後<div class="meta">${dateLabel(nextIn.date)} ＋${yen(nextIn.lo)}</div></div><div class="right amount">${balanceHtml(p.at(nextIn.date))}</div></div>`;
      }
      body += `<div class="row child"><div class="main">来月末<div class="meta">${dateLabel(horizon)}</div></div><div class="right amount">${balanceHtml(p.end)}</div></div>`;
      if (Math.round(p.min.lo) < 0) {
        body += `<div class="row"><div class="main"><div class="meta danger">⚠️ ${dateLabel(p.min.date)}に普通預金が足りなくなる見込みです（${yen(p.min.lo)}）</div></div></div>`;
      }
      const upcoming = p.events.filter((ev) => ev.date > today);
      if (upcoming.length) {
        body += `<details><summary class="row"><span class="chev">›</span><div class="main">これからの入出金<div class="meta">来月末まで ${upcoming.length}件</div></div></summary>
          ${upcoming.map((ev) => {
            const notes = [dateLabel(ev.date)];
            if (ev.noDay) notes.push('日付未設定（月末で計算）');
            if (ev.est) notes.push('推計');
            if (ev.card && ev.count) notes.push(`${ev.count}件`);
            const action = ev.income ? `data-action="edit-income" data-id="${esc(ev.income.id)}"` : ev.card ? `data-action="edit-card" data-id="${esc(ev.card.id)}"` : ev.cost.feeOfCard ? `data-action="edit-card" data-id="${esc(ev.cost.feeOfCard)}" data-from="fee"` : `data-action="edit-cost" data-id="${esc(ev.cost.id)}"`;
            return `<button class="row child" ${action}>
              <div class="main"><div class="name">${ev.kind === 'in' ? '⬆︎' : '⬇︎'} ${esc(ev.name)}</div><div class="meta${ev.noDay || ev.est ? ' warn' : ''}">${notes.join(' ・ ')}</div></div>
              <div class="right"><div class="amount ${ev.kind === 'in' ? 'pos' : ''}">${ev.kind === 'in' ? '＋' : '−'}${yenRange(ev)}</div><div class="meta">残高 ${balanceHtml(ev.after)}</div></div>
            </button>`;
          }).join('')}
        </details>`;
      }
    } else {
      body += `<div class="row muted">普通預金はまだ記録されていません</div>`;
    }
    if (tb) {
      totals.time += Number(tb.amount) || 0;
      body += `<div class="row total"><div class="main">定期預金<div class="meta">${dateLabel(tb.date)}記録${tb.note ? ` ・ ${esc(tb.note)}` : ''}</div></div><div class="right amount">${yen(tb.amount)}</div></div>`;
    }
    if (nowBal && tb) {
      body += `<div class="row"><div class="main">この口座の合計</div><div class="right amount">${balanceHtml(addRange(nowBal, { lo: Number(tb.amount) || 0, hi: Number(tb.amount) || 0 }))}</div></div>`;
    }
    body += `<button class="row link" data-action="add-balance" data-account="${esc(a.id)}">＋ 残高を記録</button></div>`;
  }
  // 口座が2つ以上あるか、定期預金があるときは、いちばん上に合計を出す
  if (totals.n >= 2 || totals.time) {
    const all = addRange(totals.ordinary, { lo: totals.time, hi: totals.time });
    html += `<div class="group">
      <div class="row total"><div class="main">預金の合計<div class="meta">普通預金は今の見込み</div></div><div class="right amount">${balanceHtml(all)}</div></div>
      <div class="row child"><div class="main">普通預金</div><div class="right amount">${balanceHtml(totals.ordinary)}</div></div>
      <div class="row child"><div class="main">定期預金</div><div class="right amount">${yen(totals.time)}</div></div>
    </div>`;
  }
  html += body;
  html += `<p class="footnote">普通預金は、最新の記録から、入金予定を足し、この口座から引き落とされる支出（口座引き落とし・カードの引き落とし）を引いて計算しています。定期預金は記録した額をそのまま表示します。記録した日の入出金は、記録した残高に入っているものとしています。金額に幅がある支出があると、残高も幅で表示します。</p>`;

  // 入金予定
  const incomes = sortedIncomes();
  html += sectionTitle('入金予定');
  html += '<div class="group">';
  if (!incomes.length) html += '<div class="row muted">入金予定はありません</div>';
  for (const x of incomes) {
    const a = account(x.accountId);
    const past = x.cycle === 'once' && validDate(x.date) && x.date < today;
    html += `<button class="row${past ? ' inactive' : ''}" data-action="edit-income" data-id="${esc(x.id)}">
      <div class="main"><div class="name">${markOf(x)}${esc(x.name || '入金')}</div><div class="meta${a ? '' : ' warn'}">🏦 ${a ? esc(accountName(a)) : '口座未設定'}</div></div>
      <div class="right"><div class="amount">${yen(Number(x.amount) || 0)}</div><div class="meta">${esc(incomeScheduleText(x))}${past ? ' ・ 済み' : ''}</div></div>
    </button>`;
  }
  html += `<button class="row link" data-action="add-income">＋ 入金予定を追加</button></div>`;

  // 残高の記録
  const records = [...db.balances].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0)));
  if (records.length) {
    const prevOf = (b) => balancesOf(b.accountId, b.kind).find((x) => x.date < b.date || (x.date === b.date && (x.createdAt || 0) < (b.createdAt || 0)));
    const row = (b) => {
      const a = account(b.accountId);
      const prev = prevOf(b);
      const diff = prev ? b.amount - prev.amount : null;
      return `<button class="row" data-action="edit-balance" data-id="${esc(b.id)}">
        <div class="main"><div class="name">${markOf(b)}${dateLabel(b.date)}</div><div class="meta">🏦 ${a ? esc(accountName(a)) : '口座なし'} ・ ${DEPOSIT_KINDS[b.kind] || DEPOSIT_KINDS.ordinary}${b.note ? ` ・ ${esc(b.note)}` : ''}</div></div>
        <div class="right"><div class="amount">${yen(b.amount)}</div>${diff !== null ? `<div class="meta ${diff > 0 ? 'pos' : diff < 0 ? 'neg' : ''}">${diff > 0 ? '＋' : diff < 0 ? '−' : '±'}${yen(Math.abs(diff))}</div>` : ''}</div>
      </button>`;
    };
    html += sectionTitle('残高の記録', `${records.length}件`);
    html += `<div class="group">${records.slice(0, 10).map(row).join('')}`;
    if (records.length > 10) html += `<details><summary class="row link">さらに${records.length - 10}件を表示</summary>${records.slice(10).map(row).join('')}</details>`;
    html += '</div>';
  }
  return html;
}

function openBalanceAddMenu() {
  openSheet({
    title: '追加',
    submitLabel: '',
    body: `
      <div class="group" style="margin-top:16px">
        <button type="button" class="row" data-action="add-balance">🏦 残高を記録（普通預金・定期預金）</button>
        <button type="button" class="row" data-action="add-income">⬆︎ 入金予定を追加</button>
      </div>`,
    onSubmit: () => {},
  });
}

const accountOptions = (selected) => options([['', '選んでください'], ...sortedAccounts().map((a) => [a.id, accountName(a)])], selected);
const dateField = (label, name, value) =>
  `<div class="field"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="date" value="${esc(value)}"></div>`;
const yenField = (label, name, value, placeholder) =>
  `<div class="field"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" inputmode="numeric" autocomplete="off" value="${esc(value)}" placeholder="${esc(placeholder)}"><span class="unit">円</span></div>`;

function openBalanceSheet(b, accountId = '') {
  if (!db.accounts.length) { alert('先に「カード・口座」タブで銀行口座を登録してください。'); return; }
  const x = b || { accountId: accountId || (db.accounts.length === 1 ? db.accounts[0].id : ''), kind: 'ordinary', date: todayStr(), amount: '', note: '' };
  openSheet({
    title: b ? '残高の記録を編集' : '残高を記録',
    body: `
      ${sectionTitle('残高')}
      <div class="group">
        ${selectField('口座', 'accountId', accountOptions(x.accountId))}
        ${selectField('種類', 'kind', options(Object.entries(DEPOSIT_KINDS), x.kind || 'ordinary'))}
        ${dateField('日付', 'date', x.date)}
        ${yenField('残高', 'amount', x.amount === '' ? '' : Number(x.amount).toLocaleString('ja-JP'), '例：352,000')}
      </div>
      <p class="footnote">通帳や銀行のアプリで見た、その日の残高を入れます。普通預金は、その日の入出金がこの残高に入っているものとして見込みを計算します。定期預金は、その口座の定期預金の合計額を入れてください（何本かあっても合計で1件）。</p>
      ${sectionTitle('メモ')}
      <div class="group">${noteField(x.note)}</div>`,
    deleteLabel: 'この記録を削除',
    onDelete: b
      ? () => {
          if (!confirm(`${dateLabel(b.date)}の${DEPOSIT_KINDS[b.kind] || DEPOSIT_KINDS.ordinary}の記録（${yen(b.amount)}）を削除しますか？`)) return false;
          return save(() => { db.balances = db.balances.filter((y) => y.id !== b.id); });
        }
      : null,
    onSubmit: (d) => {
      if (!account(d.accountId)) return fieldError('口座を選んでください', 'accountId');
      if (!validDate(d.date)) return fieldError('日付を入れてください', 'date');
      const amount = parseYen(d.amount);
      if (!Number.isFinite(amount)) return fieldError('残高を数字で入れてください', 'amount');
      return save(() => {
        const target = b || { id: uid(), createdAt: Date.now() };
        Object.assign(target, { accountId: d.accountId, kind: d.kind === 'time' ? 'time' : 'ordinary', date: d.date, amount, note: d.note });
        if (!b) db.balances.push(target);
      });
    },
  });
}

function openIncomeSheet(inc, accountId = '') {
  if (!db.accounts.length) { alert('先に「カード・口座」タブで銀行口座を登録してください。'); return; }
  const x = inc || { name: '給与', accountId: accountId || (db.accounts.length === 1 ? db.accounts[0].id : ''), amount: '', cycle: 'monthly', day: 25, shift: 'before', date: todayStr(), note: '' };
  const days = options(Array.from({ length: 31 }, (_, i) => [i + 1, dayLabel(i + 1)]), Number(x.day) || 31);
  const form = openSheet({
    title: inc ? '入金予定を編集' : '入金予定を追加',
    body: `
      ${sectionTitle('入金')}
      <div class="group">
        ${textField('名前', 'name', x.name, '例：給与・賞与', 'required autocomplete="off"')}
        ${selectField('入金先の口座', 'accountId', accountOptions(x.accountId))}
        ${yenField('金額', 'amount', x.amount === '' ? '' : Number(x.amount).toLocaleString('ja-JP'), '例：280,000')}
      </div>
      ${sectionTitle('いつ')}
      <div class="group">
        ${selectField('くり返し', 'cycle', options([['monthly', '毎月'], ['once', '1回だけ']], x.cycle))}
        <div data-cycle="monthly">
          ${selectField('入金日', 'day', days)}
          ${selectField('土日のとき', 'shift', options(Object.entries(INCOME_SHIFTS), x.shift || 'none'))}
        </div>
        <div data-cycle="once">${dateField('入金日', 'date', validDate(x.date) ? x.date : todayStr())}</div>
      </div>
      <p class="footnote" data-cycle="monthly">給与が25日で、土日なら前の金曜日に振り込まれる場合は「25日」「前の平日」にします。祝日はずらしません。金額が毎月変わるときは、だいたいの手取り額を入れてください。</p>
      ${sectionTitle('メモ')}
      <div class="group">${noteField(x.note)}</div>`,
    deleteLabel: 'この入金予定を削除',
    onDelete: inc
      ? () => {
          if (!confirm(`入金予定「${inc.name || '入金'}」を削除しますか？`)) return false;
          return save(() => { db.incomes = db.incomes.filter((y) => y.id !== inc.id); });
        }
      : null,
    onSubmit: (d) => {
      const name = d.name.trim();
      if (!name) return fieldError('名前を入れてください', 'name');
      if (!account(d.accountId)) return fieldError('入金先の口座を選んでください', 'accountId');
      const amount = parseYen(d.amount);
      if (!Number.isFinite(amount) || amount <= 0) return fieldError('金額を数字で入れてください', 'amount');
      const once = d.cycle === 'once';
      if (once && !validDate(d.date)) return fieldError('入金日を入れてください', 'date');
      return save(() => {
        const target = inc || { id: uid(), createdAt: Date.now() };
        Object.assign(target, {
          name, accountId: d.accountId, amount, cycle: once ? 'once' : 'monthly',
          day: once ? 0 : Number(d.day) || 31, shift: once ? 'none' : (INCOME_SHIFTS[d.shift] ? d.shift : 'none'),
          date: once ? d.date : '', note: d.note,
        });
        if (!inc) db.incomes.push(target);
      });
    },
  });
  const update = () => {
    const c = form.elements.cycle.value;
    form.querySelectorAll('[data-cycle]').forEach((el) => { el.hidden = el.dataset.cycle !== c; });
  };
  form.elements.cycle.addEventListener('change', update);
  update();
}

/* ---------- 月別の支出（グラフ） ---------- */

// 支出が「支払いが発生する月」に、いくら発生するか。
// 支払月が決まらないもの（未設定）は、月あたりに換算して毎月に入れる（spread: true）。
function chargesInMonth(cost, idx) {
  if (!cost.active || !inPeriod(cost, idx) || isExcluded(cost)) return null;
  if (isReserve(cost)) return { ...reserveRange(cost), spread: false, reserve: true };
  const r = amountRange(cost, idx);
  const m = ymMonth(idx);
  const pm = Number(cost.paymentMonth) || 0;
  const spread = () => ({ ...scale(r, 1 / months(cost)), spread: true });
  switch (cost.cycle) {
    case 'monthly':
      return { ...r, spread: false };
    case 'bimonthly':
    case 'quarterly':
    case 'semiannual': {
      if (!pm) return spread();
      const step = CYCLES[cost.cycle].months;
      return (((m - pm) % step) + step) % step === 0 ? { ...r, spread: false } : null;
    }
    case 'yearly':
      if (!pm) return spread();
      return m === pm ? { ...r, spread: false } : null;
    case 'multiyear': {
      const years = Number(cost.years) || 1;
      const ny = Number(cost.nextYear) || 0;
      if (!pm || !ny) return spread();
      const diff = ymYear(idx) - ny;
      if (m !== pm || ((diff % years) + years) % years !== 0) return null;
      // 「次回」より前の回は、登録内容から逆算した前回分（開始年月が無いときだけ入る）
      return { ...r, spread: false, prev: diff < 0 };
    }
    default:
      return { ...r, spread: false };
  }
}

// カード払いの場合、何か月後に銀行から引き落とされるか
function debitShift(cost) {
  if (cost.method !== 'creditCard' || cost.feeOfCard) return 0; // 年会費は「引き落とし月」で登録済み
  const c = card(cost.cardId);
  if (!c) return 0;
  const day = Number(cost.paymentDay) || 0;
  const closing = Number(c.closingDay) || 0;
  const closeShift = day && closing && day > closing ? 1 : 0; // 締め日を過ぎたら翌月の締め
  return closeShift + (Number(c.payCycle) === 2 ? 2 : 1);
}

// from〜to の各月に銀行から出ていく金額と内訳
function monthlyDebits(from, to) {
  const result = new Map();
  // estLo: 月割り・積立・前回分（推計）の分。グラフで薄く表示する
  for (let i = from; i <= to; i++) result.set(i, { lo: 0, hi: 0, estLo: 0, items: [], byPid: {} });
  const all = sortedCosts().concat(feeCosts());
  for (const cost of all) {
    const shift = debitShift(cost);
    for (let i = from - shift; i <= to - shift; i++) {
      const ch = chargesInMonth(cost, i);
      if (!ch || (ch.lo === 0 && ch.hi === 0)) continue;
      const slot = result.get(i + shift);
      slot.lo += ch.lo;
      slot.hi += ch.hi;
      if (ch.spread || ch.reserve || ch.prev) slot.estLo += ch.lo;
      if (cost._pid) slot.byPid[cost._pid] = (slot.byPid[cost._pid] || 0) + ch.lo;
      slot.items.push({ cost, lo: ch.lo, hi: ch.hi, spread: ch.spread, reserve: ch.reserve, prev: ch.prev, usedIn: shift ? i : null });
    }
  }
  return result;
}

let selectedMonth = null;
// グラフの表示期間（null は全期間）。chartView は表示中、chartDraft はプルダウン・ドラッグで選び中の期間
let chartView = null;
let chartDraft = null;
const CHART_BACK = 12; // 全期間は1年前〜1年先
const CHART_AHEAD = 12;
const chartFull = () => ({ from: nowIndex() - CHART_BACK, to: nowIndex() + CHART_AHEAD });
// 全期間の中に収めた表示期間
function currentChartView() {
  const full = chartFull();
  if (!chartView) return full;
  const from = Math.max(full.from, Math.min(full.to, chartView.from));
  const to = Math.max(from, Math.min(full.to, chartView.to));
  return { from, to };
}
const isFullView = (v) => {
  const full = chartFull();
  return v.from === full.from && v.to === full.to;
};
// ドラッグ中に使う、表示中のグラフの寸法
let chartGeom = null;

// 目盛りがきりのよい数（1・2・2.5・5 × 10^n）になるように、間隔と上限を決める
function niceScale(v, ticks = 4) {
  if (v <= 0) return { max: 10000, step: 2500 };
  const raw = v / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * pow).find((x) => x >= raw);
  return { max: step * Math.ceil(v / step), step };
}

const shortYen = (v) => (v >= 10000 ? `${Math.round((v / 10000) * 10) / 10}万` : `${Math.round(v).toLocaleString('ja-JP')}`);

/* ---------- 1か月のカテゴリー別円グラフ ---------- */

// 円グラフの色（多い順に使う。「その他」は灰色）
const PIE_COLORS = ['#2f7ed8', '#e8743b', '#19a979', '#d64e8a', '#9b6bd1', '#c9a400', '#13a4b4', '#8c6d4f'];
const PIE_OTHER = '#9a9aa0';

// 1か月の内訳を、カテゴリーごとにまとめる（支出一覧と同じまとめ方）
function categoryShares(items) {
  const combined = isCombined();
  const map = new Map();
  for (const it of items) {
    let key, label;
    const cat = it.cost.feeOfCard ? null : category(it.cost.categoryId);
    if (it.cost.feeOfCard) [key, label] = ['fee', '💳 カード年会費'];
    else if (!cat) [key, label] = ['none', '❔ 未分類'];
    else [key, label] = [combined ? 'n:' + trimmed(cat.name) : cat.id, `${cat.icon || ''} ${cat.name}`.trim()];
    if (!map.has(key)) map.set(key, { label, lo: 0, hi: 0 });
    const g = map.get(key);
    g.lo += it.lo;
    g.hi += it.hi;
  }
  // 金額に幅があるときは、下限と上限の真ん中で割合を出す
  let list = [...map.values()].map((g) => ({ ...g, value: (g.lo + g.hi) / 2 })).filter((g) => g.value > 0);
  list.sort((a, b) => b.value - a.value);
  list.forEach((g, k) => (g.color = PIE_COLORS[k % PIE_COLORS.length]));
  if (list.length > PIE_COLORS.length) {
    const rest = list.slice(PIE_COLORS.length);
    list = list.slice(0, PIE_COLORS.length);
    list.push({
      label: `その他（${rest.length}件）`,
      lo: rest.reduce((s, g) => s + g.lo, 0),
      hi: rest.reduce((s, g) => s + g.hi, 0),
      value: rest.reduce((s, g) => s + g.value, 0),
      color: PIE_OTHER,
    });
  }
  return list;
}

// ドーナツ型の円グラフと凡例。big: 期間を1か月にしたとき（棒グラフの代わり）
function pieHtml(items, total, big) {
  const shares = categoryShares(items);
  if (!shares.length) return '';
  const sum = shares.reduce((s, g) => s + g.value, 0);
  const S = 200, c = S / 2, R = 92, r = 58;
  const pt = (rad, a) => `${(c + rad * Math.sin(a)).toFixed(2)},${(c - rad * Math.cos(a)).toFixed(2)}`;
  let svg = `<svg class="pie${big ? ' big' : ''}" viewBox="0 0 ${S} ${S}" role="img" aria-label="カテゴリー別の割合の円グラフ">`;
  if (shares.length === 1) {
    svg += `<circle cx="${c}" cy="${c}" r="${(R + r) / 2}" fill="none" stroke="${shares[0].color}" stroke-width="${R - r}"/>`;
  } else {
    let a0 = 0;
    for (const g of shares) {
      const a1 = a0 + (g.value / sum) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      svg += `<path class="slice" style="fill:${g.color}" d="M${pt(R, a0)} A${R},${R} 0 ${large} 1 ${pt(R, a1)} L${pt(r, a1)} A${r},${r} 0 ${large} 0 ${pt(r, a0)} Z"><title>${esc(g.label)} ${Math.round((g.value / sum) * 100)}%</title></path>`;
      a0 = a1;
    }
  }
  const lines = yenRange(total).split('〜');
  svg += `<text class="pie-label" x="${c}" y="${c - (lines.length > 1 ? 14 : 4)}" text-anchor="middle">合計</text>`;
  lines.forEach((t, k) => {
    svg += `<text class="pie-total" x="${c}" y="${c + 14 + k * 18}" text-anchor="middle">${esc(k ? '〜' + t : t)}</text>`;
  });
  svg += '</svg>';
  const pct = (v) => {
    const p = (v / sum) * 100;
    return p > 0 && p < 1 ? '1%未満' : `${Math.round(p)}%`;
  };
  const legend = shares
    .map(
      (g) => `<div class="pie-item"><i class="sw" style="background:${g.color}"></i><span class="pie-name">${esc(g.label)}</span><span class="pie-pct">${pct(g.value)}</span><span class="pie-amt">${yenRange(g)}</span></div>`
    )
    .join('');
  return `<div class="pie-wrap${big ? ' big' : ''}">${svg}<div class="pie-legend">${legend}</div></div>`;
}

function renderChart() {
  const combined = isCombined();
  const now = nowIndex();
  const full = chartFull();
  const view = currentChartView();
  const { from, to } = view;
  const narrowed = !isFullView(view);
  const single = from === to; // 期間を1か月にしたときは、棒グラフの代わりに円グラフ
  if (selectedMonth === null || selectedMonth < from || selectedMonth > to) selectedMonth = now >= from && now <= to ? now : from;
  if (!chartDraft) chartDraft = { ...view };
  // 全期間とまとめて計算し、表示する月だけを取り出す（過去・これから12か月の合計に使う）
  const allData = monthlyDebits(full.from, full.to);
  const data = new Map([...allData].filter(([i]) => i >= from && i <= to));
  const monthList = [...data.keys()];
  const { max, step } = niceScale(Math.max(...monthList.map((i) => data.get(i).hi)));

  // SVG の寸法
  const W = 360, H = 220, left = 34, right = 4, top = 10, bottom = 34;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const slot = plotW / monthList.length;
  const barW = Math.max(4, slot - 2); // 棒の間は 2px あける
  const y = (v) => top + plotH - (v / max) * plotH;
  chartGeom = single ? null : { W, left, slot, from, count: monthList.length };
  const everyMonth = monthList.length <= 13;

  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="月別の引き落とし額の棒グラフ">`;
  // 推計分のしま模様（今月・これから・過去の色ごと）
  svg += '<defs>' + ['now', 'future', 'past'].map((k) =>
    `<pattern id="est-${k}" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="est-bg ${k}" width="4" height="4"/><rect class="est-line ${k}" width="2" height="4"/></pattern>`
  ).join('') + '</defs>';
  // ドラッグやプルダウンで選び中の期間の帯（表示中の期間と同じときは出さない）
  svg += `<rect class="sel-band" x="0" y="${top}" width="0" height="${plotH}" rx="3" visibility="hidden"/>`;
  for (let v = 0; v <= max + 0.5; v += step) {
    const yy = y(v);
    svg += `<line class="grid" x1="${left}" x2="${W - right}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text class="axis" x="${left - 4}" y="${yy + 3}" text-anchor="end">${v === 0 ? '0' : shortYen(v)}</text>`;
  }
  monthList.forEach((i, n) => {
    const d = data.get(i);
    const x = left + n * slot + (slot - barW) / 2;
    const cls = i < now ? 'past' : i === now ? 'now' : 'future';
    const r = Math.min(4, barW / 2);
    // round: false のときは角を丸めない（上に別の棒を重ねるとき）
    const bar = (v0, v1, extra, round = true) => {
      const y0 = y(v0), y1 = y(v1);
      const h = y0 - y1;
      if (h <= 0.5) return '';
      const rr = round ? Math.min(r, h) : 0;
      // 上の角だけ丸めた棒
      return `<path class="bar ${cls}${extra}" d="M${x},${y0} V${y1 + rr} Q${x},${y1} ${x + rr},${y1} H${x + barW - rr} Q${x + barW},${y1} ${x + barW},${y1 + rr} V${y0} Z"/>`;
    };
    if (combined) {
      // ユーザーの色で積み上げる（金額の幅は一番上に）
      let acc = 0;
      const pids = combinedPids().filter((pid) => d.byPid[pid] > 0);
      pids.forEach((pid, k) => {
        const v = d.byPid[pid];
        const y0 = y(acc), y1 = y(acc + v);
        acc += v;
        if (y0 - y1 <= 0.5) return;
        const top = k === pids.length - 1 && d.hi <= d.lo;
        const rr = top ? Math.min(r, y0 - y1) : 0;
        svg += `<path class="ubar ${cls}" style="fill:${userColor(pid)}" d="M${x},${y0} V${y1 + rr} Q${x},${y1} ${x + rr},${y1} H${x + barW - rr} Q${x + barW},${y1} ${x + barW},${y1 + rr} V${y0} Z"/>`;
      });
      if (d.hi > d.lo) {
        const gap = d.lo > 0 ? (2 * max) / plotH : 0;
        svg += bar(d.lo + gap, d.hi, ' range');
      }
    } else {
      // 予定どおりの額の上に、月割り・積立などの推計分をしま模様で重ねる
      const fixed = d.lo - d.estLo;
      if (d.estLo > 0) {
        svg += bar(0, fixed, '', false);
        svg += bar(fixed, d.lo, ' est', true);
      } else {
        svg += bar(0, d.lo, '');
      }
      if (d.hi > d.lo) {
        const gap = d.lo > 0 ? (2 * max) / plotH : 0; // 2px のすき間
        svg += bar(d.lo + gap, d.hi, ' range');
      }
    }
    if (i === selectedMonth) {
      svg += `<path class="marker" d="M${x + barW / 2 - 4},${H - bottom + 6} h8 l-4,-5 z"/>`;
    }
    const m = ymMonth(i);
    if (m === 1 || n === 0 || i === now) {
      // 左端の年は、すぐ右に1月の年ラベルが来るときは重なるので出さない
      const label = m === 1 || (n === 0 && m <= 10) ? `${ymYear(i)}` : '';
      if (label) svg += `<text class="axis" x="${x + barW / 2}" y="${H - 4}" text-anchor="${n === 0 ? 'start' : 'middle'}">${label}</text>`;
    }
    if (everyMonth || m % 3 === 1 || i === now) {
      svg += `<text class="axis${i === now ? ' now-label' : ''}" x="${x + barW / 2}" y="${H - bottom + 18}" text-anchor="middle">${m}</text>`;
    }
    // タップしやすいように、棒より広い透明の当たり判定
    svg += `<rect class="hit" data-action="select-month" data-idx="${i}" x="${left + n * slot}" y="${top}" width="${slot}" height="${plotH + 24}"><title>${ymLabel(i)} ${yenRange(d)}</title></rect>`;
  });
  svg += `<line class="baseline" x1="${left}" x2="${W - right}" y1="${y(0)}" y2="${y(0)}"/>`;
  svg += '</svg>';

  const sumOf = (a, b) => {
    let t = { lo: 0, hi: 0 };
    for (let i = a; i <= b; i++) t = addRange(t, allData.get(i));
    return t;
  };
  const monthOptions = (selected) => {
    let o = '';
    for (let i = full.from; i <= full.to; i++) o += `<option value="${i}"${i === selected ? ' selected' : ''}>${ymLabel(i)}</option>`;
    return o;
  };
  const sel = data.get(selectedMonth);
  const items = [...sel.items].sort((a, b) => b.hi - a.hi);

  let html = `
    <div class="group period-card">
      <div class="period-row">
        <select id="period-from" aria-label="表示期間の開始">${monthOptions(chartDraft.from)}</select>
        <span class="meta">〜</span>
        <select id="period-to" aria-label="表示期間の終了">${monthOptions(chartDraft.to)}</select>
      </div>
      <div class="period-row">
        <button type="button" class="small-btn primary" data-action="period-apply">この期間を表示</button>
        <button type="button" class="small-btn" data-action="period-reset"${narrowed ? '' : ' disabled'}>全期間に戻す</button>
      </div>
    </div>
    ${single ? `<div class="group chart-card">${pieHtml(sel.items, sel, true) || '<div class="row muted">この月の引き落としはありません</div>'}</div>` : `<div class="group chart-card">
      ${svg}
      <div class="legend">
        ${
          combined
            ? combinedPids().map((pid) => `<span><i class="sw" style="background:${userColor(pid)}"></i>${esc(profile(pid).name)}</span>`).join('') +
              '<span>濃い色が今月</span>'
            : `<span><i class="sw now"></i>今月</span>
        <span><i class="sw future"></i>これから</span>
        <span><i class="sw past"></i>過去</span>`
        }
        ${combined ? '' : '<span><i class="sw est"></i>月割り・積立など（推計）</span>'}
        <span><i class="sw range"></i>金額の幅</span>
      </div>
    </div>`}
    <details class="chart-help" id="chart-help"${chartHelpOpen() ? ' open' : ''}>
    <summary class="footnote help-summary"><span class="chev">›</span> ℹ️ グラフの見方</summary>
    <p class="footnote">カード払いは、締め日と支払いサイクルから計算した「銀行から引き落とされる月」で表示しています。過去の月も今の登録内容から計算した推計です（停止・削除した支出は過去の月にも入りません）。開始年月が無い数年ごとの支払いは、「次回」から逆算した前回分も入ります。棒をタップすると内訳が出ます。グラフを横になぞると期間を選べます（「この期間を表示」を押すと切り替わります）。${single ? '期間を1か月にすると、カテゴリー別の割合を円グラフで表示します（金額に幅がある支出は、下限と上限の真ん中の額で割合を出しています）。' : '内訳の円グラフの割合は、金額に幅がある支出は下限と上限の真ん中の額で出しています。'}</p>
    </details>
    <div class="group" style="margin-top:12px">
      ${narrowed ? `<div class="row"><div class="main">表示期間の合計<div class="meta">${ymLabel(from)}〜${ymLabel(to)}</div></div><div class="right amount">${yenRange(sumOf(from, to))}</div></div>` : ''}
      <div class="row"><div class="main">過去12か月の合計</div><div class="right amount">${yenRange(sumOf(now - 12, now - 1))}</div></div>
      <div class="row"><div class="main">これから12か月の合計</div><div class="right amount">${yenRange(sumOf(now, now + 11))}</div></div>
    </div>`;

  html += sectionTitle(`${ymLabel(selectedMonth)}の引き落とし${selectedMonth < now ? '（推計）' : ''}`, yenRange(sel));
  if (!single && items.length) html += `<div class="group chart-card">${pieHtml(sel.items, sel, false)}</div>`;
  html += `<div class="group"${!single && items.length ? ' style="margin-top:8px"' : ''}>`;
  if (!items.length) html += '<div class="row muted">この月の引き落としはありません</div>';
  for (const it of items) {
    const notes = [esc(paymentSummary(it.cost))];
    if (it.usedIn !== null) notes.push(`${ymMonth(it.usedIn)}月利用分`);
    if (it.spread) notes.push('支払月未設定（月割り）');
    if (it.reserve) notes.push('不定期・毎月積立');
    if (it.prev) notes.push('前回分（推計）');
    html += `
      <button class="row" data-action="${it.cost.feeOfCard ? 'edit-card' : 'edit-cost'}" data-id="${esc(it.cost.feeOfCard || it.cost.id)}"${it.cost.feeOfCard ? ' data-from="fee"' : ''}>
        <div class="main">
          <div class="name">${markOf(it.cost)}${esc(it.cost.name)}</div>
          <div class="meta${it.spread || it.prev ? ' warn' : ''}">${methodIcon(it.cost)} ${notes.join(' ・ ')}</div>
        </div>
        <div class="right amount">${yenRange(it)}</div>
      </button>`;
  }
  html += '</div>';
  return html;
}

/* ---------- グラフの説明（折りたたみ） ---------- */

// 開いているか閉じているかを、この端末に覚えておく（最初は閉じておく）
const CHART_HELP_KEY = 'kakei-chart-help-open';
function chartHelpOpen() {
  try { return localStorage.getItem(CHART_HELP_KEY) === '1'; } catch { return false; }
}
// toggle イベントは親へ伝わらないので、capture で受け取る
document.addEventListener('toggle', (e) => {
  if (e.target.id !== 'chart-help') return;
  try { localStorage.setItem(CHART_HELP_KEY, e.target.open ? '1' : '0'); } catch {}
}, true);

/* ---------- グラフの表示期間（プルダウン・ドラッグ） ---------- */

function applyChartDraft() {
  const v = currentChartView();
  let { from, to } = chartDraft || v;
  if (from > to) [from, to] = [to, from];
  chartView = isFullView({ from, to }) ? null : { from, to };
  chartDraft = null;
  render();
}

// 選び中の期間を、グラフの帯とプルダウンに反映する（グラフ自体は変えない）
function updateChartBand() {
  const band = document.querySelector('.chart .sel-band');
  const d = chartDraft;
  if (!d) return;
  const a = Math.min(d.from, d.to), b = Math.max(d.from, d.to);
  const fs = document.getElementById('period-from');
  const ts = document.getElementById('period-to');
  if (fs) fs.value = String(d.from);
  if (ts) ts.value = String(d.to);
  if (!band || !chartGeom) return;
  const v = currentChartView();
  const g = chartGeom;
  const s = Math.max(a, g.from), e = Math.min(b, g.from + g.count - 1);
  if ((a === v.from && b === v.to) || s > e) { band.setAttribute('visibility', 'hidden'); return; }
  band.setAttribute('x', g.left + (s - g.from) * g.slot);
  band.setAttribute('width', (e - s + 1) * g.slot);
  band.setAttribute('visibility', 'visible');
}

// 指の位置（画面座標）から、その位置の月（通し番号）を求める
function chartMonthAt(svg, clientX) {
  const g = chartGeom;
  const rect = svg.getBoundingClientRect();
  const x = ((clientX - rect.left) / rect.width) * g.W;
  const n = Math.max(0, Math.min(g.count - 1, Math.floor((x - g.left) / g.slot)));
  return g.from + n;
}

let chartDrag = null; // { id, x, y, start, active, svg }
let chartDragEnded = false;
document.addEventListener('pointerdown', (e) => {
  const svg = e.target.closest && e.target.closest('svg.chart');
  if (!svg || !chartGeom || svg.classList.contains('bal-chart') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  chartDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: chartMonthAt(svg, e.clientX), active: false, svg };
});
document.addEventListener('pointermove', (e) => {
  const d = chartDrag;
  if (!d || e.pointerId !== d.id) return;
  if (!d.active) {
    const dx = Math.abs(e.clientX - d.x), dy = Math.abs(e.clientY - d.y);
    if (dx < 8 || dx < dy) return; // 横に動いたときだけ期間選択にする
    d.active = true;
    try { d.svg.setPointerCapture(e.pointerId); } catch {}
  }
  e.preventDefault();
  const m = chartMonthAt(d.svg, e.clientX);
  chartDraft = { from: Math.min(d.start, m), to: Math.max(d.start, m) };
  updateChartBand();
});
const endChartDrag = (e) => {
  const d = chartDrag;
  if (!d || e.pointerId !== d.id) return;
  chartDrag = null;
  if (d.active) {
    chartDragEnded = true;
    setTimeout(() => (chartDragEnded = false), 400);
  }
};
document.addEventListener('pointerup', endChartDrag);
document.addEventListener('pointercancel', (e) => {
  // スクロールに切り替わったときなど。選び中の帯はそのまま残す
  endChartDrag(e);
});

function renderWallet() {
  let html = '';
  const cards = sortedCards();
  const alerts = cards.map((c) => [c, cardExpiry(c)]).filter(([, e]) => e && e.level !== 'ok');
  if (alerts.length) {
    const expired = alerts.filter(([, e]) => e.level === 'expired').length;
    const soon = alerts.length - expired;
    const head = [expired ? `期限切れのカードが${expired}枚` : '', soon ? `期限が近いカードが${soon}枚` : ''].filter(Boolean).join('、');
    html += `<div class="group expiry-alert">
      <div class="row expiry-head${expired ? ' expired' : ''}">⚠️ ${head}あります</div>
      ${alerts.map(([c, e]) => `<button class="row" data-action="edit-card" data-id="${esc(c.id)}">
        ${cardFaceHtml(c, 'mini')}
        <div class="main"><div class="name">${markOf(c)}${esc(c.name)}</div><div class="meta ${e.level === 'expired' ? 'danger' : 'warn'}">有効期限 ${esc(e.label)} ・ ${e.text}</div></div>
      </button>`).join('')}
    </div>
    <p class="footnote">新しいカードが届いたら、カードを開いて有効期限を更新してください。</p>`;
  }
  html += sectionTitle('クレジットカード');
  html += '<div class="group">';
  if (!cards.length) html += '<div class="row muted">カードが登録されていません</div>';
  for (const c of cards) {
    const a = account(c.accountId);
    const count = db.costs.filter((x) => x.method === 'creditCard' && x.cardId === c.id).length;
    const sub = [c.brand, c.last4 ? `末尾 ${c.last4}` : ''].filter(Boolean).join(' ・ ');
    const exp = cardExpiry(c);
    html += `
      <div class="row wallet-row">
        <button class="wallet-main" data-action="edit-card" data-id="${esc(c.id)}">
          ${cardFaceHtml(c)}
          <div class="main">
            <div class="name">${markOf(c)}${esc(c.name)}${sub ? ` <span class="meta">${esc(sub)}</span>` : ''}</div>
            <div class="meta${a ? '' : ' warn'}">↳ ${a ? esc(accountName(a)) : '引き落とし口座 未設定'}${Number(c.paymentDay) ? ` ・ ${dayLabel(c.paymentDay)}` : ''}</div>
            <div class="meta">支出 ${count}件${exp ? ` ・ <span class="${exp.level === 'expired' ? 'danger' : exp.level === 'soon' ? 'warn' : ''}">有効期限 ${esc(exp.label)}${exp.text ? `（${exp.text}）` : ''}</span>` : ''}</div>
          </div>
        </button>
        ${loginLink(c, 'card')}
      </div>`;
  }
  html += `<button class="row link" data-action="add-card">＋ クレジットカードを追加</button></div>`;

  html += sectionTitle('銀行口座');
  const accounts = sortedAccounts();
  html += '<div class="group">';
  if (!accounts.length) html += '<div class="row muted">銀行口座が登録されていません</div>';
  for (const a of accounts) {
    const cardCount = db.cards.filter((c) => c.accountId === a.id).length;
    const directCount = db.costs.filter((x) => x.method === 'bankDebit' && x.accountId === a.id).length;
    html += `
      <div class="row wallet-row">
        <button class="wallet-main" data-action="edit-account" data-id="${esc(a.id)}">
          <span class="emoji">🏦</span>
          <div class="main">
            <div class="name">${markOf(a)}${esc(accountName(a))} <span class="meta">${ACCOUNT_TYPES[a.type] || ''}</span></div>
            <div class="meta">カード ${cardCount}枚 ・ 直接引き落とし ${directCount}件</div>
            ${Object.entries(DEPOSIT_KINDS).map(([k, label]) => { const b = latestBalance(a.id, k); return b ? `<div class="meta">${label} ${yen(b.amount)}（${dateLabel(b.date)}記録）</div>` : ''; }).join('')}
          </div>
        </button>
        ${loginLink(a, 'account')}
      </div>`;
  }
  html += `<button class="row link" data-action="add-account">＋ 銀行口座を追加</button></div>`;
  if ([...db.cards, ...db.accounts].some((x) => safeLoginUrl(x.loginUrl) || appHref(x))) {
    html += `<p class="footnote">「ログイン」「アプリ」は登録した公式ページやアプリを開くだけです。パスワードはこのアプリに保存されません。ログインはiPhoneのパスキー・パスワード自動入力・Face IDで行ってください。</p>`;
  }
  return html;
}

function renderSettings() {
  const cats = sortedCategories();
  let html = sectionTitle('ユーザーとGoogle連携');
  html += '<div class="group">';
  for (const p of profiles.list) {
    const cur = p.id === profiles.current;
    html += `<button class="row" data-action="edit-profile" data-id="${esc(p.id)}">
      <span class="emoji">${userMark(p.id)}</span>
      <div class="main"><div class="name">${esc(p.name)}${cur ? ' <span class="meta">（表示中）</span>' : ''}</div><div class="meta">${p.google ? `${encConfig(p.id) ? '🔒' : '🔗'} ${esc(p.google.email)}` : 'Google未連携（このiPhoneだけに保存）'}</div></div>
      ${cur && p.google ? `<div class="right meta">${esc(syncStatusText(p.id))}</div>` : ''}
    </button>`;
  }
  html += `<button class="row link" data-action="add-profile">＋ ユーザーを追加</button>`;
  if (profiles.list.length > 1) {
    html += `<button class="row link" data-action="combine-choose">👥 複数のユーザーをまとめて表示</button>`;
    html += `<button class="row link" data-action="transfer">⇄ 支出・カード・口座をユーザー間でコピー・移動</button>`;
  }
  html += '</div>';
  html += `<p class="footnote">ユーザーごとに、支出・カード・口座・カテゴリーなどを別々に保存します。画面左上の名前をタップすると切り替えられます。<br>Googleアカウントと連携すると、変更するたびにそのアカウントのGoogleドライブ（アプリ専用の見えない場所）へ自動で保存します。</p>`;

  html += sectionTitle('カテゴリー');
  html += '<div class="group">';
  cats.forEach((c, i) => {
    const count = db.costs.filter((x) => x.categoryId === c.id).length;
    html += `
      <div class="row">
        <span class="emoji">${esc(c.icon)}</span>
        <button class="main text-btn" style="color:inherit;text-align:left" data-action="edit-category" data-id="${esc(c.id)}">${esc(c.name)} <span class="meta">${count}件</span></button>
        <button class="small-btn" data-action="move-category" data-id="${esc(c.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="上へ">↑</button>
        <button class="small-btn" data-action="move-category" data-id="${esc(c.id)}" data-dir="1" ${i === cats.length - 1 ? 'disabled' : ''} aria-label="下へ">↓</button>
      </div>`;
  });
  html += `<button class="row link" data-action="add-category">＋ カテゴリーを追加</button></div>`;
  html += `<p class="footnote">名前をタップすると編集・削除できます。カテゴリーを削除すると、その支出は「未分類」になります。</p>`;

  html += sectionTitle('アプリ用ショートカット');
  html += '<div class="group">';
  for (const sc of sortedShortcuts()) {
    const n = [...db.cards, ...db.accounts].filter((x) => x.appShortcutId === sc.id).length;
    html += `<button class="row" data-action="edit-shortcut" data-id="${esc(sc.id)}"><span class="emoji">⚡️</span><div class="main">${esc(sc.name)}</div><div class="right meta">${n ? `${n}件で使用` : '未使用'}</div></button>`;
  }
  html += `<button class="row link" data-action="add-shortcut">＋ ショートカット名を追加</button>
    <a class="row link link-row" href="shortcuts://">「ショートカット」アプリを開く</a></div>`;
  html += `<p class="footnote">銀行やカードのアプリを直接開くために使います。<br>1.「ショートカット」アプリで「＋」→「アクションを追加」→「アプリを開く」を選び、銀行やカードのアプリを選んで、名前をつけて保存します。<br>2. ここでその名前を登録します。<br>3.「カード・口座」の編集画面の「アプリ」で選びます。</p>`;

  html += sectionTitle('バックアップ');
  html += `
    <div class="group">
      <button class="row" data-action="export"><div class="main">データを書き出す</div><div class="right meta">JSONファイル</div></button>
      <button class="row" data-action="import"><div class="main">データを読み込む</div><div class="right meta">今のデータは置き換わります</div></button>
      ${brokenEntries().length ? `<button class="row" data-action="broken-data"><div class="main">⚠️ 読めなかったデータ</div><div class="right meta">${brokenEntries().length}件</div></button>` : ''}
    </div>
    <p class="footnote">今のユーザー（${esc(currentProfile().name)}）のデータを書き出し・読み込みします。Googleと連携していないユーザーのデータは、このiPhoneのブラウザの中だけに保存されます。機種変更やSafariのデータ削除に備えて、ときどき書き出してファイルアプリやiCloud Driveに保存しておくと安心です。<br>このiPhoneの中のデータと書き出したファイルは暗号化されません（暗号化されるのはGoogleドライブに保存するデータだけです）。</p>
    <input type="file" id="import-file" accept="application/json,.json" hidden>`;

  html += sectionTitle('このアプリについて');
  html += `<div class="group"><div class="row"><div class="main">バージョン</div><div class="right meta">${APP_VERSION}</div></div></div>`;
  return html;
}

// まとめて表示のときの設定タブ（カテゴリーやバックアップはユーザーごとの表示で行う）
function renderCombinedSettings() {
  const pids = combinedPids();
  let html = sectionTitle('まとめて表示');
  html += `<div class="group">
    <div class="row"><div class="main">${pids.map((pid) => `${userMark(pid)}${esc(profile(pid).name)}`).join('　')}</div></div>
    <button class="row link" data-action="combine-choose">まとめるユーザーを選び直す</button>
  </div>
  <p class="footnote">1人ずつの表示に戻すときは、画面左上の「👥」をタップしてユーザーを選びます。<br>カテゴリー・アプリ用ショートカット・バックアップは、1人ずつの表示に戻してから設定してください。</p>`;
  html += sectionTitle('ユーザーとGoogle連携');
  html += '<div class="group">';
  for (const p of profiles.list) {
    html += `<button class="row" data-action="edit-profile" data-id="${esc(p.id)}">
      <span class="emoji">${userMark(p.id)}</span>
      <div class="main"><div class="name">${esc(p.name)}</div><div class="meta">${p.google ? `${encConfig(p.id) ? '🔒' : '🔗'} ${esc(p.google.email)}` : 'Google未連携（このiPhoneだけに保存）'}</div></div>
      ${p.google ? `<div class="right meta">${esc(syncStatusText(p.id))}</div>` : ''}
    </button>`;
  }
  html += `<button class="row link" data-action="add-profile">＋ ユーザーを追加</button>`;
  html += `<button class="row link" data-action="transfer">⇄ 支出・カード・口座をユーザー間でコピー・移動</button>`;
  html += '</div>';
  html += `<p class="footnote">名前をタップすると、名前・マークの色の変更やGoogle連携ができます。</p>`;
  html += sectionTitle('このアプリについて');
  html += `<div class="group"><div class="row"><div class="main">バージョン</div><div class="right meta">${APP_VERSION}</div></div></div>`;
  return html;
}

/* ---------- シート（編集画面） ---------- */

// 閉じたら、開く前に押したボタンへフォーカスを戻す（描き直されていたら同じボタンを探す）
function restoreSheetFocus() {
  const r = sheetReturn;
  sheetReturn = null;
  if (!r) return;
  setTimeout(() => {
    if (!sheetEl.hidden) return;
    let el = r.el && document.contains(r.el) ? r.el : null;
    if (!el && r.action) {
      el = [...document.querySelectorAll(`[data-action="${CSS.escape(r.action)}"]`)].find((x) => (x.dataset.id || '') === (r.id || '')) || null;
    }
    if (!el && r.tab) el = document.querySelector(`.tabbar [data-tab="${CSS.escape(r.tab)}"]`);
    if (el) el.focus({ preventScroll: true });
  }, 0);
}

// 入力の誤りを、その欄のすぐ下に出して、その欄へ移動する。target は欄の name か要素。戻り値は false。
function fieldError(msg, target) {
  const form = sheetEl.querySelector('form');
  if (sheetEl.hidden || !form) { alert(msg); return false; }
  clearFieldError(form);
  let el = typeof target === 'string' ? form.elements[target] : target || null;
  if (el && !(el instanceof Element)) el = el[0] || null; // 同じ名前が複数あるとき
  const box = document.createElement('div');
  box.className = 'field-error';
  box.id = 'field-error';
  box.setAttribute('role', 'alert');
  box.textContent = msg;
  if (el) {
    const details = el.closest('details');
    if (details) details.open = true;
    (el.closest('.field') || el).after(box);
    el.setAttribute('aria-invalid', 'true');
    el.setAttribute('aria-describedby', 'field-error');
    el.focus({ preventScroll: true });
  } else {
    form.querySelector('.sheet-body').prepend(box);
  }
  box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  return false;
}
function clearFieldError(form, el) {
  const box = form.querySelector('#field-error');
  if (!box) return;
  const target = form.querySelector('[aria-invalid="true"]');
  if (el && target && el !== target) return;
  box.remove();
  if (target) { target.removeAttribute('aria-invalid'); target.removeAttribute('aria-describedby'); }
}

const sheetEl = document.getElementById('sheet');
let sheetSubmit = null;
let sheetOwner = null; // まとめて表示で編集するとき、どのユーザーのデータか

// 編集画面を開いている間、後ろの画面を操作・読み上げできないようにする
const BEHIND_SHEET = ['.topbar', '#view', '.tabbar'];
let sheetReturn = null; // 閉じたときにフォーカスを戻すボタン（描き直されても探せるよう属性も控える）

function openSheet({ title, body, onSubmit, onDelete, deleteLabel, submitLabel = '保存' }) {
  if (sheetEl.hidden) {
    const a = document.activeElement;
    sheetReturn = a && a !== document.body
      ? { el: a, action: a.dataset?.action, id: a.dataset?.id, tab: a.dataset?.tab }
      : null;
  }
  sheetEl.innerHTML = `
    <form class="sheet" novalidate>
      <div class="sheet-head">
        <button type="button" class="text-btn l" data-action="close-sheet">キャンセル</button>
        <h2 id="sheet-title" tabindex="-1">${title}</h2>
        <button type="submit" class="text-btn strong r">${submitLabel}</button>
      </div>
      <div class="sheet-body">
        ${isCombined() && sheetOwner ? `<div class="sheet-owner">${userMark(sheetOwner)}「${esc(profile(sheetOwner).name)}」のデータ</div>` : ''}
        ${body}
        ${onDelete ? `<button type="button" class="danger-btn" data-action="sheet-delete">${deleteLabel}</button>` : ''}
      </div>
    </form>`;
  sheetEl.hidden = false;
  sheetEl.setAttribute('role', 'dialog');
  sheetEl.setAttribute('aria-modal', 'true');
  sheetEl.setAttribute('aria-labelledby', 'sheet-title');
  BEHIND_SHEET.forEach((sel) => document.querySelector(sel)?.setAttribute('inert', ''));
  document.body.style.overflow = 'hidden';
  const form = sheetEl.querySelector('form');
  sheetEl.querySelector('#sheet-title').focus({ preventScroll: true });
  // 入力し直したら、その欄のエラー表示を消す
  form.addEventListener('input', (e) => clearFieldError(form, e.target));
  form.addEventListener('change', (e) => clearFieldError(form, e.target));
  sheetSubmit = onSubmit;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    form.querySelectorAll('input[type=checkbox]').forEach((cb) => (data[cb.name] = cb.checked));
    if (sheetSubmit(data, form) !== false) closeSheet();
  });
  const del = form.querySelector('[data-action="sheet-delete"]');
  if (del) del.addEventListener('click', () => { if (onDelete() !== false) closeSheet(); });
  return form;
}

function closeSheet() {
  sheetEl.hidden = true;
  sheetEl.innerHTML = '';
  BEHIND_SHEET.forEach((sel) => document.querySelector(sel)?.removeAttribute('inert'));
  document.body.style.overflow = '';
  restoreSheetFocus();
  sheetSubmit = null;
  sheetOwner = null;
  if (conflictResolve) { const r = conflictResolve; conflictResolve = null; r(null); }
  if (encSheetCancel) { const f = encSheetCancel; encSheetCancel = null; f(); }
  if (reloadPending) { location.reload(); return; }
  if (syncDeferred) { syncDeferred = false; setTimeout(() => syncAll(), 0); }
}

const options = (pairs, selected) =>
  pairs.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(selected ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('');

function yearOptions(selected) {
  const now = new Date().getFullYear();
  const sel = Number(selected) || now;
  const from = Math.min(now - 1, sel);
  const to = Math.max(now + 10, sel);
  return options(Array.from({ length: to - from + 1 }, (_, i) => [from + i, `${from + i}年`]), sel);
}

const dayOptions = (selected) =>
  options([[0, '未設定'], ...Array.from({ length: 31 }, (_, i) => [i + 1, dayLabel(i + 1)])], selected || 0);

function textField(label, name, value, placeholder = '', extra = '') {
  return `<div class="field stack"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}" ${extra}></div>`;
}
function selectField(label, name, optionsHtml) {
  return `<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${optionsHtml}</select></div>`;
}
const URL_INPUT = 'type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off"';
function loginUrlField(x) {
  return `${sectionTitle('ログイン')}
    <div class="group">
      ${textField('ウェブ：ログインページのURL（任意）', 'loginUrl', x.loginUrl, 'https://', URL_INPUT)}
      <div class="row meta" data-login-host hidden></div>
      ${selectField('アプリ', 'appShortcutId', options([['', 'なし'], ...sortedShortcuts().map((sc) => [sc.id, sc.name]), [OTHER_APP, 'その他（App Store・URL）']], currentAppChoice(x)))}
      <div data-app-other>
        ${textField('App StoreのリンクかアプリのURL', 'appUrl', x.appUrl, 'https://apps.apple.com/jp/app/…', URL_INPUT)}
        <div class="face-actions"><button type="button" class="small-btn" data-action="appstore-search">🔎 App Storeで探す</button></div>
      </div>
      <div class="face-actions">
        <button type="button" class="small-btn" data-sc="create">⚡️ ショートカットを作る</button>
        <button type="button" class="small-btn" data-sc="test">▶︎ 試す</button>
      </div>
    </div>
    <p class="footnote">アプリ：「ショートカットを作る」を押すと、名前をコピーして「ショートカット」アプリの新規作成画面が開きます。「アクションを追加」→「アプリを開く」で銀行やカードのアプリを選び、画面上部のショートカット名をタップして名前を<b>貼り付けて</b>完了してください。こちらへの登録と選択は自動で済みます。戻ったら「試す」で開くか確認できます。<br>ウェブ：Safariでいつもログインしているページのアドレスを貼り付けてください。<br>両方登録すると、一覧の「ログイン」を押したときにどちらで開くか選べます。パスワードはこのアプリには保存しません。</p>`;
}
const OTHER_APP = '__other';
function currentAppChoice(x) {
  if (x.appShortcutId && shortcut(x.appShortcutId)) return x.appShortcutId;
  return safeAppUrl(x.appUrl) ? OTHER_APP : '';
}
// 保存時：選んだショートカットか、「その他」のURLか。不正なURLなら null
function readAppChoice(d) {
  if (d.appShortcutId === OTHER_APP) {
    const appUrl = checkAppUrl(d.appUrl);
    return appUrl === null ? null : { appShortcutId: '', appUrl };
  }
  return { appShortcutId: shortcut(d.appShortcutId) ? d.appShortcutId : '', appUrl: '' };
}
// 「その他」を選んだときだけURL欄を出す。「ショートカットを作る」「試す」ボタンもここで動かす
// target：編集中の既存のカード・口座（新規のときは null）
function wireAppChoice(form, target) {
  const sel = form.elements.appShortcutId;
  const other = form.querySelector('[data-app-other]');
  const testBtn = form.querySelector('[data-sc="test"]');
  const update = () => {
    other.hidden = sel.value !== OTHER_APP;
    testBtn.hidden = !shortcut(sel.value);
  };
  sel.addEventListener('change', update);
  update();

  // ウェブのURLを入れたら、開く先（ドメイン）を表示して確かめられるように
  const urlInput = form.elements.loginUrl;
  const hostEl = form.querySelector('[data-login-host]');
  if (urlInput && hostEl) {
    const showHost = () => {
      const v = urlInput.value.trim();
      const dest = linkDestination(safeLoginUrl(v));
      hostEl.hidden = !v;
      hostEl.textContent = dest ? `開く先：${dest}` : 'https:// で始まるアドレスを入力してください';
    };
    urlInput.addEventListener('input', showHost);
    showHost();
  }

  form.querySelector('[data-sc="create"]').addEventListener('click', (e) => {
    e.stopPropagation();
    const nameEl = form.elements.name || form.elements.bankName;
    const name = nameEl.value.trim();
    if (!name) { fieldError(form.elements.name ? 'カード名を入力してください' : '銀行名を入力してください', nameEl); return; }
    // 名前をコピー（ショートカット名の欄に貼り付けるため）
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(name).catch(() => {});
    // 同じ名前があれば使い回し、なければ登録して選ぶ
    const existing = db.shortcuts.find((y) => y.name === name);
    const sc = existing || { id: uid(), name };
    // ショートカットアプリを開く前に選択を保存する
    if (!save(() => {
      if (!existing) db.shortcuts.push(sc);
      if (target) target.appShortcutId = sc.id;
    })) return;
    if (!existing) sel.insertBefore(new Option(name, sc.id), sel.querySelector(`option[value="${OTHER_APP}"]`));
    sel.value = sc.id;
    update();
    openUrl('shortcuts://create-shortcut');
  });
  testBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const sc = shortcut(sel.value);
    if (sc) openUrl(shortcutUrl(sc.name));
  });
}
function checkAppUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  const ok = safeAppUrl(v);
  if (!ok) { fieldError('アプリのURLは、App Storeのリンク（https://apps.apple.com/…）か、アプリ専用のURL（xxxx://…）を入力してください', 'appUrl'); return null; }
  return ok;
}
function searchAppStore(form) {
  const el = form && (form.elements.name || form.elements.bankName);
  const term = (el && el.value.trim()) || '銀行';
  openUrl(`itms-apps://search.itunes.apple.com/WebObjects/MZSearch.woa/wa/search?media=software&term=${encodeURIComponent(term)}`);
}
function checkLoginUrl(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  const ok = safeLoginUrl(v);
  if (!ok) { fieldError('ログインURLは https:// で始まるアドレスを入力してください', 'loginUrl'); return null; }
  return ok;
}
function noteField(value) {
  return `<div class="field stack"><label for="f-note">メモ</label><textarea id="f-note" name="note" rows="2">${esc(value)}</textarea></div>`;
}

/* 支出 */

// 金額の変更（いつから・いくら）1件分の入力欄
function priceChangeHtml(ch) {
  return `
    <div class="price-change">
      <div class="field"><label>いつから</label><input class="pc-from" type="month" value="${esc(ch.fromYM || '')}"><button type="button" class="small-btn pc-remove" aria-label="この変更を削除">削除</button></div>
      <div class="field"><label class="pc-amount-label">金額</label><input class="pc-amount" type="number" inputmode="numeric" min="0" step="1" value="${esc(ch.amount ?? '')}" placeholder="0"><span class="unit">円</span></div>
      <div class="field pc-max-row"><label>最大</label><input class="pc-max" type="number" inputmode="numeric" min="0" step="1" value="${esc(ch.amountMax || '')}" placeholder="0"><span class="unit">円</span></div>
    </div>`;
}

// 入力欄から金額の変更を読み取る（年月の古い順）。入力に問題があれば false
function readPriceChanges(form, isRange) {
  const list = [];
  const seen = new Set();
  for (const el of form.querySelectorAll('.price-change')) {
    const fromYM = el.querySelector('.pc-from').value;
    const amountText = el.querySelector('.pc-amount').value.trim();
    if (!fromYM && amountText === '') continue; // 空の行は無視
    const idx = parseYM(fromYM);
    if (idx === null) return fieldError('金額の変更に「いつから」を入れてください', el.querySelector('.pc-from'));
    if (amountText === '') return fieldError(`${ymLabel(idx)}からの金額を入れてください`, el.querySelector('.pc-amount'));
    if (seen.has(idx)) return fieldError(`${ymLabel(idx)}からの金額の変更が2つあります。1つにしてください`, el.querySelector('.pc-from'));
    seen.add(idx);
    const amount = Math.max(0, Math.round(Number(amountText) || 0));
    const amountMax = isRange ? Math.max(0, Math.round(Number(el.querySelector('.pc-max').value) || 0)) : 0;
    if (isRange && amountMax < amount) return fieldError(`${ymLabel(idx)}からの最大の金額は、最小の金額以上にしてください`, el.querySelector('.pc-max'));
    list.push({ idx, fromYM, amount, amountMax });
  }
  return list.sort((a, b) => a.idx - b.idx).map(({ idx, ...ch }) => ch);
}

function openCostSheet(cost) {
  const c = cost || { name: '', amount: '', isRange: false, amountMax: '', cycle: 'monthly', paymentDay: 0, paymentMonth: 0, years: 5, nextYear: new Date().getFullYear(), method: 'bankDebit', categoryId: '', accountId: '', cardId: '', detail: '', note: '', active: true };
  const catOpts = [['', '未分類'], ...sortedCategories().map((x) => [x.id, `${x.icon} ${x.name}`])];
  const accOpts = [['', '未選択'], ...sortedAccounts().map((x) => [x.id, accountName(x)])];
  const cardOpts = [['', '未選択'], ...sortedCards().map((x) => [x.id, x.name])];
  // 新しく追加するときは、基本の項目だけを見せる。編集で入力済みのものがあれば開いておく。
  const moreOpen = !!cost && ((c.priceChanges || []).length > 0 || !!c.startYM || !!c.endYM || !c.active || !!String(c.note || '').trim());

  const body = `
    ${sectionTitle('基本')}
    <div class="group">
      ${textField('サービス名', 'name', c.name, '例：妻の携帯通信費', 'required autocomplete="off"')}
      ${selectField('カテゴリー', 'categoryId', options(catOpts, c.categoryId))}
    </div>
    ${sectionTitle('金額')}
    <div class="group">
      <div class="field check"><label for="f-isRange">金額に幅がある</label><input type="checkbox" id="f-isRange" name="isRange" ${c.isRange ? 'checked' : ''}></div>
      <div class="field"><label for="f-amount" id="amount-label">金額</label><input id="f-amount" name="amount" type="number" inputmode="numeric" min="0" step="1" value="${esc(c.amount)}" placeholder="0"><span class="unit">円</span></div>
      <div class="field" id="max-row"><label for="f-amountMax">最大</label><input id="f-amountMax" name="amountMax" type="number" inputmode="numeric" min="0" step="1" value="${esc(c.isRange ? c.amountMax : '')}" placeholder="0"><span class="unit">円</span></div>
      ${selectField('周期', 'cycle', options(Object.entries(CYCLES).map(([k, v]) => [k, v.label]), c.cycle))}
      <div id="years-row">${selectField('何年ごと', 'years', options(Array.from({ length: 9 }, (_, i) => [i + 2, `${i + 2}年ごと`]), c.years || 5))}</div>
      <div id="nextyear-row">${selectField('次回の年', 'nextYear', yearOptions(c.nextYear))}<div class="field meta" id="nextyear-hint">新しく始めた支払いなら、下の「詳しい設定」の「開始年月」も入れてください。入れないと、グラフに前回分（推計）も入ります。</div></div>
      <div id="month-row">
        ${selectField('支払月', 'paymentMonth', options([[0, '未設定'], ...Array.from({ length: 12 }, (_, i) => [i + 1, `${i + 1}月`])], c.paymentMonth || 0))}
        <div class="field meta" id="month-hint"></div>
      </div>
      <div id="irregular-row">
        ${selectField('合計への入れ方', 'irregularMode', options([['exclude', '合計に入れない'], ['reserve', '毎月積み立てとして入れる']], c.irregularMode || 'exclude'))}
        <div class="field" id="reserve-row"><label for="f-reserveAmount">毎月の積立額</label><input id="f-reserveAmount" name="reserveAmount" type="number" inputmode="numeric" min="0" step="1" value="${esc(c.reserveAmount || '')}" placeholder="0"><span class="unit">円</span></div>
        <div class="field meta" id="irregular-hint"></div>
      </div>
      <div id="day-row">${selectField('支払日', 'paymentDay', dayOptions(c.paymentDay))}</div>
    </div>
    ${sectionTitle('支払い方法')}
    <div class="group">
      ${selectField('方法', 'method', options(Object.entries(PAYMENT_METHODS).map(([k, v]) => [k, `${v.icon} ${v.label}`]), c.method))}
      <div data-show="bankDebit">
        ${selectField('引き落とし口座', 'accountId', options(accOpts, c.accountId))}
        ${db.accounts.length ? '' : '<div class="field meta">「カード・口座」タブで銀行口座を登録すると選べます。</div>'}
      </div>
      <div data-show="creditCard">
        ${selectField('カード', 'cardId', options(cardOpts, c.cardId))}
        <div class="field"><label>カードの引き落とし口座</label><span class="value" id="card-account"></span></div>
        ${db.cards.length ? '' : '<div class="field meta">「カード・口座」タブでクレジットカードを登録すると選べます。</div>'}
      </div>
      <div data-show="bankTransfer other">
        <div class="field stack"><label for="f-detail" id="detail-label">詳細</label><textarea id="f-detail" name="detail" rows="2">${esc(c.detail)}</textarea></div>
      </div>
    </div>
    <details class="more" id="cost-more"${moreOpen ? ' open' : ''}>
      <summary class="more-summary"><span>詳しい設定</span><span class="meta">金額の変更・期間・支払い中・メモ</span><span class="chev">›</span></summary>
    ${sectionTitle('金額の変更')}
    <div class="group">
      <div id="price-changes">${(c.priceChanges || []).map(priceChangeHtml).join('')}</div>
      <button type="button" class="row link" id="add-price-change">＋ 金額の変更を追加</button>
    </div>
    <p class="footnote">値上がりなどで金額が変わるときに、いつから・いくらを追加します。上の「金額」は、最初の変更より前の金額です。合計は今月の金額、グラフは月ごとにその時点の金額で計算します。</p>
    ${sectionTitle('期間')}
    <div class="group">
      <div class="field"><label for="f-startYM">開始年月</label><input id="f-startYM" name="startYM" type="month" value="${esc(c.startYM || '')}"></div>
      <div class="field"><label for="f-endYM">終了年月</label><input id="f-endYM" name="endYM" type="month" value="${esc(c.endYM || '')}"></div>
    </div>
    <p class="footnote">空欄のときは「ずっと続く」として扱います。</p>
    ${sectionTitle('その他')}
    <div class="group">
      <div class="field check"><label for="f-active">支払い中</label><input type="checkbox" id="f-active" name="active" ${c.active ? 'checked' : ''}></div>
      ${noteField(c.note)}
    </div>
    </details>
    ${cost ? transferButton('costs', cost.id) : ''}`;

  const form = openSheet({
    title: cost ? '支出を編集' : '支出を追加',
    body,
    deleteLabel: 'この支出を削除',
    onDelete: cost
      ? () => {
          if (!confirm(`支出「${cost.name}」を削除しますか？`)) return false;
          return save(() => {
            db.costs = db.costs.filter((x) => x.id !== cost.id);
          });
        }
      : null,
    onSubmit: (d, form) => {
      const name = d.name.trim();
      if (!name) return fieldError('サービス名を入力してください', 'name');
      const startIdx = parseYM(d.startYM);
      const endIdx = parseYM(d.endYM);
      if (startIdx !== null && endIdx !== null && endIdx < startIdx) {
        return fieldError('終了年月は、開始年月以降にしてください', 'endYM');
      }
      if (d.isRange && (Number(d.amountMax) || 0) < (Number(d.amount) || 0)) {
        return fieldError('最大の金額は、最小の金額以上にしてください', 'amountMax');
      }
      const changes = readPriceChanges(form, d.isRange);
      if (changes === false) return false;
      return save(() => {
        const target = cost || { id: uid(), createdAt: Date.now() };
        Object.assign(target, {
          name,
          amount: Math.max(0, Math.round(Number(d.amount) || 0)),
          isRange: d.isRange,
          amountMax: d.isRange ? Math.max(0, Math.round(Number(d.amountMax) || 0)) : 0,
          cycle: d.cycle,
          paymentDay: d.cycle === 'irregular' ? 0 : Number(d.paymentDay) || 0,
          irregularMode: d.cycle === 'irregular' && d.irregularMode === 'reserve' ? 'reserve' : '',
          reserveAmount: d.cycle === 'irregular' && d.irregularMode === 'reserve' ? Math.max(0, Math.round(Number(d.reserveAmount) || 0)) : 0,
          paymentMonth: d.cycle === 'monthly' || d.cycle === 'irregular' ? 0 : Number(d.paymentMonth) || 0,
          years: d.cycle === 'multiyear' ? Number(d.years) || 5 : 0,
          nextYear: d.cycle === 'multiyear' ? Number(d.nextYear) || 0 : 0,
          method: d.method,
          categoryId: d.categoryId || '',
          accountId: d.method === 'bankDebit' ? d.accountId : '',
          cardId: d.method === 'creditCard' ? d.cardId : '',
          detail: d.method === 'bankTransfer' || d.method === 'other' ? d.detail : '',
          note: d.note,
          active: d.active,
          startYM: startIdx === null ? '' : d.startYM,
          endYM: endIdx === null ? '' : d.endYM,
          priceChanges: changes,
        });
        if (!cost) db.costs.push(target);
      });
    },
  });

  const update = () => {
    const method = form.elements.method.value;
    form.querySelectorAll('[data-show]').forEach((el) => {
      el.hidden = !el.dataset.show.split(' ').includes(method);
    });
    const selected = card(form.elements.cardId.value);
    form.querySelector('#card-account').textContent = selected ? accountName(account(selected.accountId)) || '未設定' : '—';
    const detail = form.querySelector('#f-detail');
    form.querySelector('#detail-label').textContent = method === 'bankTransfer' ? '振込先' : '詳細';
    detail.placeholder = method === 'bankTransfer' ? '例：〇〇銀行 △△支店 管理会社' : '例：コンビニ払い、PayPay';
  };
  const updateRange = () => {
    const on = form.elements.isRange.checked;
    form.querySelector('#max-row').hidden = !on;
    form.querySelector('#amount-label').textContent = on ? '最小' : '金額';
    form.querySelectorAll('.pc-max-row').forEach((el) => (el.hidden = !on));
    form.querySelectorAll('.pc-amount-label').forEach((el) => (el.textContent = on ? '最小' : '金額'));
  };
  const priceList = form.querySelector('#price-changes');
  form.querySelector('#add-price-change').addEventListener('click', () => {
    // 次の変更の既定は来月から
    const n = nowIndex() + 1;
    priceList.insertAdjacentHTML('beforeend', priceChangeHtml({ fromYM: `${ymYear(n)}-${String(ymMonth(n)).padStart(2, '0')}`, amount: '', amountMax: '' }));
    updateRange();
    priceList.lastElementChild.querySelector('.pc-amount').focus();
  });
  priceList.addEventListener('click', (e) => {
    const btn = e.target.closest('.pc-remove');
    if (btn) btn.closest('.price-change').remove();
  });
  form.elements.isRange.addEventListener('change', updateRange);
  updateRange();

  const updateCycle = () => {
    const cycle = form.elements.cycle.value;
    form.querySelector('#years-row').hidden = cycle !== 'multiyear';
    form.querySelector('#nextyear-row').hidden = cycle !== 'multiyear';
    form.querySelector('#nextyear-hint').hidden = !!form.elements.startYM.value;
    form.querySelector('#month-row').hidden = cycle === 'monthly' || cycle === 'irregular';
    form.querySelector('#day-row').hidden = cycle === 'irregular';
    const reserve = form.elements.irregularMode.value === 'reserve';
    form.querySelector('#irregular-row').hidden = cycle !== 'irregular';
    form.querySelector('#reserve-row').hidden = !reserve;
    form.querySelector('#irregular-hint').textContent = reserve
      ? '積立額を毎月の支出として合計とグラフに入れます。上の金額は1回あたりの目安です。'
      : '月あたり・年換算の合計とグラフには入れません。';
    const list = paymentMonths(cycle, Number(form.elements.paymentMonth.value));
    const hint = form.querySelector('#month-hint');
    const multi = ['bimonthly', 'quarterly', 'semiannual'].includes(cycle);
    hint.hidden = !multi;
    hint.textContent = list.length ? `支払う月：${list.join('・')}月` : '支払う月のどれか1つを選んでください';
  };
  form.elements.cycle.addEventListener('change', updateCycle);
  form.elements.paymentMonth.addEventListener('change', updateCycle);
  form.elements.irregularMode.addEventListener('change', updateCycle);
  form.elements.startYM.addEventListener('input', updateCycle);
  form.elements.startYM.addEventListener('change', updateCycle);
  updateCycle();
  form.elements.method.addEventListener('change', update);
  form.elements.cardId.addEventListener('change', update);
  update();
}

/* クレジットカード */
function openCardSheet(c, { fromFee = false } = {}) {
  const x = c || { name: '', brand: '', last4: '', closingDay: 0, paymentDay: 0, annualFee: '', feeMonth: 0, expiryYM: '', accountId: '', note: '', faceColor: 'teal', faceImage: '', loginUrl: '', appUrl: '', appShortcutId: '' };
  let faceImage = x.faceImage || '';
  const accOpts = [['', '未選択'], ...sortedAccounts().map((a) => [a.id, accountName(a)])];
  const paid = c ? sortedCosts().filter((y) => y.method === 'creditCard' && y.cardId === c.id) : [];
  const body = `
    ${sectionTitle('カード')}
    <div class="group">
      ${textField('カード名', 'name', x.name, '例：楽天カード', 'required autocomplete="off"')}
      ${textField('ブランド', 'brand', x.brand, '例：VISA', 'autocomplete="off"')}
      ${textField('番号の末尾4桁（任意）', 'last4', x.last4, '1234', 'inputmode="numeric" maxlength="4" pattern="[0-9]*" autocomplete="off"')}
      <div class="field"><label for="f-expiryYM">有効期限（任意）</label><input id="f-expiryYM" name="expiryYM" type="month" value="${esc(validYM(x.expiryYM) ? x.expiryYM : '')}" placeholder="2028-03" autocomplete="off"></div>
    </div>
    <p class="footnote">有効期限は券面の「月/年」です（例：03/28 → 2028年3月）。カード番号の全桁やセキュリティコードは保存しません。</p>
    ${sectionTitle('券面デザイン')}
    <div class="group">
      <div id="face-preview" class="face-preview"></div>
      <div class="face-actions">
        <button type="button" class="small-btn" data-face="search">🔎 ネットで探す</button>
        <button type="button" class="small-btn" data-face="paste">📋 貼り付け</button>
        <button type="button" class="small-btn" data-face="photo">🖼️ 写真から選ぶ</button>
        <button type="button" class="small-btn" data-face="clear">画像を外す</button>
      </div>
      <input type="file" id="face-file" accept="image/*" hidden>
      ${selectField('色（画像がないとき）', 'faceColor', options(Object.entries(CARD_FACES).map(([k, v]) => [k, v[0]]), x.faceColor || 'teal'))}
    </div>
    <p class="footnote">「ネットで探す」を押すと、カード名で画像検索が開きます。使いたい画像を長押しして「コピー」し、このアプリに戻って「貼り付け」を押してください。うまくいかないときは、画像を「"写真"に保存」してから「写真から選ぶ」を使ってください。カード番号がすべて写った画像は使わないでください。</p>
    ${sectionTitle('引き落とし')}
    <div class="group">
      ${selectField('引き落とし口座', 'accountId', options(accOpts, x.accountId))}
      ${selectField('締め日', 'closingDay', dayOptions(x.closingDay))}
      ${selectField('引き落とし日', 'paymentDay', dayOptions(x.paymentDay))}
      ${selectField('支払いサイクル', 'payCycle', options([[1, '翌月払い'], [2, '翌々月払い']], x.payCycle || 1))}
      <div class="field"><label for="f-annualFee">年会費</label><input id="f-annualFee" name="annualFee" type="number" inputmode="numeric" min="0" step="1" value="${esc(Number(x.annualFee) ? x.annualFee : '')}" placeholder="無料"><span class="unit">円</span></div>
      ${selectField('年会費の引き落とし月', 'feeMonth', options([[0, '未設定'], ...Array.from({ length: 12 }, (_, i) => [i + 1, `${i + 1}月`])], x.feeMonth || 0))}
    </div>
    ${db.accounts.length ? '' : '<p class="footnote">先に銀行口座を登録すると、引き落とし口座を選べます。</p>'}
    ${loginUrlField(x)}
    ${sectionTitle('メモ')}
    <div class="group">${noteField(x.note)}</div>
    ${paid.length ? sectionTitle('このカードで払っている支出') + `<div class="group">${paid.map((y) => `<div class="row"><div class="main">${esc(y.name)}</div><div class="right amount">${costAmount(y)}</div></div>`).join('')}</div>` : ''}
    ${c ? transferButton('cards', c.id) : ''}`;

  const form = openSheet({
    title: c ? 'カードを編集' : 'カードを追加',
    body,
    deleteLabel: fromFee ? 'カードごと削除（年会費だけではありません）' : 'このカードを削除',
    onDelete: c
      ? () => {
          const msg = `カード「${c.name}」の登録を削除しますか？\nこのカードで払っている支出は消えずに「カード未設定」になります。`;
          if (fromFee && !confirm(`これは年会費だけでなく、カード「${c.name}」自体の削除になります。\n年会費だけを支出から外したいときは、キャンセルして「年会費」を空欄にして保存してください。\n\nカードごと削除してよいですか？`)) return false;
          if (!confirm(msg)) return false;
          return save(() => {
            db.cards = db.cards.filter((y) => y.id !== c.id);
            db.costs.forEach((y) => { if (y.cardId === c.id) y.cardId = ''; });
          });
        }
      : null,
    onSubmit: (d) => {
      const name = d.name.trim();
      if (!name) return fieldError('カード名を入力してください', 'name');
      const loginUrl = checkLoginUrl(d.loginUrl);
      if (loginUrl === null) return false;
      const app = readAppChoice(d);
      if (app === null) return false;
      const expiryYM = (d.expiryYM || '').trim();
      if (expiryYM && !validYM(expiryYM)) return fieldError('有効期限は「2028-03」のように年と月で入力してください', 'expiryYM');
      return save(() => {
        const target = c || { id: uid(), createdAt: Date.now() };
        Object.assign(target, {
          name,
          brand: d.brand.trim(),
          last4: d.last4.replace(/\D/g, '').slice(0, 4),
          expiryYM,
          accountId: d.accountId,
          closingDay: Number(d.closingDay) || 0,
          annualFee: Math.max(0, Math.round(Number(d.annualFee) || 0)),
          feeMonth: Number(d.feeMonth) || 0,
          payCycle: Number(d.payCycle) === 2 ? 2 : 1,
          paymentDay: Number(d.paymentDay) || 0,
          faceColor: CARD_FACES[d.faceColor] ? d.faceColor : 'teal',
          faceImage,
          loginUrl,
          ...app,
          note: d.note,
        });
        if (!c) db.cards.push(target);
      });
    },
  });

  // 券面のプレビューと、画像の取り込み
  const el = form.elements;
  const preview = form.querySelector('#face-preview');
  const clearBtn = form.querySelector('[data-face="clear"]');
  const fileInput = form.querySelector('#face-file');
  const refresh = () => {
    preview.innerHTML = cardFaceHtml({ name: el.name.value.trim(), brand: el.brand.value.trim(), last4: el.last4.value.replace(/\D/g, '').slice(0, 4), expiryYM: el.expiryYM.value, faceColor: el.faceColor.value, faceImage }, 'big');
    clearBtn.hidden = !faceImage;
  };
  const useBlob = async (blob) => {
    try {
      faceImage = await shrinkImage(blob);
      refresh();
    } catch (e) {
      alert(e.message);
    }
  };
  ['name', 'brand', 'last4', 'faceColor', 'expiryYM'].forEach((n) => el[n].addEventListener('input', refresh));
  el.faceColor.addEventListener('change', refresh);
  el.expiryYM.addEventListener('change', refresh);
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) useBlob(fileInput.files[0]);
    fileInput.value = '';
  });
  form.querySelector('.face-actions').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-face]');
    if (!b) return;
    switch (b.dataset.face) {
      case 'search': {
        const q = `${el.name.value.trim() || 'クレジットカード'} 券面`;
        window.open(`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}`, '_blank', 'noopener');
        break;
      }
      case 'paste': {
        try {
          if (!navigator.clipboard || !navigator.clipboard.read) throw new Error('unsupported');
          const items = await navigator.clipboard.read();
          for (const item of items) {
            const type = item.types.find((t) => t.startsWith('image/'));
            if (type) { await useBlob(await item.getType(type)); return; }
          }
          toast('コピーした画像が見つかりませんでした');
        } catch (err) {
          toast('貼り付けできませんでした。「写真から選ぶ」を使ってください');
        }
        break;
      }
      case 'photo': fileInput.click(); break;
      case 'clear': faceImage = ''; refresh(); break;
    }
  });
  refresh();
  wireAppChoice(form, c);
}

/* 銀行口座 */
function openAccountSheet(a) {
  const x = a || { bankName: '', branchName: '', type: 'ordinary', note: '', loginUrl: '', appUrl: '', appShortcutId: '' };
  const cards = a ? sortedCards().filter((c) => c.accountId === a.id) : [];
  const directs = a ? sortedCosts().filter((y) => y.method === 'bankDebit' && y.accountId === a.id) : [];
  const body = `
    ${sectionTitle('口座')}
    <div class="group">
      ${textField('銀行名', 'bankName', x.bankName, '例：三井住友銀行', 'required autocomplete="off"')}
      ${textField('支店名（任意）', 'branchName', x.branchName, '例：渋谷支店', 'autocomplete="off"')}
      ${selectField('種類', 'type', options(Object.entries(ACCOUNT_TYPES), x.type))}
    </div>
    ${loginUrlField(x)}
    ${sectionTitle('メモ')}
    <div class="group">${noteField(x.note)}</div>
    ${cards.length ? sectionTitle('この口座から引き落とされるカード') + `<div class="group">${cards.map((c) => `<div class="row"><div class="main">${cardFaceHtml(c, 'mini')} ${esc(c.name)}</div><div class="right meta">${Number(c.paymentDay) ? dayLabel(c.paymentDay) : ''}</div></div>`).join('')}</div>` : ''}
    ${directs.length ? sectionTitle('この口座から直接引き落とされる支出') + `<div class="group">${directs.map((y) => `<div class="row"><div class="main">${esc(y.name)}</div><div class="right amount">${costAmount(y)}</div></div>`).join('')}</div>` : ''}
    ${a ? transferButton('accounts', a.id) : ''}`;

  const form = openSheet({
    title: a ? '口座を編集' : '口座を追加',
    body,
    deleteLabel: 'この口座を削除',
    onDelete: a
      ? () => {
          const nb = db.balances.filter((b) => b.accountId === a.id).length;
          if (!confirm(`口座「${accountName(a)}」の登録を削除しますか？\nこの口座を使っているカード・支出・入金予定は消えずに「口座未設定」になります。${nb ? `\nこの口座の残高の記録（${nb}件）は削除されます。` : ''}`)) return false;
          return save(() => {
            db.accounts = db.accounts.filter((y) => y.id !== a.id);
            db.balances = db.balances.filter((b) => b.accountId !== a.id);
            db.incomes.forEach((y) => { if (y.accountId === a.id) y.accountId = ''; });
            db.cards.forEach((c) => { if (c.accountId === a.id) c.accountId = ''; });
            db.costs.forEach((y) => { if (y.accountId === a.id) y.accountId = ''; });
          });
        }
      : null,
    onSubmit: (d) => {
      const bankName = d.bankName.trim();
      if (!bankName) return fieldError('銀行名を入力してください', 'bankName');
      const loginUrl = checkLoginUrl(d.loginUrl);
      if (loginUrl === null) return false;
      const app = readAppChoice(d);
      if (app === null) return false;
      return save(() => {
        const target = a || { id: uid(), createdAt: Date.now() };
        Object.assign(target, { bankName, branchName: d.branchName.trim(), type: d.type, loginUrl, ...app, note: d.note });
        if (!a) db.accounts.push(target);
      });
    },
  });
  wireAppChoice(form, a);
}

/* アプリ用ショートカット（名前だけを保存する） */
function openShortcutSheet(sc) {
  const users = sc ? [...db.cards, ...db.accounts].filter((x) => x.appShortcutId === sc.id) : [];
  const body = `
    ${sectionTitle('ショートカット')}
    <div class="group">${textField('ショートカットの名前', 'name', sc ? sc.name : '', '例：三井住友銀行', 'required autocomplete="off" autocorrect="off" autocapitalize="off"')}</div>
    <p class="footnote">「ショートカット」アプリにつけた名前と、1文字も違わないように入力してください（全角・半角や空白も区別されます）。</p>
    <div class="group" style="margin-top:12px"><div class="face-actions"><button type="button" class="small-btn" data-action="test-shortcut">▶︎ このショートカットを試す</button></div></div>
    ${users.length ? sectionTitle('このショートカットを使っているカード・口座') + `<div class="group">${users.map((x) => `<div class="row"><div class="main">${esc(x.bankName ? accountName(x) : x.name)}</div></div>`).join('')}</div>` : ''}`;
  const form = openSheet({
    title: sc ? 'ショートカットを編集' : 'ショートカットを追加',
    body,
    deleteLabel: 'このショートカットを削除',
    onDelete: sc
      ? () => {
          if (!confirm(`「${sc.name}」を一覧から削除しますか？
（「ショートカット」アプリのショートカットは消えません）`)) return false;
          return save(() => {
            db.shortcuts = db.shortcuts.filter((y) => y.id !== sc.id);
            [...db.cards, ...db.accounts].forEach((x) => { if (x.appShortcutId === sc.id) x.appShortcutId = ''; });
          });
        }
      : null,
    onSubmit: (d) => {
      const name = d.name.trim();
      if (!name) return fieldError('ショートカットの名前を入力してください', 'name');
      if (db.shortcuts.some((y) => y.name === name && y !== sc)) return fieldError('同じ名前がすでに登録されています', 'name');
      return save(() => {
        if (sc) sc.name = name;
        else db.shortcuts.push({ id: uid(), name });
      });
    },
  });
  form.querySelector('[data-action="test-shortcut"]').addEventListener('click', (e) => {
    e.stopPropagation();
    const name = form.elements.name.value.trim();
    if (!name) { fieldError('名前を入力してください', 'name'); return; }
    openUrl(shortcutUrl(name));
  });
}

function openUrl(href) {
  const a = document.createElement('a');
  a.href = href;
  a.click();
}

/* カテゴリー */
function openCategorySheet(cat) {
  let icon = cat ? cat.icon : '📦';
  const body = `
    ${sectionTitle('名前')}
    <div class="group">${textField('カテゴリー名', 'name', cat ? cat.name : '', '例：車', 'required autocomplete="off"')}</div>
    ${sectionTitle('アイコン')}
    <div class="group"><div class="emoji-grid">${EMOJIS.map((e) => `<button type="button" data-emoji="${e}" class="${e === icon ? 'sel' : ''}">${e}</button>`).join('')}</div></div>
    ${sectionTitle('その他の絵文字')}
    <div class="group">${textField('絵文字を1つ入力', 'customIcon', EMOJIS.includes(icon) ? '' : icon, '例：🚀', 'autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"')}</div>
    <p class="footnote">候補にない絵文字は、ここをタップしてキーボードの🌐（または😀）で絵文字に切り替えて入力してください。</p>`;

  const form = openSheet({
    title: cat ? 'カテゴリーを編集' : 'カテゴリーを追加',
    body,
    deleteLabel: 'このカテゴリーを削除',
    onDelete: cat
      ? () => {
          if (!confirm(`「${cat.name}」を削除しますか？\nこのカテゴリーの支出は「未分類」になります。`)) return false;
          return save(() => {
            db.categories = db.categories.filter((x) => x.id !== cat.id);
            db.costs.forEach((x) => { if (x.categoryId === cat.id) x.categoryId = ''; });
          });
        }
      : null,
    onSubmit: (d) => {
      const name = d.name.trim();
      if (!name) return fieldError('カテゴリー名を入力してください', 'name');
      const custom = firstGrapheme((d.customIcon || '').trim());
      if (custom) icon = custom;
      return save(() => {
        if (cat) {
          Object.assign(cat, { name, icon });
        } else {
          const order = Math.max(-1, ...db.categories.map((x) => x.order)) + 1;
          db.categories.push({ id: uid(), name, icon, order });
        }
      });
    },
  });
  form.querySelector('.emoji-grid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-emoji]');
    if (!b) return;
    icon = b.dataset.emoji;
    form.querySelectorAll('[data-emoji]').forEach((x) => x.classList.toggle('sel', x === b));
    form.elements.customIcon.value = '';
  });
  form.elements.customIcon.addEventListener('input', (e) => {
    if (e.target.value.trim()) form.querySelectorAll('[data-emoji]').forEach((x) => x.classList.remove('sel'));
  });
}

// 入力された文字列から最初の1文字（絵文字は結合文字ごと）だけを取り出す
function firstGrapheme(str) {
  if (!str) return '';
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const first = new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(str)[Symbol.iterator]().next().value;
    return first ? first.segment : '';
  }
  return Array.from(str)[0] || '';
}

function moveCategory(id, dir) {
  const cats = sortedCategories();
  const i = cats.findIndex((c) => c.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= cats.length) return;
  [cats[i], cats[j]] = [cats[j], cats[i]];
  save(() => cats.forEach((c, k) => (c.order = k)));
}

function openAddMenu() {
  openSheet({
    title: '追加',
    submitLabel: '',
    body: `
      <div class="group" style="margin-top:16px">
        <button type="button" class="row" data-action="add-card">💳 クレジットカードを追加</button>
        <button type="button" class="row" data-action="add-account">🏦 銀行口座を追加</button>
      </div>`,
    onSubmit: () => {},
  });
}

/* ---------- ユーザーの切り替え ---------- */

// 同期の状態が一番気になるもの（まとめて表示のときの丸印に使う）
const SYNC_RANK = ['conflict', 'needAuth', 'needKey', 'error', 'offline', 'pending', 'syncing', 'ok'];
function worstSyncStatus(pids) {
  const list = pids.filter((pid) => profile(pid) && profile(pid).google).map((pid) => driveSyncInfo(pid).status);
  if (!list.length) return null;
  return list.sort((a, b) => SYNC_RANK.indexOf(a) - SYNC_RANK.indexOf(b))[0];
}

function renderProfileButton() {
  const btn = document.getElementById('profile-btn');
  if (isCombined()) {
    const st = worstSyncStatus(combinedPids());
    const dot = st ? `<span class="sync-dot ${st}"></span>` : '';
    btn.innerHTML = `👥 まとめ（${combinedPids().length}人） ▾${dot}`;
    return;
  }
  const p = currentProfile();
  const dot = p.google ? `<span class="sync-dot ${driveSyncInfo(p.id).status}"></span>` : '';
  btn.innerHTML = `${userMark(p.id)}${esc(p.name)} ▾${dot}`;
}

function openProfileSwitcher() {
  const combined = isCombined();
  const body = `
    <div class="group" style="margin-top:16px">
      ${profiles.list
        .map(
          (p) => `<button type="button" class="row" data-action="switch-to" data-id="${esc(p.id)}">
            <span class="emoji">${!combined && p.id === profiles.current ? '✓' : ''}</span>
            <div class="main"><div class="name">${userMark(p.id)}${esc(p.name)}</div><div class="meta">${p.google ? esc(p.google.email) : 'Google未連携'}</div></div>
          </button>`
        )
        .join('')}
      ${
        profiles.list.length > 1
          ? `<button type="button" class="row" data-action="combine-choose">
            <span class="emoji">${combined ? '✓' : ''}</span>
            <div class="main"><div class="name">👥 まとめて表示</div><div class="meta">${combined ? combinedPids().map((pid) => esc(profile(pid).name)).join('・') : '複数のユーザーの支出を1つの画面で見る'}</div></div>
          </button>`
          : ''
      }
      <button type="button" class="row link" data-action="add-profile">＋ ユーザーを追加</button>
    </div>
    <p class="footnote">ユーザーの名前の変更・削除・Google連携は「設定」タブで行えます。</p>`;
  openSheet({ title: 'ユーザーを切り替え', submitLabel: '', body, onSubmit: () => {} });
}

async function switchProfile(pid) {
  const wasCombined = isCombined();
  if (!profile(pid) || (pid === profiles.current && !wasCombined)) return;
  if (pid !== profiles.current) {
    await flushSync(); // 前のユーザーの未保存分を先にGoogleへ送る
    profiles.current = pid;
    db = loadData(pid);
  }
  profiles.combined = null;
  saveProfiles();
  selectedMonth = null;
  render();
  window.scrollTo(0, 0);
  toast(`${currentProfile().name} に切り替えました`);
  syncNow();
}

// まとめるユーザーを選ぶ
function openCombineSheet() {
  const chosen = isCombined() ? combinedPids() : profiles.list.map((p) => p.id);
  const form = openSheet({
    title: 'まとめて表示',
    submitLabel: '表示',
    body: `
      ${sectionTitle('まとめるユーザー')}
      <div class="group">
        ${profiles.list
          .map(
            (p) => `<label class="row pick">
              <input type="checkbox" name="u-${p.id}" ${chosen.includes(p.id) ? 'checked' : ''}>
              <div class="main"><div class="name">${userMark(p.id)}${esc(p.name)}</div><div class="meta">${p.google ? esc(p.google.email) : 'Google未連携'}</div></div>
            </label>`
          )
          .join('')}
      </div>
      <p class="footnote">選んだユーザーの支出・カード・口座を1つの画面に並べます。どのユーザーのものかは、名前の前の色の丸（名前の1文字目）でわかります。色は「設定」のユーザーの編集で変えられます。<br>Googleと連携しているユーザーは、表示するときにGoogleドライブから最新を読み込みます。</p>`,
    onSubmit: (d) => {
      const pids = profiles.list.map((p) => p.id).filter((pid) => d[`u-${pid}`]);
      if (pids.length < 2) return fieldError('2人以上選んでください');
      showCombined(pids);
    },
  });
  return form;
}

function showCombined(pids) {
  profiles.combined = pids;
  saveProfiles();
  selectedMonth = null;
  render();
  window.scrollTo(0, 0);
  toast(`${pids.length}人分をまとめて表示しています`);
  syncAll();
}

// まとめて表示で、あるユーザーのデータを編集する前に、db をそのユーザーのデータにする
function useProfileData(pid) {
  if (!profile(pid) || pid === profiles.current) return;
  flushSync(); // 前のユーザーの未保存分を先にGoogleへ送る（待たずに進めてよい）
  profiles.current = pid;
  saveProfiles();
  db = loadData(pid);
}

// まとめて表示で「＋」を押したとき、どのユーザーに追加するかを選ぶ
function pickUserThen(title, fn) {
  const form = openSheet({
    title,
    submitLabel: '',
    body: `
      <p class="footnote" style="margin-top:16px">どのユーザーに追加しますか？</p>
      <div class="group">
        ${combinedPids()
          .map((pid) => `<button type="button" class="row" data-pick="${esc(pid)}"><div class="main"><div class="name">${userMark(pid)}${esc(profile(pid).name)}</div></div><span class="chev">›</span></button>`)
          .join('')}
      </div>`,
    onSubmit: () => {},
  });
  form.querySelectorAll('[data-pick]').forEach((b) =>
    b.addEventListener('click', () => {
      closeSheet();
      useProfileData(b.dataset.pick);
      sheetOwner = b.dataset.pick;
      fn();
    })
  );
}

function openProfileSheet(p) {
  const linked = p && p.google;
  const isCur = p && syncTargets().includes(p.id); // 同期の対象（今表示しているユーザー）
  let google = '';
  if (p) {
    google = sectionTitle('Googleアカウント');
    if (linked) {
      google += `<div class="group">
          <div class="row"><span class="emoji">🔗</span><div class="main"><div class="name">${esc(p.google.email)}</div>
            ${isCur ? `<div class="meta">${esc(syncStatusText(p.id))}</div>` : ''}</div></div>
          ${isCur ? `<button type="button" class="row link" data-action="sync-now" data-id="${esc(p.id)}">今すぐ同期</button>` : ''}
          <button type="button" class="row link" data-action="google-connect" data-id="${esc(p.id)}">${isCur && tokenFor(p.id) ? 'Googleに接続し直す' : 'Googleに再接続'}</button>
          <button type="button" class="row link" style="color:var(--danger)" data-action="google-unlink" data-id="${esc(p.id)}">連携を解除</button>
        </div>
        <p class="footnote">データは ${esc(p.google.email)} のGoogleドライブの「アプリ専用の場所」に保存されます（ドライブの一覧には表示されず、このアプリ以外からは見えません）。</p>`;
    } else {
      google += `<div class="group">
          <button type="button" class="row link" data-action="google-connect" data-id="${esc(p.id)}">Googleアカウントと連携</button>
        </div>
        <p class="footnote">連携すると、このユーザーのデータを選んだGoogleアカウントのドライブへ自動で保存し、ほかの端末やブラウザでも同じデータを使えます。ユーザーごとに別のGoogleアカウントを選んでください。</p>`;
    }
  }
  const form = openSheet({
    title: p ? 'ユーザーを編集' : 'ユーザーを追加',
    body: `
      ${sectionTitle('ユーザー')}
      <div class="group">
        ${textField('名前', 'name', p ? p.name : '', '例：家族', 'required autocomplete="off"')}
        ${selectField('マークの色', 'color', options([['', '自動'], ...Object.entries(USER_COLORS).map(([k, [label]]) => [k, label])], p ? p.color || '' : ''))}
      </div>
      <p class="footnote">まとめて表示のとき、支出の名前の前に、この色の丸に名前の1文字目を入れたマークが付きます。</p>
      ${p ? '' : '<p class="footnote">新しいユーザーは、カテゴリーだけが入った空の状態から始まります。</p>'}
      ${google}
      ${encSection(p)}`,
    deleteLabel: 'このユーザーを削除',
    onDelete:
      p && profiles.list.length > 1
        ? () => {
            if (!confirm(`「${p.name}」と、このiPhoneに保存されているそのデータを削除しますか？${linked ? '\n（Googleドライブに保存したデータは残ります）' : '\nこの操作は取り消せません。'}`)) return false;
            deleteProfile(p.id);
          }
        : null,
    onSubmit: (d) => {
      const name = d.name.trim();
      if (!name) return fieldError('名前を入力してください', 'name');
      if (profiles.list.some((x) => x.name === name && x !== p)) return fieldError('同じ名前のユーザーがすでにいます', 'name');
      const color = USER_COLORS[d.color] ? d.color : '';
      if (p) {
        p.name = name;
        if (color) p.color = color;
        else delete p.color;
        saveProfiles();
        render();
      } else {
        const np = { id: uid(), name };
        if (color) np.color = color;
        profiles.list.push(np);
        saveProfiles();
        setTimeout(() => switchProfile(np.id), 0);
      }
    },
  });
  return form;
}

function deleteProfile(pid) {
  profiles.list = profiles.list.filter((x) => x.id !== pid);
  localStorage.removeItem(dataKey(pid));
  localStorage.removeItem(syncKey(pid));
  forgetEncryption(pid);
  delete syncStates[pid];
  if (Array.isArray(profiles.combined)) {
    profiles.combined = profiles.combined.filter((x) => x !== pid);
    if (profiles.combined.length < 2) profiles.combined = null;
  }
  if (profiles.current === pid) {
    if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
    profiles.current = isCombined() ? combinedPids()[0] : profiles.list[0].id;
    db = loadData();
    syncNow();
  }
  saveProfiles();
  render();
}

/* ---------- Googleドライブとの同期 ----------
 * Googleのログイン画面へ移動し、戻ってきたときにURLの「#access_token=…」を受け取る（サーバー不要・無料）。
 * 保存先は Googleドライブの appDataFolder（このアプリ専用の、ユーザーには見えない場所）。
 * 受け取った鍵（アクセストークン）は約1時間で切れるので、切れたら「再接続」を押してもらう。
 * パスワードはアプリに一切保存しない。 */

// Google Cloud で発行した「OAuth クライアント ID」（ウェブ アプリケーション）。公開しても問題ない値。
const GOOGLE_CLIENT_ID = '588899245688-ij4qecfd5q8pprnufpnjb44t06do1di5.apps.googleusercontent.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
/* ---------- ユーザー間のコピー・移動 ---------- */

const otherProfiles = () => profiles.list.filter((p) => p.id !== profiles.current);
const trimmed = (s) => String(s || '').trim();
// 送り先で「同じもの」とみなす条件
const sameCard = (a, b) => trimmed(a.name) === trimmed(b.name) && trimmed(a.last4) === trimmed(b.last4);
const sameAccount = (a, b) =>
  trimmed(a.bankName) === trimmed(b.bankName) && trimmed(a.branchName) === trimmed(b.branchName) && (a.type || '') === (b.type || '');
const XFER_KINDS = { costs: '支出', cards: 'カード', accounts: '口座' };

function transferButton(kind, id) {
  if (!otherProfiles().length) return '';
  return `<div class="group" style="margin-top:24px"><button type="button" class="row link" data-action="transfer" data-kind="${kind}" data-id="${esc(id)}">⇄ 他のユーザーへコピー・移動</button></div>`;
}

// 端末に保存されているそのユーザーのデータを、書き込まずに読む
function peekData(pid) {
  return readStoredData(pid) || emptyData();
}

// 移動するときに一緒に動かしたいもの（カード→その支出、口座→そのカードと支出）
function dependentsOf(kind, id) {
  if (kind === 'cards') return { costs: db.costs.filter((x) => x.method === 'creditCard' && x.cardId === id).map((x) => x.id), cards: [] };
  if (kind === 'accounts') {
    return {
      costs: db.costs.filter((x) => x.method === 'bankDebit' && x.accountId === id).map((x) => x.id),
      cards: db.cards.filter((c) => c.accountId === id).map((c) => c.id),
    };
  }
  return { costs: [], cards: [] };
}

// 選んだものが使っているのに、選ばれていないカード・口座（＝送り先での扱いを決めるもの）
function neededRefs(sel, choiceOf) {
  const cards = [];
  const accounts = [];
  const add = (list, chosen, exists, id, why) => {
    if (!id || chosen.has(id) || !exists(id)) return;
    let e = list.find((x) => x.id === id);
    if (!e) list.push((e = { id, why: [] }));
    if (!e.why.includes(why)) e.why.push(why);
  };
  const addCard = (id, why) => add(cards, sel.cards, card, id, why);
  const addAccount = (id, why) => add(accounts, sel.accounts, account, id, why);
  for (const id of sel.costs) {
    const x = byId(db.costs, id);
    if (!x) continue;
    if (x.method === 'creditCard') addCard(x.cardId, x.name);
    if (x.method === 'bankDebit') addAccount(x.accountId, x.name);
  }
  for (const id of sel.cards) {
    const c = card(id);
    if (c) addAccount(c.accountId, `💳 ${c.name}`);
  }
  for (const e of cards) {
    const c = card(e.id);
    if (choiceOf('cards', e.id) === 'copy') addAccount(c.accountId, `💳 ${c.name}`);
  }
  return { cards, accounts };
}

function openTransferSheet(pre = {}) {
  const others = otherProfiles();
  if (!others.length) {
    alert('ほかのユーザーがいません。設定タブの「＋ ユーザーを追加」で追加してください。');
    return;
  }
  const checked = (kind, id) => ((pre[kind] || []).includes(id) ? 'checked' : '');
  const pick = (kind, id, main, right = '') => `
    <label class="row pick">
      <input type="checkbox" data-kind="${kind}" value="${esc(id)}" ${checked(kind, id)}>
      <div class="main">${main}<div class="meta warn" data-dup="${kind}:${esc(id)}" hidden>送り先に同じものがあります</div></div>
      ${right ? `<div class="right">${right}</div>` : ''}
    </label>`;
  const allBtn = (kind, n) => (n ? `<button type="button" class="small-btn" data-all="${kind}">すべて選択</button>` : '');
  const list = (kind, items) => `<div class="group">${items.length ? items.join('') : `<div class="row muted">${XFER_KINDS[kind]}がありません</div>`}</div>`;

  const costs = sortedCosts().map((x) => {
    const cat = category(x.categoryId);
    return pick('costs', x.id, `<div class="name">${esc(x.name)}</div><div class="meta">${cat ? `${esc(cat.icon)} ${esc(cat.name)} ・ ` : ''}${methodIcon(x)} ${esc(paymentSummary(x))}</div>`, `<div class="amount">${costAmount(x)}</div>`);
  });
  const cards = sortedCards().map((c) => {
    const a = account(c.accountId);
    return pick('cards', c.id, `<div class="name">${cardFaceHtml(c, 'mini')} ${esc(c.name)}${c.last4 ? ` <span class="meta">末尾 ${esc(c.last4)}</span>` : ''}</div><div class="meta">↳ ${a ? esc(accountName(a)) : '引き落とし口座 未設定'}</div>`);
  });
  const accounts = sortedAccounts().map((a) =>
    pick('accounts', a.id, `<div class="name">🏦 ${esc(accountName(a))} <span class="meta">${ACCOUNT_TYPES[a.type] || ''}</span></div>`)
  );

  const body = `
    ${sectionTitle('送り先')}
    <div class="group">
      ${selectField('送り先のユーザー', 'to', options(others.map((p) => [p.id, p.name]), others[0].id))}
      ${selectField('方法', 'mode', options([['copy', 'コピー（元にも残す）'], ['move', '移動（元からは消す）']], 'copy'))}
    </div>
    <p class="footnote">「${esc(currentProfile().name)}」のデータから選んで送ります。移動を選ぶと、カードや口座にチェックしたとき、それを使っている支出なども自動でチェックします。</p>
    ${sectionTitle('支出', allBtn('costs', costs.length))}
    ${list('costs', costs)}
    ${sectionTitle('クレジットカード', allBtn('cards', cards.length))}
    ${list('cards', cards)}
    ${sectionTitle('銀行口座', allBtn('accounts', accounts.length))}
    ${list('accounts', accounts)}
    <div id="xfer-refs"></div>
    <div id="xfer-warn"></div>`;

  const readSel = (form) => {
    const s = { costs: new Set(), cards: new Set(), accounts: new Set() };
    form.querySelectorAll('input[data-kind]:checked').forEach((cb) => s[cb.dataset.kind].add(cb.value));
    return s;
  };
  const readChoices = (form) => {
    const ch = { cards: {}, accounts: {} };
    form.querySelectorAll('select[data-ref]').forEach((s) => (ch[s.dataset.ref][s.dataset.id] = s.value));
    return ch;
  };

  const form = openSheet({
    title: 'コピー・移動',
    submitLabel: 'コピー',
    body,
    onSubmit: (d, f) => {
      const sel = readSel(f);
      const n = sel.costs.size + sel.cards.size + sel.accounts.size;
      if (!n) return fieldError('コピー・移動するものを選んでください');
      const to = profile(d.to);
      if (!to) return false;
      if (d.mode === 'move' && !confirm(`選んだ ${n}件 を「${to.name}」へ移動します。\n「${currentProfile().name}」からは消えます。よろしいですか？`)) return false;
      runTransfer({ toPid: to.id, mode: d.mode, sel, choices: readChoices(f) });
    },
  });

  const el = form.elements;
  const update = () => {
    const sel = readSel(form);
    const dest = peekData(el.to.value);
    const mode = el.mode.value;
    form.querySelector('.sheet-head [type=submit]').textContent = mode === 'move' ? '移動' : 'コピー';

    // 送り先にすでに同じものがあるか
    form.querySelectorAll('[data-dup]').forEach((m) => {
      const [kind, id] = m.dataset.dup.split(':');
      let dup = false;
      if (kind === 'costs') { const x = byId(db.costs, id); dup = !!x && dest.costs.some((y) => trimmed(y.name) === trimmed(x.name)); }
      if (kind === 'cards') { const x = card(id); dup = !!x && dest.cards.some((y) => sameCard(y, x)); }
      if (kind === 'accounts') { const x = account(id); dup = !!x && dest.accounts.some((y) => sameAccount(y, x)); }
      m.hidden = !(dup && form.querySelector(`input[data-kind="${kind}"][value="${CSS.escape(id)}"]`).checked);
    });

    // 使っているカード・口座の扱い（今の選択を引き継ぐ）
    const prev = readChoices(form);
    const matchOf = (kind, id) => (kind === 'cards' ? dest.cards.find((y) => sameCard(y, card(id))) : dest.accounts.find((y) => sameAccount(y, account(id))));
    const choiceOf = (kind, id) => {
      const has = !!matchOf(kind, id);
      const v = prev[kind][id];
      if (v && (v !== 'link' || has)) return v;
      return has ? 'link' : 'copy';
    };
    const refs = neededRefs(sel, choiceOf);
    const refRow = (kind, e) => {
      const name = kind === 'cards' ? `💳 ${esc(card(e.id).name)}` : `🏦 ${esc(accountName(account(e.id)))}`;
      const opts = [];
      if (matchOf(kind, e.id)) opts.push(['link', '送り先の同じものにつなぐ']);
      opts.push(['copy', '一緒にコピーする'], ['unset', '未設定にする']);
      const why = e.why.slice(0, 3).map((w) => `「${esc(w)}」`).join('') + (e.why.length > 3 ? ` ほか${e.why.length - 3}件` : '');
      return `<div class="field stack">
          <label>${name}</label>
          <div class="meta">${why}で使用</div>
          <select data-ref="${kind}" data-id="${esc(e.id)}" style="direction:ltr;text-align:left">${options(opts, choiceOf(kind, e.id))}</select>
        </div>`;
    };
    const rows = [...refs.cards.map((e) => refRow('cards', e)), ...refs.accounts.map((e) => refRow('accounts', e))];
    form.querySelector('#xfer-refs').innerHTML = rows.length
      ? sectionTitle('使っているカード・口座の扱い') +
        `<div class="group">${rows.join('')}</div>
        <p class="footnote">送り先に同じカード（名前と末尾4桁が同じ）や同じ口座（銀行名・支店名・種類が同じ）があれば、そちらにつなげます。カテゴリーとアプリ用ショートカットは、送り先の同じ名前のものを使い、なければ作ります。</p>`
      : '';

    // 移動したときに、元に残って支払い先がなくなるもの
    let warn = '';
    if (mode === 'move') {
      const lostCosts = db.costs.filter(
        (x) => !sel.costs.has(x.id) && ((x.method === 'creditCard' && sel.cards.has(x.cardId)) || (x.method === 'bankDebit' && sel.accounts.has(x.accountId)))
      ).length;
      const lostCards = db.cards.filter((c) => !sel.cards.has(c.id) && sel.accounts.has(c.accountId)).length;
      const parts = [lostCosts ? `支出 ${lostCosts}件` : '', lostCards ? `カード ${lostCards}枚` : ''].filter(Boolean);
      if (parts.length) warn = `<p class="footnote warn-text">⚠️ チェックしていない${parts.join('・')}は「${esc(currentProfile().name)}」に残り、カード・口座が「未設定」になります。</p>`;
    }
    form.querySelector('#xfer-warn').innerHTML = warn;
  };

  // 移動のとき、カード・口座にチェックしたら、それを使っているものもチェックする
  const cascade = (kind, id) => {
    const dep = dependentsOf(kind, id);
    const tick = (k, i) => {
      const cb = form.querySelector(`input[data-kind="${k}"][value="${CSS.escape(i)}"]`);
      if (cb && !cb.checked) { cb.checked = true; if (k === 'cards') cascade('cards', i); }
    };
    dep.costs.forEach((i) => tick('costs', i));
    dep.cards.forEach((i) => tick('cards', i));
  };
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.kind && t.checked && el.mode.value === 'move') cascade(t.dataset.kind, t.value);
    if (t === el.mode && t.value === 'move') {
      form.querySelectorAll('input[data-kind="cards"]:checked, input[data-kind="accounts"]:checked').forEach((cb) => cascade(cb.dataset.kind, cb.value));
    }
    update();
  });
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-all]');
    if (!b) return;
    const boxes = [...form.querySelectorAll(`input[data-kind="${b.dataset.all}"]`)];
    const on = !boxes.every((cb) => cb.checked);
    boxes.forEach((cb) => (cb.checked = on));
    if (on && el.mode.value === 'move') boxes.forEach((cb) => cascade(cb.dataset.kind, cb.value));
    update();
  });
  update();
}

// 送り先のデータ dest に、元のデータ src から選んだものを新しいIDで加える
function applyTransfer(dest, src, sel, choices) {
  const now = Date.now();
  const done = { cards: new Map(), accounts: new Map() };
  const mapByName = (list, item, make) => {
    if (!item) return '';
    let t = list.find((x) => trimmed(x.name) === trimmed(item.name));
    if (!t) list.push((t = make()));
    return t.id;
  };
  const mapCategory = (id) =>
    mapByName(dest.categories, byId(src.categories, id), () => {
      const c = byId(src.categories, id);
      return { ...c, id: uid(), order: dest.categories.reduce((m, x) => Math.max(m, Number(x.order) || 0), -1) + 1 };
    });
  const mapShortcut = (id) => mapByName(dest.shortcuts, byId(src.shortcuts, id), () => ({ ...byId(src.shortcuts, id), id: uid() }));
  const resolve = (kind, id, same, copy) => {
    if (!id) return '';
    if (done[kind].has(id)) return done[kind].get(id);
    const x = byId(src[kind], id);
    let out = '';
    if (x) {
      const choice = sel[kind].has(id) ? 'copy' : choices[kind][id] || 'copy';
      if (choice !== 'unset') {
        const match = choice === 'link' ? dest[kind].find((y) => same(y, x)) : null;
        if (match) out = match.id;
        else {
          const n = copy(x);
          dest[kind].push(n);
          out = n.id;
        }
      }
    }
    done[kind].set(id, out);
    return out;
  };
  // 口座をコピーするときは、その口座の残高の記録と入金予定も一緒に送る
  const resolveAccount = (id) =>
    resolve('accounts', id, sameAccount, (a) => {
      const n = { ...a, id: uid(), createdAt: a.createdAt || now, appShortcutId: mapShortcut(a.appShortcutId) };
      for (const b of src.balances || []) if (b.accountId === a.id) dest.balances.push({ ...b, id: uid(), accountId: n.id });
      for (const x of src.incomes || []) if (x.accountId === a.id) dest.incomes.push({ ...x, id: uid(), accountId: n.id });
      return n;
    });
  const resolveCard = (id) =>
    resolve('cards', id, sameCard, (c) => ({ ...c, id: uid(), createdAt: c.createdAt || now, accountId: resolveAccount(c.accountId), appShortcutId: mapShortcut(c.appShortcutId) }));

  sel.accounts.forEach(resolveAccount);
  sel.cards.forEach(resolveCard);
  let count = sel.accounts.size + sel.cards.size;
  for (const x of src.costs) {
    if (!sel.costs.has(x.id)) continue;
    dest.costs.push({
      ...x,
      id: uid(),
      createdAt: x.createdAt || now,
      categoryId: mapCategory(x.categoryId),
      accountId: x.method === 'bankDebit' ? resolveAccount(x.accountId) : '',
      cardId: x.method === 'creditCard' ? resolveCard(x.cardId) : '',
    });
    count++;
  }
  return count;
}

// 移動したものを元のデータから消す（残ったものの参照は「未設定」に）
function removeTransferred(d, sel) {
  d.costs = d.costs.filter((x) => !sel.costs.has(x.id));
  d.cards = d.cards.filter((x) => !sel.cards.has(x.id));
  d.accounts = d.accounts.filter((x) => !sel.accounts.has(x.id));
  d.costs.forEach((y) => {
    if (sel.cards.has(y.cardId)) y.cardId = '';
    if (sel.accounts.has(y.accountId)) y.accountId = '';
  });
  d.cards.forEach((c) => { if (sel.accounts.has(c.accountId)) c.accountId = ''; });
  // 移動した口座の残高の記録と入金予定は、口座と一緒に送ったので消す
  d.balances = d.balances.filter((b) => !sel.accounts.has(b.accountId));
  d.incomes = d.incomes.filter((x) => !sel.accounts.has(x.accountId));
}

let transferring = false;
async function runTransfer({ toPid, mode, sel, choices }) {
  if (transferring) return;
  transferring = true;
  const srcPid = profiles.current;
  const src = JSON.parse(JSON.stringify(db));
  const to = profile(toPid);
  toast(`「${to.name}」へ送っています…`);
  try {
    // 送り先がGoogle連携済みなら、先にドライブの最新を取ってから加える
    let dest = peekData(toPid);
    let drive = null; // { fileId } … 加えたあとドライブへ送れるとき
    let driveNote = '';
    if (to.google && GOOGLE_CLIENT_ID) {
      if (!tokenFor(toPid)) driveNote = 'Googleのログインが切れているため、このiPhoneにだけ保存しました。';
      else if (!navigator.onLine) driveNote = 'オフラインのため、このiPhoneにだけ保存しました。';
      else {
        try {
          const meta = syncMeta(toPid);
          const file = await findDriveFile(toPid);
          let conflict = false;
          if (file && !(file.id === meta.fileId && file.modifiedTime === meta.remoteModified)) {
            const remote = await downloadDriveFile(toPid, file.id);
            const localDirty = dest.updatedAt !== meta.syncedAt;
            if (!localDirty || isEmptyData(dest) || remote.updatedAt === dest.updatedAt) dest = remote;
            else conflict = true;
          }
          if (conflict) driveNote = 'このiPhoneとGoogleドライブの両方に変更があったため、このiPhoneにだけ保存しました。';
          else drive = { fileId: file ? file.id : null };
        } catch (e) {
          console.warn('transfer:', e);
          driveNote = e instanceof NeedKey
            ? 'Googleドライブのデータは暗号化されていて、このiPhoneに鍵がないため、このiPhoneにだけ保存しました。'
            : 'Googleドライブに接続できなかったため、このiPhoneにだけ保存しました。';
        }
      }
      if (driveNote) driveNote += `「${to.name}」に切り替えたときに同期されます。`;
    }
    // 待っている間に送り先へ切り替えていたら、今のデータに加える
    const destIsOpen = profiles.current === toPid;
    if (destIsOpen) { dest = db; drive = null; driveNote = ''; }

    let count;
    if (destIsOpen) {
      if (!save(() => { count = applyTransfer(dest, src, sel, choices); })) return;
    } else {
      count = applyTransfer(dest, src, sel, choices);
      dest.updatedAt = Math.max(Date.now(), dest.updatedAt + 1);
      writeData(toPid, dest);
    }

    if (drive) {
      try {
        const f = await uploadDriveFile(toPid, dest, drive.fileId);
        setSyncMeta(toPid, { fileId: f.id, syncedAt: dest.updatedAt, remoteModified: f.modifiedTime, lastSync: Date.now() });
      } catch (e) {
        console.warn('transfer:', e);
        driveNote = `Googleドライブへの保存に失敗しました。「${to.name}」に切り替えたときに同期されます。`;
      }
    }

    if (mode === 'move') {
      if (profiles.current === srcPid) {
        if (!save(() => removeTransferred(db, sel))) {
          alert('送り先には保存されました。元のデータもこの端末に残っています。');
          return;
        }
      } else {
        const d = peekData(srcPid);
        removeTransferred(d, sel);
        d.updatedAt = Math.max(Date.now(), d.updatedAt + 1);
        writeData(srcPid, d);
      }
    }
    render();
    toast(`${count}件を「${to.name}」へ${mode === 'move' ? '移動' : 'コピー'}しました`);
    if (driveNote) setTimeout(() => alert(driveNote), 300);
  } catch (e) {
    console.error(e);
    alert('コピー・移動できませんでした: ' + e.message);
  } finally {
    transferring = false;
  }
}

const DRIVE_FILE = 'kakei-data.json';
const OAUTH_KEY = 'kakei-oauth';
function syncKey(pid) {
  return `kakei-sync:${pid}`;
}

function syncMeta(pid = profiles.current) {
  try {
    return JSON.parse(localStorage.getItem(syncKey(pid))) || {};
  } catch (e) {
    return {};
  }
}
function setSyncMeta(pid, patch) {
  const m = { ...syncMeta(pid), ...patch };
  localStorage.setItem(syncKey(pid), JSON.stringify(m));
  return m;
}
function tokenFor(pid) {
  const m = syncMeta(pid);
  return m.token && m.tokenExp > Date.now() + 60 * 1000 ? m.token : null;
}
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

// status: idle / syncing / ok / needAuth / offline / error / conflict（ユーザーごと）
const syncStates = {};
const syncStateOf = (pid) => syncStates[pid] || { status: 'idle', message: '' };
// 同期するユーザー（まとめて表示ならまとめている全員、ふだんは今のユーザー）
const syncTargets = () => (isCombined() ? combinedPids() : [profiles.current]);
function syncAll() {
  return Promise.all(syncTargets().map((pid) => syncNow({ pid })));
}
function setSync(pid, status, message = '') {
  syncStates[pid] = { status, message };
  if (!syncTargets().includes(pid)) return;
  if (sheetEl.hidden && currentTab === 'settings') render();
  else {
    renderProfileButton();
    const banner = document.querySelector('.sync-banners');
    if (banner) banner.outerHTML = syncBanner();
  }
}

function driveSyncInfo(pid) {
  const meta = syncMeta(pid);
  const dirty = dataOf(pid).updatedAt !== meta.syncedAt;
  const state = syncStateOf(pid);
  const time = meta.lastSync
    ? new Date(meta.lastSync).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
  let status = state.status;
  if (!navigator.onLine) status = 'offline';
  else if (!tokenFor(pid)) status = 'needAuth';
  switch (status) {
    case 'offline':
      if (!navigator.onLine) return { status, text: 'オフライン · オンラインになったら同期' };
      return { status: 'pending', text: '同期待ち' };
    case 'needAuth': return { status, text: '再接続が必要です', action: 'google-connect', label: '再接続' };
    case 'needKey': return { status, text: '同期には暗号化の鍵が必要です', action: 'enc-restore', label: '鍵を入れる' };
    case 'error': return { status, text: '同期に失敗しました', detail: state.message, action: 'sync-now', label: '再試行' };
    case 'conflict': return { status, text: 'この端末とDriveの両方で変更されています', action: 'sync-now', label: '選ぶ' };
    default:
      if (dirty) return { status: 'pending', text: '同期待ち' };
      if (status === 'syncing') return { status, text: '同期中…' };
      return { status: time ? 'ok' : 'pending', text: time ? `同期済み · 最終同期 ${time}` : '同期待ち' };
  }
}

function syncStatusText(pid = profiles.current) {
  return driveSyncInfo(pid).text;
}

function syncBanner() {
  const parts = syncTargets().flatMap((pid) => {
    const p = profile(pid);
    if (!p || !p.google) return [];
    const info = driveSyncInfo(pid);
    const who = isCombined() ? `${userMark(pid)}<b>${esc(p.name)}</b> · ` : '';
    const button = info.action
      ? `<button class="small-btn" data-action="${info.action}" data-id="${esc(pid)}">${info.label}</button>`
      : '';
    return [`<div class="sync-banner ${info.status}">
      <div class="main">${who}この端末に保存済み<div>Drive · ${esc(info.text)}</div>
      ${info.detail ? `<div class="meta">${esc(info.detail)}</div>` : ''}</div>${button}
    </div>`];
  });
  return `<div class="sync-banners" aria-live="polite">${parts.join('')}</div>`;
}

function startGoogleAuth(pid) {
  if (!GOOGLE_CLIENT_ID) {
    alert('Google連携の準備（クライアントIDの設定）がまだ済んでいません。');
    return;
  }
  const p = profile(pid);
  const state = uid();
  localStorage.setItem(OAUTH_KEY, JSON.stringify({ state, pid, at: Date.now() }));
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: `${DRIVE_SCOPE} email`,
    include_granted_scopes: 'true',
    state,
  });
  // 連携済みならそのアカウントで、初めてならアカウントを選ぶ画面を出す
  if (p && p.google) params.set('login_hint', p.google.email);
  else params.set('prompt', 'select_account');
  location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

// Googleのログイン画面から戻ってきたとき、URLの # から結果を取り出す（すぐにURLから消す）
function takeAuthResponse() {
  if (!/[#&](access_token|error)=/.test(location.hash)) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  let pending = null;
  try {
    pending = JSON.parse(localStorage.getItem(OAUTH_KEY));
  } catch (e) { /* 何もしない */ }
  localStorage.removeItem(OAUTH_KEY);
  if (!pending || pending.state !== h.get('state') || !profile(pending.pid)) {
    return { error: 'Googleとの連携を確認できませんでした。もう一度お試しください。' };
  }
  if (h.get('error')) return { pid: pending.pid, error: h.get('error') === 'access_denied' ? 'Googleとの連携をキャンセルしました。' : `Googleとの連携に失敗しました（${h.get('error')}）。` };
  const scopes = (h.get('scope') || '').split(' ');
  if (!scopes.includes(DRIVE_SCOPE)) {
    return { pid: pending.pid, error: 'Googleドライブへの保存が許可されませんでした。連携するときに、ドライブへのアクセスにチェックを入れてください。' };
  }
  return {
    pid: pending.pid,
    token: h.get('access_token'),
    tokenExp: Date.now() + (Number(h.get('expires_in')) || 3600) * 1000,
  };
}

async function completeAuth(auth) {
  const p = profile(auth.pid);
  let email = '';
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${auth.token}` } });
    if (!res.ok) throw new Error(res.status);
    email = (await res.json()).email || '';
  } catch (e) {
    alert('Googleアカウントの情報を読み取れませんでした。通信状態を確かめて、もう一度お試しください。');
    return;
  }
  if (!email) { alert('Googleアカウントのメールアドレスを読み取れませんでした。'); return; }
  // ユーザーとGoogleアカウントの取り違えを防ぐ
  if (p.google && p.google.email !== email) {
    alert(`「${p.name}」は ${p.google.email} と連携しています。\n${email} ではなく、${p.google.email} でログインしてください。`);
    setSync(p.id, 'needAuth');
    return;
  }
  const other = profiles.list.find((x) => x !== p && x.google && x.google.email === email);
  if (other) {
    alert(`${email} は「${other.name}」と連携しています。\nデータが混ざらないよう、「${p.name}」には別のGoogleアカウントを選んでください。`);
    return;
  }
  const first = !p.google;
  if (first) {
    p.google = { email };
    saveProfiles();
    // 前に連携していたときの記録は使わない
    localStorage.removeItem(syncKey(p.id));
  }
  setSyncMeta(p.id, { token: auth.token, tokenExp: auth.tokenExp });
  render();
  if (first) toast(`${p.name} を ${email} と連携しました`);
  if (!syncTargets().includes(p.id)) syncNow({ pid: p.id });
  await syncAll();
}

function unlinkGoogle(pid) {
  const p = profile(pid);
  if (!p || !p.google) return;
  if (!confirm(`「${p.name}」と ${p.google.email} の連携を解除しますか？\nこのiPhoneのデータはそのまま残ります。Googleドライブに保存したデータも残ります。`)) return;
  delete p.google;
  saveProfiles();
  localStorage.removeItem(syncKey(pid));
  delete syncStates[pid];
  closeSheet();
  render();
}

class NeedAuth extends Error {}

async function driveFetch(pid, url, opts = {}) {
  const token = tokenFor(pid);
  if (!token) throw new NeedAuth();
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    setSyncMeta(pid, { token: null });
    throw new NeedAuth();
  }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).error.message; } catch (e) { /* 何もしない */ }
    throw new Error(`（${res.status}${msg ? ` ${msg}` : ''}）`);
  }
  return res;
}

async function findDriveFile(pid) {
  const q = encodeURIComponent(`name='${DRIVE_FILE}' and trashed=false`);
  const res = await driveFetch(pid, `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime%20desc&fields=files(id,modifiedTime)`);
  return (await res.json()).files[0] || null;
}

async function downloadDriveFile(pid, id) {
  const res = await driveFetch(pid, `https://www.googleapis.com/drive/v3/files/${id}?alt=media`);
  const parsed = await decodeFromDrive(pid, await res.json());
  if (!parsed || !Array.isArray(parsed.costs)) throw new Error('（Googleドライブのデータの形式が違います）');
  return normalize(parsed);
}

// data はそのユーザーのデータ（暗号化していれば暗号化して送る）。新しいファイルなら作る。戻り値は { id, modifiedTime }
async function uploadDriveFile(pid, data, fileId) {
  const f = await uploadDriveBody(pid, await encodeForDrive(pid, data), fileId);
  encUploaded(pid);
  return f;
}
async function uploadDriveBody(pid, body, fileId) {
  if (fileId) {
    const res = await driveFetch(pid, `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,modifiedTime`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return res.json();
  }
  const boundary = `kakei-${uid()}`;
  const meta = JSON.stringify({ name: DRIVE_FILE, parents: ['appDataFolder'], mimeType: 'application/json' });
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const res = await driveFetch(pid, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  return res.json();
}

const isEmptyData = (d) => !d.costs.length && !d.cards.length && !d.accounts.length && !d.balances.length && !d.incomes.length;

const syncing = {}; // ユーザーごとの、同期中の Promise
const syncAgain = new Set();
let syncDeferred = false;
let pushTimer = null;

function schedulePush() {
  if (!currentProfile().google) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushTimer = null; syncNow(); }, 1500);
}

// 今のユーザーの、まだ送っていない変更をすぐ送る
async function flushSync() {
  const pid = profiles.current;
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
    await syncNow({ force: true, pid });
  }
  if (syncing[pid]) await syncing[pid].catch(() => {});
}

// そのユーザーのデータを置き換える（今開いているユーザーなら db も）
function storeData(pid, d) {
  writeData(pid, d);
  if (pid === profiles.current) db = d;
}

// Googleドライブと比べて、新しいほうに合わせる（pid のユーザーについて）
async function syncNow({ force = false, pid = profiles.current } = {}) {
  const p = profile(pid);
  if (!p || !p.google || !GOOGLE_CLIENT_ID) return;
  if (brokenPids.has(pid)) { setSync(pid, 'error', 'この端末のデータが読めないため同期を止めています'); return; }
  if (syncing[pid]) { syncAgain.add(pid); return syncing[pid]; }
  // 編集画面を開いている間はデータを入れ替えない（閉じたら同期する）
  if (!force && !sheetEl.hidden) { syncDeferred = true; return; }
  if (!tokenFor(pid)) { setSync(pid, 'needAuth'); return; }
  if (!navigator.onLine) { setSync(pid, 'offline'); return; }
  setSync(pid, 'syncing');
  syncing[pid] = (async () => {
    const meta = syncMeta(pid);
    const push = async () => {
      const d = dataOf(pid);
      const at = d.updatedAt;
      const f = await uploadDriveFile(pid, d, meta.fileId);
      setSyncMeta(pid, { fileId: f.id, syncedAt: at, remoteModified: f.modifiedTime, lastSync: Date.now() });
    };
    let deferred = false;
    const pull = (remote, file) => {
      // 取りに行っている間に編集画面が開かれたら、入力が消えないよう閉じてからにする
      if (!sheetEl.hidden) { deferred = syncDeferred = true; return; }
      storeData(pid, remote);
      setSyncMeta(pid, { fileId: file.id, syncedAt: remote.updatedAt, remoteModified: file.modifiedTime, lastSync: Date.now() });
      render();
    };
    try {
      // 暗号化しているのに、このiPhoneに鍵がない
      const enc = encConfig(pid);
      if (enc) {
        const k = await getDataKey(pid);
        if (!k || k.keyId !== enc.keyId) throw new NeedKey(pid);
      }
      const file = await findDriveFile(pid);
      const localDirty = () => dataOf(pid).updatedAt !== meta.syncedAt;
      if (!file) {
        meta.fileId = null;
        await push();
      } else if (file.modifiedTime === meta.remoteModified && file.id === meta.fileId) {
        // ドライブ側は前回から変わっていない
        if (localDirty()) await push();
        else setSyncMeta(pid, { lastSync: Date.now() });
      } else {
        meta.fileId = file.id;
        const remote = await downloadDriveFile(pid, file.id);
        const local = dataOf(pid);
        if (!localDirty() || isEmptyData(local) || remote.updatedAt === local.updatedAt) pull(remote, file);
        else if (isEmptyData(remote)) await push();
        else {
          setSync(pid, 'conflict');
          // ほかの画面（別のユーザーの「どちらを使いますか」など）が開いていたら、あとで選んでもらう
          if (!sheetEl.hidden) return;
          const choice = await chooseConflict(pid, remote);
          if (choice === 'remote') pull(remote, file);
          else if (choice === 'local') await push();
          else return; // 選ばずに閉じた
        }
      }
      if (!deferred) await encAfterSync(pid, push);
      setSync(pid, deferred ? 'idle' : 'ok');
    } catch (e) {
      if (e instanceof NeedAuth) setSync(pid, 'needAuth');
      else if (e instanceof NeedKey) setSync(pid, 'needKey');
      else if (!navigator.onLine) setSync(pid, 'offline');
      else setSync(pid, 'error', e.message);
      console.warn('sync:', e);
    }
  })().finally(() => {
    delete syncing[pid];
    if (syncAgain.has(pid)) { syncAgain.delete(pid); syncNow({ pid }); }
  });
  return syncing[pid];
}

let conflictResolve = null;
function chooseConflict(pid, remote) {
  const fmt = (t) => (t ? new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '不明');
  const count = (d) => `支出 ${d.costs.length}件・カード ${d.cards.length}枚・口座 ${d.accounts.length}件`;
  const p = profile(pid);
  const local = dataOf(pid);
  return new Promise((resolve) => {
    conflictResolve = resolve;
    const form = openSheet({
      title: 'どちらを使いますか？',
      submitLabel: '',
      body: `
        <p class="footnote" style="margin-top:16px">「${esc(p.name)}」のデータが、このiPhoneとGoogleドライブ（${esc(p.google.email)}）の両方で変わっています。使うほうを選んでください。選ばなかったほうは上書きされます。</p>
        <div class="group" style="margin-top:12px">
          <button type="button" class="row" data-choice="remote"><span class="emoji">☁️</span><div class="main"><div class="name">Googleドライブのデータ</div><div class="meta">${fmt(remote.updatedAt)} 更新・${count(remote)}</div></div></button>
          <button type="button" class="row" data-choice="local"><span class="emoji">📱</span><div class="main"><div class="name">このiPhoneのデータ</div><div class="meta">${fmt(local.updatedAt)} 更新・${count(local)}</div></div></button>
        </div>`,
      onSubmit: () => {},
    });
    form.querySelectorAll('[data-choice]').forEach((b) =>
      b.addEventListener('click', () => {
        const r = conflictResolve;
        conflictResolve = null;
        closeSheet();
        r(b.dataset.choice);
      })
    );
  });
}

/* ---------- バックアップ ---------- */

async function exportData() {
  if (!confirm('書き出したファイルは暗号化されません（Googleドライブの暗号化をオンにしていても同じです）。\n支出・カード・口座の情報が、そのまま読める形で入ります。保管場所に気をつけてください。\n\n書き出しますか？')) return;
  const date = new Date().toISOString().slice(0, 10);
  const fileName = `kakei-backup-${currentProfile().name.replace(/[\\/:*?"<>|\s]/g, '_')}-${date}.json`;
  await shareOrDownload(new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' }), fileName);
}

// iPhoneでは共有シート（「ファイルに保存」など）、それ以外はダウンロード
async function shareOrDownload(blob, fileName) {
  const file = new File([blob], fileName, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: fileName });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || !Array.isArray(parsed.costs)) throw new Error('形式が違います');
      const n = normalize(parsed);
      if (!confirm(`支出 ${n.costs.length}件、カード ${n.cards.length}枚、口座 ${n.accounts.length}件を読み込みます。\n今のデータは置き換わります。よろしいですか？`)) return;
      if (save(() => { db = n; })) toast('読み込みました');
    } catch (e) {
      alert('読み込めませんでした: ' + e.message);
    }
  };
  reader.readAsText(file);
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2000);
}

/* ---------- イベント ---------- */

document.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('.tabbar [data-tab]');
  if (tabBtn) {
    currentTab = tabBtn.dataset.tab;
    render();
    window.scrollTo(0, 0);
    return;
  }
  if (e.target === sheetEl) { closeSheet(); return; }

  const el = e.target.closest('[data-action]');
  if (!el) return;
  let id = el.dataset.id;
  // まとめて表示の一覧から開くときは、そのユーザーのデータに切り替えてから元の id で開く
  const owner = isCombined() ? splitId(id) : null;
  if (owner && profile(owner.pid) && ['edit-cost', 'edit-card', 'edit-account', 'login-choose', 'edit-balance', 'edit-income'].includes(el.dataset.action)) {
    useProfileData(owner.pid);
    sheetOwner = owner.pid;
    id = owner.id;
  }
  const inView = !!el.closest('#view');
  switch (el.dataset.action) {
    case 'add':
      if (isCombined()) pickUserThen(currentTab === 'costs' ? '支出を追加' : '追加', TABS[currentTab].add);
      else TABS[currentTab].add();
      break;
    case 'close-sheet': closeSheet(); break;
    case 'edit-cost': openCostSheet(byId(db.costs, id)); break;
    case 'edit-card': openCardSheet(card(id), { fromFee: el.dataset.from === 'fee' }); break;
    case 'login-choose': openLoginChooser(el.dataset.kind === 'card' ? card(id) : account(id)); break;
    case 'appstore-search': searchAppStore(el.closest('form')); break;
    case 'edit-account': openAccountSheet(account(id)); break;
    case 'edit-category': openCategorySheet(category(id)); break;
    case 'add-card':
      if (isCombined() && inView) { pickUserThen('クレジットカードを追加', () => openCardSheet(null)); break; }
      { const o = sheetOwner; closeSheet(); sheetOwner = o; }
      openCardSheet(null);
      break;
    case 'add-account':
      if (isCombined() && inView) { pickUserThen('銀行口座を追加', () => openAccountSheet(null)); break; }
      { const o = sheetOwner; closeSheet(); sheetOwner = o; }
      openAccountSheet(null);
      break;
    case 'edit-balance': openBalanceSheet(byId(db.balances, id)); break;
    case 'edit-income': openIncomeSheet(byId(db.incomes, id)); break;
    case 'add-balance':
    case 'add-income': {
      const open = el.dataset.action === 'add-balance' ? openBalanceSheet : openIncomeSheet;
      let acc = el.dataset.account || '';
      if (isCombined() && inView) {
        const o = splitId(acc);
        if (o && profile(o.pid)) { useProfileData(o.pid); sheetOwner = o.pid; acc = o.id; open(null, acc); break; }
        pickUserThen(el.dataset.action === 'add-balance' ? '残高を記録' : '入金予定を追加', () => open(null));
        break;
      }
      { const o = sheetOwner; closeSheet(); sheetOwner = o; }
      open(null, acc);
      break;
    }
    case 'combine-choose': closeSheet(); openCombineSheet(); break;
    case 'add-category': openCategorySheet(null); break;
    case 'edit-shortcut': openShortcutSheet(shortcut(id)); break;
    case 'add-shortcut': openShortcutSheet(null); break;
    case 'select-month':
      if (chartDragEnded) break; // なぞって期間を選んだ直後のクリックは無視する
      selectedMonth = Number(el.dataset.idx); render(); break;
    case 'period-apply': applyChartDraft(); break;
    case 'bal-select-month': balChartSel = Number(el.dataset.idx); render(); break;
    case 'bal-chart-acc': balChartAcc = el.dataset.acc; render(); break;
    case 'bal-chart-period': balChartMonths = Number(el.dataset.n) || 3; render(); break;
    case 'summary-mode': summaryMode = el.dataset.mode === 'next' ? 'next' : 'monthly'; render(); break;
    case 'period-reset': chartView = null; chartDraft = null; render(); break;
    case 'move-category': moveCategory(id, Number(el.dataset.dir)); break;
    case 'export': exportData(); break;
    case 'broken-data': openBrokenSheet(); break;
    case 'import': document.getElementById('import-file').click(); break;
    case 'switch-profile': openProfileSwitcher(); break;
    case 'switch-to': closeSheet(); switchProfile(id); break;
    case 'add-profile': closeSheet(); openProfileSheet(null); break;
    case 'transfer': closeSheet(); openTransferSheet(el.dataset.kind ? { [el.dataset.kind]: [id] } : {}); break;
    case 'edit-profile': openProfileSheet(profile(id)); break;
    case 'google-connect': startGoogleAuth(id || profiles.current); break;
    case 'google-unlink': unlinkGoogle(id); break;
    case 'sync-now': closeSheet(); if (id) syncNow({ pid: id }); else syncAll(); break;
    default: encAction(el.dataset.action, id || profiles.current);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'cost-search') { costSearch = e.target.value; applyCostSearch(); }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'period-from' || e.target.id === 'period-to') {
    const v = currentChartView();
    if (!chartDraft) chartDraft = { ...v };
    chartDraft[e.target.id === 'period-from' ? 'from' : 'to'] = Number(e.target.value);
    updateChartBand();
    return;
  }
  if (e.target.id === 'import-file' && e.target.files[0]) {
    importData(e.target.files[0]);
    e.target.value = '';
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !sheetEl.hidden) closeSheet();
});

// Googleのログイン画面から戻ってきたときは、連携したユーザーに切り替えて続きを行う
const authResponse = takeAuthResponse();
if (authResponse && authResponse.pid && authResponse.pid !== profiles.current) {
  profiles.current = authResponse.pid;
  saveProfiles();
  db = loadData();
}
render();
// 暗号化の鍵を読み込んでから同期する
preloadKeys()
  .catch((e) => console.warn('keys:', e))
  .then(() => {
    render();
    if (authResponse && authResponse.error) setTimeout(() => alert(authResponse.error), 300);
    else if (authResponse) completeAuth(authResponse);
    else syncAll();
  });

// 前面に戻ったとき・通信が戻ったときに、Googleドライブの最新を確かめる
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncAll();
  else if (pushTimer) flushSync(); // 裏に回る前に未保存の変更を送る
});
window.addEventListener('online', () => syncAll());
window.addEventListener('offline', () => {
  for (const pid of syncTargets()) {
    if (profile(pid)?.google) setSync(pid, 'offline');
  }
});

// 新しい版が公開されたら、開いたときにすぐ切り替える
let reloadPending = false;
function reloadForUpdate() {
  if (sheetEl.hidden) location.reload();
  else reloadPending = true; // 編集中は入力が消えないよう、画面を閉じてから
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) reloadForUpdate();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        // ホーム画面のアプリは閉じずに裏に残ることが多いので、前面に戻ったときにも確認する
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      })
      .catch((err) => console.warn('Service worker:', err));
  });
}

// 「ホーム画面に追加」したアプリのデータを、ブラウザが勝手に消さないように頼む
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}

'use strict';

/* =========================================================
 * Googleドライブのデータの暗号化
 *
 * ・ユーザーごとに、ランダムな256ビットの鍵（データ鍵）を作り、AES-256-GCMで暗号化してからドライブに保存する。
 * ・データ鍵は、このiPhoneの中（IndexedDB）に「取り出せない形」で保管する。ふだんは何も聞かずに自動で暗号化・復号する。
 * ・データ鍵の控えを、次の2通りで包んで（暗号化して）ドライブにも置く。機種変更やデータが消えたときに鍵を戻すため。
 *     - Face IDのパスキー（WebAuthn の PRF 拡張で、パスキーから鍵を作る。iOS 18.4以上）
 *     - 復旧コード（24文字。最初に1回だけ表示する）
 * ・共用ユーザーへは、QRコード、または一度だけ使えるコードで、データ鍵を1回だけ受け渡す。
 * app.js より先に読み込む（ここでは関数を定義するだけで、app.js の関数は呼ばれたときに使う）。
 * ========================================================= */

const ENC_PREFIX = 'kakei-enc:'; // localStorage：ユーザーごとの暗号化の設定（鍵の番号と、包んだ控え）
const encKey = (pid) => `${ENC_PREFIX}${pid}`;
const HANDOVER_FILE = 'kakei-key-handover.json';
const HANDOVER_HOURS = 24;
const QR_PREFIX = 'KAKEI-KEY1.';
const PRF_SALT = new TextEncoder().encode('kakei-prf-salt-v1');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 見間違えやすい I・O・0・1 を除いた32文字
const PBKDF2_ITER = 210000;

class NeedKey extends Error {
  constructor(pid) {
    super('このiPhoneに鍵がありません');
    this.pid = pid;
  }
}

/* ---------- 小さな道具 ---------- */

const te = new TextEncoder();
const td = new TextDecoder();
function b64u(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(str) {
  const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
function randomCode(len) {
  return Array.from(randomBytes(len), (b) => CODE_CHARS[b & 31]).join('');
}
const groupCode = (c) => c.match(/.{1,4}/g).join('-');
const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function keyIdOf(raw) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...te.encode('kakei-key-id:'), ...raw])));
  return b64u(h.subarray(0, 9));
}
async function aesEncrypt(key, bytes) {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  return { iv: b64u(iv), ct: b64u(ct) };
}
async function aesDecrypt(key, box) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(box.iv) }, key, unb64u(box.ct)));
}
const rawAesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

// パスキーのPRFの出力から、控えを包む鍵を作る
async function prfWrapKey(out) {
  const base = await crypto.subtle.importKey('raw', out, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode('kakei-wrap-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}
// 復旧コード・一度だけのコードから、控えを包む鍵を作る
async function codeWrapKey(code, salt) {
  const base = await crypto.subtle.importKey('raw', te.encode(cleanCode(code)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}
async function codeWrap(code, raw) {
  const salt = randomBytes(16);
  return { salt: b64u(salt), ...(await aesEncrypt(await codeWrapKey(code, salt), raw)), at: Date.now() };
}
async function codeUnwrap(code, box) {
  try {
    return await aesDecrypt(await codeWrapKey(code, unb64u(box.salt)), box);
  } catch (e) {
    throw new Error('コードが違います。もう一度確かめて入力してください。');
  }
}

/* ---------- 設定（localStorage）と鍵（IndexedDB） ---------- */

function encConfig(pid) {
  try {
    const c = JSON.parse(localStorage.getItem(encKey(pid)));
    if (c && c.keyId) {
      c.wraps = c.wraps || {};
      c.wraps.passkeys = Array.isArray(c.wraps.passkeys) ? c.wraps.passkeys : [];
      return c;
    }
  } catch (e) { /* 何もしない */ }
  return null;
}
function setEncConfig(pid, c) {
  if (c) localStorage.setItem(encKey(pid), JSON.stringify(c));
  else localStorage.removeItem(encKey(pid));
}

let keyDbPromise = null;
function keyDb() {
  if (!keyDbPromise) {
    keyDbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open('kakei-keys', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('keys');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return keyDbPromise;
}
async function keyStore(mode, fn) {
  const d = await keyDb();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('keys', mode);
    const req = fn(tx.objectStore('keys'));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}
const keyCache = {}; // pid → { keyId, key }
async function getDataKey(pid) {
  if (keyCache[pid]) return keyCache[pid];
  try {
    const rec = await keyStore('readonly', (s) => s.get(pid));
    if (rec && rec.key) keyCache[pid] = rec;
    return rec || null;
  } catch (e) {
    console.warn('key:', e);
    return null;
  }
}
// 元の鍵（32バイト）を、取り出せない形にしてこのiPhoneに保管する
async function storeDataKey(pid, raw) {
  const rec = { keyId: await keyIdOf(raw), key: await rawAesKey(raw) };
  await keyStore('readwrite', (s) => s.put(rec, pid));
  keyCache[pid] = rec;
  return rec;
}
async function forgetEncryption(pid) {
  setEncConfig(pid, null);
  delete keyCache[pid];
  await keyStore('readwrite', (s) => s.delete(pid)).catch(() => {});
}
async function preloadKeys() {
  await Promise.all(profiles.list.filter((p) => encConfig(p.id)).map((p) => getDataKey(p.id)));
}

// off：暗号化していない / on：このiPhoneに鍵がある / nokey：暗号化されているが鍵がない
function encState(pid) {
  const c = encConfig(pid);
  if (!c) return 'off';
  const k = keyCache[pid];
  return k && k.keyId === c.keyId ? 'on' : 'nokey';
}

/* ---------- ドライブへの読み書き（app.js の同期から呼ぶ） ---------- */

async function encodeForDrive(pid, d) {
  const c = encConfig(pid);
  if (!c) return JSON.stringify(d);
  const k = await getDataKey(pid);
  if (!k || k.keyId !== c.keyId) throw new NeedKey(pid);
  const box = await aesEncrypt(k.key, te.encode(JSON.stringify(d)));
  return JSON.stringify({ kakeiEncrypted: 1, keyId: c.keyId, ...box, wraps: c.wraps });
}

async function decodeFromDrive(pid, parsed) {
  if (!parsed || !parsed.kakeiEncrypted) return parsed;
  mergeRemoteWraps(pid, parsed);
  const k = await getDataKey(pid);
  if (!k || k.keyId !== parsed.keyId) throw new NeedKey(pid);
  try {
    return JSON.parse(td.decode(await aesDecrypt(k.key, parsed)));
  } catch (e) {
    throw new Error('（暗号化されたデータを読めませんでした）');
  }
}

// ドライブにある控え（ほかのiPhoneで登録したFace IDなど）を、このiPhoneの設定に取り込む
function mergeRemoteWraps(pid, remote) {
  const c = encConfig(pid);
  const rw = remote.wraps || {};
  if (!c || c.keyId !== remote.keyId) {
    // ほかのiPhoneで暗号化を始めた（または鍵を作り直した）
    setEncConfig(pid, { keyId: remote.keyId, wraps: { passkeys: Array.isArray(rw.passkeys) ? rw.passkeys : [], recovery: rw.recovery || null } });
    delete keyCache[pid];
    return;
  }
  let changed = false;
  for (const p of rw.passkeys || []) {
    if (!c.wraps.passkeys.some((x) => x.id === p.id)) { c.wraps.passkeys.push(p); changed = true; }
  }
  if (rw.recovery && (!c.wraps.recovery || (rw.recovery.at || 0) > (c.wraps.recovery.at || 0))) { c.wraps.recovery = rw.recovery; changed = true; }
  if (changed) setEncConfig(pid, c);
}

// 控えを変えたら、次の同期でドライブへ送る
function markWrapsDirty(pid) {
  const c = encConfig(pid);
  if (c) { c.wrapsDirty = true; setEncConfig(pid, c); }
}
function encUploaded(pid) {
  const c = encConfig(pid);
  if (c && c.wrapsDirty) { delete c.wrapsDirty; setEncConfig(pid, c); }
}

// 同期が済んだあとに行うこと（暗号化を始めた直後の置き換え、控えの送信）
async function encAfterSync(pid, push) {
  const c = encConfig(pid);
  if (!c || encState(pid) !== 'on') return;
  if (c.migratePending) await replaceWithEncryptedFile(pid);
  else if (c.wrapsDirty) await push();
  if (encConfig(pid)?.cleanupPending) await deleteOldDriveFiles(pid);
}

async function listDriveFiles(pid, name) {
  const q = encodeURIComponent(`name='${name}' and trashed=false`);
  const res = await driveFetch(pid, `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime%20desc&fields=files(id,modifiedTime)`);
  return (await res.json()).files || [];
}
const deleteDriveFile = (pid, id) => driveFetch(pid, `https://www.googleapis.com/drive/v3/files/${id}`, { method: 'DELETE' });

// 暗号化していないファイルを、暗号化したファイルに置き換える。
// 上書きではなく新しく作ってから古いファイルを消す（古いファイルの変更履歴に暗号化前のデータが残らないように）。
async function replaceWithEncryptedFile(pid) {
  const d = dataOf(pid);
  const at = d.updatedAt;
  const f = await uploadDriveFile(pid, d, null);
  setSyncMeta(pid, { fileId: f.id, syncedAt: at, remoteModified: f.modifiedTime, lastSync: Date.now() });
  // 暗号化したファイルは保存できた。古い（暗号化前の）ファイルの削除は、確かめられるまで何度でもやり直す。
  const c = encConfig(pid);
  if (c) { delete c.migratePending; c.cleanupPending = true; setEncConfig(pid, c); }
  await deleteOldDriveFiles(pid);
}

// 今使っているファイル以外（暗号化前の古いファイル）を消し、残っていないことを確かめる。
// 消せなかったら cleanupPending を残し、次の同期でやり直す。
async function deleteOldDriveFiles(pid) {
  const keep = syncMeta(pid).fileId;
  if (!keep) return false;
  for (const old of await listDriveFiles(pid, DRIVE_FILE)) {
    if (old.id === keep) continue;
    try {
      await deleteDriveFile(pid, old.id);
    } catch (e) {
      if (!/^（404/.test(e.message)) console.warn('delete:', e); // 404 はすでに消えている
    }
  }
  const left = (await listDriveFiles(pid, DRIVE_FILE)).some((x) => x.id !== keep);
  const c = encConfig(pid);
  if (c && !left && c.cleanupPending) { delete c.cleanupPending; setEncConfig(pid, c); }
  return !left;
}

/* ---------- Face ID（パスキー） ---------- */

const hasWebAuthn = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);

// パスキーを作り、そのパスキーで鍵の控えを包む。
// iPhoneでは画面のボタンを押した直後に呼ぶ必要がある（時間がたつとFace IDの画面が出ない）。
async function createPasskey(pid) {
  if (!hasWebAuthn()) throw new Error('prf-unsupported');
  const p = profile(pid);
  const label = `支出管理・${p.name}`;
  const cred = await navigator.credentials.create({
    publicKey: {
      rp: { name: '支出管理' },
      user: { id: randomBytes(16), name: p.google ? `${label}（${p.google.email}）` : label, displayName: label },
      challenge: randomBytes(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
      extensions: { prf: { eval: { first: PRF_SALT } } },
      timeout: 120000,
    },
  });
  const ext = cred.getClientExtensionResults ? cred.getClientExtensionResults() : {};
  if (!ext.prf || ext.prf.enabled === false) throw new Error('prf-unsupported');
  const first = ext.prf.results && ext.prf.results.first;
  return { id: b64u(new Uint8Array(cred.rawId)), out: first ? new Uint8Array(first) : null };
}

// 登録済みのパスキーでFace IDを使い、PRFの出力を得る
async function passkeyPrf(ids) {
  if (!hasWebAuthn()) throw new Error('prf-unsupported');
  const a = await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: ids.map((id) => ({ type: 'public-key', id: unb64u(id) })),
      userVerification: 'required',
      extensions: { prf: { eval: { first: PRF_SALT } } },
      timeout: 120000,
    },
  });
  const r = a.getClientExtensionResults ? a.getClientExtensionResults().prf : null;
  if (!r || !r.results || !r.results.first) throw new Error('prf-unsupported');
  return { id: b64u(new Uint8Array(a.rawId)), out: new Uint8Array(r.results.first) };
}

async function passkeyWrap(id, out, raw) {
  return { id, ...(await aesEncrypt(await prfWrapKey(out), raw)), at: Date.now() };
}
async function passkeyUnwrap(pid, got) {
  const c = encConfig(pid);
  const w = c && c.wraps.passkeys.find((x) => x.id === got.id);
  if (!w) throw new Error('このパスキーには鍵が保管されていません。別の方法で戻してください。');
  try {
    return await aesDecrypt(await prfWrapKey(got.out), w);
  } catch (e) {
    throw new Error('Face IDで鍵を取り出せませんでした。別の方法で戻してください。');
  }
}

function friendlyError(e) {
  if (!e) return '';
  if (e.name === 'NotAllowedError' || e.name === 'AbortError') return 'Face IDがキャンセルされたか、時間切れになりました。もう一度お試しください。';
  if (e.message === 'prf-unsupported') return 'このiPhoneでは、Face IDのパスキーで鍵を保管する機能が使えません（iOS 18.4以上が必要です）。';
  if (e instanceof NeedAuth) return 'Googleのログインが切れています。先に「再接続」してください。';
  return e.message || String(e);
}

/* ---------- 画面の部品 ---------- */

let encSheetCancel = null; // シートを閉じたときに呼ぶ（app.js の closeSheet から）
const KEEP_OPEN = Symbol('keep');

// 説明とボタンだけのシート。ボタンの run はタップした直後に呼ぶ（Face IDのため）。
// run が値を返したらシートを閉じてその値で終わる。エラーならシートの中に表示して続ける。
function stepSheet({ title, html, buttons }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      encSheetCancel = null;
      resolve(v);
    };
    const form = openSheet({
      title,
      submitLabel: '',
      body: `<p class="enc-msg" hidden></p>
        <div class="enc-step">${html}</div>
        <div class="group" style="margin-top:16px">${buttons
          .map((b, i) => `<button type="button" class="row link${b.primary ? ' strong' : ''}" data-step="${i}">${b.label}</button>`)
          .join('')}</div>`,
      onSubmit: () => false,
    });
    encSheetCancel = () => finish(undefined);
    const msg = form.querySelector('.enc-msg');
    let busy = false;
    form.querySelectorAll('[data-step]').forEach((el) =>
      el.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        msg.hidden = true;
        try {
          const r = await buttons[Number(el.dataset.step)].run(form);
          if (r === KEEP_OPEN) return;
          finish(r);
          if (form.isConnected) closeSheet();
        } catch (e) {
          console.warn('enc:', e);
          if (form.isConnected) {
            msg.textContent = '⚠️ ' + friendlyError(e);
            msg.hidden = false;
            msg.scrollIntoView({ block: 'nearest' });
          } else {
            finish(undefined);
            alert(friendlyError(e));
          }
        } finally {
          busy = false;
        }
      })
    );
  });
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('部品を読み込めませんでした。通信状態を確かめてください。'));
    document.head.appendChild(s);
  });
}

// カメラでQRコードを読む。読めたら文字列を返す。閉じたら undefined。
async function scanQr() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (e) {
    console.warn('camera:', e);
    throw new Error('カメラを使えませんでした。iPhoneの設定でカメラの使用を許可するか、「一度だけのコード」を使ってください。');
  }
  if (!window.jsQR) {
    try {
      await loadScript('vendor/jsQR.min.js');
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      throw e;
    }
  }
  return new Promise((resolve) => {
    let done = false;
    const stop = () => stream.getTracks().forEach((t) => t.stop());
    const finish = (v) => {
      if (done) return;
      done = true;
      encSheetCancel = null;
      stop();
      resolve(v);
    };
    const form = openSheet({
      title: 'QRコードを読み取る',
      submitLabel: '',
      body: `<p class="footnote" style="margin-top:16px">鍵を渡す側のiPhoneに表示したQRコードを、枠の中に映してください。</p>
        <div class="qr-video"><video playsinline muted autoplay></video></div>`,
      onSubmit: () => false,
    });
    encSheetCancel = () => finish(undefined);
    const video = form.querySelector('video');
    video.srcObject = stream;
    video.play().catch(() => {});
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const tick = () => {
      if (done) return;
      if (video.readyState >= 2 && video.videoWidth) {
        const scale = Math.min(1, 640 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (code && code.data && code.data.startsWith(QR_PREFIX)) {
          finish(code.data);
          closeSheet();
          return;
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function qrSvg(text) {
  if (!window.qrcode) await loadScript('vendor/qrcode.min.js');
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true });
}

/* ---------- 暗号化を始める ---------- */

async function encSetup(pid) {
  const p = profile(pid);
  if (!p || !p.google) return;
  closeSheet();
  if (encConfig(pid)) { encRestore(pid); return; }
  if (!tokenFor(pid)) { alert('Googleのログインが切れています。先に「再接続」してから、もう一度お試しください。'); return; }
  toast('Googleドライブを確認しています…');
  await syncNow({ pid, force: true });
  if (encConfig(pid)) {
    // ほかのiPhoneですでに暗号化されていた
    alert(`「${p.name}」のデータは、ほかのiPhoneですでに暗号化されています。鍵をこのiPhoneに入れてください。`);
    encRestore(pid);
    return;
  }
  if (syncStateOf(pid).status !== 'ok') {
    alert('Googleドライブと同期できなかったため、暗号化を始められませんでした。同期できる状態にしてから、もう一度お試しください。');
    return;
  }

  const raw = randomBytes(32);
  const ok = await stepSheet({
    title: '暗号化を始める',
    html: `<p class="footnote" style="margin-top:16px">「${esc(p.name)}」のGoogleドライブ（${esc(p.google.email)}）に保存するデータを、このユーザー専用の鍵で暗号化します。ドライブを見られても中身は読めなくなります。</p>
      <p class="footnote">鍵はこのiPhoneの中に保管するので、ふだんは何も聞かれずに自動で暗号化・復号します。</p>
      <p class="footnote">次の2つで、鍵の控えも作ります。</p>
      <p class="footnote">1. <b>Face IDのパスキー</b>：機種変更などで鍵がなくなったとき、Face IDで戻せます。<br>2. <b>復旧コード</b>：パスキーが使えないときの最後の手段です。</p>
      <p class="footnote warn-text">鍵と復旧コードの両方をなくすと、ドライブのデータは誰にも戻せません。</p>`,
    buttons: [{ label: '次へ', primary: true, run: () => true }],
  });
  if (!ok) return;

  const wraps = { passkeys: [] };
  const pk = await passkeyStep(pid, raw, true);
  if (pk === undefined) return;
  if (pk) wraps.passkeys.push(pk);

  const rec = await recoveryStep(pid, raw);
  if (!rec) return;
  wraps.recovery = rec;

  try {
    const k = await storeDataKey(pid, raw);
    setEncConfig(pid, { keyId: k.keyId, wraps, migratePending: true });
    render();
    toast('暗号化しています…');
    await syncNow({ pid, force: true });
    if (encConfig(pid).migratePending) {
      alert('鍵は作りましたが、Googleドライブへの保存がまだ済んでいません。次に同期したときに暗号化して保存します。');
    } else if (encConfig(pid).cleanupPending) {
      alert('暗号化したデータをGoogleドライブに保存しました。ただ、暗号化する前の古いファイルをまだ削除できていません。次に同期したときに、もう一度削除します。');
    } else {
      toast(`「${p.name}」のデータを暗号化しました`);
    }
  } catch (e) {
    console.error(e);
    alert('暗号化を始められませんでした: ' + friendlyError(e));
  }
  render();
}

// Face IDのパスキーを登録して、鍵の控えを包む。
// 戻り値：控え / null（Face IDを使わない）/ undefined（キャンセル）
async function passkeyStep(pid, raw, allowSkip) {
  let created = null;
  const btns = [
    {
      label: 'Face IDを登録',
      primary: true,
      run: async (form) => {
        if (created) return KEEP_OPEN;
        const c = await createPasskey(pid);
        if (c.out) return passkeyWrap(c.id, c.out, raw);
        // 作るときに結果が返らない場合は、もう1回Face IDで確かめる
        created = c;
        form.querySelectorAll('[data-step]').forEach((b) => (b.hidden = b.dataset.step !== '1'));
        form.querySelector('.enc-step').innerHTML = `<div class="enc-next">✅ パスキーを登録しました。<br>あと1回だけ、下の<b>「Face IDで確認」</b>を押してFace IDを使ってください。終わると復旧コードの画面に進みます。</div>`;
        return KEEP_OPEN;
      },
    },
    {
      label: 'Face IDで確認',
      primary: true,
      run: async () => {
        const got = await passkeyPrf([created.id]);
        return passkeyWrap(got.id, got.out, raw);
      },
    },
  ];
  if (allowSkip) btns.push({ label: 'Face IDを使わずに進む', run: () => null });
  const pending = stepSheet({
    title: 'Face IDで鍵を保管',
    html: `<p class="footnote" style="margin-top:16px">「Face IDを登録」を押すと、iPhoneの「パスキー」に「支出管理・${esc(profile(pid).name)}」が保存されます。パスキーは同じApple IDのiPhoneにiCloudで引き継がれます。</p>
      <p class="footnote">iOS 18.4以上が必要です。使えない場合は「Face IDを使わずに進む」を選んでください（復旧コードで戻せます）。</p>`,
    buttons: btns,
  });
  const btn1 = sheetEl.querySelector('[data-step="1"]');
  if (btn1) btn1.hidden = true;
  return pending;
}

// 復旧コードを作って見せる。控えたことを確かめてから、包んだ控えを返す。
async function recoveryStep(pid, raw) {
  const code = randomCode(24);
  const wrap = await codeWrap(code, raw);
  const shown = groupCode(code);
  return stepSheet({
    title: '復旧コード',
    html: `<p class="footnote" style="margin-top:16px">「${esc(profile(pid).name)}」の復旧コードです。<b>この画面でしか表示しません。</b>紙に書くなどして、なくさない場所に保管してください。</p>
      <div class="enc-code">${shown}</div>
      <div class="face-actions"><button type="button" class="small-btn" data-copy>コピー</button></div>
      <label class="row pick" style="margin-top:12px"><input type="checkbox" data-ack><div class="main">復旧コードを控えました</div></label>`,
    buttons: [
      {
        label: '次へ',
        primary: true,
        run: (form) => {
          if (!form.querySelector('[data-ack]').checked) throw new Error('復旧コードを控えたら「控えました」にチェックしてください。');
          return wrap;
        },
      },
    ],
  });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  const code = b.closest('form').querySelector('.enc-code');
  if (code && navigator.clipboard) navigator.clipboard.writeText(code.textContent.trim()).then(() => toast('コピーしました')).catch(() => {});
});

/* ---------- 鍵を戻す・受け取る ---------- */

async function checkRaw(pid, raw) {
  const c = encConfig(pid);
  if (!c || (await keyIdOf(raw)) !== c.keyId) throw new Error(`この鍵は「${profile(pid).name}」のデータの鍵ではありません。`);
  return raw;
}

// 鍵を手に入れる方法を選んでもらう（戻す・受け取る・本人確認）。戻り値は元の鍵（32バイト）か undefined。
function obtainRawKey(pid, { title, intro, allowReceive }) {
  const c = encConfig(pid);
  const p = profile(pid);
  const buttons = [];
  if (c.wraps.passkeys.length) {
    buttons.push({
      label: '🙂 Face IDで',
      primary: true,
      run: async () => {
        const raw = await checkRaw(pid, await passkeyUnwrap(pid, await passkeyPrf(c.wraps.passkeys.map((x) => x.id))));
        raw.viaPasskey = true;
        return raw;
      },
    });
  }
  if (allowReceive) {
    buttons.push({
      label: '📷 QRコードを読み取る',
      run: async () => {
        const text = await scanQr();
        if (!text) return undefined;
        const [keyId, rawB64] = text.slice(QR_PREFIX.length).split('.');
        if (keyId !== c.keyId) throw new Error(`このQRコードは「${p.name}」の鍵ではありません。`);
        return checkRaw(pid, unb64u(rawB64));
      },
    });
    buttons.push({ label: '🔢 一度だけのコードを入力', run: () => codeEntry(pid, 'handover') });
  }
  if (c.wraps.recovery) buttons.push({ label: '🔑 復旧コードを入力', run: () => codeEntry(pid, 'recovery') });
  return stepSheet({ title, html: `<p class="footnote" style="margin-top:16px">${intro}</p>`, buttons });
}

function codeEntry(pid, kind) {
  const handover = kind === 'handover';
  return stepSheet({
    title: handover ? '一度だけのコード' : '復旧コード',
    html: `<p class="footnote" style="margin-top:16px">${
      handover
        ? '鍵を渡す側のiPhoneに表示した16文字のコードを入力してください（24時間有効・1回だけ使えます）。'
        : '最初に控えた24文字の復旧コードを入力してください。ハイフンや空白はあってもなくてもかまいません。'
    }</p>
      <div class="group"><div class="field stack"><input name="code" autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-…" class="enc-input"></div></div>`,
    buttons: [
      {
        label: '鍵を戻す',
        primary: true,
        run: async (form) => {
          const code = cleanCode(form.elements.code.value);
          if (code.length !== (handover ? 16 : 24)) throw new Error(`${handover ? 16 : 24}文字のコードを入力してください。`);
          if (!handover) return checkRaw(pid, await codeUnwrap(code, encConfig(pid).wraps.recovery));
          return receiveHandover(pid, code);
        },
      },
    ],
  });
}

async function receiveHandover(pid, code) {
  const files = await listDriveFiles(pid, HANDOVER_FILE);
  if (!files.length) throw new Error('受け渡し用のコードが見つかりません。渡す側で、もう一度コードを作ってください。');
  for (const f of files) {
    const res = await driveFetch(pid, `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`);
    const box = await res.json();
    if (!box || !box.kakeiHandover) continue;
    if (box.exp < Date.now()) { await deleteDriveFile(pid, f.id).catch(() => {}); continue; }
    let raw;
    try {
      raw = await codeUnwrap(code, box);
    } catch (e) {
      continue;
    }
    await deleteDriveFile(pid, f.id).catch(() => {}); // 一度使ったら消す
    return checkRaw(pid, raw);
  }
  throw new Error('コードが違うか、有効期限（24時間）が切れています。');
}

async function encRestore(pid) {
  const c = encConfig(pid);
  const p = profile(pid);
  if (!c || !p) return;
  closeSheet();
  if (encState(pid) === 'on') return;
  const raw = await obtainRawKey(pid, {
    title: '鍵を入れる',
    intro: `「${esc(p.name)}」のGoogleドライブのデータは暗号化されています。このiPhoneに鍵を入れると、同期できるようになります。<br>・同じApple IDのiPhoneで登録したFace IDがあれば「Face IDで」<br>・共用ユーザーなどで受け取るときは、渡す側のiPhoneで「ほかのiPhoneに鍵を渡す」を開いて「QRコード」か「一度だけのコード」`,
    allowReceive: true,
  });
  if (!raw) return;
  await storeDataKey(pid, raw);
  toast('鍵を入れました');
  render();
  await syncNow({ pid, force: true });
  // Face IDで戻したのでなければ、このiPhoneのFace IDも登録しておくと次から楽
  if (raw.viaPasskey || !hasWebAuthn()) return;
  const want = await stepSheet({
    title: 'Face IDも登録しますか？',
    html: `<p class="footnote" style="margin-top:16px">このiPhoneのFace IDのパスキーでも鍵を保管しておくと、機種変更やデータが消えたときにFace IDで戻せます。すでにこのiPhone（同じApple ID）で登録したことがあれば不要です。</p>`,
    buttons: [{ label: '登録する', primary: true, run: () => true }, { label: 'あとで', run: () => false }],
  });
  if (want) await addPasskeyWith(pid, raw);
}

async function addPasskeyWith(pid, raw) {
  const w = await passkeyStep(pid, raw, false);
  if (!w) return;
  const c = encConfig(pid);
  c.wraps.passkeys = c.wraps.passkeys.filter((x) => x.id !== w.id).concat(w);
  c.wrapsDirty = true;
  setEncConfig(pid, c);
  toast('Face IDを登録しました');
  render();
  syncNow({ pid, force: true });
}

/* ---------- 設定画面から ---------- */

const verifyIntro = (p) => `「${esc(p.name)}」の鍵を使うために、本人確認をします。`;

async function encGive(pid) {
  const p = profile(pid);
  closeSheet();
  const raw = await obtainRawKey(pid, { title: '本人確認', intro: verifyIntro(p), allowReceive: false });
  if (!raw) return;
  const c = encConfig(pid);
  let svg = '';
  try {
    svg = await qrSvg(`${QR_PREFIX}${c.keyId}.${b64u(raw)}`);
  } catch (e) {
    svg = `<p class="footnote warn-text">${esc(friendlyError(e))}</p>`;
  }
  await stepSheet({
    title: 'ほかのiPhoneに鍵を渡す',
    html: `<p class="footnote" style="margin-top:16px">受け取る側のiPhoneで「${esc(p.name)}」の「鍵を入れる」→「QRコードを読み取る」を選び、このQRコードを映してください。</p>
      <div class="qr-box">${svg}</div>
      <p class="footnote warn-text">このQRコードは鍵そのものです。写真やスクリーンショットを撮らないでください。読み取りが済んだらすぐ閉じてください。</p>
      <div class="enc-handover"></div>`,
    buttons: [
      {
        label: '🔢 QRが読めないとき：一度だけのコードを作る',
        run: async (form) => {
          const code = await createHandover(pid, raw);
          form.querySelector('.enc-handover').innerHTML = `
            <p class="footnote">受け取る側で「一度だけのコードを入力」を選び、次のコードを入力してください。24時間有効で、1回使うと消えます。</p>
            <div class="enc-code">${groupCode(code)}</div>`;
          return KEEP_OPEN;
        },
      },
      { label: '閉じる', primary: true, run: () => true },
    ],
  });
}

// 一度だけのコードで包んだ鍵を、ドライブのアプリ専用の場所に置く（共用アカウントなら両方のiPhoneから見える）
async function createHandover(pid, raw) {
  for (const old of await listDriveFiles(pid, HANDOVER_FILE)) await deleteDriveFile(pid, old.id).catch(() => {});
  const code = randomCode(16);
  const box = { kakeiHandover: 1, ...(await codeWrap(code, raw)), exp: Date.now() + HANDOVER_HOURS * 3600 * 1000 };
  const boundary = `kakei-${uid()}`;
  const meta = JSON.stringify({ name: HANDOVER_FILE, parents: ['appDataFolder'], mimeType: 'application/json' });
  await driveFetch(pid, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(box)}\r\n--${boundary}--`,
  });
  return code;
}

async function encAddPasskey(pid) {
  closeSheet();
  const raw = await obtainRawKey(pid, { title: '本人確認', intro: verifyIntro(profile(pid)), allowReceive: false });
  if (raw) await addPasskeyWith(pid, raw);
}

async function encNewRecovery(pid) {
  closeSheet();
  const raw = await obtainRawKey(pid, { title: '本人確認', intro: verifyIntro(profile(pid)), allowReceive: false });
  if (!raw) return;
  const rec = await recoveryStep(pid, raw);
  if (!rec) return;
  const c = encConfig(pid);
  c.wraps.recovery = rec;
  c.wrapsDirty = true;
  setEncConfig(pid, c);
  toast('新しい復旧コードをGoogleドライブに保存しています…');
  try {
    await syncNow({ pid, force: true });
  } catch (e) {
    console.warn('recovery sync:', e);
  }
  if (!encConfig(pid)?.wrapsDirty) {
    toast('新しい復旧コードを保存しました。前のコードは使えなくなりました');
  } else {
    alert('新しい復旧コードは、このiPhoneには保存しました。Googleドライブへの保存はまだ済んでいないため、次に同期したときに保存します。\nそれまでは、前の復旧コードもまだ使える状態です。');
  }
}

// 暗号化で守られる範囲（守られないものも書いておく）
const ENC_SCOPE_NOTE = '<p class="footnote">暗号化されるのは、Googleドライブに保存するデータです。<b>このiPhoneの中のデータと、「データを書き出す」で作るファイルは暗号化されません。</b>iPhoneは画面ロック（Face ID・パスコード）で守り、書き出したファイルは保管場所に気をつけてください。</p>';

// ユーザー編集画面の「暗号化」の欄
function encSection(p) {
  if (!p || !p.google) return '';
  const st = encState(p.id);
  let html = sectionTitle('暗号化');
  if (st === 'off') {
    html += `<div class="group"><button type="button" class="row link" data-action="enc-setup" data-id="${esc(p.id)}">🔒 Googleドライブのデータを暗号化する</button></div>
      <p class="footnote">このユーザー専用の鍵で暗号化してからドライブに保存します。最初にFace IDの登録と復旧コードの控えを行えば、あとは自動です（iOS 18.4以上推奨）。</p>
      ${ENC_SCOPE_NOTE}`;
  } else if (st === 'on') {
    const c = encConfig(p.id);
    html += `<div class="group">
        <div class="row"><span class="emoji">🔒</span><div class="main"><div class="name">暗号化オン</div><div class="meta">このiPhoneに鍵があります・Face ID ${c.wraps.passkeys.length}件・復旧コード${c.wraps.recovery ? 'あり' : 'なし'}</div>${c.migratePending ? '<div class="meta warn">Googleドライブへの暗号化保存が済んでいません（次の同期で行います）</div>' : ''}${c.cleanupPending ? '<div class="meta warn">暗号化する前の古いファイルを削除できていません（次の同期でやり直します）</div>' : ''}${c.wrapsDirty ? '<div class="meta warn">鍵の控え（Face ID・復旧コード）をGoogleドライブに保存できていません（次の同期で行います）</div>' : ''}</div></div>
        <button type="button" class="row link" data-action="enc-give" data-id="${esc(p.id)}">ほかのiPhoneに鍵を渡す</button>
        <button type="button" class="row link" data-action="enc-add-passkey" data-id="${esc(p.id)}">このiPhoneのFace IDを登録する</button>
        <button type="button" class="row link" data-action="enc-new-recovery" data-id="${esc(p.id)}">復旧コードを作り直す</button>
      </div>
      <p class="footnote">共用ユーザーのもう1台のiPhoneには「ほかのiPhoneに鍵を渡す」で1回だけ鍵を渡します。受け取った側は、自分のFace IDを登録できます。</p>
      ${ENC_SCOPE_NOTE}`;
  } else {
    html += `<div class="group">
        <div class="row"><span class="emoji">🔒</span><div class="main"><div class="name">暗号化されています</div><div class="meta">このiPhoneには鍵がありません</div></div></div>
        <button type="button" class="row link" data-action="enc-restore" data-id="${esc(p.id)}">鍵を入れる（戻す・受け取る）</button>
      </div>`;
  }
  return html;
}

function encAction(action, pid) {
  switch (action) {
    case 'enc-setup': encSetup(pid); return true;
    case 'enc-restore': encRestore(pid); return true;
    case 'enc-give': encGive(pid); return true;
    case 'enc-add-passkey': encAddPasskey(pid); return true;
    case 'enc-new-recovery': encNewRecovery(pid); return true;
  }
  return false;
}

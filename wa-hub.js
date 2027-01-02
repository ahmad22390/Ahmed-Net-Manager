'use strict';
// واتساب الوكلاء: خدمة وحدة على السيرفر ترسل رسائل الواتساب لكل وكيل ربط رقمه من التطبيق.
// الوكيل يضغط «ربط واتساب» بتطبيقه → تطبيقه يضيف إيميل السيرفر لقائمة المسموح لهم بمساحته (مثل موظف، بدون دعوة)
// → هنا نفتح جلسة واتساب لرقمه ونرسل تنبيهات مشتركيه. إذا طفّى الواتساب، ينشال الإذن وحده.
// صاحب التطبيق (حساب config.json) ما يدخل هنا: رسائله يرسلها قارئ النانو مالته.
process.env.TZ = process.env.TZ || 'Asia/Baghdad';
const fs = require('fs'), path = require('path');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const BASE = `projects/${APP.projectId}/databases/(default)/documents`;
const ROOT = (process.env.FB_DB || 'https://firestore.googleapis.com') + '/v1/' + BASE;
const VERSION = 'hub-1.5';
// نفس متغيرات قوالب التطبيق ({الاسم} {الدين} ...)، للتذكير التلقائي
const DAY = 864e5;
function fill(text, s, settings = {}) {
  const left = (+s.expiry || 0) - Date.now(), d = Math.floor(left / DAY), h = Math.floor((left % DAY) / 36e5);
  const v = { 'الاسم': s.name || '', 'اليوزر': s.username || '', 'الهاتف': s.phone || '', 'الدين': iqd(Math.abs(s.debt || 0)), 'المبلغ_الكلي': iqd(Math.abs(s.debt || 0)),
    'تاريخ_الانتهاء': s.expiry ? new Date(+s.expiry).toLocaleDateString('en-GB') : '-', 'تاريخ_الانتهاء_الجديد': s.expiry ? new Date(+s.expiry).toLocaleDateString('en-GB') : '-',
    'نوع_الاشتراك': s.plan || '-', 'سعر_الاشتراك': iqd(s.price || settings.prices?.[s.plan] || 0),
    'المتبقي': left <= 0 ? 'منتهي' : d > 0 ? `${d} يوم` : `${Math.max(1, h)} ساعة`, 'رابط_الاشتراك': s.card ? 'https://ahmad22390.github.io/Ahmed-Net-Manager/my.html#' + s.card : '' };
  const words = t => (s.debt || 0) < 0 ? t.replace(/الديون|الدين/g, 'الايداع') : t;
  return String(text).split(/(\{[^{}]+\})/).map(p => { const m = p.match(/^\{([^{}]+)\}$/); return m && m[1] in v ? v[m[1]] : words(p); }).join('');
}
const cfg = JSON.parse(fs.readFileSync(process.env.AGENT_CFG || '/root/nano-agent/config.json', 'utf8'));
const AUTH_DIR = path.join(__dirname, 'auth');
const MAX = +process.env.WA_HUB_MAX || 8; // حد الجلسات حتى ما تخلص ذاكرة السيرفر
const H = 3600000;
const log = (...a) => console.log(new Date().toLocaleTimeString('en-GB'), ...a);
const get = (u, init = {}) => fetch(u, { signal: AbortSignal.timeout(60000), ...init });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const waNumber = phone => {
  let n = String(phone || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '').replace(/^00/, '');
  if (/^07\d{9}$/.test(n)) n = '964' + n.slice(1); else if (/^7\d{9}$/.test(n)) n = '964' + n;
  return /^\d{11,15}$/.test(n) ? n : '';
};

// ---------- حساب صاحب التطبيق: بس حتى نقرا قائمة الوكلاء اللي ربطوا ----------
let admin = null;
async function adminToken() {
  if (admin && admin.exp - 120000 > Date.now()) return admin.token;
  const r = await get(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('دخول المدير: ' + (j.error?.message || r.status));
  admin = { token: j.idToken, uid: j.localId, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
  return admin.token;
}
async function listAccounts() {
  const out = []; let page = '';
  do {
    const r = await get(`${ROOT}/accounts?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: { Authorization: 'Bearer ' + await adminToken() } });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error('قائمة الوكلاء: ' + (j?.error?.message || r.status));
    for (const d of j.documents || []) out.push({ uid: d.name.split('/').pop(), email: d.fields?.email?.stringValue || '' });
    page = j.nextPageToken || '';
  } while (page);
  return out;
}
// حساب السيرفر لازم إيميله مؤكد، لأن قواعد Firebase ما تخلي «موظف» إيميله مو مؤكد يدخل على مساحة الوكيل
let verifiedOk = false, verifySent = 0;
async function checkVerified() {
  if (verifiedOk) return true;
  admin = null; // دخول جديد حتى ناخذ حالة التأكيد الجديدة
  const t = await adminToken();
  const r = await get(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${APP.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: t }) });
  const j = await r.json().catch(() => ({}));
  if (j.users?.[0]?.emailVerified) { verifiedOk = true; log('✓ إيميل السيرفر مؤكد: ' + cfg.email); return true; }
  if (Date.now() - verifySent > 6 * H) {
    verifySent = Date.now();
    const s = await get(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${APP.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken: t }) });
    log(s.ok ? `⚠️ إيميل السيرفر (${cfg.email}) مو مؤكد. انرسلت رسالة تأكيد: افتح الإيميل واضغط الرابط` : '⚠️ إيميل السيرفر مو مؤكد، وما انرسلت رسالة التأكيد: ' + s.status);
  }
  return false;
}
// السيرفر يعلن إيميله حتى تطبيقات الوكلاء تعرف شنو تضيف (config/main: المدير بس يكتب، الكل يقرا)
async function announce() {
  await adminToken();
  const r = await get(`${ROOT}/config/main?updateMask.fieldPaths=hub`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + admin.token },
    body: JSON.stringify({ fields: { hub: { stringValue: cfg.email.toLowerCase() } } }) });
  if (!r.ok) log('✗ ما انكتب إيميل السيرفر: ' + r.status);
}
// يقرا إعدادات الوكيل: null = ما معطي إذن (أو ما مفعّل الواتساب)
async function settingsOf(uid) {
  const r = await get(`${ROOT}/tenants/${uid}/docs/settings__main`, { headers: { Authorization: 'Bearer ' + await adminToken() } });
  if (!r.ok) return { _why: r.status === 403 ? 'ما معطي إذن (ما ربط واتساب بعد، أو إيميله مو مؤكد)' : r.status === 404 ? 'ما عنده إعدادات محفوظة' : 'خطأ ' + r.status };
  const j = await r.json().catch(() => null);
  try { return JSON.parse(j.fields.data.stringValue); } catch { return null; }
}

// ---------- مكتبة الواتساب (مرة وحدة للكل) ----------
let LIB = null, WA_VERSION;
async function lib() {
  if (LIB) return LIB;
  const B = await import('@whiskeysockets/baileys');
  LIB = B.default?.default ? B.default : B;
  try { WA_VERSION = (await Promise.race([LIB.fetchLatestBaileysVersion(), sleep(8000).then(() => { throw 0; })])).version; } catch {}
  return LIB;
}
let logger; try { logger = require('pino')({ level: 'silent' }); } catch {}

// ---------- الرد التلقائي: المشترك يسأل «شكد باقي؟» ويجيه الجواب ----------
const norm = t => String(t || '').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
const ASK = /باقي|بقي|ينتهي|انتهاء|انتهى|اشتراك|كم يوم|ايام|دين|ديون|مطلوب|رصيد|حسابي|اسدد|تسديد/;
const iqd = n => Number(n || 0).toLocaleString('en-US') + ' د.ع';
function statusText(s) {
  const left = (s.expiry || 0) - Date.now(), D = 864e5;
  const date = s.expiry ? new Date(s.expiry).toLocaleDateString('en-GB', { timeZone: 'Asia/Baghdad' }) : '-';
  const rem = !s.expiry ? 'بدون تاريخ' : left <= 0 ? `منتهي من ${Math.max(1, Math.round(-left / D))} يوم` : left < D ? `${Math.max(1, Math.round(left / 36e5))} ساعة` : `${Math.floor(left / D)} يوم`;
  const debt = (s.debt || 0) > 0 ? iqd(s.debt) : (s.debt || 0) < 0 ? `ماكو، وعندك رصيد ${iqd(-s.debt)}` : 'ماكو دين ✓';
  return `أهلاً ${s.name || ''} 🌹\n📶 الباقة: ${s.plan || '-'}\n📅 ينتهي: ${date}\n⏳ ${left <= 0 && s.expiry ? '' : 'باقي: '}${rem}\n💰 الدين: ${debt}\n\n(رد تلقائي)`;
}

// ---------- وكيل واحد ----------
class Agent {
  // botOnly: رقم صاحب التطبيق. رسائله يرسلها قارئ النانو، وهنا جهاز مرتبط ثاني على نفس الرقم بس حتى يرد على المشتركين
  constructor({ uid, email, botOnly = false }) {
    Object.assign(this, { uid, email, botOnly, tp: 'tenants/' + uid, stopped: false });
    this.status = { tg: { state: 'off' }, wa: { state: 'off' }, net: null, queue: 0 };
    this.waPhone = ''; this.wa = null; this.ready = false; this.gen = 0; this.subs = new Map(); this.subsAt = 0;
    this.dir = path.join(AUTH_DIR, uid.replace(/[^\w-]/g, '_'));
    this.name = (email || uid.slice(0, 6)) + (botOnly ? ' (رد تلقائي)' : '');
    if (botOnly) this.dir += '-bot';
  }
  log(...a) { log('[' + this.name + ']', ...a); }
  token() { return adminToken(); }
  async fb(part, body) {
    const r = await get(`${ROOT}/${this.tp}${part}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await this.token() }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error('Firebase: ' + (j?.error?.message || r.status));
    return j;
  }
  async getDoc(name) {
    const r = await get(`${ROOT}/${this.tp}/docs/${name}`, { headers: { Authorization: 'Bearer ' + await this.token() } });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.fields) return null;
    try { return JSON.parse(j.fields.data.stringValue); } catch { return null; }
  }
  async readCollection(name) {
    const res = await this.fb(':runQuery', { structuredQuery: { from: [{ collectionId: 'docs' }],
      where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'EQUAL', value: { stringValue: name } } } } });
    const out = [];
    for (const x of res) { const f = x.document?.fields; if (!f || f.deleted?.booleanValue) continue; try { out.push(JSON.parse(f.data.stringValue)); } catch {} }
    return out;
  }
  async writeDoc(col, id, data) {
    const r = await get(`${ROOT.slice(0, -BASE.length)}${BASE}:commit`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await this.token() },
      body: JSON.stringify({ writes: [{ update: { name: `${BASE}/${this.tp}/docs/${(col + '__' + id).replace(/\//g, '_')}`, fields: {
        collection: { stringValue: col }, id: { stringValue: id }, data: { stringValue: JSON.stringify(data) }, deleted: { booleanValue: false } } },
        updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }] }) });
    if (!r.ok) throw new Error('Firebase حفظ: ' + r.status);
  }
  async changedSince(since) {
    const res = await this.fb(':runQuery', { structuredQuery: { from: [{ collectionId: 'docs' }], limit: 500,
      orderBy: [{ field: { fieldPath: 'updated_at' }, direction: 'ASCENDING' }],
      where: { fieldFilter: { field: { fieldPath: 'updated_at' }, op: 'GREATER_THAN', value: { timestampValue: since } } } } });
    return res.filter(x => x.document).map(x => { const f = x.document.fields; let data = {}; try { data = JSON.parse(f.data.stringValue); } catch {}
      return { collection: f.collection?.stringValue, id: f.id?.stringValue, data, deleted: !!f.deleted?.booleanValue, at: f.updated_at?.timestampValue }; });
  }
  async sub(id) {
    if (!this.subs.size || Date.now() - this.subsAt > 6 * H || (id && !this.subs.has(id))) {
      this.subs.clear(); for (const s of await this.readCollection('subs')) this.subs.set(s.id, s); this.subsAt = Date.now();
    }
    return this.subs.get(id);
  }
  // حالة الواتساب تطلع بصفحة «التنبيهات التلقائية» عند الوكيل
  async push() { try { await this.writeDoc('meta', this.botOnly ? 'wabot' : 'agent', { ts: Date.now(), version: VERSION, tg: this.status.tg, wa: this.status.wa, net: null, queue: this.status.queue, scan: !!this.autoOn }); } catch {} }
  set(k, v) { this.status[k] = v; clearTimeout(this.st); this.st = setTimeout(() => this.push(), 500); }

  // ---------- واتساب ----------
  async waStart() {
    const gen = ++this.gen;
    this.log('واتساب: يبدي للرقم ' + this.waPhone);
    this.set('wa', { state: 'connecting', phone: this.waPhone });
    let L; try { L = await lib(); } catch (e) { this.log('✗ مكتبة الواتساب:', e.message); this.set('wa', { state: 'missing' }); return; }
    const makeWASocket = L.default || L.makeWASocket, { useMultiFileAuthState, DisconnectReason } = L;
    const connect = async () => {
      if (gen !== this.gen || this.stopped) return;
      fs.mkdirSync(this.dir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(this.dir);
      const wa = this.wa = makeWASocket({ auth: state, printQRInTerminal: false, logger, browser: ['Ubuntu', 'Chrome', '20.0.04'], ...(WA_VERSION ? { version: WA_VERSION } : {}) });
      wa.ev.on('creds.update', () => saveCreds().catch(() => {}));
      wa.ev.on('messages.upsert', ({ messages, type }) => { if (type === 'notify') for (const m of messages) this.answer(m).catch(e => this.log('الرد:', e.message)); });
      wa.ev.on('connection.update', ({ connection, lastDisconnect }) => {
        if (gen !== this.gen) return;
        if (connection === 'open') { this.ready = true; this.log('✓ واتساب متصل'); this.set('wa', { state: 'connected', phone: this.waPhone }); }
        if (connection === 'close') {
          this.ready = false;
          const code = lastDisconnect?.error?.output?.statusCode;
          if (code === DisconnectReason?.loggedOut) { this.log('✗ انفصل الربط، يطلب كود جديد'); fs.rmSync(this.dir, { recursive: true, force: true }); this.set('wa', { state: 'loggedout' }); setTimeout(connect, 5000); return; }
          this.set('wa', { state: 'reconnecting', error: String(code || lastDisconnect?.error?.message || '') });
          setTimeout(connect, code === 405 || code === 403 ? 60000 : 10000);
        }
      });
      if (!state.creds.registered) {
        const num = waNumber(this.waPhone);
        if (!num) { this.set('wa', { state: 'error', error: 'الرقم غير صحيح' }); this.gen++; try { wa.end(); } catch {} return; }
        setTimeout(async () => {
          if (gen !== this.gen) return;
          try { const code = await wa.requestPairingCode(num); this.log('كود الربط طلع'); this.set('wa', { state: 'pairing', code, phone: this.waPhone }); }
          catch (e) { this.set('wa', { state: 'error', error: 'كود الربط: ' + e.message }); }
        }, 3000);
      }
    };
    await connect();
  }
  waStop(wipe) {
    this.gen++; this.ready = false;
    try { this.wa?.ev?.removeAllListeners?.(); } catch {} try { this.wa?.end?.(); } catch {}
    this.wa = null;
    if (wipe) fs.rmSync(this.dir, { recursive: true, force: true });
  }
  async waSend(phone, text) {
    if (!this.ready) throw new Error('واتساب غير متصل');
    const n = waNumber(phone); if (!n) throw new Error('رقم الهاتف ناقص');
    let jid = n + '@s.whatsapp.net';
    try { const [r] = (await this.wa.onWhatsApp(jid)) || []; if (r && r.exists === false) throw Object.assign(new Error('هذا الرقم ما عنده واتساب'), { noWa: true }); if (r?.jid) jid = r.jid; }
    catch (e) { if (e.noWa) throw e; }
    await this.wa.sendMessage(jid, { text });
    await sleep(2500 + Math.random() * 3000);
  }
  // يرد بس إذا الوكيل مشغّل الرد، والرسالة من رقم مشترك عنده، وبيها سؤال عن الاشتراك أو الدين. مرة كل 5 دقائق لكل رقم
  async answer(m) {
    if (!this.settings?.waBot || !this.ready || m.key?.fromMe || !m.message) return;
    const jid = m.key.remoteJid || '';
    if (!/@(s\.whatsapp\.net|lid)$/.test(jid)) return; // بدون كروبات وحالات
    if ((+m.messageTimestamp || 0) * 1000 < Date.now() - 3 * 60000) return; // رسائل قديمة من المزامنة
    const text = norm(m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
    if (!text || text.length > 120 || !ASK.test(text)) return;
    const pn = (jid.endsWith('@s.whatsapp.net') ? jid : m.key.senderPn || m.key.remoteJidAlt || m.key.participantPn || '').split('@')[0].split(':')[0];
    if (!pn) return;
    await this.sub(); // يحدّث القائمة إذا قديمة
    const s = [...this.subs.values()].find(x => waNumber(x.phone) === pn);
    if (!s) return;
    this.replied ||= new Map();
    if (Date.now() - (this.replied.get(pn) || 0) < 5 * 60000) return;
    this.replied.set(pn, Date.now());
    await sleep(1500 + Math.random() * 2000);
    await this.wa.sendMessage(jid, { text: statusText(s) });
    this.log('🤖 رد على', s.name);
  }
  applyPhone(settings) {
    this.settings = settings;
    const ph = String(settings.waPhone || '').trim();
    const ok = waNumber(ph) && (this.botOnly ? !!settings.waBot : settings.channels?.wa !== false);
    if (!ok) { if (this.waPhone) { this.waPhone = ''; this.waStop(false); this.set('wa', { state: 'off' }); } return; }
    if (ph === this.waPhone) return;
    const first = !this.waPhone; this.waPhone = ph;
    if (!first) this.waStop(true); // رقم جديد: ربط جديد
    this.waStart();
  }

  // ---------- الإرسال: نفس طريقة قارئ النانو، بس واتساب ----------
  async run() {
    const startedAt = Date.now();
    let since = new Date(Date.now() - 15 * 60000).toISOString(), settings = {};
    for (;;) { // أول قراءة: إذا فشلت نعيد بعد دقيقة
      if (this.stopped) return;
      try { settings = await this.getDoc('settings__main') || {}; break; }
      catch (e) { this.log(e.message); if (e.auth) { this.set('wa', { state: 'error', error: e.message }); } await sleep(60000); }
    }
    this.applyPhone(settings);
    let beat = 0, logoutDone = 0, scanAt = 0, appSent = {};
    const pend = new Map(), sent = [];
    try { appSent = (await this.getDoc('state__main'))?.sent || {}; } catch {}
    const fresh = a => (a.sendNow && a.sendNow > Date.now() - 48 * H) || (settings.autoSend && a.subId && a.ts >= Math.min(startedAt - 15 * 60000, Date.now() - 24 * H));
    try { for (const a of await this.readCollection('alerts')) if (a.status === 'pending' && fresh(a)) pend.set(a.id, a); } catch {}
    const quiet = () => {
      const f = +(settings.quietFrom ?? 22), t = +(settings.quietTo ?? 9), h = new Date().getHours();
      if (f === t) return false; return f > t ? h >= f || h < t : h >= f && h < t;
    };
    while (!this.stopped) {
      try {
        const rows = await this.changedSince(since);
        if (rows.length) since = rows[rows.length - 1].at;
        for (const r of rows) {
          if (r.collection === 'settings' && r.id === 'main') {
            settings = r.data; this.applyPhone(settings);
            // طفّى الواتساب أو شال الرقم: نوقف هسه بدون ما ننتظر فحص المدير
            if (!this.botOnly && (!waNumber(settings.waPhone) || settings.channels?.wa === false)) { this.log('طفّى الواتساب، نوقف'); this.stop(); agents.delete(this.uid); return; }
          }
          if (r.collection === 'subs') { if (r.deleted) this.subs.delete(r.id); else if (r.data?.id) this.subs.set(r.data.id, r.data); }
          if (r.collection === 'state' && r.id === 'main' && !r.deleted) appSent = r.data.sent || {};
          if (r.collection === 'alerts') { if (!r.deleted && r.data.status === 'pending' && fresh(r.data)) pend.set(r.id, r.data); else pend.delete(r.id); }
        }
        if (this.botOnly) { if (Date.now() - beat > 10 * 60000) { beat = Date.now(); this.push(); } await sleep(90000); continue; }
        if (settings.waLogout && settings.waLogout > (logoutDone || startedAt)) {
          logoutDone = settings.waLogout; this.log('فصل الحساب من التطبيق');
          if (this.ready) { try { await this.wa.logout(); } catch {} } else { this.waStop(true); if (this.waPhone) this.waStart(); }
        }
        if (Date.now() - scanAt > 10 * 60000) { scanAt = Date.now(); await this.autoScan(settings, pend, appSent).catch(e => this.log('التذكير التلقائي:', e.message)); }
        if (Date.now() - beat > 10 * 60000) { beat = Date.now(); this.push(); }
        const perHour = Math.max(1, +settings.waPerHour || 20);
        while (sent.length && sent[0] < Date.now() - H) sent.shift();
        for (const a of [...pend.values()].sort((x, y) => (x.sendNow || x.ts || 0) - (y.sendNow || y.ts || 0))) {
          const test = !a.subId || (a.force && a.force > Date.now() - 2 * H);
          if (!test && quiet()) continue;
          const s = a.subId ? await this.sub(a.subId) : null, phone = a.phone || s?.phone;
          const waOn = this.waPhone && settings.channels?.wa !== false;
          if (waOn && phone && !test && sent.length >= perHour) continue;
          if (waOn && phone && !this.ready) continue; // ينتظر الاتصال
          try {
            if (!phone) throw new Error('لا يوجد رقم هاتف');
            if (!waOn) throw new Error(settings.channels?.wa === false ? 'قناة واتساب متوقفة' : 'واتساب غير مفعّل');
            await this.waSend(phone, a.text); if (!test) sent.push(Date.now());
            Object.assign(a, { status: 'sent', error: '', via: 'واتساب', sentAt: Date.now() }); this.log('📤', a.name);
          } catch (e) { Object.assign(a, { status: 'failed', error: e.message }); this.log('✗', a.name, e.message); }
          pend.delete(a.id);
          await this.writeDoc('alerts', a.id, a);
        }
        if (this.status.queue !== pend.size) { this.status.queue = pend.size; this.push(); }
      } catch (e) { this.log('الإرسال:', e.message); if (e.auth) { this.set('wa', { state: 'error', error: e.message }); await sleep(5 * 60000); } }
      await sleep(90000);
    }
  }
  // ---------- التذكير التلقائي من السيرفر: قبل الانتهاء وعند الانتهاء، حتى لو محد فاتح التطبيق ----------
  // نفس قوالب التطبيق ونفس مفاتيح «انبعث» مالته، فما يتكرر شي. التطبيق يوقف تذكيراته من يشوف السيرفر شغال
  async autoScan(settings, pend, appSent) {
    const on = !!settings.autoSend && settings.channels?.wa !== false;
    if (on !== !!this.autoOn) { this.autoOn = on; this.push(); }
    if (!on) return;
    await this.sub(null);
    const file = this.dir + '-auto.json'; let done = {};
    try { done = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    const now = Date.now(), T = settings.toggles || {}, tpl = settings.autoTpl || {};
    let made = 0;
    for (const s of this.subs.values()) {
      const exp = +s.expiry || 0; if (!exp) continue;
      const left = exp - now;
      const type = left <= 5 * 60000 ? (left > -6 * H ? 'expired' : null) : left <= DAY ? 'before24' : left <= 2 * DAY ? 'before48' : left <= 3 * DAY ? 'before72' : null;
      if (!type || !T[type]) continue;
      const k = `${s.id}|${type}|${exp}`;
      if (appSent[k] || done[k]) continue;
      const text = tpl[type === 'expired' ? 'expired' : 'soon'];
      if (!text) continue; // التطبيق ما حدّث الإعدادات بعد
      done[k] = now;
      if (!s.phone) continue;
      let body = fill(text, s, settings);
      const url = s.card ? 'https://ahmad22390.github.io/Ahmed-Net-Manager/my.html#' + s.card : '';
      if (url && settings.linkInMsg !== false && !body.includes(url)) body = body.trimEnd() + '\n\n🔗 صفحة اشتراكك: ' + url;
      const id = 'auto-' + type + '-' + s.id + '-' + exp, a = { id, ts: now, type, subId: s.id, name: s.name || '', phone: s.phone, text: body, status: 'pending', error: '', auto: 1 };
      await this.writeDoc('alerts', id, a); pend.set(id, a); made++;
    }
    for (const x of Object.keys(done)) if (done[x] < now - 10 * DAY) delete done[x];
    try { fs.writeFileSync(file, JSON.stringify(done)); } catch {}
    if (made) this.log('⏰ تذكير تلقائي:', made);
  }
  stop() { this.stopped = true; this.waStop(false); }
}

// ---------- المدير: يتابع منو ربط ومنو شال الربط ----------
let waSeen = new Date().toISOString();
async function waChanged() {
  const r = await get(`${ROOT}:runQuery`, { method: 'POST', headers: { Authorization: 'Bearer ' + await adminToken(), 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: 'accounts' }], select: { fields: [{ fieldPath: 'waAt' }] }, limit: 20,
    where: { fieldFilter: { field: { fieldPath: 'waAt' }, op: 'GREATER_THAN', value: { timestampValue: waSeen } } }, orderBy: [{ field: { fieldPath: 'waAt' }, direction: 'ASCENDING' }] } }) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(j)) throw new Error(j?.error?.message || j?.[0]?.error?.message || r.status);
  const hits = j.filter(x => x.document);
  for (const x of hits) { const t = x.document.fields?.waAt?.timestampValue; if (t && t > waSeen) waSeen = t; }
  return hits.length > 0;
}
const agents = new Map(); let lastWhy = null;
async function refreshList() {
  if (!await checkVerified()) return;
  const want = new Map(), why = [];
  for (const a of await listAccounts()) {
    if (want.size >= MAX) continue;
    const st = await settingsOf(a.uid).catch(e => ({ _why: e.message }));
    if (a.uid === admin.uid) { if (st && !st._why && st.waBot && waNumber(st.waPhone)) want.set(a.uid, { ...a, botOnly: true }); continue; }
    if (st && !st._why && waNumber(st.waPhone) && st.channels?.wa !== false) want.set(a.uid, a);
    else why.push((a.email || a.uid.slice(0, 6)) + ': ' + (st?._why || (!waNumber(st?.waPhone) ? 'ما كتب رقم واتساب' : 'مطفّي الواتساب')));
  }
  const sig = why.join(' | ');
  if (sig !== lastWhy) { lastWhy = sig; log(`الوكلاء: ${want.size} مربوط`); for (const w of why) log('  · ' + w); }
  for (const [uid, a] of agents) if (!want.has(uid)) { a.log('طفّى الواتساب أو شال الإذن، نوقف'); a.stop(); agents.delete(uid); }
  for (const [uid, l] of want) {
    if (agents.has(uid)) continue;
    const n = new Agent(l); agents.set(uid, n); n.log('وكيل جديد'); n.run().catch(e => n.log('توقف:', e.message));
  }
}
// تصليح: نسخة 1.2 كتبت حالتها فوق معلومات بوت تيليجرام (meta/bot) لصاحب التطبيق. نرجّعها من توكن البوت نفسه
async function repairBotMeta() {
  await adminToken();
  const H = { Authorization: 'Bearer ' + admin.token }, base = `${ROOT}/tenants/${admin.uid}`;
  const r = await get(`${base}/docs/meta__bot`, { headers: H });
  if (!r.ok) return;
  let cur = {}; try { cur = JSON.parse((await r.json()).fields.data.stringValue); } catch {}
  if (cur.username || !cur.version) return; // سليم
  const sr = await get(`${base}/secrets/main`, { headers: H }); if (!sr.ok) return;
  let tok = ''; try { tok = JSON.parse((await sr.json()).fields.data.stringValue).tgToken || ''; } catch {}
  if (!tok) return;
  const me = await (await get(`https://api.telegram.org/bot${tok}/getMe`)).json().catch(() => null);
  if (!me?.ok) return;
  await new Agent({ uid: admin.uid, email: cfg.email }).writeDoc('meta', 'bot', { username: me.result.username, name: me.result.first_name, id: me.result.id });
  log('✓ رجعت معلومات بوت تيليجرام: @' + me.result.username);
}
async function main() {
  log(`واتساب الوكلاء ${VERSION}`);
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  await announce().catch(e => log(e.message));
  await repairBotMeta().catch(e => log('تصليح بوت تيليجرام:', e.message));
  for (;;) {
    // الفحص الكامل (قراءتين لكل وكيل) كل 10 دقائق. وبينهن كل دقيقة سؤال واحد رخيص (قراءة وحدة):
    // «أكو وكيل غيّر ربط الواتساب؟» — التطبيق يأشر بحسابه (wa/waAt) من يربط أو يطفي، فيشتغل خلال دقيقة
    try { await refreshList(); } catch (e) { log('خطأ:', e.message); }
    for (const end = Date.now() + 10 * 60000; Date.now() < end;) {
      await sleep(60000);
      try { if (await waChanged()) { log('وكيل غيّر ربط الواتساب'); await refreshList(); } } catch (e) { log('فحص الربط:', e.message); }
    }
  }
}
if (require.main === module) main();
module.exports = { waNumber, statusText, norm, ASK };

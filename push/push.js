#!/usr/bin/env node
// إشعارات أزو نت من السيرفر (FCM): مثل واتساب، التليفون يستلم الإشعار وهو نايم والتطبيق ما يشتغل بالخلفية.
// يقرا كل وكيل (بمفتاح الخدمة) ويدز: انتهى اشتراك، قرب انتهاء، جهاز طافي / رجع، وملخص الصبح.
// المفتاح السري بـ /root/push/sa.json (مو بالمستودع). الحالة (شنو انبعث) بـ /root/push/state.json
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const DIR = __dirname, KEY = path.join(DIR, 'sa.json'), STATE = path.join(DIR, 'state.json'), LOG = path.join(DIR, 'push.log');
const EVERY = 4 * 60000, DAY = 86400000, SOON = 3 * DAY, TZ = 3 * 3600000; // بغداد UTC+3
const sa = JSON.parse(fs.readFileSync(KEY, 'utf8')), PROJECT = sa.project_id;
const DB = (process.env.FB_DB || 'https://firestore.googleapis.com') + `/v1/projects/${PROJECT}/databases/(default)/documents`;
const log = (...a) => { const l = new Date(Date.now() + TZ).toISOString().slice(5, 19).replace('T', ' ') + ' ' + a.join(' '); console.log(l); try { fs.appendFileSync(LOG, l + '\n'); if (fs.statSync(LOG).size > 2e6) fs.writeFileSync(LOG, l + '\n'); } catch { } };

// ---------- مفتاح الخدمة → توكن گوگل ----------
let tok = '', tokAt = 0;
async function token() {
  if (tok && Date.now() - tokAt < 50 * 60000) return tok;
  const b64 = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }), body = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + body + '.' + sig, signal: AbortSignal.timeout(20000) });
  const j = await r.json(); if (!j.access_token) throw new Error('مفتاح الخدمة رفضه گوگل: ' + (j.error_description || j.error || r.status));
  tok = j.access_token; tokAt = Date.now(); return tok;
}
async function api(url, body, method = body ? 'POST' : 'GET') {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) { const e = new Error((j?.error?.message || j?.[0]?.error?.message || t).toString().slice(0, 200)); e.status = r.status; e.body = j; throw e; }
  return j;
}
const query = (parent, where, extra = {}) => api(`${DB}/${parent}:runQuery`, { structuredQuery: { from: [{ collectionId: 'docs' }], where, ...extra } });
const eq = (f, v) => ({ fieldFilter: { field: { fieldPath: f }, op: 'EQUAL', value: { stringValue: v } } });
const norm = t => { if (!t) return ''; const m = /^(.*?)(?:\.(\d+))?Z$/.exec(t); return m ? m[1] + '.' + (m[2] || '').padEnd(9, '0') + 'Z' : t; };

// ---------- نسخة محلية لكل وكيل: كامل مرة باليوم، وبعدها بس اللي تغيّر ----------
const COLS = ['subs', 'devices', 'stations', 'push'], cache = new Map();
function take(res, c) {
  for (const x of res) {
    const d = x.document; if (!d) continue;
    const f = d.fields || {}, col = f.collection?.stringValue, id = f.id?.stringValue, at = norm(f.updated_at?.timestampValue || d.updateTime);
    if (at > c.since) c.since = at;
    if (!COLS.includes(col) || !id) continue;
    if (f.deleted?.booleanValue) { c.cols[col].delete(id); continue; }
    try { c.cols[col].set(id, JSON.parse(f.data?.stringValue || '{}')); } catch { }
  }
}
async function load(tp) {
  let c = cache.get(tp);
  if (!c || Date.now() - c.full > DAY) {
    c = { full: Date.now(), since: '', cols: Object.fromEntries(COLS.map(k => [k, new Map()])) };
    for (const col of COLS) take(await query(tp, eq('collection', col)), c);
    cache.set(tp, c);
    return c;
  }
  for (let page = 0; page < 10; page++) {
    const res = await query(tp, { fieldFilter: { field: { fieldPath: 'updated_at' }, op: 'GREATER_THAN', value: { timestampValue: c.since || '1970-01-01T00:00:00Z' } } }, { orderBy: [{ field: { fieldPath: 'updated_at' }, direction: 'ASCENDING' }], limit: 300 });
    take(res, c);
    if (res.filter(x => x.document).length < 300) break;
  }
  return c;
}

// ---------- الإرسال ----------
let state = { sent: {}, down: {}, downSince: {}, summary: {} };
try { state = { ...state, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch { }
const save = () => { try { fs.writeFileSync(STATE, JSON.stringify(state)); } catch (e) { log('✗ حفظ الحالة', e.message); } };
async function send(tp, c, data) {
  let ok = 0;
  for (const [id, p] of c.cols.push) {
    if (!p.token) continue;
    try { await api(`https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`, { message: { token: p.token, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])), android: { priority: 'HIGH' } } }); ok++; }
    catch (e) { if (e.status === 404 || /UNREGISTERED|not a valid FCM/i.test(e.message)) { c.cols.push.delete(id); log('· رقم تليفون قديم انشال', tp); } else log('✗ FCM', tp, e.message); }
  }
  return ok;
}
const money = n => Math.round(n).toLocaleString('en-US');

async function tenantOnce(tp) {
  const c = await load(tp);
  if (!c.cols.push.size) return; // ماكو تليفون مسجّل
  const now = Date.now(), dayStart = Math.floor((now + TZ) / DAY) * DAY - TZ;
  let expiredToday = 0, soon = 0, debt = 0;
  const fresh = [];
  for (const s of c.cols.subs.values()) {
    // الشركة سحبت مشترك من صفحة الوكيل (اختفى من ساس)
    if (s.gone && now - s.gone < DAY) { const k = `${tp}|${s.id}|gone|${s.gone}`; if (!state.sent[k]) { state.sent[k] = now; fresh.push({ title: '🚨 مشترك اختفى من صفحتك', body: (s.name || s.username || '') + (s.panel ? ' · ' + s.panel : '') + ' — ممكن الشركة سحبته', key: k, group: 'gone' }); } }
    const exp = +s.expiry || 0; if (!exp) continue;
    const left = exp - now, who = s.name || s.username || '';
    if (left <= 0 && exp >= dayStart) expiredToday++;
    if (left > 0 && left <= SOON) soon++;
    if (+s.debt > 0) debt += +s.debt;
    const type = left <= 0 ? (left > -2 * DAY ? 'expired' : null) : left <= SOON ? 'soon' : null;
    if (!type) continue;
    const k = `${tp}|${s.id}|${type}|${exp}`;
    if (state.sent[k]) continue;
    state.sent[k] = now;
    const when = left <= 0 ? '' : left < DAY ? ` — باقي ${Math.max(1, Math.floor(left / 3600000))} ساعة` : ` — باقي ${Math.floor(left / DAY)} يوم`;
    fresh.push({ title: type === 'expired' ? 'انتهى اشتراك' : 'مشترك قرب انتهاء اشتراكه', body: who + when, key: k, group: 'subs' });
  }
  // أول مرة نشوف وكيل: ما ندز كل التنبيهات القديمة دفعة وحدة
  const first = !state.summary['seen|' + tp];
  state.summary['seen|' + tp] = 1;
  if (!first) for (const m of fresh.slice(0, 15)) await send(tp, c, m);
  if (!first && fresh.length > 15) await send(tp, c, { title: 'أزو نت', body: `${fresh.length} تنبيه اشتراك`, key: 'many' + now, group: 'subs' });

  // الأجهزة: طافي 10 دقايق ← إشعار، ويرجع ← إشعار (من قراءات التليفون/السيرفر بالقاعدة)
  let downNow = 0;
  const names = new Map([...c.cols.devices.values()].map(d => [d.id, d.name || d.ip]));
  for (const st of c.cols.stations.values()) {
    if (!names.has(st.id) || now - (+st.ts || 0) > 15 * 60000) continue;
    const k = tp + '|' + st.id, off = st.ok === false && st.error === 'ما يوصل';
    if (!off) {
      if (state.down[k]) { await send(tp, c, { title: 'رجع يشتغل ✅', body: names.get(st.id), key: 'up' + k, ch: 'net' }); delete state.down[k]; }
      delete state.downSince[k]; continue;
    }
    downNow++;
    state.downSince[k] ||= now;
    if (!state.down[k] && now - state.downSince[k] >= 9 * 60000) {
      await send(tp, c, { title: '⚠️ جهاز طافي', body: `${names.get(st.id)} ما يوصل من ${Math.max(10, Math.round((now - state.downSince[k]) / 60000))} دقيقة`, key: 'down' + k, ch: 'net' });
      state.down[k] = now;
    }
  }

  // النسخة الاحتياطية: إذا فشلت أو صار لها أكثر من يوم ما تجددت ← إشعار لصاحب الشغل (مرة باليوم)
  try {
    const b = JSON.parse(fs.readFileSync(process.env.B_STATUS || '/root/backups/status.json', 'utf8'));
    const late = now - Date.parse(b.at) > 26 * 3600000, day = new Date(now + TZ).toISOString().slice(0, 10), k = 'bak|' + day;
    if (b.tenant === tp && (!b.ok || late) && !state.summary[k]) {
      if (await send(tp, c, { title: '⚠️ النسخة الاحتياطية', body: b.ok ? 'صار أكثر من يوم ما انأخذت نسخة احتياطية' : 'فشلت: ' + (b.err || ''), key: k })) state.summary[k] = 1;
    }
  } catch {}
  // ملخص الصبح: مرة باليوم بعد الساعة 9 بغداد (وهو نفسه «نبض» يخلي التليفون يعرف السيرفر شغال)
  const local = new Date(now + TZ), today = local.toISOString().slice(0, 10);
  if (local.getUTCHours() >= 9 && state.summary[tp] !== today) {
    const text = (expiredToday ? `${expiredToday} انتهوا اليوم` : 'ماكو منتهي اليوم') + ` · ${soon} ينتهون خلال 3 أيام`
      + (debt > 0 ? `\nالديون المستحقة: ${money(debt)} د.ع` : '') + (downNow ? `\n⚠️ ${downNow} جهاز طافي هسه` : '');
    if (await send(tp, c, { title: 'ملخص اليوم', body: text, key: 'sum' + today })) state.summary[tp] = today;
  } else if (first) await send(tp, c, { key: 'hello' + now }); // نبض بدون إشعار: التليفون يطفي فحصه القديم
}

let tenants = [], tenantsAt = 0;
// طلبات الصيانة من بوابة المشترك: تنتقل لمساحة الوكيل (تطلع بالتطبيق) ويوصله إشعار، وبعدها تنمسح من الطابور العام
const KIND = { slow: 'النت بطيء', down: 'النت مقطوع', device: 'مشكلة بالجهاز', other: 'طلب' };
async function requestsOnce() {
  const res = await api(`${DB}:runQuery`, { structuredQuery: { from: [{ collectionId: 'requests' }], limit: 50 } });
  for (const x of res.filter(r => r.document)) {
    const d = x.document, f = d.fields || {}, s = k => f[k]?.stringValue || '', id = d.name.split('/').pop(), tp = 'tenants/' + s('tenant');
    let name = ''; try { name = (await api(`${DB}/cards/${encodeURIComponent(s('k'))}`)).fields?.name?.stringValue || ''; } catch {}
    const data = { id, ts: Date.parse(f.at?.timestampValue || '') || Date.now(), card: s('k'), name, kind: s('kind'), text: s('text'), speed: s('speed'), done: false };
    await api(`${DB}:commit`, { writes: [
      { update: { name: `${DB.split('/v1/')[1]}/${tp}/docs/reqs__${id}`, fields: { collection: { stringValue: 'reqs' }, id: { stringValue: id }, data: { stringValue: JSON.stringify(data) }, deleted: { booleanValue: false } } },
        updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] },
      { delete: d.name }] });
    log('🛠️ طلب صيانة', tp, name);
    const c = cache.get(tp) || await load(tp).catch(() => null);
    if (c) await send(tp, c, { title: '🛠️ طلب صيانة: ' + (name || 'مشترك'), body: (KIND[data.kind] || '') + (data.text ? ' — ' + data.text : '') + (data.speed ? ' · ' + data.speed : ''), key: 'req|' + id, group: 'reqs' }).catch(() => {});
  }
}

async function once() {
  await requestsOnce().catch(e => log('✗ طلبات الصيانة —', e.message));
  if (!tenants.length || Date.now() - tenantsAt > 3600e3) {
    try {
      const res = await api(`${DB}:runQuery`, { structuredQuery: { from: [{ collectionId: 'accounts' }], select: { fields: [{ fieldPath: 'email' }] } } });
      tenants = res.filter(x => x.document).map(x => 'tenants/' + x.document.name.split('/').pop());
      tenantsAt = Date.now();
    } catch (e) {
      // Firebase ما يرد (حصة): على الأقل صاحب الشغل الي بياناته بالجديد (البوابة) توصله إشعاراته
      if (!tenants.length && process.env.FB_DB) { const o = await (await fetch(process.env.FB_DB + '/azo/owner')).json().catch(() => null); if (o?.tp) tenants = [o.tp]; }
      if (!tenants.length) throw e;
      log('✗ قائمة الوكلاء —', e.message, '· نكمل بالي عندنا');
      tenantsAt = Date.now() - 3000e3; // نعيد المحاولة بعد 10 دقايق
    }
  }
  // وكيل ما عنده تليفون مسجل للإشعارات: نفحصه كل نص ساعة بس، مو كل 4 دقائق (كل فحص = قراءة)
  for (const tp of tenants) {
    const c = cache.get(tp);
    if (c && ![...c.cols.push.values()].some(p => p.token) && Date.now() - (c.at || 0) < 30 * 60000) continue;
    await tenantOnce(tp).catch(e => log('✗', tp, e.message));
    if (cache.get(tp)) cache.get(tp).at = Date.now();
  }
  // تنظيف: تنبيهات أقدم من 10 أيام
  const old = Date.now() - 10 * DAY; for (const k of Object.keys(state.sent)) if (state.sent[k] < old) delete state.sent[k];
  save();
}

(async () => {
  log('إشعارات أزو نت — كل', EVERY / 60000, 'دقايق، المشروع', PROJECT);
  for (;;) { await once().catch(e => log('✗', e.message)); await new Promise(r => setTimeout(r, EVERY)); }
})();

#!/usr/bin/env node
// يجيب مفتاح الإشعارات اللي رفعه صاحب الشغل من التطبيق (مقفول بمفتاح السيرفر) ويفتحه ويحفظه بـ /root/push/sa.json
'use strict';
const fs = require('fs'), crypto = require('crypto');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const ROOT = `https://firestore.googleapis.com/v1/projects/${APP.projectId}/databases/(default)/documents`;
const cfg = JSON.parse(fs.readFileSync(process.env.AGENT_CFG || '/root/nano-agent/config.json', 'utf8'));
const PEM = process.env.EL_KEY || '/root/sas-sync/el-key.pem', OUT = process.argv[2] || '/root/push/sa.json';
const die = m => { console.log('✗ ' + m); process.exit(1); };
(async () => {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) });
  const j = await r.json(); if (!r.ok) die('دخول Firebase: ' + (j.error?.message || r.status));
  const h = { Authorization: 'Bearer ' + j.idToken };
  const inv = await fetch(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: h });
  const tp = 'tenants/' + ((inv.ok ? (await inv.json()).fields?.tenant?.stringValue : '') || j.localId);
  const s = await fetch(`${ROOT}/${tp}/secrets/main`, { headers: h });
  if (!s.ok) die('ما گدرت أقرا الأسرار: ' + s.status);
  let sec; try { sec = JSON.parse((await s.json()).fields.data.stringValue); } catch { die('الأسرار فارغة'); }
  const [v, k, iv, ct] = String(sec.pushKey || '').split(':');
  if (v !== 'v1') die('المفتاح بعده ما انرفع من التطبيق (معلومات التطبيق ← مفتاح إشعارات السيرفر)');
  const key = crypto.privateDecrypt({ key: fs.readFileSync(PEM), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(k, 'base64'));
  const data = Buffer.from(ct, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(data.subarray(data.length - 16));
  const text = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString('utf8');
  const sa = JSON.parse(text); if (!sa.private_key || !sa.client_email) die('الملف مو مفتاح خدمة');
  fs.writeFileSync(OUT, text, { mode: 0o600 });
  console.log('✓ انجاب المفتاح: ' + sa.client_email);
})().catch(e => die(e.message));

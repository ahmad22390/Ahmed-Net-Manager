'use strict';
process.env.XLSX_DEBUG = 1;
// يطبع أعمدة ملف التصدير وأول مشترك، وعدد المشتركين
const { readSheet } = require('./xlsx');
const rows = readSheet(require('fs').readFileSync('/root/earthlink/export.bin')).filter(r => r.some(x => String(x).trim()));
const h = rows.findIndex(r => r.filter(x => String(x).trim()).length >= 3);
console.log('عدد الأسطر:', rows.length, '· سطر العناوين رقم', h + 1, '· المشتركين:', rows.length - h - 1);
const head = rows[h] || [], a = rows[h + 1] || [];
head.forEach((x, i) => console.log(String(i + 1).padStart(2) + '. ' + x + '  =  ' + String(a[i] ?? '').slice(0, 50)));

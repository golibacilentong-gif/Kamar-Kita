/* ============================================================
   APLIKASI SANTRI - Backend Google Apps Script
   Data disimpan di Google Spreadsheet tempat skrip ini dipasang.
   Panduan lengkap ada di file PANDUAN-PEMASANGAN.pdf
   ============================================================ */

// >>> WAJIB DIUBAH sebelum deploy <<<
var ADMIN_USER = 'admin';
var ADMIN_PASS = '88347931';
var SESI_HARI = 30;           // lama login tetap aktif (hari)
var SERVER_VER = '2026.11.12'; // jangan diubah; dipakai aplikasi untuk memeriksa versi

/* ---------- Pintu masuk ---------- */
function doGet() { return out({ ok: true, info: 'API Aplikasi Santri aktif' }); }

function doPost(e) {
  var q;
  try { q = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, err: 'Permintaan tidak valid.' }); }
  if (q.a === 'ping') return out({ ok: true, ver: SERVER_VER });
  var lock = LockService.getScriptLock(), got = false;
  try {
    lock.waitLock(25000); got = true;
    return out(route(q));
  } catch (err) {
    return out({ ok: false, err: String(err && err.message ? err.message : err) });
  } finally {
    if (got) lock.releaseLock();
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function loadPayload(s, db, light) {
  if (s.role === 'admin') {
    var info = { tables: [] };
    if (db.S) { db.S.forEach(migrateS); annotateAkun(db); }
    if (db.S && !light) {
      info = syncSheets(db);
      if (info.tables.length || !hasBaseline()) { writeDB(db); mirror(db); }
    }
    return { ok: true, ver: SERVER_VER, role: 'admin', sub: s.sub || '', nm: s.name || '', db: db.S ? db : null, log: getLog(), seen: getSeen(), sync: info, sheetUrl: ss().getUrl() };
  }
  return { ok: true, ver: SERVER_VER, role: 'santri', sid: s.sid, db: forSantri(db, s.sid), log: [] };
}

function route(q) {
  if (q.a === 'login') {
    var lr = login(q.u, q.p);
    if (lr.ok) { var ls = auth(lr.tok); if (ls) lr.data = loadPayload(ls, readDB(), true); }
    return lr;
  }
  if (q.a === 'daftar') return daftar(q);
  var s = auth(q.tok);
  if (!s) return { ok: false, err: 'Sesi berakhir. Silakan masuk lagi.' };
  if (q.a === 'wil') return s.role === 'admin' ? { ok: true, wil: readWilayah() } : { ok: false, err: 'Khusus admin.' };
  var db = readDB();
  if (s.role === 'santri') {
    var me = (db.S || []).filter(function (x) { return String(x.id) === String(s.sid); })[0];
    if (!me || me.aktif === false) return { ok: false, err: 'Akun tidak aktif.' };
  }
  switch (q.a) {
    case 'load': return loadPayload(s, db, !!q.light);
    case 'act': logAct(s, q.t); return { ok: true };
    case 'logout': dropTok(q.tok); return { ok: true };
  }
  if (s.role !== 'admin') return { ok: false, err: 'Khusus admin.' };
  switch (q.a) {
    case 'save':
      var info2 = syncSheets(q.db);
      writeDB(q.db); mirror(q.db);
      return info2.tables.length ? { ok: true, sync: info2, db: q.db } : { ok: true, sync: info2 };
    case 'cekkitab': return cekKitab(q.ids);
    case 'uplap': return uploadLaporan(q.name, q.data);
    case 'sync':
      if (!db.S) return { ok: true, db: null, sync: { tables: [] }, sheetUrl: ss().getUrl() };
      var info3 = syncSheets(db, !!q.dry);
      if (!q.dry) { writeDB(db); mirror(db); }
      annotateAkun(db);
      return { ok: true, db: (q.dry && !info3.tables.length) ? undefined : db, sync: info3, sheetUrl: ss().getUrl() };
    case 'mkak': var r = mkOne(q.sid, q.name); return { ok: true, username: r.username, password: r.password };
    case 'mkall': return { ok: true, list: mkAll(q.list || []) };
    case 'delak': delAkun(q.sid); return { ok: true };
    case 'folder': return listFolder(q.url);
    case 'upload': return upload(q.name, q.data);
    case 'names': return { ok: true, map: names(q.ids || []) };
    case 'pass': return { ok: true, pass: getPass(q.sid) };
  }
  return { ok: false, err: 'Aksi tidak dikenal.' };
}

/* ---------- Login & sesi ---------- */
function login(u, p) {
  u = String(u || '').trim().toLowerCase(); p = String(p || '');
  var cache = CacheService.getScriptCache(), key = 'f_' + u, n = +(cache.get(key) || 0);
  if (n >= 5) return { ok: false, err: 'Terlalu banyak percobaan. Coba lagi 10 menit lagi.' };
  function gagal() { cache.put(key, String(n + 1), 600); return { ok: false, err: 'Username atau kata sandi salah.' }; }

  if (u === ADMIN_USER.toLowerCase()) {
    if (ADMIN_PASS === 'GANTI-PASSWORD-INI') return { ok: false, err: 'Ubah ADMIN_PASS di Code.gs terlebih dahulu.' };
    if (p !== ADMIN_PASS) return gagal();
    return { ok: true, tok: newTok('admin', 0, 'Admin') };
  }
  var r = findAkun(u);
  if (!r || hash(p, r.salt) !== r.hash) return gagal();
  var db = readDB(), me = (db.S || []).filter(function (x) { return String(x.id) === String(r.sid); })[0];
  if (!me) {
    var pn = (db.PN || []).filter(function (x) { return String(x.id) === String(r.sid); })[0];
    if (!pn) return { ok: false, err: 'Data santri tidak ditemukan.' };
    if (pn.aktif === false) return { ok: false, err: 'Akun dinonaktifkan oleh admin.' };
    logAct({ name: pn.n, role: 'penasehat' }, 'Masuk ke aplikasi');
    return { ok: true, tok: newTok('admin', r.sid, pn.n, 'penasehat'), role: 'admin', sub: 'penasehat', name: pn.n };
  }
  if (me.aktif === false) return { ok: false, err: 'Akun dinonaktifkan oleh admin.' };
  logAct({ name: me.n, role: 'santri' }, 'Masuk ke aplikasi');
  return { ok: true, tok: newTok('santri', r.sid, me.n) };
}

function hash(p, salt) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + p, Utilities.Charset.UTF_8));
}
function rid() { return Utilities.getUuid().replace(/-/g, ''); }

function newTok(role, sid, name, sub) {
  var P = PropertiesService.getScriptProperties(), all = P.getProperties(), now = Date.now(), k;
  for (k in all) {
    if (k.indexOf('t_') === 0) { try { if (JSON.parse(all[k]).exp < now) P.deleteProperty(k); } catch (e) { P.deleteProperty(k); } }
  }
  var t = rid() + rid().slice(0, 8);
  P.setProperty('t_' + t, JSON.stringify({ role: role, sid: sid, name: name, sub: sub || '', exp: now + SESI_HARI * 864e5 }));
  return t;
}
function auth(t) {
  if (!t) return null;
  var P = PropertiesService.getScriptProperties(), v = P.getProperty('t_' + t);
  if (!v) return null;
  var o = JSON.parse(v);
  if (o.exp < Date.now()) { P.deleteProperty('t_' + t); return null; }
  return o;
}
function dropTok(t) { if (t) PropertiesService.getScriptProperties().deleteProperty('t_' + t); }

/* ---------- Akun santri (tab "Akun", tersembunyi) ---------- */
function ss() { return SpreadsheetApp.getActiveSpreadsheet(); }
function sheet(n, hide) {
  var s = ss().getSheetByName(n);
  if (!s) { s = ss().insertSheet(n); if (hide) s.hideSheet(); }
  return s;
}
function akunRows() {
  var s = sheet('Akun', true), n = s.getLastRow();
  if (n < 1) { s.appendRow(['Username', 'Salt', 'Hash', 'ID Santri', 'Nama', 'Dibuat', 'Sandi (hanya admin)']); return []; }
  if (n < 2) return [];
  return s.getRange(2, 1, n - 1, 7).getValues();
}
function findAkun(u) {
  var rows = akunRows();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).toLowerCase() === u) return { username: rows[i][0], salt: String(rows[i][1]), hash: String(rows[i][2]), sid: rows[i][3] };
  }
  return null;
}
function slug(n) { return String(n).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16) || 'santri'; }
function cleanUn(u) { return String(u || '').toLowerCase().replace(/[^a-z0-9._\-]/g, '').slice(0, 24); }
function putAkun(rowNo, arr) {
  var r = sheet('Akun', true).getRange(rowNo, 1, 1, arr.length);
  r.setNumberFormat('@');
  r.setValues([arr]);
}
function akunMap() {
  var m = {};
  akunRows().forEach(function (r) { m[String(r[3])] = { un: String(r[0]), pw: String(r[6] == null ? '' : r[6]) }; });
  return m;
}
function annotateAkun(db) {
  var AK = akunMap();
  (db.S || []).forEach(function (x) { var a = AK[String(x.id)]; x.un = a ? a.un : ''; });
  (db.PN || []).forEach(function (x) { var a = AK[String(x.id)]; x.un = a ? a.un : ''; });
}
function mkOne(sid, name, un, pw) {
  var s = sheet('Akun', true), rows = akunRows(), salt = rid();
  pw = (pw && String(pw).length >= 6) ? String(pw) : rid().slice(0, 10);
  var h = hash(pw, salt);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][3]) === String(sid)) {
      putAkun(i + 2, [rows[i][0], salt, h, rows[i][3], rows[i][4], rows[i][5], pw]);
      return { username: String(rows[i][0]), password: pw };
    }
  }
  var base = cleanUn(un) || slug(name), cand = base, k = 1, used = {};
  rows.forEach(function (r) { used[String(r[0]).toLowerCase()] = 1; });
  used[ADMIN_USER.toLowerCase()] = 1;
  while (used[cand]) { k++; cand = base + k; }
  putAkun(Math.max(s.getLastRow(), 1) + 1, [cand, salt, h, sid, name, new Date(), pw]);
  return { username: cand, password: pw };
}
function renameUser(sid, un) {
  var u = cleanUn(un), rows = akunRows();
  if (!u || u === ADMIN_USER.toLowerCase()) return false;
  var idx = -1;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][3]) === String(sid)) idx = i;
    else if (String(rows[i][0]).toLowerCase() === u) return false;
  }
  if (idx < 0) return false;
  var r = rows[idx].slice(); r[0] = u; putAkun(idx + 2, r);
  return u;
}
function mkAll(list) {
  var have = {}; akunRows().forEach(function (r) { have[String(r[3])] = 1; });
  var out = [];
  list.forEach(function (x) {
    if (have[String(x.id)]) return;
    var r = mkOne(x.id, x.name); have[String(x.id)] = 1;
    out.push({ id: x.id, username: r.username, password: r.password });
  });
  return out;
}
function getPass(sid) {
  var rows = akunRows();
  for (var i = 0; i < rows.length; i++) if (String(rows[i][3]) === String(sid)) return String(rows[i][6] || '');
  return '';
}
function delAkun(sid) {
  var s = sheet('Akun', true), rows = akunRows();
  for (var i = rows.length - 1; i >= 0; i--) if (String(rows[i][3]) === String(sid)) s.deleteRow(i + 2);
}

/* ---------- Izin Google Drive ----------
   JALANKAN fungsi ini SEKALI dari editor Apps Script (pilih "izinkanDrive" di menu
   fungsi, klik Jalankan, lalu Izinkan) agar fitur unggah dan impor kitab bisa bekerja. */
function izinkanDrive() {
  DriveApp.getRootFolder();
  Logger.log('Izin Google Drive aktif. Sekarang terapkan Versi baru (Terapkan > Kelola deployment).');
}
function errMsg(e) {
  var m = String(e && e.message ? e.message : e);
  if (/permission|authoriz|scope/i.test(m)) {
    return 'Skrip belum diberi izin Google Drive. Di Apps Script pilih fungsi izinkanDrive, klik Jalankan, lalu Izinkan; kemudian terapkan Versi baru. (' + m + ')';
  }
  return m;
}
function names(ids) {
  var m = {};
  ids.slice(0, 60).forEach(function (id) {
    try { m[id] = DriveApp.getFileById(id).getName().replace(/\.pdf$/i, ''); } catch (e) { m[id] = ''; }
  });
  return m;
}

/* ---------- Impor banyak PDF dari folder Google Drive ---------- */
function listFolder(url) {
  var m = String(url || '').match(/folders\/([\w-]+)|[?&]id=([\w-]+)/);
  if (!m) return { ok: false, err: 'Tautan folder tidak valid. Pakai tautan folder Google Drive.' };
  var root;
  try { root = DriveApp.getFolderById(m[1] || m[2]); }
  catch (e) {
    var em = errMsg(e);
    return { ok: false, err: /izinkanDrive/.test(em) ? em : 'Folder tidak ditemukan atau akun pemilik Spreadsheet tidak punya akses ke folder itu. Bagikan folder ke akun tersebut, atau atur Siapa saja yang memiliki link. (' + em + ')' };
  }
  var out = [], stack = [{ f: root, n: '' }], priv = 0, MAX = 500;
  while (stack.length && out.length < MAX) {
    var cur = stack.pop(), f = cur.f, fi = f.getFiles(), fo = f.getFolders();
    while (fi.hasNext() && out.length < MAX) {
      var x = fi.next();
      if (x.getMimeType() !== 'application/pdf') continue;
      var acc = x.getSharingAccess();
      if (acc !== DriveApp.Access.ANYONE && acc !== DriveApp.Access.ANYONE_WITH_LINK) priv++;
      out.push({ n: x.getName().replace(/\.pdf$/i, ''), u: 'https://drive.google.com/file/d/' + x.getId() + '/view', s: x.getSize(), f: cur.n });
    }
    while (fo.hasNext()) { var sf = fo.next(); stack.push({ f: sf, n: cur.n || sf.getName() }); }
  }
  out.sort(function (a, b) { return a.n < b.n ? -1 : a.n > b.n ? 1 : 0; });
  return { ok: true, list: out, priv: priv, penuh: out.length >= MAX };
}

/* ---------- Unggah PDF langsung dari HP/komputer ke Google Drive ---------- */
function kitabFolder() {
  var P = PropertiesService.getScriptProperties(), id = P.getProperty('kitab_folder'), f = null;
  if (id) { try { f = DriveApp.getFolderById(id); } catch (e) { f = null; } }
  if (!f) { f = DriveApp.createFolder('Perpustakaan Kitab - Aplikasi Santri'); P.setProperty('kitab_folder', f.getId()); }
  return f;
}
function upload(name, b64) {
  if (!name || !b64) return { ok: false, err: 'Data file kosong.' };
  try {
    var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'application/pdf', String(name).slice(0, 150));
    var file = kitabFolder().createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return { ok: true, id: file.getId(), u: 'https://drive.google.com/file/d/' + file.getId() + '/view', s: file.getSize() };
  } catch (e) {
    return { ok: false, err: errMsg(e) };
  }
}

/* ---------- Penyimpanan data (tab "_Data", tersembunyi) ---------- */
function readDB() {
  var s = sheet('_Data', true), n = s.getLastRow();
  if (n < 1) return {};
  var txt = s.getRange(1, 1, n, 1).getValues().map(function (r) { return r[0]; }).join('');
  try { return JSON.parse(txt) || {}; } catch (e) { return {}; }
}
function writeDB(db) {
  var s = sheet('_Data', true), j = JSON.stringify(db), parts = [];
  for (var i = 0; i < j.length; i += 40000) parts.push([j.substr(i, 40000)]);
  if (!parts.length) parts.push(['{}']);
  s.clear();
  var r = s.getRange(1, 1, parts.length, 1);
  r.setNumberFormat('@');
  r.setValues(parts);
}
function forSantri(db, sid) {
  return {
    org: db.org, O: [], nid: db.nid,
    S: (db.S || []).filter(function (x) { return String(x.id) === String(sid); }),
    P: db.P || [], M: [], G: db.G || [], N: db.N || [], AU: db.AU || [], log: []
  };
}

/* ---------- Log aktivitas (tab "Log") ---------- */
function logAct(s, t) {
  var sh = sheet('Log');
  if (sh.getLastRow() < 1) sh.appendRow(['Waktu', 'Siapa', 'Aktivitas']);
  sh.appendRow([new Date(), s.name || s.role, String(t || '').slice(0, 300)]);
}
function getLog() {
  var sh = sheet('Log'), n = sh.getLastRow();
  if (n < 2) return [];
  var st = Math.max(2, n - 99), v = sh.getRange(st, 1, n - st + 1, 3).getValues();
  return v.reverse().map(function (r) { return { t: new Date(r[0]).getTime(), w: r[1], a: r[2] }; });
}

function getSeen() {
  var sh = sheet('Log'), n = sh.getLastRow();
  if (n < 2) return {};
  var st = Math.max(2, n - 499), v = sh.getRange(st, 1, n - st + 1, 3).getValues(), m = {};
  v.forEach(function (r) { m[r[1]] = new Date(r[0]).getTime(); });
  return m;
}

/* ---------- Spreadsheet sebagai tempat mengedit data ----------
   Setiap tab di bawah bisa diedit langsung di Google Spreadsheet (tambah, ubah, hapus baris).
   Perubahan diterapkan ke aplikasi saat admin membuka aplikasi, menekan tombol Sinkron,
   atau menyimpan dari aplikasi. Kolom ID dikosongkan untuk baris baru. */
var TABS = ['Santri', 'Penasehat', 'Pengurus', 'Agenda', 'Pengumuman', 'Perpustakaan', 'Materi', 'Laporan', 'Aurod'];

function tz() { return Session.getScriptTimeZone(); }
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fD(d) { return Utilities.formatDate(d, tz(), 'yyyy-MM-dd'); }
function fDT(d) { return Utilities.formatDate(d, tz(), 'yyyy-MM-dd HH:mm'); }
function sv(v) { if (v instanceof Date) return fDT(v); return v == null ? '' : String(v).trim(); }
function isoDate(v) {
  if (v instanceof Date) return fD(v);
  var s = sv(v), m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
  if (m) return m[3] + '-' + pad(+m[2]) + '-' + pad(+m[1]);
  return s;
}
function toMs(v) {
  if (v instanceof Date) return v.getTime();
  var s = sv(v), m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
  m = isoDate(s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 12, 0).getTime();
  return 0;
}
function num(v) {
  if (typeof v === 'number') return v;
  var s = String(v == null ? '' : v).replace(/[^\d,.\-]/g, '');
  if (!s) return NaN;
  if (s.indexOf(',') > -1 && s.indexOf('.') > -1) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.indexOf(',') > -1) s = s.replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  var n = parseFloat(s);
  return isNaN(n) ? NaN : n;
}
function normAbsen(s) {
  var t = String(s || '').toLowerCase();
  if (/^h/.test(t)) return 'Hadir';
  if (/^i/.test(t)) return 'Izin';
  if (/^s/.test(t)) return 'Sakit';
  if (/^a/.test(t)) return 'Alpa';
  return '';
}
function md5(s) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8)); }

var BLN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
function monthIdx(w) {
  w = String(w || '').toLowerCase();
  var c = [];
  for (var i = 0; i < 12; i++) { if (BLN[i].toLowerCase() === w) return i + 1; if (w.length >= 3 && BLN[i].toLowerCase().indexOf(w) === 0) c.push(i + 1); }
  return c.length === 1 ? c[0] : 0;
}
function mkIso(y, m, d) {
  var dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
  return y + '-' + pad(m) + '-' + pad(d);
}
function parseTglID(v) {
  if (v instanceof Date) return mkIso(v.getFullYear(), v.getMonth() + 1, v.getDate());
  var t = String(v == null ? '' : v).trim(), m;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t))) return mkIso(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{1,2})[\/.\-\s](\d{1,2})[\/.\-\s](\d{4})/.exec(t))) return mkIso(+m[3], +m[2], +m[1]);
  if ((m = /^(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})/.exec(t))) { var mi = monthIdx(m[2]); if (mi) return mkIso(+m[3], mi, +m[1]); }
  return '';
}
function fmtTglID(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? (+m[3]) + ' ' + BLN[+m[2] - 1] + ' ' + m[1] : ''; }
function derive(s) {
  s.ttl = [s.tl, fmtTglID(s.tgl)].filter(function (x) { return x; }).join(', ') || '-';
  s.al = [s.alm, s.kel, s.kec, s.kab].filter(function (x) { return x; }).join(', ') || '-';
}
function migrateS(s) {
  if (s.tl === undefined) {
    var t = String(s.ttl || ''), i = t.indexOf(',');
    s.tl = i > -1 ? t.slice(0, i).trim() : (t === '-' ? '' : t.trim());
    s.tgl = i > -1 ? parseTglID(t.slice(i + 1)) : '';
  }
  if (s.alm === undefined) { s.alm = (s.al && s.al !== '-') ? s.al : ''; s.kab = s.kab || ''; s.kec = s.kec || ''; s.kel = s.kel || ''; }
  if (s.pd === undefined) s.pd = '';
  derive(s);
}
function normKelas(v) {
  var t = String(v || '').trim();
  if (!t) return '';
  var l = t.toLowerCase().replace(/[\u2018\u2019`]/g, "'");
  var lv = /ma'?had|mahad|\baly\b|semester/.test(l) ? "Ma'had Aly" : /ibtida/.test(l) ? 'Ibtidaiyah' : /tsanaw|\bmts\b/.test(l) ? 'Tsanawiyah' : /aliyah|\bma\b/.test(l) ? 'Aliyah' : '';
  if (!lv) return t;
  if (lv === "Ma'had Aly") {
    var m = /(\d)\s*[-\u2013]\s*(\d)/.exec(l);
    if (m) return "Ma'had Aly Semester " + m[1] + '-' + m[2];
    var s = /(\d)/.exec(l);
    if (s) { var a = +s[1], lo = a % 2 ? a : a - 1; return "Ma'had Aly Semester " + lo + '-' + (lo + 1); }
    return t;
  }
  var ROM = ['I', 'II', 'III', 'IV', 'V', 'VI'], n = null, mm = /\b(vi|iv|v|iii|ii|i)\b/i.exec(t);
  if (mm) n = ROM.indexOf(mm[1].toUpperCase()) + 1; else { var d = /(\d)/.exec(l); if (d) n = +d[1]; }
  var max = lv === 'Ibtidaiyah' ? 6 : 3;
  return (n && n >= 1 && n <= max) ? ROM[n - 1] + ' ' + lv : t;
}
function ensureWilayah() {
  var s = ss().getSheetByName('Wilayah');
  if (!s) { s = ss().insertSheet('Wilayah'); s.getRange(1, 1, 1, 3).setValues([['Kota/Kabupaten', 'Kecamatan', 'Kelurahan/Desa']]).setFontWeight('bold'); s.setFrozenRows(1); }
  return s;
}
function readWilayah() {
  var s = ensureWilayah();
  if (s.getLastRow() < 2) return [];
  return s.getDataRange().getValues().slice(1).filter(function (r) { return sv(r[0]) && sv(r[1]); }).map(function (r) { return [sv(r[0]), sv(r[1]), sv(r[2])]; });
}

function rowsOf(db) {
  var S = db.S || [], T = {}, i;
  var AK = akunMap();
  T.Santri = { head: ['ID', 'Nama', 'Tempat Lahir', 'Tanggal Lahir', 'Alamat Lengkap', 'Kelurahan', 'Kecamatan', 'Kota/Kabupaten', 'Kelas', 'Pondok', 'Kamar', 'No. WhatsApp', 'Status', 'Username', 'Kata Sandi', 'Akun', 'Catatan Wali'],
    rows: S.map(function (x) {
      migrateS(x);
      var a = AK[String(x.id)] || { un: '', pw: '' };
      return [x.id, x.n, x.tl || '', fmtTglID(x.tgl), x.alm || '', x.kel || '', x.kec || '', x.kab || '', (x.kl && x.kl !== '-') ? x.kl : '', x.pd || '', (x.km && x.km !== '-') ? x.km : '', x.tel || '', x.aktif === false ? 'Nonaktif' : 'Aktif', a.un, a.pw, a.un ? 'Ada' : '', x.cat || ''];
    }) };
  var pg = [];
  (db.O || []).forEach(function (o) { (o.m || []).forEach(function (m) { pg.push([o.n, m.n, m.j, m.k || '', m.r || '']); }); });
  T.Pengurus = { head: ['Organisasi', 'Nama', 'Jabatan', 'Kelas', 'Kamar'], rows: pg };
  var nl = [], ab = [], hf = [], tb = [];
  S.forEach(function (x) {
    (x.nilai || []).forEach(function (q) { nl.push([x.n, x.kl || '', q.m, q.v, q.t || '', x.id]); });
    (x.absen || []).forEach(function (q) { ab.push([q.d, x.n, x.kl || '', q.s, x.id]); });
    (x.haf || []).forEach(function (q) { hf.push([x.n, x.kl || '', q.s, q.a, q.d, x.id]); });
    (x.tab || []).forEach(function (q) { tb.push([fDT(new Date(q.t)), x.n, q.j, q.k, q.n, x.id]); });
  });
  ab.sort(function (a, b) { return a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0; });
  T.Penasehat = { head: ['ID', 'Nama', 'No. WhatsApp', 'Organisasi (pisahkan dengan titik koma)', 'Status', 'Username', 'Kata Sandi', 'Akun'],
    rows: (db.PN || []).map(function (x) { var a = AK[String(x.id)] || { un: '', pw: '' }; return [x.id, x.n, x.tel || '', (x.orgs || []).join('; '), x.aktif === false ? 'Nonaktif' : 'Aktif', a.un, a.pw, a.un ? 'Ada' : '']; }) };
  T.Laporan = { head: ['Organisasi', 'Judul', 'Tautan PDF (Google Drive)', 'Tanggal'], rows: (db.LK || []).map(function (x) { return [x.org, x.n, x.u || '', x.d || '']; }) };
  T.Aurod = { head: ['Judul', 'Teks Arab', 'Latin', 'Terjemahan'], rows: (db.AU || []).map(function (x) { return [x.n, x.ar || '', x.lt || '', x.tr || '']; }) };
  T.Agenda = { head: ['Tanggal', 'Judul', 'Jam', 'Tempat'], rows: (db.G || []).map(function (g) { return [g.d, g.j, g.w || '', g.p || '']; }) };
  T.Pengumuman = { head: ['Waktu', 'Judul', 'Isi'], rows: (db.N || []).map(function (n) { return [fDT(new Date(n.t)), n.j, n.i]; }) };
  T.Perpustakaan = { head: ['Judul', 'Folder (Fan)', 'Tautan Google Drive', 'Ditambahkan'], rows: (db.P || []).map(function (x) { return [x.n, x.f || '', x.u || '', x.d || '']; }) };
  T.Materi = { head: ['Judul', 'Tautan Google Drive', 'Ditambahkan'], rows: (db.M || []).map(function (x) { return [x.n, x.u || '', x.d || '']; }) };
  return T;
}
function putTab(name, head, rows) {
  var s = sheet(name), cols = head.length;
  s.clear();
  s.getRange(1, 1, Math.max(rows.length + 500, 1000), cols).setNumberFormat('@');
  s.getRange(1, 1, 1, cols).setValues([head]).setFontWeight('bold');
  if (rows.length) s.getRange(2, 1, rows.length, cols).setValues(rows);
  s.setFrozenRows(1);
}
function sheetValues(name) {
  var s = ss().getSheetByName(name);
  if (!s || s.getLastRow() < 1) return [];
  return s.getDataRange().getValues();
}
function sheetHash(name) { return md5(JSON.stringify(sheetValues(name))); }
function readRows(name) {
  return sheetValues(name).slice(1).filter(function (r) { return r.some(function (c) { return sv(c) !== ''; }); });
}
function mirror(db) {
  var T = rowsOf(db), P = PropertiesService.getScriptProperties();
  TABS.forEach(function (n) { putTab(n, T[n].head, T[n].rows); });
  TABS.forEach(function (n) { P.setProperty('mh_' + n, sheetHash(n)); });
}
function hasBaseline() {
  var P = PropertiesService.getScriptProperties();
  return TABS.every(function (n) { return !!P.getProperty('mh_' + n); });
}
function changedTabs() {
  var P = PropertiesService.getScriptProperties();
  return TABS.filter(function (n) { var h = P.getProperty('mh_' + n); return h && h !== sheetHash(n); });
}
function backupDB() {
  var j = JSON.stringify(readDB()), s = sheet('_Cadangan', true), parts = [];
  for (var i = 0; i < j.length; i += 40000) parts.push([j.substr(i, 40000)]);
  s.clear();
  if (parts.length) { var r = s.getRange(1, 1, parts.length, 1); r.setNumberFormat('@'); r.setValues(parts); }
  s.getRange(1, 2).setValue(String(new Date()));
}

function sig(r) { return JSON.stringify(r.map(sv)); }
function mergeRows(base, sheet, client) {
  var bm = {}, sm = {}, added = [], removed = {}, seen = {}, out = [];
  base.forEach(function (r) { var k = sig(r); bm[k] = (bm[k] || 0) + 1; });
  sheet.forEach(function (r) { var k = sig(r); sm[k] = (sm[k] || 0) + 1; });
  sheet.forEach(function (r) { var k = sig(r); seen[k] = (seen[k] || 0) + 1; if (seen[k] > (bm[k] || 0)) added.push(r); });
  Object.keys(bm).forEach(function (k) { var d = bm[k] - (sm[k] || 0); if (d > 0) removed[k] = d; });
  client.forEach(function (r) { var k = sig(r); if (removed[k] > 0) { removed[k]--; return; } out.push(r); });
  return out.concat(added);
}
var SYNC_DRY = false;
function syncSheets(db, dry) {
  var ch = changedTabs(), info = { tables: ch, tambah: 0, hapus: 0, akun: 0, peringatan: [], dihapus: {} };
  if (!ch.length) return info;
  SYNC_DRY = !!dry;
  var baseDb = readDB();
  (baseDb.S || []).forEach(migrateS); (db.S || []).forEach(migrateS);
  var B = rowsOf(baseDb), C = rowsOf(db);
  if (!SYNC_DRY) backupDB();
  if (!db.nid) db.nid = 1000;
  function fin(tab) { return mergeRows(B[tab].rows, readRows(tab), C[tab].rows); }
  if (ch.indexOf('Santri') > -1) applySantri(db, baseDb, info);
  if (ch.indexOf('Penasehat') > -1) applyPenasehat(db, baseDb, info);
  if (ch.indexOf('Laporan') > -1) applyLaporan(db, fin('Laporan'));
  if (ch.indexOf('Aurod') > -1) applyAurod(db, fin('Aurod'));
  if (ch.indexOf('Pengurus') > -1) applyPengurus(db, fin('Pengurus'));
  if (ch.indexOf('Agenda') > -1) applyAgenda(db, fin('Agenda'));
  if (ch.indexOf('Pengumuman') > -1) applyPengumuman(db, fin('Pengumuman'));
  if (ch.indexOf('Perpustakaan') > -1) applyPustaka(db, 'P', fin('Perpustakaan'), info);
  if (ch.indexOf('Materi') > -1) applyPustaka(db, 'M', fin('Materi'), info);
  SYNC_DRY = false;
  delete info.dihapus;
  return info;
}
function applySantri(db, baseDb, info) {
  var tbl = sheetValues('Santri'), head = tbl[0] || [], H = {};
  head.forEach(function (h, i) { H[String(h).trim().toLowerCase()] = i; });
  function ci(names) { for (var i = 0; i < names.length; i++) { var k = names[i].toLowerCase(); if (H[k] !== undefined) return H[k]; } return -1; }
  var C = { id: ci(['ID']), n: ci(['Nama']), tl: ci(['Tempat Lahir']), tgl: ci(['Tanggal Lahir']), ttl: ci(['Tempat, Tanggal Lahir']), alm: ci(['Alamat Lengkap', 'Alamat']), kel: ci(['Kelurahan']), kec: ci(['Kecamatan']), kab: ci(['Kota/Kabupaten']), kl: ci(['Kelas']), pd: ci(['Pondok']), km: ci(['Kamar']), tel: ci(['No. WhatsApp']), st: ci(['Status']), un: ci(['Username']), pw: ci(['Kata Sandi']), ak: ci(['Akun']), cat: ci(['Catatan Wali']) };
  function g(r, k) { return C[k] < 0 ? null : sv(r[C[k]]); }
  var rows = tbl.slice(1).filter(function (r) { return r.some(function (c) { return sv(c) !== ''; }); });
  var old = db.S || [], byId = {}, byName = {}, out = [], used = {}, bId = {}, AKm = akunMap();
  (baseDb.S || []).forEach(function (x) { bId[x.id] = x; });
  old.forEach(function (x) { byId[x.id] = x; byName[String(x.n).toLowerCase()] = x; });
  var TXT = ['n', 'tl', 'alm', 'kel', 'kec', 'kab', 'pd', 'km', 'tel', 'cat'];
  var PD = ['Induk', 'HMC', 'HMA', 'HMS', "Haji Ya'qub", 'Darussalam'];
  rows.forEach(function (r) {
    var nm = g(r, 'n');
    if (!nm) return;
    var id = C.id < 0 ? NaN : num(r[C.id]), x = (!isNaN(id) && byId[id]) || byName[nm.toLowerCase()], isNew = false;
    if (x && used[x.id]) { info.peringatan.push('Santri: nama kembar "' + nm + '" ditambahkan sebagai santri baru'); x = null; }
    if (!x) {
      x = { id: db.nid++, aktif: true, nilai: [], absen: [], haf: [], tab: [], tl: '', tgl: '', alm: '', kel: '', kec: '', kab: '', kl: '-', pd: '', km: '-', tel: '' };
      info.tambah++; isNew = true;
    }
    var b = bId[x.id], vals = {}, tglRaw = C.tgl >= 0 ? r[C.tgl] : null;
    TXT.forEach(function (k) { vals[k] = g(r, k); });
    if (vals.tl === null && C.ttl >= 0) {            // format lama: "Tempat, Tanggal Lahir"
      var tt = sv(r[C.ttl]), ii = tt.indexOf(',');
      vals.tl = ii > -1 ? tt.slice(0, ii).trim() : tt; tglRaw = ii > -1 ? tt.slice(ii + 1).trim() : '';
    }
    TXT.forEach(function (k) {
      var sh = vals[k];
      if (sh === null) return;
      var bs = b ? String(b[k] == null ? '' : b[k]).trim() : null;
      if (k === 'km' && bs === '-') bs = '';
      if (bs === null || sh !== bs) x[k] = (k === 'km' && !sh) ? '-' : (k === 'pd' ? (PD.filter(function (p) { return p.toLowerCase() === sh.toLowerCase(); })[0] || sh) : sh);
    });
    if (!x.km) x.km = '-';
    var klS = g(r, 'kl');
    if (klS !== null) { var bk = b ? String(b.kl === '-' ? '' : (b.kl || '')).trim() : null; if (bk === null || klS !== bk) x.kl = normKelas(klS) || '-'; }
    if (tglRaw !== null) {
      var iso = parseTglID(tglRaw), bi = b ? (b.tgl || '') : null;
      if (sv(tglRaw) !== '' && !iso) info.peringatan.push('Santri ' + nm + ': tanggal lahir "' + sv(tglRaw) + '" tidak terbaca (tulis 12/11/2010 atau 12 November 2010)');
      else if (bi === null || iso !== bi) x.tgl = iso;
    }
    var sAktif = C.st < 0 ? true : !/^nonaktif/i.test(g(r, 'st')), bAktif = b ? b.aktif !== false : null;
    if (bAktif === null || sAktif !== bAktif) x.aktif = sAktif;
    if (isNew) {
      var miss = [];
      if (!x.tl) miss.push('Tempat Lahir'); if (!x.tgl) miss.push('Tanggal Lahir'); if (!x.alm) miss.push('Alamat Lengkap');
      if (!x.kel) miss.push('Kelurahan'); if (!x.kec) miss.push('Kecamatan'); if (!x.kab) miss.push('Kota/Kabupaten');
      if (!x.kl || x.kl === '-') miss.push('Kelas'); if (!x.pd) miss.push('Pondok'); if (!x.tel) miss.push('No. WhatsApp');
      if (miss.length) info.peringatan.push('Santri ' + nm + ' belum lengkap: ' + miss.join(', '));
    }
    derive(x);
    if (!SYNC_DRY) accountOps(x, g(r, 'ak') || '', g(r, 'un') || '', g(r, 'pw') || '', AKm, info);
    used[x.id] = 1;
    out.push(x);
  });
  old.forEach(function (x) {
    if (used[x.id]) return;
    if (bId[x.id]) { info.hapus++; info.dihapus[x.id] = 1; if (!SYNC_DRY) { try { delAkun(x.id); } catch (e) {} } }
    else out.push(x);
  });
  db.S = out;
}
function accountOps(x, cmd, uIn, pIn, AKm, info) {
  cmd = String(cmd || '').toLowerCase();
  var acc = AKm[String(x.id)], res;
  if (cmd === 'hapus') {
    if (acc) { delAkun(x.id); delete AKm[String(x.id)]; x.un = ''; info.akun++; }
    return;
  }
  if (!acc) {
    if (cmd === 'buat' || uIn) {
      if (pIn && pIn.length < 6) info.peringatan.push('Akun ' + x.n + ': kata sandi minimal 6 karakter, dibuat acak');
      res = mkOne(x.id, x.n, uIn, pIn);
      AKm[String(x.id)] = { un: res.username, pw: res.password }; x.un = res.username; info.akun++;
    }
    return;
  }
  if (cmd === 'reset') {
    res = mkOne(x.id, x.n, '', (pIn && pIn !== acc.pw) ? pIn : '');
    acc.pw = res.password; info.akun++;
  } else {
    if (pIn && pIn !== acc.pw) {
      if (pIn.length >= 6) { mkOne(x.id, x.n, '', pIn); acc.pw = pIn; info.akun++; }
      else info.peringatan.push('Akun ' + x.n + ': kata sandi minimal 6 karakter, tidak diubah');
    }
    if (uIn && uIn.toLowerCase() !== acc.un.toLowerCase()) {
      var nu = renameUser(x.id, uIn);
      if (nu) { acc.un = nu; info.akun++; } else info.peringatan.push('Username "' + uIn + '" tidak bisa dipakai (sudah ada atau tidak valid)');
    }
  }
  x.un = acc.un;
}
function applyKid(db, tab, rows, info) {
  var S = db.S || [], byName = {}, byId = {};
  var key = { Nilai: 'nilai', Absen: 'absen', Hafalan: 'haf', Tabungan: 'tab' }[tab];
  var nameCol = { Nilai: 0, Absen: 1, Hafalan: 0, Tabungan: 1 }[tab], idCol = { Nilai: 5, Absen: 4, Hafalan: 5, Tabungan: 5 }[tab];
  S.forEach(function (x) { byName[String(x.n).toLowerCase()] = x; byId[x.id] = x; x[key] = []; });
  rows.forEach(function (r) {
    var nm = sv(r[nameCol]), x = byName[nm.toLowerCase()] || byId[num(r[idCol])];
    if (!x) { if (nm && !info.dihapus[num(r[idCol])]) info.peringatan.push(tab + ': santri "' + nm + '" tidak ditemukan'); return; }
    if (tab === 'Nilai') {
      var v = num(r[3]);
      if (!sv(r[2]) || isNaN(v)) { info.peringatan.push('Nilai: baris ' + nm + ' tidak lengkap'); return; }
      x.nilai.push({ m: sv(r[2]), v: v, t: sv(r[4]) });
    } else if (tab === 'Absen') {
      var st = normAbsen(sv(r[3])), d = isoDate(r[0]);
      if (!st || !d) { info.peringatan.push('Absen: baris ' + nm + ' tidak lengkap'); return; }
      x.absen = x.absen.filter(function (q) { return q.d !== d; });
      x.absen.push({ d: d, s: st });
    } else if (tab === 'Hafalan') {
      if (!sv(r[2])) return;
      x.haf.push({ s: sv(r[2]), a: sv(r[3]), d: isoDate(r[4]) });
    } else {
      var n = num(r[4]);
      if (isNaN(n) || n <= 0) { info.peringatan.push('Tabungan: nominal ' + nm + ' tidak valid'); return; }
      x.tab.push({ t: new Date(toMs(r[0]) || Date.now()).toISOString(), j: /^(masuk|pemasukan|in)/i.test(sv(r[2])) ? 'Pemasukan' : 'Pengeluaran', k: sv(r[3]) || 'Lainnya', n: n });
    }
  });
}
function applyPengurus(db, rows) {
  var old = db.O || [], oMap = {}, groups = {}, order = [], maxId = 0;
  old.forEach(function (o) { oMap[String(o.n).toLowerCase()] = o; maxId = Math.max(maxId, o.id || 0); });
  rows.forEach(function (r) {
    var on = sv(r[0]) || 'Dewan Harian', nm = sv(r[1]), k = on.toLowerCase();
    if (!nm) return;
    if (!groups[k]) { groups[k] = { o: oMap[k] || { id: 0, n: on, open: false, m: [] }, rows: [] }; order.push(k); }
    groups[k].rows.push(r);
  });
  var out = order.map(function (k) {
    var g = groups[k], o = g.o, oldM = (o.m || []).slice();
    if (!o.id) o.id = ++maxId;
    o.m = g.rows.map(function (r) {
      var m = null, nm = sv(r[1]).toLowerCase(), jb = sv(r[2]).toLowerCase();
      for (var i = 0; i < oldM.length; i++) {
        if (String(oldM[i].n).toLowerCase() === nm && String(oldM[i].j).toLowerCase() === jb) { m = oldM.splice(i, 1)[0]; break; }
      }
      if (!m) { var byN = oldM.filter(function (z) { return String(z.n).toLowerCase() === nm; }); if (byN.length === 1) { m = byN[0]; oldM.splice(oldM.indexOf(m), 1); } }
      if (!m) m = { id: db.nid++ };
      m.n = sv(r[1]); m.j = sv(r[2]); m.k = sv(r[3]); m.r = sv(r[4]);
      return m;
    });
    return o;
  });
  old.forEach(function (o) { if (!groups[String(o.n).toLowerCase()]) { o.m = []; out.push(o); } });
  db.O = out;
}
function applyAgenda(db, rows) {
  var old = db.G || [], map = {};
  old.forEach(function (g) { map[g.d + '|' + String(g.j).toLowerCase()] = g; });
  db.G = rows.filter(function (r) { return sv(r[1]); }).map(function (r) {
    var d = isoDate(r[0]), g = map[d + '|' + sv(r[1]).toLowerCase()] || { id: db.nid++ };
    g.d = d; g.j = sv(r[1]); g.w = sv(r[2]); g.p = sv(r[3]);
    return g;
  });
}
function applyPengumuman(db, rows) {
  var old = db.N || [], map = {};
  old.forEach(function (n) { map[String(n.j).toLowerCase() + '|' + Math.floor(n.t / 60000)] = n; });
  db.N = rows.filter(function (r) { return sv(r[1]); }).map(function (r) {
    var t = toMs(r[0]) || Date.now(), n = map[sv(r[1]).toLowerCase() + '|' + Math.floor(t / 60000)] || { id: db.nid++ };
    n.t = n.t && Math.floor(n.t / 60000) === Math.floor(t / 60000) ? n.t : t; n.j = sv(r[1]); n.i = sv(r[2]);
    return n;
  });
}
function applyPustaka(db, key, rows, info) {
  var old = db[key] || [], map = {}, fans = db.F || [];
  var cT = key === 'P' ? 0 : 0, cF = key === 'P' ? 1 : -1, cU = key === 'P' ? 2 : 1, cD = key === 'P' ? 3 : 2;
  old.forEach(function (x) { map[String(x.u || '').trim()] = x; });
  db[key] = rows.filter(function (r) { return sv(r[cT]) || sv(r[cU]); }).map(function (r) {
    var u = sv(r[cU]), x = map[u] || { id: db.nid++, t: 'pdf', z: 'Google Drive' };
    if (!u) { info.peringatan.push((key === 'P' ? 'Perpustakaan' : 'Materi') + ': "' + sv(r[cT]) + '" belum punya tautan'); }
    x.n = sv(r[cT]) || x.n || 'Tanpa judul'; x.u = u; x.d = sv(r[cD]) || x.d || '';
    if (cF > -1) { x.f = sv(r[cF]); if (x.f && fans.indexOf(x.f) < 0) fans.push(x.f); }
    return x;
  });
  if (key === 'P') db.F = fans;
}
function pulihkanCadangan() {
  var s = ss().getSheetByName('_Cadangan');
  if (!s || s.getLastRow() < 1) { SpreadsheetApp.getUi().alert('Belum ada cadangan.'); return; }
  var txt = s.getRange(1, 1, s.getLastRow(), 1).getValues().map(function (r) { return r[0]; }).join('');
  var db = JSON.parse(txt);
  writeDB(db); mirror(db);
}
function terapkanSekarang() {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var db = readDB();
    if (!db.S) return;
    var info = syncSheets(db);
    writeDB(db); mirror(db);
    ss().toast(info.tables.length ? 'Diterapkan: ' + info.tables.join(', ') : 'Tidak ada perubahan.', 'SAHIFA', 6);
  } finally { lock.releaseLock(); }
}
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('SAHIFA')
      .addItem('Terapkan perubahan Spreadsheet ke aplikasi', 'terapkanSekarang')
      .addItem('Pulihkan cadangan terakhir', 'pulihkanCadangan').addToUi();
  } catch (e) {}
}


/* ---------- Pendaftaran mandiri ---------- */
function daftar(q) {
  var u = cleanUn(q.u), p = String(q.p || ''), b = q.bio || {};
  if (u.length < 3) return { ok: false, err: 'Username minimal 3 karakter (huruf kecil, angka, titik, garis bawah).' };
  if (u === ADMIN_USER.toLowerCase() || akunMap && Object.keys(akunMap()).some(function (k) { return akunMap()[k].un.toLowerCase() === u; })) return { ok: false, err: 'Username sudah dipakai. Pilih yang lain.' };
  if (p.length < 6) return { ok: false, err: 'Kata sandi minimal 6 karakter.' };
  var need = ['n', 'tl', 'tgl', 'kab', 'kec', 'kel', 'alm', 'kl', 'pd', 'tel'];
  for (var i = 0; i < need.length; i++) { if (!String(b[need[i]] || '').trim()) return { ok: false, err: 'Biodata belum lengkap.' }; }
  if (!parseTglID(b.tgl)) return { ok: false, err: 'Tanggal lahir tidak valid.' };
  var P = PropertiesService.getScriptProperties(), key = 'reg_' + Math.floor(Date.now() / 3600000), n = +(P.getProperty(key) || 0);
  if (n >= 40) return { ok: false, err: 'Terlalu banyak pendaftaran dalam satu jam. Coba lagi nanti.' };
  var db = readDB();
  if (!db.S) db.S = [];
  if (!db.nid) db.nid = 1000;
  var x = { id: db.nid++, n: String(b.n).trim(), tl: String(b.tl).trim(), tgl: b.tgl, kab: b.kab, kec: b.kec, kel: String(b.kel).trim(), alm: String(b.alm).trim(), kl: b.kl, pd: b.pd, km: String(b.km || '').trim() || '-', tel: String(b.tel).trim(), aktif: true, reg: Date.now(), nilai: [], absen: [], haf: [], tab: [] };
  derive(x);
  db.S.push(x);
  var res = mkOne(x.id, x.n, u, p);
  x.un = res.username;
  writeDB(db);
  try { mirror(db); } catch (e) {}
  P.setProperty(key, String(n + 1));
  logAct({ name: x.n, role: 'santri' }, 'Mendaftar sendiri');
  return { ok: true, username: res.username };
}

/* ---------- Penasehat, Laporan Keuangan, Aurod (sinkron Spreadsheet) ---------- */
function applyPenasehat(db, baseDb, info) {
  var tbl = sheetValues('Penasehat'), head = tbl[0] || [], H = {};
  head.forEach(function (h, i) { H[String(h).trim().toLowerCase()] = i; });
  function ci(names) { for (var i = 0; i < names.length; i++) { var k = names[i].toLowerCase(); if (H[k] !== undefined) return H[k]; } return -1; }
  var C = { id: ci(['ID']), n: ci(['Nama']), tel: ci(['No. WhatsApp']), org: ci(['Organisasi (pisahkan dengan titik koma)', 'Organisasi']), st: ci(['Status']), un: ci(['Username']), pw: ci(['Kata Sandi']), ak: ci(['Akun']) };
  function g2(r, k) { return C[k] < 0 ? '' : sv(r[C[k]]); }
  var rows = tbl.slice(1).filter(function (r) { return r.some(function (c) { return sv(c) !== ''; }); });
  var old = db.PN || [], byId = {}, byName = {}, out = [], used = {}, bId = {}, AKm = akunMap();
  (baseDb.PN || []).forEach(function (x) { bId[x.id] = x; });
  old.forEach(function (x) { byId[x.id] = x; byName[String(x.n).toLowerCase()] = x; });
  rows.forEach(function (r) {
    var nm = g2(r, 'n');
    if (!nm) return;
    var id = C.id < 0 ? NaN : num(r[C.id]), x = (!isNaN(id) && byId[id]) || byName[nm.toLowerCase()];
    if (x && used[x.id]) x = null;
    if (!x) { x = { id: db.nid++, aktif: true, orgs: [] }; info.tambah++; }
    x.n = nm; x.tel = g2(r, 'tel');
    x.orgs = g2(r, 'org').split(/[;,]/).map(function (z) { return z.trim(); }).filter(Boolean);
    x.aktif = !/^nonaktif/i.test(g2(r, 'st'));
    if (!SYNC_DRY) accountOps(x, g2(r, 'ak'), g2(r, 'un'), g2(r, 'pw'), AKm, info);
    used[x.id] = 1;
    out.push(x);
  });
  old.forEach(function (x) {
    if (used[x.id]) return;
    if (bId[x.id]) { info.hapus++; if (!SYNC_DRY) { try { delAkun(x.id); } catch (e) {} } }
    else out.push(x);
  });
  db.PN = out;
}
function applyLaporan(db, rows) {
  var old = db.LK || [], map = {};
  old.forEach(function (x) { map[(x.org + '|' + x.n).toLowerCase()] = x; });
  db.LK = rows.filter(function (r) { return sv(r[0]) || sv(r[2]); }).map(function (r) {
    var org = sv(r[0]), n = sv(r[1]) || 'Laporan Keuangan', x = map[(org + '|' + n).toLowerCase()] || { id: db.nid++, t: 'pdf' };
    x.org = org; x.n = n; x.u = sv(r[2]); x.d = sv(r[3]) || x.d || '';
    return x;
  });
}
function applyAurod(db, rows) {
  var old = db.AU || [], map = {};
  old.forEach(function (x) { map[String(x.n).toLowerCase()] = x; });
  db.AU = rows.filter(function (r) { return sv(r[0]); }).map(function (r) {
    var x = map[sv(r[0]).toLowerCase()] || { id: db.nid++ };
    x.n = sv(r[0]); x.ar = String(r[1] == null ? '' : r[1]); x.lt = String(r[2] == null ? '' : r[2]); x.tr = String(r[3] == null ? '' : r[3]);
    return x;
  });
}
function uploadLaporan(name, data) {
  if (!data) return { ok: false, err: 'File kosong.' };
  var bytes = Utilities.base64Decode(data);
  if (bytes.length > 15 * 1024 * 1024) return { ok: false, err: 'Maksimal 15 MB per file.' };
  var blob = Utilities.newBlob(bytes, 'application/pdf', String(name || 'laporan.pdf'));
  var it = DriveApp.getFoldersByName('Laporan Keuangan - SAHIFA'), f = it.hasNext() ? it.next() : DriveApp.createFolder('Laporan Keuangan - SAHIFA');
  var file = f.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { ok: true, url: 'https://drive.google.com/file/d/' + file.getId() + '/view', id: file.getId(), size: bytes.length };
}
/* ---------- Periksa akses berkas Drive ---------- */
function cekKitab(ids) {
  var out = {}, me = '';
  try { me = Session.getEffectiveUser().getEmail(); } catch (e) {}
  (ids || []).slice(0, 60).forEach(function (id) {
    try {
      var f = DriveApp.getFileById(id), acc = f.getSharingAccess();
      if (acc === DriveApp.Access.ANYONE || acc === DriveApp.Access.ANYONE_WITH_LINK) out[id] = { s: 'ok', n: f.getName() };
      else {
        try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); out[id] = { s: 'diperbaiki', n: f.getName() }; }
        catch (e2) { out[id] = { s: 'izin', n: f.getName() }; }
      }
    } catch (e) { out[id] = { s: 'hilang', n: '' }; }
  });
  return { ok: true, akun: me, hasil: out };
}

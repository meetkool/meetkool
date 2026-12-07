/**
 * Every Day DSA sync: saves the SDE Sheet checklist (mockpeer.me/sheets)
 * into the private Google Sheet tab "every day dsa".
 *
 * Deploy once:
 *   1. Open the spreadsheet -> Extensions -> Apps Script, paste this file.
 *   2. Run setup() once (choose it in the toolbar, press Run, allow access).
 *      It creates your sync key and prints it in the Execution log.
 *   3. Deploy -> New deployment -> type "Web app"
 *        Execute as:      Me
 *        Who has access:  Anyone
 *      Copy the Web app URL (ends in /exec).
 *   4. On the sheet page, click "Sync", paste the URL and the sync key.
 *
 * The spreadsheet stays private: only this script (running as you) opens it,
 * and it refuses every request that doesn't carry your sync key.
 */

const SPREADSHEET_ID = '1Meaq16U4bgVIkJQbloX6MMETkDE95XaLd6RCPQXF4QI';
const TAB_NAME = 'every day dsa'; // matched ignoring case and extra spaces
const HEADERS = ['ID', 'Day', 'Topic', 'Problem', 'Difficulty', 'Solved', 'Revision',
                 'Note', 'Solved On', 'Updated At', 'Updated (ms)'];
const COL = { id: 1, day: 2, topic: 3, title: 4, diff: 5, solved: 6, revision: 7,
              note: 8, solvedOn: 9, updatedAt: 10, ts: 11 };

/** Run once from the editor: creates the sync key and the header row. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('SYNC_KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('SYNC_KEY', key);
  }
  tab_();
  Logger.log('Your sync key (paste it on the sheet page): ' + key);
}

/** Run this if you ever need a new key (the old one stops working). */
function rotateSyncKey() {
  PropertiesService.getScriptProperties().deleteProperty('SYNC_KEY');
  setup();
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!authorized_(p.key)) return json_({ ok: false, error: 'unauthorized' });
  if (p.action === 'ping') return json_({ ok: true, tab: tab_().getName() });
  return json_({ ok: true, items: readAll_() });
}

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'bad json' });
  }
  if (!authorized_(body.key)) return json_({ ok: false, error: 'unauthorized' });
  if (body.action !== 'upsert' || !Array.isArray(body.items)) {
    return json_({ ok: false, error: 'bad request' });
  }
  if (body.items.length > 500) return json_({ ok: false, error: 'too many items' });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'busy, retry' });
  try {
    return json_(Object.assign({ ok: true }, upsert_(body.items)));
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------

function authorized_(key) {
  const expected = PropertiesService.getScriptProperties().getProperty('SYNC_KEY');
  return Boolean(expected) && typeof key === 'string' && key === expected;
}

function tab_() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const want = TAB_NAME.trim().toLowerCase();
  let sh = ss.getSheets().find(s => s.getName().trim().toLowerCase() === want);
  if (!sh) sh = ss.insertSheet(TAB_NAME);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.setColumnWidth(COL.title, 320);
    sh.setColumnWidth(COL.note, 320);
    sh.hideColumns(COL.ts); // machine timestamp used to resolve conflicts
  }
  return sh;
}

function readAll_() {
  const sh = tab_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = Session.getScriptTimeZone();
  const day = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '');
  return sh.getRange(2, 1, last - 1, HEADERS.length).getValues()
    .filter(r => r[COL.id - 1])
    .map(r => ({
      id: String(r[COL.id - 1]),
      solved: r[COL.solved - 1] === true,
      revision: r[COL.revision - 1] === true,
      note: String(r[COL.note - 1] || ''),
      solvedOn: day(r[COL.solvedOn - 1]),
      ts: Number(r[COL.ts - 1]) || 0,
    }));
}

/** Insert or update rows by ID. A row only changes if the incoming edit is newer. */
function upsert_(items) {
  const sh = tab_();
  const last = sh.getLastRow();
  const rows = last >= 2 ? sh.getRange(2, 1, last - 1, HEADERS.length).getValues() : [];
  const index = {};
  rows.forEach((r, i) => { if (r[COL.id - 1]) index[String(r[COL.id - 1])] = i; });

  let updated = 0, added = 0, skipped = 0;
  const tz = Session.getScriptTimeZone();
  items.forEach(it => {
    if (!it || typeof it.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(it.id)) { skipped++; return; }
    const ts = Number(it.ts) || Date.now();
    let i = index[it.id];
    let row;
    if (i === undefined) {
      row = new Array(HEADERS.length).fill('');
      rows.push(row);
      i = rows.length - 1;
      index[it.id] = i;
      added++;
    } else {
      row = rows[i];
      if ((Number(row[COL.ts - 1]) || 0) > ts) { skipped++; return; } // sheet has a newer edit
      updated++;
    }
    const solved = it.solved === true;
    row[COL.id - 1] = it.id;
    row[COL.day - 1] = Number(it.day) || row[COL.day - 1] || '';
    row[COL.topic - 1] = safe_(it.topic) || row[COL.topic - 1];
    row[COL.title - 1] = safe_(it.title) || row[COL.title - 1];
    row[COL.diff - 1] = safe_(it.difficulty) || row[COL.diff - 1];
    row[COL.solved - 1] = solved;
    row[COL.revision - 1] = it.revision === true;
    row[COL.note - 1] = safe_(String(it.note || '').slice(0, 5000));
    row[COL.solvedOn - 1] = solved ? (safe_(it.solvedOn) || row[COL.solvedOn - 1] ||
      Utilities.formatDate(new Date(ts), tz, 'yyyy-MM-dd')) : '';
    row[COL.updatedAt - 1] = Utilities.formatDate(new Date(ts), tz, 'yyyy-MM-dd HH:mm');
    row[COL.ts - 1] = ts;
  });

  if (rows.length) {
    const range = sh.getRange(2, 1, rows.length, HEADERS.length);
    range.setValues(rows);
    const boxes = SpreadsheetApp.newDataValidation().requireCheckbox().build();
    sh.getRange(2, COL.solved, rows.length, 2).setDataValidation(boxes);
  }
  return { updated, added, skipped };
}

/** Stop text from being read as a formula. */
function safe_(v) {
  const s = v === undefined || v === null ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

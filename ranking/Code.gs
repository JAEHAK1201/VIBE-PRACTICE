/**
 * 독하닭 키우기 랭킹 서버 (구글 시트 + Apps Script)
 *
 * 쓰는 법: 구글 시트 → [확장 프로그램] → [Apps Script]에 이 코드를 통째로 붙여 넣고
 *          [배포] → [새 배포] → 유형 "웹 앱", 실행: 나, 액세스: 모든 사용자 로 배포해요.
 *
 * 시트에 탭 두 개가 저절로 생겨요.
 *   players : 사람마다 한 줄 (누적 타자, 클릭, LV5 닭 수)
 *   weeks   : 주마다, 사람마다 한 줄 (그 주에 늘어난 만큼 = 주간 랭킹)
 * 이상한 기록은 시트에서 그 줄을 지우면 랭킹에서 빠져요.
 *
 * 게임은 "지난번에 보낸 뒤로 늘어난 만큼"만 보내요. 그래서 게임에서 "처음부터 다시"를 해도
 * 랭킹 기록은 줄어들지 않아요.
 * 랭킹에는 닉네임과 숫자만 보여요. 게임마다 따로 만든 비밀 번호(id)는 밖으로 내보내지 않아요.
 */

const TOP_N = 10;                 // 랭킹에 보여 줄 인원
const MAX_KEYS_PER_SEC = 15;      // 이보다 빨리 늘어나면 이상한 기록으로 보고 받지 않아요
const MAX_CLICKS_PER_SEC = 10;
const BURST = 3000;               // 시간 계산의 여유분
const FIRST_MAX = { keys: 3000000, clicks: 1000000, lv5: 20000 };   // 처음 참여할 때 이미 쌓여 있던 기록의 최대치
const KEEP_WEEKS = 12;            // 주간 기록은 최근 12주만 남겨요
const TZ = 'Asia/Seoul';

/* ---------- 받기: 게임이 기록을 보내거나(submit), 참여를 그만둘 때(leave) ---------- */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const d = JSON.parse(e.postData.contents);
    if (d.action === 'leave') return out(leave(d));
    return out(submit(d));
  } catch (err) {
    return out({ ok: false, error: 'bad_request' });
  } finally {
    try { lock.releaseLock(); } catch (err) { /* 무시 */ }
  }
}

/* ---------- 보여 주기: 랭킹 (?id=내 번호 를 붙이면 내 순위도 알려 줘요) ---------- */
function doGet(e) {
  try {
    return out(ranking((e && e.parameter) || {}));
  } catch (err) {
    return out({ ok: false, error: 'server' });
  }
}

function submit(d) {
  const id = String(d.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: 'bad_id' };
  const name = cleanName(d.name);
  if (!name) return { ok: false, error: 'bad_name' };
  const add = { keys: toCount(d.keys), clicks: toCount(d.clicks), lv5: toCount(d.lv5) };
  if (add.keys < 0 || add.clicks < 0 || add.lv5 < 0) return { ok: false, error: 'bad_number' };

  const sh = sheet('players');
  const rows = sh.getDataRange().getValues();
  let row = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === id) row = i;
    else if (String(rows[i][1]).toLowerCase() === name.toLowerCase()) return { ok: false, error: 'name_taken' };
  }
  const now = new Date();

  if (row < 0) {
    if (add.keys > FIRST_MAX.keys || add.clicks > FIRST_MAX.clicks || add.lv5 > FIRST_MAX.lv5) return { ok: false, error: 'too_big' };
    sh.appendRow([id, name, add.keys, add.clicks, add.lv5, now]);
  } else {
    const r = rows[row];
    const last = r[5] instanceof Date ? r[5].getTime() : now.getTime() - 3600 * 1000;
    const sec = Math.max(1, (now.getTime() - last) / 1000);
    if (add.keys > MAX_KEYS_PER_SEC * sec + BURST || add.clicks > MAX_CLICKS_PER_SEC * sec + BURST) return { ok: false, error: 'too_fast' };
    // LV5 닭 하나에 경험치 110이 필요해요 (클릭 1번 = 1, 타자 3번 = 1). 쌍란이면 2마리까지.
    if (add.lv5 > 2 * Math.ceil((add.keys / 3 + add.clicks) / 110) + 6) return { ok: false, error: 'too_many_chickens' };
    sh.getRange(row + 1, 2, 1, 5).setValues([[
      name,
      (Number(r[2]) || 0) + add.keys,
      (Number(r[3]) || 0) + add.clicks,
      (Number(r[4]) || 0) + add.lv5,
      now
    ]]);
  }
  addWeek(weekKey(now), id, add);
  return { ok: true };
}

function addWeek(week, id, add) {
  const sh = sheet('weeks');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === week && String(rows[i][1]) === id) {
      sh.getRange(i + 1, 3, 1, 3).setValues([[
        (Number(rows[i][2]) || 0) + add.keys,
        (Number(rows[i][3]) || 0) + add.clicks,
        (Number(rows[i][4]) || 0) + add.lv5
      ]]);
      return;
    }
  }
  sh.appendRow([week, id, add.keys, add.clicks, add.lv5]);
  pruneWeeks(sh, week);
}

function pruneWeeks(sh, week) {         // 오래된 주간 기록은 지워요
  const oldest = new Date(week.slice(1) + 'T00:00:00Z');
  oldest.setUTCDate(oldest.getUTCDate() - 7 * (KEEP_WEEKS - 1));
  const cut = 'W' + Utilities.formatDate(oldest, 'UTC', 'yyyy-MM-dd');
  const rows = sh.getDataRange().getValues();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (String(rows[i][0]) < cut) sh.deleteRow(i + 1);
  }
}

function leave(d) {                     // 참여를 끄면 내 기록을 모두 지워요
  const id = String(d.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: 'bad_id' };
  [['players', 0], ['weeks', 1]].forEach(([tab, col]) => {
    const sh = sheet(tab);
    const rows = sh.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) if (String(rows[i][col]) === id) sh.deleteRow(i + 1);
  });
  return { ok: true };
}

function ranking(p) {
  const id = String(p.id || '');
  const week = weekKey(new Date());
  const names = {};
  const total = sheet('players').getDataRange().getValues().slice(1)
    .filter((r) => r[0] && r[1])
    .map((r) => {
      names[String(r[0])] = String(r[1]);
      return { id: String(r[0]), name: String(r[1]), keys: Number(r[2]) || 0, clicks: Number(r[3]) || 0, lv5: Number(r[4]) || 0 };
    });
  const weekly = sheet('weeks').getDataRange().getValues().slice(1)
    .filter((r) => String(r[0]) === week && names[String(r[1])])
    .map((r) => ({ id: String(r[1]), name: names[String(r[1])], keys: Number(r[2]) || 0, clicks: Number(r[3]) || 0, lv5: Number(r[4]) || 0 }));
  return { ok: true, week: week.slice(1), players: total.length, weekly: board(weekly, id), total: board(total, id) };
}

function board(list, id) {
  const res = {};
  ['keys', 'clicks', 'lv5'].forEach((m) => {
    const sorted = list.filter((x) => x[m] > 0).sort((a, b) => b[m] - a[m]);
    const mine = sorted.findIndex((x) => x.id === id);
    res[m] = {
      top: sorted.slice(0, TOP_N).map((x) => ({ name: x.name, value: x[m] })),
      me: mine < 0 ? null : { rank: mine + 1, value: sorted[mine][m], of: sorted.length }
    };
  });
  return res;
}

/* ---------- 도우미 ---------- */
function sheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (name === 'players') sh.appendRow(['id(비공개)', '닉네임', '타자', '클릭', 'LV5 닭', '마지막 갱신']);
    else sh.appendRow(['주(월요일)', 'id(비공개)', '타자', '클릭', 'LV5 닭']);
    sh.getRange('A:B').setNumberFormat('@');   // 글자 그대로 저장 (숫자나 날짜로 바뀌지 않게)
    sh.setFrozenRows(1);
  }
  return sh;
}
function weekKey(now) {                 // 한국 시간 기준, 그 주 월요일 날짜
  const d = new Date(Utilities.formatDate(now, TZ, 'yyyy-MM-dd') + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return 'W' + Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}
function cleanName(s) {                 // 8자 이내, 시트 수식으로 읽힐 수 있는 첫 글자(= + - @)는 빼요
  s = String(s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[=+\-@\s]+/, '');
  return Array.from(s).slice(0, 8).join('');
}
function toCount(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && Math.floor(n) === n ? n : -1;
}
function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 독하닭 키우기 랭킹 서버 (구글 시트 + Apps Script)  — 버전 2
 *
 * 쓰는 법: 구글 시트 → [확장 프로그램] → [Apps Script]에 이 코드를 통째로 붙여 넣고 저장한 뒤
 *          [배포] → [배포 관리] → 연필(수정) → 버전 "새 버전" → [배포] 를 눌러요. (주소는 그대로예요)
 *          처음 만들 때는 [배포] → [새 배포] → 유형 "웹 앱", 실행: 나, 액세스: 모든 사용자.
 *
 * 시트에 탭이 저절로 생겨요.
 *   players  : 사람마다 한 줄 (게임에 저장된 누적 타자, 클릭, LV5 닭 수)
 *   weekbase : 주마다, 사람마다 한 줄 (그 주가 시작될 때의 누적 기록 = 주간 랭킹의 출발점)
 *   (예전 버전이 만든 weeks 탭은 더 이상 쓰지 않아요. 지워도 돼요)
 * 이상한 기록은 시트에서 그 사람 줄을 지우면 랭킹에서 빠져요.
 *
 * 게임은 "지금 저장된 누적 기록"을 그대로 보내요. 부정행위 검사는 하지 않아요.
 * 랭킹에는 닉네임과 숫자만 보여요. 게임마다 따로 만든 비밀 번호(id)는 밖으로 내보내지 않아요.
 */

const VERSION = 2;
const TOP_N = 10;                 // 랭킹에 보여 줄 인원
const KEEP_WEEKS = 12;            // 주간 출발점 기록은 최근 12주만 남겨요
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

/* d.total === true : 새 게임 — 누적 기록을 그대로 받아요
   그 밖          : 예전 게임 — "지난번 뒤로 늘어난 만큼"을 받아 더해요 (자동 업데이트 전까지) */
function submit(d) {
  const id = String(d.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: 'bad_id' };
  const name = cleanName(d.name);
  if (!name) return { ok: false, error: 'bad_name' };
  const num = { keys: toCount(d.keys), clicks: toCount(d.clicks), lv5: toCount(d.lv5) };
  if (num.keys < 0 || num.clicks < 0 || num.lv5 < 0) return { ok: false, error: 'bad_number' };

  const sh = sheet('players');
  const rows = sh.getDataRange().getValues();
  let row = -1;
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === id) row = i;
    else if (String(rows[i][1]).toLowerCase() === name.toLowerCase()) return { ok: false, error: 'name_taken' };
  }
  const now = new Date();
  const before = row < 0 ? { keys: 0, clicks: 0, lv5: 0 }
    : { keys: Number(rows[row][2]) || 0, clicks: Number(rows[row][3]) || 0, lv5: Number(rows[row][4]) || 0 };
  const after = d.total === true ? num
    : { keys: before.keys + num.keys, clicks: before.clicks + num.clicks, lv5: before.lv5 + num.lv5 };

  ensureWeekBase(weekKey(now), id, before);     // 이번 주에 처음 보내면, 보내기 전 기록을 이번 주 출발점으로 적어 둬요
  if (row < 0) sh.appendRow([id, name, after.keys, after.clicks, after.lv5, now]);
  else sh.getRange(row + 1, 2, 1, 5).setValues([[name, after.keys, after.clicks, after.lv5, now]]);
  return { ok: true, v: VERSION };
}

function ensureWeekBase(week, id, base) {
  const sh = sheet('weekbase');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === week && String(rows[i][1]) === id) return;
  }
  sh.appendRow([week, id, base.keys, base.clicks, base.lv5]);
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
  [['players', 0], ['weekbase', 1], ['weeks', 1]].forEach(([tab, col]) => {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
    if (!sh) return;
    const rows = sh.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) if (String(rows[i][col]) === id) sh.deleteRow(i + 1);
  });
  return { ok: true };
}

function ranking(p) {
  const id = String(p.id || '');
  const week = weekKey(new Date());
  const total = sheet('players').getDataRange().getValues().slice(1)
    .filter((r) => r[0] && r[1])
    .map((r) => ({ id: String(r[0]), name: String(r[1]), keys: Number(r[2]) || 0, clicks: Number(r[3]) || 0, lv5: Number(r[4]) || 0 }));
  const base = {};
  sheet('weekbase').getDataRange().getValues().slice(1)
    .filter((r) => String(r[0]) === week)
    .forEach((r) => { base[String(r[1])] = { keys: Number(r[2]) || 0, clicks: Number(r[3]) || 0, lv5: Number(r[4]) || 0 }; });
  const weekly = total.filter((x) => base[x.id]).map((x) => ({
    id: x.id, name: x.name,
    keys: Math.max(0, x.keys - base[x.id].keys),
    clicks: Math.max(0, x.clicks - base[x.id].clicks),
    lv5: Math.max(0, x.lv5 - base[x.id].lv5)
  }));
  return { ok: true, v: VERSION, week: week.slice(1), players: total.length, weekly: board(weekly, id), total: board(total, id) };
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
    else sh.appendRow(['주(월요일)', 'id(비공개)', '주 시작 때 타자', '주 시작 때 클릭', '주 시작 때 LV5 닭']);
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

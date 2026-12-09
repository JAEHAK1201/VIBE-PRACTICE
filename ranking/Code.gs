/**
 * 독하닭 키우기 랭킹 서버 (구글 시트 + Apps Script)  — 버전 3
 *
 * 쓰는 법: 구글 시트 → [확장 프로그램] → [Apps Script]에 이 코드를 통째로 붙여 넣고 저장(💾)한 뒤
 *          [배포] → [배포 관리] → 게임이 쓰는 배포(AKfycbygH5…) 고르기 → 연필(수정) → 버전 "새 버전" → [배포]
 *          (주소는 그대로예요. [새 배포]를 누르면 주소가 바뀌니 누르지 마세요)
 *
 * 시트에 탭이 저절로 생겨요.
 *   players  : 사람마다 한 줄 (게임에 저장된 누적 타자, 클릭, LV5 닭 수)
 *   weekbase : 주마다, 사람마다 한 줄 (그 주가 시작될 때의 누적 기록 = 주간 랭킹의 출발점)
 *   daybase  : 날마다, 사람마다 한 줄 (그날 시작 때 기록과 그날 마지막 기록 = 일간 랭킹)
 *   awards   : 날마다 부문별 일간 1등 (보상인 황금알을 받았는지도 적어요)
 * 이상한 기록은 시트에서 그 사람 줄을 지우면 랭킹에서 빠져요.
 *
 * 게임은 "지금 저장된 누적 기록"을 그대로 보내요. 부정행위 검사는 하지 않아요.
 * 처음 참여한 사람은 그때부터 늘어난 만큼만 일간·주간에 들어가요 (예전 기록은 누적에만).
 * 랭킹에는 닉네임과 숫자만 보여요. 게임마다 따로 만든 비밀 번호(id)는 밖으로 내보내지 않아요.
 */

const VERSION = 3;
const TOP_N = 10;                 // 랭킹에 보여 줄 인원
const KEEP_WEEKS = 12;            // 주간 출발점 기록은 최근 12주만 남겨요
const KEEP_DAYS = 14;             // 일간 기록은 최근 14일만 남겨요
const REWARD_DAYS = 14;           // 보상은 14일 안에 받아야 해요 (게임을 켜면 저절로 받아요)
const METRICS = ['keys', 'clicks', 'lv5'];
const LAUNCH_WEEK = 'W2026-12-07';  // 게임을 시작한 주: 이 주의 주간 랭킹은 누적과 같아요
const TZ = 'Asia/Seoul';

/* ---------- 받기: 기록 보내기(submit), 참여 그만두기(leave), 보상 받기(claim) ---------- */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const d = JSON.parse(e.postData.contents);
    awardPastDays();                    // 지난 날의 1등을 아직 안 정했으면 지금 정해요
    if (d.action === 'leave') return out(leave(d));
    if (d.action === 'claim') return out(claim(d));
    return out(submit(d));
  } catch (err) {
    return out({ ok: false, error: 'bad_request' });
  } finally {
    try { lock.releaseLock(); } catch (err) { /* 무시 */ }
  }
}

/* ---------- 보여 주기: 랭킹 (?id=내 번호 를 붙이면 내 순위와 받을 보상도 알려 줘요) ---------- */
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
  const before = row < 0 ? null
    : { keys: Number(rows[row][2]) || 0, clicks: Number(rows[row][3]) || 0, lv5: Number(rows[row][4]) || 0 };
  const after = d.total === true ? num
    : { keys: (before ? before.keys : 0) + num.keys, clicks: (before ? before.clicks : 0) + num.clicks, lv5: (before ? before.lv5 : 0) + num.lv5 };
  const start = before || after;         // 처음 온 사람은 지금 기록을 출발점으로 (예전 기록은 일간·주간에 안 들어가요)

  ensureWeekBase(weekKey(now), id, start);
  touchDay(dayKey(now), id, start, after);
  if (row < 0) sh.appendRow([id, name, after.keys, after.clicks, after.lv5, now]);
  else sh.getRange(row + 1, 2, 1, 5).setValues([[name, after.keys, after.clicks, after.lv5, now]]);
  return { ok: true, v: VERSION, rewards: rewardsFor(id) };
}

function ensureWeekBase(week, id, base) {
  const sh = sheet('weekbase');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === week && String(rows[i][1]) === id) return;
  }
  sh.appendRow([week, id, base.keys, base.clicks, base.lv5]);
  prune(sh, week, 7 * (KEEP_WEEKS - 1));
}

/* 오늘 줄: 그날 처음 보낼 때 출발점(base)을 적고, 보낼 때마다 마지막 기록(last)을 고쳐요 */
function touchDay(day, id, base, last) {
  const sh = sheet('daybase');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === day && String(rows[i][1]) === id) {
      sh.getRange(i + 1, 6, 1, 3).setValues([[last.keys, last.clicks, last.lv5]]);
      return;
    }
  }
  sh.appendRow([day, id, base.keys, base.clicks, base.lv5, last.keys, last.clicks, last.lv5]);
  prune(sh, day, KEEP_DAYS);
}
function dayValues(r) {                 // daybase 한 줄 → 그날 늘어난 만큼
  return {
    keys: Math.max(0, (Number(r[5]) || 0) - (Number(r[2]) || 0)),
    clicks: Math.max(0, (Number(r[6]) || 0) - (Number(r[3]) || 0)),
    lv5: Math.max(0, (Number(r[7]) || 0) - (Number(r[4]) || 0))
  };
}

/* 지난 날(최근 7일)의 부문별 1등을 아직 안 정했으면 정해서 awards에 적어요. 1등이 없는 부문도 "정했음"으로 적어 둬요 */
function awardPastDays() {
  const today = dayKey(new Date());
  const days = sheet('daybase').getDataRange().getValues().slice(1);
  const aw = sheet('awards');
  const done = {};
  aw.getDataRange().getValues().slice(1).forEach((r) => { done[String(r[0]) + '|' + String(r[1])] = true; });
  const pending = {};
  days.forEach((r) => {
    const day = String(r[0]);
    if (day < today && day >= shiftDay(today, -7) && METRICS.some((m) => !done[day + '|' + m])) pending[day] = true;
  });
  const dayList = Object.keys(pending).sort();
  if (!dayList.length) return;
  const names = {};
  sheet('players').getDataRange().getValues().slice(1).forEach((r) => { names[String(r[0])] = String(r[1]); });
  dayList.forEach((day) => {
    const list = days.filter((r) => String(r[0]) === day).map((r) => ({ id: String(r[1]), v: dayValues(r) }));
    METRICS.forEach((m) => {
      if (done[day + '|' + m]) return;
      let best = null;
      list.forEach((x) => { if (x.v[m] > 0 && names[x.id] && (!best || x.v[m] > best.v[m])) best = x; });
      if (best) aw.appendRow([day, m, best.id, names[best.id], best.v[m], '']);
      else aw.appendRow([day, m, '', '', 0, 'none']);
    });
  });
  prune(aw, today, 60);
}

function rewardsFor(id) {               // 아직 안 받은 보상 (최근 REWARD_DAYS일)
  if (!id) return [];
  const cut = shiftDay(dayKey(new Date()), -REWARD_DAYS);
  return sheet('awards').getDataRange().getValues().slice(1)
    .filter((r) => String(r[2]) === id && !String(r[5]) && String(r[0]) >= cut)
    .map((r) => ({ day: String(r[0]).slice(1), metric: String(r[1]), value: Number(r[4]) || 0 }));
}

function claim(d) {                     // 보상은 한 번만 받을 수 있어요
  const id = String(d.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: 'bad_id' };
  const day = 'D' + String(d.day || ''), metric = String(d.metric || '');
  const sh = sheet('awards');
  const rows = sh.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === day && String(rows[i][1]) === metric && String(rows[i][2]) === id) {
      if (String(rows[i][5])) return { ok: false, error: 'already' };
      sh.getRange(i + 1, 6).setValue(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'));
      return { ok: true };
    }
  }
  return { ok: false, error: 'no_reward' };
}

function prune(sh, current, keepDays) { // 오래된 줄은 지워요 (첫 칸이 'W날짜' 또는 'D날짜')
  const cut = current.charAt(0) + shiftDay(current, -keepDays).slice(1);
  const rows = sh.getDataRange().getValues();
  for (let i = rows.length - 1; i >= 1; i--) {
    if (String(rows[i][0]) < cut) sh.deleteRow(i + 1);
  }
}

function leave(d) {                     // 참여를 끄면 내 기록을 모두 지워요
  const id = String(d.id || '');
  if (!/^[a-f0-9]{32}$/.test(id)) return { ok: false, error: 'bad_id' };
  [['players', 0], ['weekbase', 1], ['daybase', 1], ['weeks', 1]].forEach(([tab, col]) => {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
    if (!sh) return;
    const rows = sh.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) if (String(rows[i][col]) === id) sh.deleteRow(i + 1);
  });
  return { ok: true };
}

function ranking(p) {
  const id = String(p.id || '');
  const now = new Date();
  const week = weekKey(now), day = dayKey(now);
  const total = sheet('players').getDataRange().getValues().slice(1)
    .filter((r) => r[0] && r[1])
    .map((r) => ({ id: String(r[0]), name: String(r[1]), keys: Number(r[2]) || 0, clicks: Number(r[3]) || 0, lv5: Number(r[4]) || 0 }));
  const byId = {};
  total.forEach((x) => { byId[x.id] = x; });
  const base = {};
  sheet('weekbase').getDataRange().getValues().slice(1)
    .filter((r) => String(r[0]) === week)
    .forEach((r) => { base[String(r[1])] = { keys: Number(r[2]) || 0, clicks: Number(r[3]) || 0, lv5: Number(r[4]) || 0 }; });
  // 게임을 시작한 첫 주는 누적 기록이 곧 그 주 기록이에요 (주간 출발점이 중간에 생겨서 앞의 기록이 빠지지 않게)
  const weekly = week === LAUNCH_WEEK ? total.slice() : total.filter((x) => base[x.id]).map((x) => ({
    id: x.id, name: x.name,
    keys: Math.max(0, x.keys - base[x.id].keys),
    clicks: Math.max(0, x.clicks - base[x.id].clicks),
    lv5: Math.max(0, x.lv5 - base[x.id].lv5)
  }));
  const daily = sheet('daybase').getDataRange().getValues().slice(1)
    .filter((r) => String(r[0]) === day && byId[String(r[1])])
    .map((r) => Object.assign({ id: String(r[1]), name: byId[String(r[1])].name }, dayValues(r)));
  const yday = shiftDay(day, -1);
  const yesterday = { day: yday.slice(1) };
  sheet('awards').getDataRange().getValues().slice(1)
    .filter((r) => String(r[0]) === yday && String(r[2]))
    .forEach((r) => { yesterday[String(r[1])] = { name: String(r[3]), value: Number(r[4]) || 0 }; });
  return {
    ok: true, v: VERSION, day: day.slice(1), week: week.slice(1), players: total.length,
    daily: board(daily, id), weekly: board(weekly, id), total: board(total, id),
    yesterday: yesterday, rewards: rewardsFor(id)
  };
}

function board(list, id) {
  const res = {};
  METRICS.forEach((m) => {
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
    else if (name === 'daybase') sh.appendRow(['날짜', 'id(비공개)', '시작 타자', '시작 클릭', '시작 LV5', '마지막 타자', '마지막 클릭', '마지막 LV5']);
    else if (name === 'awards') sh.appendRow(['날짜', '부문', 'id(비공개)', '닉네임', '그날 늘어난 수', '보상 받은 때']);
    else sh.appendRow(['주(월요일)', 'id(비공개)', '주 시작 때 타자', '주 시작 때 클릭', '주 시작 때 LV5 닭']);
    sh.getRange('A:C').setNumberFormat('@');   // 글자 그대로 저장 (숫자나 날짜로 바뀌지 않게)
    sh.setFrozenRows(1);
  }
  return sh;
}
function dayKey(now) {                  // 한국 시간 기준 날짜 'D2026-12-09'
  return 'D' + Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
}
function weekKey(now) {                 // 한국 시간 기준, 그 주 월요일 날짜
  const d = new Date(Utilities.formatDate(now, TZ, 'yyyy-MM-dd') + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return 'W' + Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
}
function shiftDay(key, n) {             // 'D2026-12-09' 같은 열쇠의 날짜를 n일 옮겨요 (앞 글자는 그대로)
  const d = new Date(key.slice(1) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return key.charAt(0) + Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd');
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

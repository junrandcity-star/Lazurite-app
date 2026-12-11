// 翌日の清掃の希望・代わりのお願い・オーナーの判断・色分けしたオーナーへのカード
import * as H from './harness.mjs';
const { DB, LINE, RPC, RPC_CALLS, C1, plus } = H;
let fails = 0;
const check = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const C3 = '33333333-3333-3333-3333-333333333333';
DB.cleaners.push({ id: C3, name: 'Binh', lang: 'vi', line_user_id: 'U_binh', active: true });
DB.reservations.push({ id: 6, property_id: 2, check_out: plus(5), check_in: plus(4), status: 'confirmed', guests: 2 });
DB.cleaning_assignments.push({ reservation_id: 6, cleaner_id: C1, job_date: plus(5), status: 'wait', plan_time: null, start_time: null, shift_days: 0, helper: false });
const flexOf = (l) => l.body.messages[0];
const btns = (m) => (m.contents.footer?.contents ?? []).map((b) => b.action);

// fake database functions (the real ones are tested in SQL)
RPC.cleaning_propose = ({ p_r, p_c, p_t }) => {
  const a = DB.cleaning_assignments.find((x) => x.reservation_id === p_r && x.cleaner_id === p_c);
  Object.assign(a, { status: 'adjust', prop_date: plus(6), prop_time: p_t });
  DB.cleaning_assignments.push({ reservation_id: p_r, cleaner_id: C3, job_date: plus(5), status: 'wait', helper: true, shift_days: 0 });
  DB.cleaning_messages.push({ id: 900, audience: 'cleaner', cleaner_id: C3, reservation_id: p_r, kind: 'help', body: 'help', delivered_at: null });
  return { ok: true };
};
RPC.cleaning_decide = ({ p_r, p_c, p_yes }) => {
  const a = DB.cleaning_assignments.find((x) => x.reservation_id === p_r && x.cleaner_id === p_c);
  if (a.status !== 'adjust') return { ok: false, code: 'decided', status: a.status, shift: a.shift_days };
  Object.assign(a, p_yes ? { status: 'ok', job_date: a.prop_date, plan_time: a.prop_time, shift_days: 1 } : { status: 'cant' });
  DB.cleaning_messages.push({ id: 901, audience: 'cleaner', cleaner_id: p_c, reservation_id: p_r, kind: p_yes ? 'moved' : 'released', body: 'x', delivered_at: null });
  return { ok: true };
};

// 1. the request has a third button "next day is OK" (nobody checks in on the check-out day)
DB.cleaning_messages.push({ id: 800, audience: 'cleaner', cleaner_id: C1, reservation_id: 6, kind: 'request', body: 'r', delivered_at: null });
await H.dispatch();
let m = flexOf(H.lastLine());
check(btns(m).length === 3 && btns(m)[1].data.startsWith('a=next&r=6'), 'request: OK / next day / cannot');
console.log(' ', H.textOf(m), btns(m).map((b) => b.label).join(' / '));
// request where the next guest arrives on the check-out day: no "next day" button
DB.cleaning_messages.push({ id: 801, audience: 'cleaner', cleaner_id: C1, reservation_id: 1, kind: 'request', body: 'r', delivered_at: null });
await H.dispatch();
check(btns(flexOf(H.lastLine())).length === 2, 'same-day check-in: no next-day button');

// 2. LINE: next day → times → proposal
await H.postback('U_anan', 'a=next&r=6&c=' + C1);
m = H.lastLine().body.messages[0];
check(m.quickReply && m.quickReply.items[0].action.data.endsWith('&t=11:00'), 'next day asks for a time');
console.log(' ', m.text);
await H.postback('U_anan', 'a=next&r=6&c=' + C1 + '&t=12:00');
check(RPC_CALLS.at(-1).name === 'cleaning_propose' && RPC_CALLS.at(-1).body.p_t === '12:00', 'proposal sent to the database');
console.log(' ', H.textOf(H.LINE.filter((l) => l.path === 'reply').at(-1).body.messages[0]));
await H.dispatch();
const help = H.LINE.filter((l) => l.path === 'push' && l.body.to === 'U_binh').at(-1);
check(help && btns(flexOf(help)).length === 2, 'the other cleaner gets "can you cover?" with OK / cannot (no next day)');
console.log(' ', H.textOf(flexOf(help)));
await H.postback('U_anan', 'a=ok&r=6&c=' + C1);
check(H.lastLine().body.messages[0].text.includes('กำลังปรึกษา'), 'pressing OK while adjusting says it is being arranged');

// 3. the helper says OK: no 【OK】 from the function (the database trigger writes 【OK・代わり】)
const before = DB.cleaning_messages.filter((x) => x.audience === 'owner').length;
await H.postback('U_binh', 'a=ok&r=6&c=' + C3 + '&t=11:00');
check(DB.cleaning_assignments.find((x) => x.cleaner_id === C3 && x.reservation_id === 6).status === 'ok', 'helper OK recorded');
check(DB.cleaning_messages.filter((x) => x.audience === 'owner').length === before, 'no duplicate owner message for a helper');

// 4. owner cards: colour by urgency, buttons for the decision
const cards = [
  ['ok', '【OK】Anan さん 12/14(月) Laughter 10:30 から', '#e3eefc'],
  ['adjust', '【調整中】Anan さんが…', '#fdf0dc'],
  ['cant', '【要対応】Anan さんが 12/13 に行けません。', '#fbe9e7'],
  ['cant', '【至急・要対応】Anan さんが 本日 …', '#b3261e'],
  ['done', '【完了】Anan さん', '#e1f3e9'],
  ['report', '【報告】Anan さん メモ', '#eef0f3'],
];
for (const [kind, body, bg] of cards) {
  DB.cleaning_messages.push({ id: 700 + cards.indexOf(cards.find((c) => c[1] === body)), audience: 'owner', kind, body, delivered_at: null });
  await H.dispatch();
  const c = flexOf(H.lastLine());
  check(c.contents.header.backgroundColor === bg && c.altText === body, kind + ' card colour ' + bg + ' (' + c.contents.header.contents[1].text + ')');
}
DB.cleaning_messages.push({ id: 710, audience: 'owner', kind: 'decide', reservation_id: 6, cleaner_id: C1, body: '【要対応】Anan さんが 12/16 に行けません。翌日 12/17 12:00 からなら行けます。', delivered_at: null });
await H.dispatch();
const dc = flexOf(H.lastLine());
check(btns(dc).map((b) => b.label).join('/') === '翌日でOK/自分で手配する' && btns(dc)[0].data === 'o=1&a=oyes&r=6&c=' + C1, 'decision card has the two owner buttons');
DB.cleaning_messages.push({ id: 711, audience: 'owner', kind: 'review', body: '今週のお客様の声…', delivered_at: null });
await H.dispatch();
check(H.lastLine().body.messages[0].type === 'text', 'weekly review digest stays text');

// 5. owner decides on LINE (cleaner LINE cannot)
DB.cleaning_assignments.find((x) => x.cleaner_id === C1 && x.reservation_id === 6).status = 'adjust';
await H.postback('U_anan', 'o=1&a=oyes&r=6&c=' + C1);
check(H.lastLine().body.messages[0].text.includes('オーナーとして連携していない'), 'a cleaner cannot press the owner buttons');
await H.postback('U_owner1', 'o=1&a=oyes&r=6&c=' + C1);
check(RPC_CALLS.at(-1).name === 'cleaning_decide' && RPC_CALLS.at(-1).body.p_yes === true, 'owner approval sent to the database');
console.log(' ', H.lastLine().body.messages[0].text);
await H.dispatch();
const pushes = H.LINE.filter((l) => l.path === 'push' && l.body.to === 'U_anan');
check(H.textOf(flexOf(pushes.at(-1))).includes('翌日の清掃に決まりました') || H.textOf(flexOf(pushes.at(-1))).includes('วันถัดไป'), 'cleaner told the next day is decided');
console.log(' ', H.textOf(flexOf(pushes.at(-1))));
await H.postback('U_owner2', 'o=1&a=ono&r=6&c=' + C1);
check(H.lastLine().body.messages[0].text.includes('決定済み'), 'second owner: already decided');

// 6. the cleaner app can ask for the next day too
DB.reservations.push({ id: 7, property_id: 2, check_out: plus(8), check_in: plus(7), status: 'confirmed', guests: 2 });
DB.cleaning_assignments.push({ reservation_id: 7, cleaner_id: C1, job_date: plus(8), status: 'wait', shift_days: 0, helper: false });
let r = await H.api('idtok:U_anan', { action: 'next', r: 7, t: '13:00' });
check(r.body.ok && RPC_CALLS.at(-1).body.p_r === 7, 'app: next day');
r = await H.api('idtok:U_anan', { action: 'next', r: 1, t: '13:00' });
check(!r.body.ok && r.body.code === 'noNext', 'app: refused when the next guest arrives on the check-out day');
r = await H.api('idtok:U_anan', { action: 'load' });
const j7 = r.body.data.jobs.find((x) => x.id === 7);
check(j7 && j7.co === plus(8) && j7.asg[0].st === 'adjust' && j7.asg[0].propTime === '13:00', 'app load shows the adjusting job');

console.log(fails ? fails + ' FAILED' : 'ALL NEXT-DAY CHECKS PASSED');
process.exit(fails ? 1 : 0);

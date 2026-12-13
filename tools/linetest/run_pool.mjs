// 施設のメンバーに募集(最大2名):2人目は1人目の時間に合わせる・担当が決まったお知らせ・アプリ
import * as H from './harness.mjs';
const { DB, plus } = H;
let fails = 0;
const check = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const C1 = '11111111-1111-1111-1111-111111111111', C3 = '33333333-3333-3333-3333-333333333333';
DB.cleaners.push({ id: C3, name: 'チさん', lang: 'ja', line_user_id: 'U_chi', active: true });
DB.property_cleaning[0].max_staff = 2; DB.property_cleaning[0].req_mode = 'pool';
DB.reservations.push({ id: 8, property_id: 1, check_out: plus(5), check_in: plus(3), status: 'confirmed', guests: 2 });
DB.cleaning_assignments.push(
  { reservation_id: 8, cleaner_id: C1, job_date: plus(5), status: 'wait', pool: true, helper: false, shift_days: 0, updated_at: '2026-01-01T00:00:01Z' },
  { reservation_id: 8, cleaner_id: C3, job_date: plus(5), status: 'wait', pool: true, helper: false, shift_days: 0, updated_at: '2026-01-01T00:00:00Z' });
const btns = (m) => (m.contents.footer?.contents ?? []).map((b) => b.action);

// 1. request card: offered to the team, no "next day" button
DB.cleaning_messages.push({ id: 600, audience: 'cleaner', cleaner_id: C3, reservation_id: 8, kind: 'request', body: 'r', delivered_at: null });
await H.dispatch();
let m = H.lastLine().body.messages[0];
check(H.textOf(m).includes('メンバーで募集しています(最大2人)') && btns(m).length === 2, 'pool request card: team note, OK / cannot');
console.log(' ', H.textOf(m));

// 2. the first person chooses a time
await H.postback('U_chi', 'a=ok&r=8&c=' + C3 + '&t=10:30');
const a3 = DB.cleaning_assignments.find((x) => x.reservation_id === 8 && x.cleaner_id === C3);
check(a3.status === 'ok' && a3.plan_time === '10:30', 'first OK at 10:30');
a3.updated_at = '2026-01-02T00:00:00Z';

// 3. the second person: OK → asked to join at 10:30 only
await H.postback('U_anan', 'a=ok&r=8&c=' + C1);
m = H.lastLine().body.messages[0];
check(m.quickReply?.items.length === 1 && m.quickReply.items[0].action.data.endsWith('&t=10:30'), 'second person: one choice, the first person\'s time');
console.log(' ', m.text, '/', m.quickReply.items[0].action.label);
await H.postback('U_anan', 'a=ok&r=8&c=' + C1 + '&t=12:00');
check(DB.cleaning_assignments.find((x) => x.reservation_id === 8 && x.cleaner_id === C1).status === 'wait', 'another time is refused');
const before = DB.cleaning_messages.filter((x) => x.audience === 'owner').length;
await H.postback('U_anan', 'a=ok&r=8&c=' + C1 + '&t=10:30');
const a1 = DB.cleaning_assignments.find((x) => x.reservation_id === 8 && x.cleaner_id === C1);
check(a1.status === 'ok' && a1.plan_time === '10:30', 'second person joins at 10:30');
const om = DB.cleaning_messages.filter((x) => x.audience === 'owner').slice(before);
check(om.length === 1 && om[0].body.includes('チさんの時間に合わせて参加'), 'owner: OK, joining the first person\'s time');
console.log(' ', om[0]?.body);

// 4. "team decided" message to someone who had not answered
DB.cleaning_assignments.push({ reservation_id: 8, cleaner_id: '44444444-4444-4444-4444-444444444444', job_date: plus(5), status: 'wait', pool: true });
DB.cleaners.push({ id: '44444444-4444-4444-4444-444444444444', name: 'ヌさん', lang: 'th', line_user_id: 'U_nu', active: true });
DB.cleaning_assignments = DB.cleaning_assignments.filter((x) => !(x.reservation_id === 8 && x.cleaner_id === '44444444-4444-4444-4444-444444444444'));
DB.cleaning_messages.push({ id: 601, audience: 'cleaner', cleaner_id: '44444444-4444-4444-4444-444444444444', reservation_id: 8, kind: 'closed', body: 'x', delivered_at: null });
await H.dispatch();
m = H.lastLine().body.messages[0];
check(m.altText && H.textOf(m).includes('チさん・Anan') && H.textOf(m).includes('10:30'), 'team decided message (Thai) names who comes and the time');
console.log(' ', H.textOf(m));
DB.cleaning_messages.push({ id: 602, audience: 'owner', kind: 'poolok', body: '【OK・確定】12/18(金) 10:30〜 Laughter は チさん さん・Anan さんが入ります(2名)。', delivered_at: null });
await H.dispatch();
check(H.lastLine().body.messages[0].contents.header.backgroundColor === '#e3eefc', 'owner: confirmed card is blue');

// 5. cleaner app: pool fields, and a pool "cannot" does not alarm the owner
let r = await H.api('idtok:U_anan', { action: 'load' });
const j8 = r.body.data.jobs.find((x) => x.id === 8);
check(j8.poolMax === 2 && j8.asg[0].pool === true && j8.asg.length === 2, 'app load: pool max and the co-worker');
DB.reservations.push({ id: 9, property_id: 1, check_out: plus(8), check_in: plus(6), status: 'confirmed', guests: 2 });
DB.cleaning_assignments.push({ reservation_id: 9, cleaner_id: C1, job_date: plus(8), status: 'wait', pool: true, updated_at: '1' },
  { reservation_id: 9, cleaner_id: C3, job_date: plus(8), status: 'ok', plan_time: '11:00', pool: true, updated_at: '2' });
r = await H.api('idtok:U_anan', { action: 'load' });
const j9 = r.body.data.jobs.find((x) => x.id === 9);
check(j9.poolFirst && j9.poolFirst.plan === '11:00', 'app load: the first person\'s time');
r = await H.api('idtok:U_anan', { action: 'ok', r: 9, t: '10:00' });
check(!r.body.ok && r.body.code === 'badTime', 'app: another time is refused');
const b2 = DB.cleaning_messages.filter((x) => x.audience === 'owner').length;
r = await H.api('idtok:U_anan', { action: 'cant', r: 9 });
check(r.body.ok && DB.cleaning_messages.filter((x) => x.audience === 'owner').length === b2, 'app: pool "cannot" sends no 要対応 (the database decides)');

console.log(fails ? fails + ' FAILED' : 'ALL POOL CHECKS PASSED');
process.exit(fails ? 1 : 0);

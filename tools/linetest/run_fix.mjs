// オーナーが予定を確定:清掃員への「予定が決まりました」(当日は開始ボタン付き)とオーナーへの青いカード
import * as H from './harness.mjs';
const { DB, plus, today } = H;
let fails = 0;
const check = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };
const C3 = '33333333-3333-3333-3333-333333333333';
DB.cleaners.push({ id: C3, name: 'チさん', lang: 'th', line_user_id: 'U_chi', active: true });
const btns = (m) => (m.contents.footer?.contents ?? []).map((b) => b.action);

// 1. a later day (two days after the check-out): no buttons
DB.reservations.push({ id: 20, property_id: 1, check_out: plus(3), check_in: plus(1), status: 'confirmed', guests: 2 });
DB.cleaning_assignments.push({ reservation_id: 20, cleaner_id: C3, job_date: plus(5), status: 'ok', plan_time: '10:45', shift_days: 2, helper: false, pool: false });
DB.cleaning_messages.push({ id: 700, audience: 'cleaner', cleaner_id: C3, reservation_id: 20, kind: 'fixed', body: 'x', delivered_at: null });
await H.dispatch();
let m = H.lastLine().body.messages[0];
console.log(' ', H.textOf(m));
check(H.textOf(m).includes('10:45') && btns(m).length === 0, 'fixed card: time, no answer buttons');
check(H.textOf(m).includes('เจ้าของได้ยืนยัน'), 'fixed card in Thai');

// 2. the cleaning is today: start + before photos
DB.reservations.push({ id: 21, property_id: 1, check_out: today, check_in: plus(-1), status: 'confirmed', guests: 2 });
DB.cleaning_assignments.push({ reservation_id: 21, cleaner_id: C3, job_date: today, status: 'ok', plan_time: '11:00', shift_days: 0, helper: false, pool: false });
DB.cleaning_messages.push({ id: 701, audience: 'cleaner', cleaner_id: C3, reservation_id: 21, kind: 'fixed', body: 'x', delivered_at: null });
await H.dispatch();
m = H.lastLine().body.messages[0];
check(btns(m).length === 2 && btns(m)[0].data.startsWith('a=start'), 'fixed today: start and before-photo buttons');

// 3. stale (no longer ok) is not sent
DB.cleaning_assignments.find((x) => x.reservation_id === 20).status = 'cant';
const n = H.LINE.length;
DB.cleaning_messages.push({ id: 702, audience: 'cleaner', cleaner_id: C3, reservation_id: 20, kind: 'fixed', body: 'x', delivered_at: null });
await H.dispatch();
check(H.LINE.length === n && DB.cleaning_messages.find((x) => x.id === 702).send_status === 'stale', 'not ok any more: not sent');

// 4. owner card is blue
DB.cleaning_messages.push({ id: 703, audience: 'owner', kind: 'fixok', body: '【OK・確定】1/8(金) 10:30〜 Laughter は じゅん さんに決まりました(オーナーが確定)。', delivered_at: null });
await H.dispatch();
m = H.lastLine().body.messages[0];
check(m.contents.header.backgroundColor === '#e3eefc' && H.textOf(m).includes('OK・確定'), 'owner: blue OK card');

console.log(fails ? fails + ' FAILED' : 'ALL FIX CHECKS PASSED');
process.exit(fails ? 1 : 0);

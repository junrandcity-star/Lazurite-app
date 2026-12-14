// 管理画面の確認用:Supabase の代わりにメモリ上のデータを返す(予定を確定する画面の確認)
(function () {
  const TODAY = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const plus = (n) => { const d = new Date(TODAY + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const DB = {
    properties: [{ id: 1, name: 'Laughter' }],
    property_cleaning: [{ property_id: 1, out_time: '10:00', in_time: '16:00', duration_min: 120, rate: 6000, main_cleaner_id: 'c1', req_mode: 'main', max_staff: 1 }],
    property_cleaners: [{ property_id: 1, cleaner_id: 'c1' }, { property_id: 1, cleaner_id: 'c2' }],
    cleaners: [{ id: 'c1', name: 'じゅん', lang: 'ja', active: true, created_at: '1' }, { id: 'c2', name: 'のりこ', lang: 'th', active: true, created_at: '2' }, { id: 'c3', name: 'チ', lang: 'vi', active: true, created_at: '3' }],
    reservations: [{ id: 101, property_id: 1, check_in: plus(1), check_out: plus(3), guests: 2, status: 'confirmed' }, { id: 102, property_id: 1, check_in: plus(5), check_out: plus(7), guests: 4, status: 'confirmed' }],
    cleaning_assignments: [{ reservation_id: 101, cleaner_id: 'c1', job_date: plus(3), status: 'wait', sent_on: TODAY, auto: true, shift_days: 0 }],
    guide_areas: [], cleaning_expenses: [], pay_confirms: [], cleaning_log: [], cleaning_messages: [], cleaning_reports: [], cleaning_voices: [],
    cleaning_settings: [{ id: 1, reply_days: 2, horizon_days: 30 }], owner_line: [],
  };
  window.__DB = DB; window.__calls = [];
  function q(table) {
    let rows = () => DB[table] || [], filt = [], single = false, op = null, payload = null;
    const b = {
      select() { return b; }, order() { return b; }, limit() { return b; }, range() { return b; },
      eq(k, v) { filt.push((r) => String(r[k]) === String(v)); return b; }, neq(k, v) { filt.push((r) => String(r[k]) !== String(v)); return b; },
      gte(k, v) { filt.push((r) => r[k] >= v); return b; }, lte(k, v) { filt.push((r) => r[k] <= v); return b; }, in(k, v) { filt.push((r) => v.includes(r[k])); return b; },
      maybeSingle() { single = true; return b; }, single() { single = true; return b; },
      upsert(x) { op = 'upsert'; payload = x; window.__calls.push({ table, upsert: x }); return b; }, insert(x) { op = 'insert'; payload = x; return b; },
      update(x) { op = 'update'; payload = x; return b; }, delete() { op = 'delete'; return b; },
      then(res, rej) {
        let data = rows().filter((r) => filt.every((f) => f(r)));
        if (op) data = null;
        if (single) data = data && data.length ? data[0] : null;
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return b;
  }
  window.supabase = { createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
    from: q,
    rpc: async (name, args) => {
      window.__calls.push({ rpc: name, args });
      if (name === 'cleaning_owner_fix') {
        DB.cleaning_assignments = DB.cleaning_assignments.filter((a) => a.reservation_id !== args.p_r || args.p_cleaners.includes(a.cleaner_id));
        args.p_cleaners.forEach((c) => {
          let a = DB.cleaning_assignments.find((x) => x.reservation_id === args.p_r && x.cleaner_id === c);
          if (!a) { a = { reservation_id: args.p_r, cleaner_id: c }; DB.cleaning_assignments.push(a); }
          const co = DB.reservations.find((r) => r.id === args.p_r).check_out;
          Object.assign(a, { status: 'ok', job_date: args.p_date, plan_time: args.p_time, shift_days: Math.round((new Date(args.p_date) - new Date(co)) / 864e5), fixed_at: new Date().toISOString() });
        });
        return { data: { ok: true, told: args.p_cleaners.length }, error: null };
      }
      return { data: {}, error: null };
    },
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [] }) }) },
    functions: { invoke: async () => ({ data: {}, error: null }) },
  }) };
  window.LZ_CONFIG = { supabaseUrl: 'https://fake', supabaseKey: 'fake' };
})();

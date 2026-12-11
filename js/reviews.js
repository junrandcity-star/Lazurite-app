/* Lazurite レビュー分析(本番。試験版は test/js/reviews.js)
 * - reviews(Beds24 経由で取り込んだ Airbnb / Booking.com のゲストレビュー)を見せる
 * - ① サマリー ② 施設×項目(どこが弱いか) ③ ゲストの声 ④ 改善アクション(見本)
 * - レビュー本文はゲストが書いたものなので、画面には textContent で入れる(HTMLとして解釈させない)
 */
(function () {
  "use strict";
  const cfg = window.LZ_CONFIG;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" },
  });
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const TODAY = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const ALL = "__all__";
  const CH = { airbnb: "Airbnb", "booking.com": "Booking.com" };
  const CH_COLOR = { airbnb: "var(--s1)", "booking.com": "var(--s2)" };

  // 項目をまとめる(Airbnb と Booking.com の項目名を共通の名前に)
  const CATS = [
    { key: "clean", label: "清潔さ", from: { airbnb: ["cleanliness"], "booking.com": ["clean"] } },
    { key: "checkin", label: "チェックイン", from: { airbnb: ["checkin"] } },
    { key: "accuracy", label: "正確さ", from: { airbnb: ["accuracy"] } },
    { key: "comm", label: "対応", from: { airbnb: ["communication"], "booking.com": ["staff"] } },
    { key: "facility", label: "設備・快適さ", from: { "booking.com": ["facilities", "comfort"] } },
    { key: "location", label: "立地", from: { airbnb: ["location"], "booking.com": ["location"] } },
    { key: "value", label: "価格に見合う価値", from: { airbnb: ["value"], "booking.com": ["value"] } },
  ];
  // Airbnb のタグ(英語のコード)→ 日本語
  const TAG_JA = {
    CLEAR_INSTRUCTIONS: "説明がわかりやすい", ALWAYS_RESPONSIVE: "いつも返信が早い", HELPFUL_INSTRUCTIONS: "案内が役に立つ",
    LOOKED_LIKE_PHOTOS: "写真どおり", CONSIDERATE: "気配りがある", RESPONSIVE_HOST: "ホストの対応が早い", MATCHED_DESCRIPTION: "説明どおり",
    EASY_TO_GET_INSIDE: "入室しやすい", SPOTLESS_FURNITURE_AND_LINENS: "家具・リネンが清潔", FREE_OF_CLUTTER: "散らかっていない",
    SQUEAKY_CLEAN_BATHROOM: "浴室がピカピカ", WALKABLE: "歩いて回りやすい", PEACEFUL: "静か", HAD_LISTED_AMENITIES_AND_SERVICES: "記載の設備がそろっている",
    EASY_TO_FIND: "見つけやすい", PROACTIVE: "先回りした対応", FELT_AT_HOME: "くつろげた", PRIVATE: "プライベート感", PRISTINE_KITCHEN: "キッチンがきれい",
    FLEXIBLE_CHECK_IN: "チェックインが柔軟", LOCAL_RECOMMENDATIONS: "周辺のおすすめ", GREAT_RESTAURANTS: "飲食店が多い", LOTS_TO_DO: "見どころが多い",
    BEAUTIFUL_SURROUNDINGS: "周りの景色がよい", SMALLER_THAN_EXPECTED: "思ったより狭い", NOTICEABLE_SMELL: "においが気になる", DIRTY_OR_DUSTY: "汚れ・ほこり",
    HAD_TO_WAIT: "待たされた", UNEXPECTED_NOISE: "思わぬ騒音", TRASH_LEFT_BEHIND: "ごみが残っていた", INCONVENIENT_LOCATION: "立地が不便", NOISY: "うるさい",
    INACCURATE_LOCATION: "場所が説明と違う", STAINS: "しみ・汚れ", LOCATION_OTHER: "立地(その他)", CHECK_IN_OTHER: "チェックイン(その他)",
    CLEANLINESS_OTHER: "清潔さ(その他)", COMMUNICATION_OTHER: "対応(その他)", ACCURACY_OTHER: "正確さ(その他)", VALUE_OTHER: "価値(その他)",
  };
  const tagName = (t) => { const k = t.replace(/^GUEST_REVIEW_HOST_(POSITIVE|NEGATIVE)_/, ""); return TAG_JA[k] || k.toLowerCase().replace(/_/g, " "); };
  const isNegTag = (t) => !/POSITIVE/.test(t);
  const LANG = { ja: "日本語", en: "英語", "en-gb": "英語", "en-us": "英語", "zh-tw": "中国語(繁体)", "zh-cn": "中国語(簡体)", zh: "中国語", ko: "韓国語", es: "スペイン語", fr: "フランス語", de: "ドイツ語", th: "タイ語" };

  const S = { tab: "sum", prop: ALL, period: 12, ch: "", low: false, priv: false, noreply: false, q: "", limit: 30, props: [], reviews: [], checkouts: [] };

  // ---------- 読み込み ----------
  async function fetchAll(table, cols, build) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      let q = sb.from(table).select(cols).range(from, from + 999);
      if (build) q = build(q);
      const { data, error } = await q;
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out;
  }
  async function load() {
    const [props, reviews, res] = await Promise.all([
      fetchAll("properties", "id,name,open_date", (q) => q.order("name")),
      fetchAll("reviews", "id,channel,property_id,reservation_id,submitted_at,overall,scale,scores,tags,headline,positive,negative,private_feedback,language,reviewer_country,has_reply,tr", (q) => q.order("submitted_at", { ascending: false })),
      fetchAll("reservations", "id,property_id,channel,status,check_in,check_out", (q) => q.neq("status", "cancelled").in("channel", ["airbnb", "booking.com"])),
    ]);
    S.props = props; S.reviews = reviews.map((r) => Object.assign(r, { o100: r.overall != null && r.scale ? (Number(r.overall) / r.scale) * 100 : null, date: (r.submitted_at || "").slice(0, 10) }));
    S.resById = Object.fromEntries(res.map((r) => [r.id, r]));
    S.checkouts = res.filter((r) => r.check_out && r.check_out <= TODAY);
    S.propName = Object.fromEntries(props.map((p) => [p.id, p.name]));
  }

  // ---------- 共通 ----------
  const addMonths = (d, n) => { const x = new Date(d + "T00:00:00Z"); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
  const periodStart = (p = S.period) => (p ? addMonths(TODAY, -p) : "0000-01-01");
  const inProp = (r) => S.prop === ALL || r.property_id === Number(S.prop);
  const isLow = (r) => (r.scale === 5 ? Number(r.overall) <= 4 : Number(r.overall) < 8);
  const replied = (r) => r.has_reply === true;
  const fmt1 = (v) => (v == null || !isFinite(v) ? "—" : v.toFixed(1));
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const scoreText = (r) => (r.overall == null ? "—" : (r.scale === 5 ? Number(r.overall).toFixed(0) + " / 5" : Number(r.overall).toFixed(1) + " / 10"));
  const inPeriod = (rows, from, to) => rows.filter((r) => r.date >= from && (!to || r.date < to));
  function catScore(r, cat) {
    const keys = cat.from[r.channel]; if (!keys || !r.scores) return null;
    const v = keys.map((k) => r.scores[k]).filter((x) => x != null && x !== "").map(Number);
    return v.length ? (avg(v) / r.scale) * 100 : null;
  }

  // ---------- 画面の切り替え ----------
  function render() {
    document.querySelectorAll(".rv-tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === S.tab)));
    document.querySelectorAll("#f-period button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.v === S.period)));
    for (const t of ["sum", "heat", "voice", "act"]) $("v-" + t).hidden = S.tab !== t;
    $("f-period").hidden = S.tab === "act";
    if (S.tab === "sum") renderSummary();
    if (S.tab === "heat") renderHeat();
    if (S.tab === "voice") renderVoices();
    if (S.tab === "act") renderActions();
  }

  // ---------- ① サマリー ----------
  function renderSummary() {
    const from = periodStart(), all = S.reviews.filter(inProp);
    const cur = inPeriod(all, from);
    const prev = S.period ? inPeriod(all, periodStart(S.period * 2), from) : [];
    const label = S.period ? "過去" + S.period + "か月" : "全期間";
    $("sum-lede").textContent = (S.prop === ALL ? "全施設" : S.propName[S.prop]) + "・" + label + "のレビュー " + cur.length + "件。" + (S.period ? "矢印は、その前の" + S.period + "か月との比較です。" : "");
    const ab = cur.filter((r) => r.channel === "airbnb"), bk = cur.filter((r) => r.channel === "booking.com");
    const pAb = prev.filter((r) => r.channel === "airbnb");
    const co = S.checkouts.filter((r) => inProp(r) && r.check_out >= from);
    // 獲得率:期間内にチェックアウトした予約のうち、レビューが付いた割合(予約番号でひも付け)
    const reviewed = new Set(S.reviews.map((r) => r.reservation_id).filter(Boolean));
    const rate = (ch) => { const c = co.filter((r) => !ch || r.channel === ch); return c.length ? c.filter((r) => reviewed.has(r.id)).length / c.length : null; };
    const sat = avg(cur.map((r) => r.o100).filter((v) => v != null)), psat = avg(prev.map((r) => r.o100).filter((v) => v != null));
    const non5 = ab.filter((r) => Number(r.overall) < 5).length;
    const tiles = [
      { lab: "総合満足度(100点換算)", val: fmt1(sat), d: sat != null && psat != null ? sat - psat : null, unit: "点", note: "Airbnb " + fmt1(avg(ab.map((r) => r.o100))) + "・Booking.com " + fmt1(avg(bk.map((r) => r.o100))) },
      { lab: "Airbnb の5つ星以外", val: non5 + "件", d: S.period ? non5 - pAb.filter((r) => Number(r.overall) < 5).length : null, unit: "件", inv: true, note: ab.length ? "5つ星率 " + Math.round(((ab.length - non5) / ab.length) * 100) + "%" : "" },
      { lab: "低評価", val: cur.filter(isLow).length + "件", d: S.period ? cur.filter(isLow).length - prev.filter(isLow).length : null, unit: "件", inv: true, note: "Airbnb 4以下・Booking.com 8未満" },
      { lab: "未返信", val: cur.filter((r) => !replied(r)).length + "件", note: "返信率 " + (cur.length ? Math.round((cur.filter(replied).length / cur.length) * 100) : 0) + "%(Airbnb " + pct(ab.filter(replied).length, ab.length) + "・Booking.com " + pct(bk.filter(replied).length, bk.length) + ")" },
      { lab: "レビュー獲得率", val: pctv(rate()), note: "この期間にチェックアウトした " + co.length + "件のうち。Airbnb " + pctv(rate("airbnb")) + "・Booking.com " + pctv(rate("booking.com")) },
      { lab: "ホストへの非公開コメント", val: ab.filter((r) => r.private_feedback).length + "件", note: "Airbnb のゲストがホストだけに送った意見" },
    ];
    $("sum-tiles").replaceChildren(...tiles.map((t) => {
      const b = el("div", "tile"); b.append(el("div", "lab", t.lab), el("div", "val", t.val));
      const d = el("div", "delta");
      if (t.d != null && isFinite(t.d)) {
        const good = t.inv ? t.d < 0 : t.d > 0, bad = t.inv ? t.d > 0 : t.d < 0;
        d.textContent = (t.d > 0 ? "▲ +" : t.d < 0 ? "▼ " : "± ") + (t.unit === "件" ? t.d : t.d.toFixed(1)) + t.unit;
        d.classList.add(good ? "up" : bad ? "down" : "flat");
      }
      b.append(d); if (t.note) b.append(el("div", "tnote", t.note)); return b;
    }));
    renderTrend(all);
    // 要対応
    const todo = cur.filter((r) => isLow(r) || r.private_feedback || r.negative);
    const pri = (r) => (isLow(r) ? 0 : r.private_feedback ? 1 : r.negative ? 2 : 3);
    todo.sort((a, b) => pri(a) - pri(b) || (a.date < b.date ? 1 : -1));
    $("todo-count").textContent = todo.length + "件";
    $("todo-list").replaceChildren(...todo.slice(0, 8).map((r) => reviewCard(r, true)));
    if (todo.length > 8) { const m = el("button", "btn ghost", "残り " + (todo.length - 8) + "件を「ゲストの声」で見る"); m.type = "button"; m.onclick = () => { S.tab = "voice"; S.noreply = false; S.low = false; render(); scrollTo(0, 0); }; $("todo-list").append(m); }
    if (!todo.length) $("todo-list").append(el("p", "muted", "この期間に対応が必要なレビューはありません。"));
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + "%" : "—");
  const pctv = (v) => (v == null ? "—" : Math.round(v * 100) + "%");

  function renderTrend(all) {
    const box = $("trend-chart"); box.replaceChildren();
    const months = []; let m = (S.period ? periodStart(Math.max(S.period, 12)) : (all.length ? all[all.length - 1].date : TODAY)).slice(0, 7);
    while (m <= TODAY.slice(0, 7)) { months.push(m); m = addMonths(m + "-01", 1).slice(0, 7); }
    const series = ["airbnb", "booking.com"].map((ch) => ({ ch, pts: months.map((mm) => { const rs = all.filter((r) => r.channel === ch && r.date.startsWith(mm) && r.o100 != null); return rs.length ? { v: avg(rs.map((r) => r.o100)), n: rs.length } : null; }) }));
    $("trend-legend").replaceChildren(...series.map((s) => { const sp = el("span"); const i = el("i", "ln"); i.style.borderColor = CH_COLOR[s.ch]; sp.append(i, document.createTextNode(CH[s.ch])); return sp; }));
    const NS = "http://www.w3.org/2000/svg", W = Math.max(300, box.clientWidth || 300), H = 220, ml = 34, mb = 22, mt = 10;
    const vals = series.flatMap((s) => s.pts.filter(Boolean).map((p) => p.v));
    let lo = Math.min(80, ...vals); lo = Math.floor(lo / 10) * 10; const hi = 100;
    const y = (v) => mt + (H - mb - mt) * (1 - (v - lo) / (hi - lo));
    const band = (W - ml) / Math.max(1, months.length), x = (i) => ml + band * i + band / 2;
    const mk = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
    const svg = mk("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "満足度の推移" });
    for (let t = lo; t <= hi; t += 10) { svg.append(mk("line", { x1: ml, x2: W, y1: y(t), y2: y(t), stroke: "var(--grid)" })); const tx = mk("text", { x: ml - 6, y: y(t) + 4, "text-anchor": "end" }); tx.textContent = t; svg.append(tx); }
    const every = band < 28 ? 2 : 1;
    months.forEach((mm, i) => { if (i % every === 0) { const tx = mk("text", { x: x(i), y: H - 6, "text-anchor": "middle" }); tx.textContent = mm.endsWith("-01") ? mm.slice(0, 4) : +mm.slice(5) + "月"; svg.append(tx); } });
    for (const s of series) {
      let d = ""; s.pts.forEach((p, i) => { if (!p) return; d += (d && s.pts[i - 1] ? "L" : "M") + x(i).toFixed(1) + " " + y(p.v).toFixed(1); });
      if (d) svg.append(mk("path", { d, fill: "none", stroke: CH_COLOR[s.ch], "stroke-width": 2, "stroke-linejoin": "round" }));
      s.pts.forEach((p, i) => { if (p) svg.append(mk("circle", { cx: x(i), cy: y(p.v), r: Math.min(6, 2.5 + Math.sqrt(p.n)), fill: CH_COLOR[s.ch], stroke: "var(--surface)", "stroke-width": 1.5 })); });
    }
    const tip = el("div", "tip"); tip.hidden = true; box.append(svg, tip);
    months.forEach((mm, i) => {
      const hit = mk("rect", { x: ml + band * i, y: 0, width: band, height: H - mb, fill: "transparent" });
      const show = (ev) => {
        tip.replaceChildren(el("div", "t", mm.slice(0, 4) + "年" + +mm.slice(5) + "月"));
        series.forEach((s) => { const p = s.pts[i]; tip.append(el("div", "", CH[s.ch] + " " + (p ? fmt1(p.v) + "点(" + p.n + "件)" : "なし"))); });
        const r = box.getBoundingClientRect(); tip.hidden = false; tip.style.left = Math.max(0, Math.min(r.width - tip.offsetWidth, ev.clientX - r.left - tip.offsetWidth / 2)) + "px"; tip.style.top = "0px";
      };
      hit.addEventListener("mousemove", show); hit.addEventListener("click", show); hit.addEventListener("mouseleave", () => (tip.hidden = true));
      svg.append(hit);
    });
  }

  // ---------- ② 施設×項目 ----------
  function renderHeat() {
    const from = periodStart(), rows = inPeriod(S.reviews, from);
    const props = S.props.filter((p) => rows.some((r) => r.property_id === p.id));
    const cell = (rs, cat) => { const v = rs.map((r) => catScore(r, cat)).filter((x) => x != null); return { v: avg(v), n: v.length }; };
    const base = Object.fromEntries(CATS.map((c) => [c.key, cell(rows, c).v]));
    const head = el("thead"), hr = el("tr"); hr.append(el("th", "", "施設"), el("th", "num", "総合"));
    CATS.forEach((c) => hr.append(el("th", "num", c.label))); head.append(hr);
    const body = el("tbody");
    const addRow = (name, rs, isAll, pid) => {
      const tr = el("tr", isAll ? "total" : ""); tr.append(el("td", "", name));
      const o = avg(rs.map((r) => r.o100).filter((v) => v != null)); tr.append(el("td", "num", fmt1(o) + "(" + rs.length + ")"));
      CATS.forEach((c) => {
        const { v, n } = cell(rs, c), td = el("td", "num rv-cell");
        if (v == null) { td.textContent = "—"; td.classList.add("na"); tr.append(td); return; }
        const diff = isAll ? 0 : v - base[c.key];
        const k = Math.max(-1, Math.min(1, diff / 6));
        td.style.background = k < 0 ? "color-mix(in srgb, var(--bad) " + Math.round(-k * 45) + "%, var(--surface))" : "color-mix(in srgb, var(--ok) " + Math.round(k * 35) + "%, var(--surface))";
        td.textContent = (diff <= -3 ? "▼ " : "") + fmt1(v); td.append(el("span", "n", "(" + n + ")"));
        td.title = name + " / " + c.label + ":" + fmt1(v) + "点(" + n + "件)" + (isAll ? "" : "。全施設平均との差 " + (diff >= 0 ? "+" : "") + diff.toFixed(1));
        if (!isAll) { td.tabIndex = 0; td.onclick = () => { S.prop = String(pid); S.tab = "voice"; syncProp(); render(); scrollTo(0, 0); }; }
        tr.append(td);
      });
      body.append(tr);
    };
    props.forEach((p) => addRow(p.name, rows.filter((r) => r.property_id === p.id), false, p.id));
    addRow("全施設", rows, true);
    $("heat").replaceChildren(head, body);
    // タグ(施設の絞り込みを反映)
    const rs = rows.filter(inProp).filter((r) => r.tags);
    const count = (neg) => { const m = {}; rs.forEach((r) => Object.values(r.tags).flat().forEach((t) => { if (isNegTag(t) === neg) { m[t] = m[t] || { n: 0, props: {} }; m[t].n++; m[t].props[S.propName[r.property_id]] = (m[t].props[S.propName[r.property_id]] || 0) + 1; } })); return Object.entries(m).sort((a, b) => b[1].n - a[1].n); };
    const bars = (box, list, color, max) => {
      if (!list.length) { box.replaceChildren(el("p", "muted", "この期間・施設では該当するタグはありません。")); return; }
      const top = list[0][1].n;
      box.replaceChildren(...list.slice(0, max).map(([t, o]) => {
        const row = el("div", "rv-bar"); row.append(el("span", "lab", tagName(t)));
        const tr = el("span", "track"); const f = el("i"); f.style.width = Math.max(4, (o.n / top) * 100) + "%"; f.style.background = color; tr.append(f);
        row.append(tr, el("span", "num", o.n + "件"));
        row.append(el("span", "who", Object.entries(o.props).sort((a, b) => b[1] - a[1]).map(([p, n]) => p + " " + n).join("・")));
        return row;
      }));
    };
    bars($("neg-tags"), count(true), "var(--bad)", 15);
    bars($("pos-tags"), count(false), "var(--ok)", 12);
  }

  // ---------- ③ ゲストの声 ----------
  function reviewCard(r, compact) {
    const c = el("article", "rv-card" + (isLow(r) ? " low" : ""));
    const h = el("div", "rv-head");
    const sc = el("span", "rv-score" + (isLow(r) ? " low" : ""), scoreText(r));
    h.append(sc, el("span", "rv-prop", S.propName[r.property_id] || ""), el("span", "rv-ch", CH[r.channel] || r.channel), el("span", "rv-date", r.date));
    if (r.language && r.language !== "ja") h.append(el("span", "rv-lang", LANG[r.language] || r.language));
    const res = S.resById[r.reservation_id]; if (res) h.append(el("span", "rv-stay", "宿泊 " + res.check_in.slice(5).replace("-", "/") + "〜" + res.check_out.slice(5).replace("-", "/")));
    h.append(el("span", "rv-reply" + (replied(r) ? " ok" : ""), replied(r) ? "返信済み" : "未返信"));
    c.append(h);
    // 本文は日本語訳を表示し、原文は「原文を見る」で開く(訳は毎日の処理で reviews.tr.ja に入る)
    const ja = (r.tr && r.tr.ja) || {};
    const lines = [];
    if (r.headline) lines.push(["", "headline"]);
    if (r.positive) lines.push([r.channel === "airbnb" ? "レビュー" : "良かった点", "positive"]);
    if (r.negative) lines.push(["改善点", "negative"]);
    if (r.private_feedback) lines.push(["ホストへの非公開コメント", "private_feedback"]);
    const cut = (t) => (compact && t.length > 160 ? t.slice(0, 160) + "…" : t);
    const origs = [];
    lines.forEach(([k, f]) => {
      const t = ja[f] || r[f];
      const p = el("p", "rv-text" + (k === "改善点" ? " neg" : k.startsWith("ホスト") ? " priv" : "")); if (k) p.append(el("b", "", k + ":")); p.append(document.createTextNode(cut(t))); c.append(p);
      if (ja[f] && ja[f] !== r[f]) origs.push([k, r[f]]);
    });
    if (origs.length) {
      const d = el("details", "rv-orig"); d.append(el("summary", "", "原文を見る"));
      origs.forEach(([k, t]) => { const p = el("p", "rv-text"); if (k) p.append(el("b", "", k + ":")); p.append(document.createTextNode(t)); d.append(p); });
      c.append(d);
    }
    if (!lines.length) c.append(el("p", "rv-text muted", "(本文なし・点数のみ)"));
    if (r.tags) { const neg = Object.values(r.tags).flat().filter(isNegTag); if (neg.length) { const tg = el("div", "rv-tags"); neg.forEach((t) => tg.append(el("span", "rv-tag neg", tagName(t)))); c.append(tg); } }
    const low = CATS.map((cat) => [cat.label, catScore(r, cat)]).filter(([, v]) => v != null && v < 80);
    if (low.length) c.append(el("div", "rv-lowcats", "低い項目:" + low.map(([l, v]) => l + " " + fmt1(v)).join("・")));
    const act = el("button", "btn ghost rv-act-btn", "改善アクションにする"); act.type = "button"; act.disabled = true; act.title = "次の段階で使えるようになります";
    c.append(act);
    return c;
  }
  function renderVoices() {
    const q = S.q.trim().toLowerCase();
    const rows = inPeriod(S.reviews, periodStart()).filter(inProp).filter((r) =>
      (!S.ch || r.channel === S.ch) && (!S.low || isLow(r)) && (!S.priv || r.private_feedback) && (!S.noreply || !replied(r)) &&
      (!q || [r.headline, r.positive, r.negative, r.private_feedback, ...Object.values((r.tr && r.tr.ja) || {})].some((t) => t && t.toLowerCase().includes(q))));
    document.querySelectorAll("#vf-ch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === S.ch)));
    $("vf-low").checked = S.low; $("vf-priv").checked = S.priv; $("vf-noreply").checked = S.noreply;
    $("voice-sum").textContent = rows.length + "件(平均 " + fmt1(avg(rows.map((r) => r.o100).filter((v) => v != null))) + "点・100点換算)";
    $("voice-list").replaceChildren(...rows.slice(0, S.limit).map((r) => reviewCard(r, false)));
    $("voice-more").hidden = rows.length <= S.limit;
  }

  // ---------- ④ 改善アクション(見本) ----------
  function renderActions() {
    const sample = [
      ["浴室の排水口のにおい対策(清掃時に消臭剤を追加)", "(例)施設A", "不満タグ「においが気になる」2件", "清掃員", "12/20", "対応中", "—"],
      ["ゴミ箱の最終確認をチェックリストに追加", "(例)施設B", "不満タグ「ごみが残っていた」", "清掃員", "12/15", "完了", "清潔さ 92→97点"],
      ["チェックイン案内に「駅からの道順写真」を追加", "(例)施設C", "Booking.com 立地 7.9点", "オーナー", "12/25", "未着手", "—"],
      ["部屋の広さがわかる写真・説明を掲載文に追加", "(例)施設D", "不満タグ「思ったより狭い」", "奥さま", "1/10", "未着手", "—"],
    ];
    $("act-body").replaceChildren(...sample.map((row) => { const tr = el("tr"); row.forEach((v, i) => { const td = el("td", i === 5 ? "st st-" + v : "", v); tr.append(td); }); return tr; }));
  }

  // ---------- 操作 ----------
  function syncProp() { $("f-prop").value = S.prop; }
  function wire() {
    const sel = $("f-prop"); const o0 = el("option", "", "全施設"); o0.value = ALL; sel.append(o0);
    S.props.forEach((p) => { if (S.reviews.some((r) => r.property_id === p.id)) { const o = el("option", "", p.name); o.value = String(p.id); sel.append(o); } });
    sel.onchange = () => { S.prop = sel.value; S.limit = 30; render(); };
    document.querySelectorAll(".rv-tabs button").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; render(); }));
    document.querySelectorAll("#f-period button").forEach((b) => (b.onclick = () => { S.period = +b.dataset.v; S.limit = 30; render(); }));
    document.querySelectorAll("#vf-ch button").forEach((b) => (b.onclick = () => { S.ch = b.dataset.v; S.limit = 30; render(); }));
    $("vf-low").onchange = (e) => { S.low = e.target.checked; render(); };
    $("vf-priv").onchange = (e) => { S.priv = e.target.checked; render(); };
    $("vf-noreply").onchange = (e) => { S.noreply = e.target.checked; render(); };
    let tq; $("vf-q").oninput = (e) => { clearTimeout(tq); tq = setTimeout(() => { S.q = e.target.value; S.limit = 30; render(); }, 200); };
    $("voice-more").onclick = () => { S.limit += 30; render(); };
    // アプリ一覧
    const btn = $("apps-btn"), panel = $("apps-panel");
    const place = () => { const r = btn.getBoundingClientRect(), w = Math.min(460, innerWidth - 32); panel.style.top = Math.round(r.bottom + 8) + "px"; panel.style.left = Math.round(Math.max(16, Math.min(r.right - w, innerWidth - 16 - w))) + "px"; };
    const setOpen = (o) => { if (o) place(); panel.hidden = !o; btn.setAttribute("aria-expanded", String(o)); };
    btn.onclick = (e) => { e.stopPropagation(); setOpen(panel.hidden); };
    panel.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("click", () => setOpen(false));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") setOpen(false); });
    let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (S.tab === "sum") render(); }, 150); });
  }

  (async function boot() {
    const { data } = await sb.auth.getSession();
    if (!data.session) { $("gate").hidden = false; return; }
    try { await load(); } catch (e) { console.error(e); $("gate").hidden = false; $("gate-msg").textContent = "データを読み込めませんでした。時間をおいて、もう一度開いてください。"; return; }
    $("main").hidden = false;
    $("foot").textContent = "レビュー " + S.reviews.length + "件(Beds24 経由で毎日取得)。投稿者の名前は保存していません。点数は100点に換算して比べています(Airbnb 5点満点・Booking.com 10点満点)。";
    wire(); render();
  })();
})();

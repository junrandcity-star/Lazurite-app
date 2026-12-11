// 清掃についてのお客様の声(ほめ言葉・ご意見)を、担当清掃員とオーナーに届ける(毎日 10:05 JST に pg_cron から呼ぶ)
// ひも付けと翻訳は毎日。LINE の通知は週1回(月曜)に1週間分をまとめて送る(SEND_DOW。{"send":true} で曜日に関係なく送る)
// 1. refresh_review_praise():清掃に関するレビューを、そのお客様が泊まる前に清掃した清掃員にひも付ける(kind: praise / issue)
// 2. Google 翻訳(Secrets: GOOGLE_TRANSLATE_KEY)して reviews.tr に保存:清掃員の言語と、オーナー用の日本語
// 3. 清掃員:まだ知らせていないものを清掃員ごとに LINE で1通(カルーセル)にまとめて送る
//    (Secrets: LINE_CHANNEL_ACCESS_TOKEN, LIFF_URL)。ホストへの非公開コメントは清掃員には送らない
// 4. オーナー:新しい清掃のレビューを1通の文章にまとめて cleaning_messages に入れる(line-send が LINE で送る)
// ゲストの名前はデータベースに持っていない。
import { whyLabel, whyText } from "../_shared/why.ts";
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const GKEY = Deno.env.get("GOOGLE_TRANSLATE_KEY") ?? "";
const LINE_TOKEN = Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") ?? "";
const LIFF_URL = Deno.env.get("LIFF_URL") ?? "https://liff.line.me/2012785420-TTEQZ4p7";
type Lang = "ja" | "en" | "th" | "ne" | "vi";
const LANGS: Lang[] = ["ja", "en", "th", "ne", "vi"];
const asLang = (l: unknown): Lang => (LANGS.includes(l as Lang) ? (l as Lang) : "ja");
const SEND_DOW = 1;   // 通知を送る曜日(0=日 1=月 … 6=土、日本時間)
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

const T: Record<string, Record<Lang, string>> = {
  title: { ja: "お客様からのほめ言葉", en: "Praise from a guest", th: "คำชมจากแขก", ne: "पाहुनाबाट प्रशंसा", vi: "Lời khen từ khách" },
  lead: { ja: "{d}にあなたが清掃した{p}のお客様が、清掃をほめてくれました。", en: "A guest at {p}, which you cleaned on {d}, praised the cleaning.", th: "แขกที่ {p} ซึ่งคุณทำความสะอาดเมื่อ {d} ชมเรื่องความสะอาด", ne: "तपाईंले {d} मा सफा गर्नुभएको {p} का पाहुनाले सरसफाइको प्रशंसा गर्नुभयो।", vi: "Khách ở {p} (bạn dọn ngày {d}) đã khen việc dọn dẹp." },
  thanks: { ja: "いつもありがとうございます!", en: "Thank you for your great work!", th: "ขอบคุณสำหรับงานที่ยอดเยี่ยม!", ne: "उत्कृष्ट कामका लागि धन्यवाद!", vi: "Cảm ơn bạn vì công việc tuyệt vời!" },
  iTitle: { ja: "お客様からのご意見(清掃)", en: "Guest feedback on cleaning", th: "ความเห็นของแขกเรื่องความสะอาด", ne: "सरसफाइबारे पाहुनाको सुझाव", vi: "Góp ý của khách về dọn dẹp" },
  iLead: { ja: "{d}にあなたが清掃した{p}のお客様から、清掃について気になる点のご意見がありました。", en: "A guest at {p}, which you cleaned on {d}, mentioned something about the cleaning.", th: "แขกที่ {p} ซึ่งคุณทำความสะอาดเมื่อ {d} มีความเห็นเรื่องความสะอาด", ne: "तपाईंले {d} मा सफा गर्नुभएको {p} का पाहुनाले सरसफाइबारे केही कुरा भन्नुभयो।", vi: "Khách ở {p} (bạn dọn ngày {d}) có góp ý về việc dọn dẹp." },
  iNext: { ja: "次の清掃の参考にしてください。いつもありがとうございます。", en: "Please keep this in mind for the next cleaning. Thank you!", th: "โปรดใช้เป็นข้อมูลสำหรับการทำความสะอาดครั้งต่อไป ขอบคุณ", ne: "अर्को सरसफाइमा यसलाई ध्यान दिनुहोस्। धन्यवाद!", vi: "Hãy lưu ý cho lần dọn tiếp theo. Cảm ơn bạn!" },
  btn: { ja: "お客様の声を見る", en: "See guest reviews", th: "ดูรีวิวจากแขก", ne: "समीक्षा हेर्नुहोस्", vi: "Xem đánh giá" },
  clean: { ja: "清潔さ", en: "Cleanliness", th: "ความสะอาด", ne: "सफाइ", vi: "Độ sạch" },
};
const tr = (k: string, l: Lang, v: Record<string, string> = {}) => T[k][l].replace(/\{(\w+)\}/g, (_, x) => v[x] ?? "");
const dateLabel = (ymd: string, l: Lang) => new Date(ymd + "T12:00:00+09:00").toLocaleDateString({ ja: "ja-JP", en: "en-US", th: "th-TH-u-ca-gregory", ne: "ne-NP-u-nu-latn", vi: "vi-VN" }[l], { month: "numeric", day: "numeric", timeZone: "Asia/Tokyo" });
const md = (iso: string) => { const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString(); return +d.slice(5, 7) + "/" + +d.slice(8, 10); };

async function db(path: string, method = "GET", body?: unknown) {
  const r = await fetch(SB_URL + "/rest/v1/" + path, {
    method, headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", Prefer: "return=representation" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error("db " + r.status + " " + (await r.text()).slice(0, 200));
  return await r.json();
}
const inList = (xs: Array<string | number>) => "(" + xs.map((x) => encodeURIComponent(String(x))).join(",") + ")";

async function translate(texts: string[], target: Lang): Promise<string[]> {
  const r = await fetch("https://translation.googleapis.com/language/translate/v2?key=" + encodeURIComponent(GKEY), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: texts, target, format: "text" }),   // 元の言語は自動判定
  });
  if (!r.ok) throw new Error("translate " + r.status);
  const d = await r.json();
  return (d?.data?.translations ?? []).map((x: { translatedText?: string }) => x.translatedText ?? "");
}
type Rev = { id: number; property_id: number; channel: string; overall: number; scale: number; scores: Record<string, unknown> | null; tags: unknown;
  headline: string | null; positive: string | null; negative: string | null; private_feedback: string | null; language: string | null;
  tr: Record<string, Record<string, string | null>> | null; submitted_at: string; owner_notified_at: string | null; kind?: string };
const FIELDS = ["headline", "positive", "negative", "private_feedback"] as const;
// 1件のレビューを、その言語に訳して reviews.tr に保存(同じ言語のものは訳さない)
async function ensureTr(list: Rev[], l: Lang, withPrivate: boolean) {
  const todo = list.filter((v) => !v.tr?.[l] && !(v.language && v.language.slice(0, 2) === l)).slice(0, 25);   // Google 翻訳は1回128個まで(4項目×25件=100)
  if (!todo.length || !GKEY) return 0;
  const f = FIELDS.filter((k) => withPrivate || k !== "private_feedback");
  const texts = todo.flatMap((v) => f.map((k) => v[k] ?? ""));
  const out = texts.some(Boolean) ? await translate(texts.map((x) => x || " "), l) : texts;
  for (let i = 0; i < todo.length; i++) {
    const v = todo[i]; const t: Record<string, string | null> = { ...(v.tr?.[l] ?? {}) };
    f.forEach((k, j) => { t[k] = v[k] ? out[i * f.length + j] : null; });
    v.tr = { ...(v.tr ?? {}), [l]: t };
    await db("reviews?id=eq." + v.id, "PATCH", { tr: v.tr });
  }
  return todo.length;
}
const cleanScore = (v: Rev) => (v.channel === "airbnb" ? v.scores?.cleanliness : v.scores?.clean) + (v.scale === 5 ? " / 5" : " / 10");
const pick = (v: Rev, l: Lang, k: typeof FIELDS[number]) => (v.tr?.[l]?.[k] ?? v[k] ?? "") as string;

// 清掃員向けの LINE カード(1件分)
function bubble(v: Rev, p: { job_date: string; kind: string }, l: Lang, pName: Record<number, string>) {
        const issue = p.kind === "issue";
        const text = (issue ? [pick(v, l, "negative"), pick(v, l, "positive")] : [pick(v, l, "positive")]).filter(Boolean).join("\n").slice(0, 300);
        const score = v.scale === 5 ? "★".repeat(Math.round(Number(v.overall))) : v.overall + " / 10";
        return {
          type: "bubble",
          body: { type: "box", layout: "vertical", spacing: "sm", contents: [
            { type: "text", text: tr(issue ? "iTitle" : "title", l), weight: "bold", size: "md", color: issue ? "#b4541a" : "#a06a00", wrap: true },
            { type: "text", text: tr(issue ? "iLead" : "lead", l, { d: dateLabel(p.job_date, l), p: pName[v.property_id] ?? "" }), size: "sm", wrap: true, color: "#18202c" },
            { type: "text", text: score + "  " + tr("clean", l) + " " + cleanScore(v), size: "sm", color: issue ? "#b4541a" : "#d99a00", weight: "bold" },
            { type: "box", layout: "vertical", backgroundColor: issue ? "#fdf1e8" : "#fbf5e3", cornerRadius: "6px", paddingAll: "8px", contents: [
              { type: "text", text: whyLabel(l), size: "xs", weight: "bold", color: issue ? "#b4541a" : "#8a5a00" },
              { type: "text", text: whyText(v, p.kind, l), size: "xs", wrap: true, color: "#18202c" },
            ] },
            ...(text ? [{ type: "text", text: "“" + text + "”", size: "sm", wrap: true, color: "#5b6676" }] : []),
            { type: "text", text: tr(issue ? "iNext" : "thanks", l), size: "sm", wrap: true, color: "#18202c", weight: "bold" },
          ] },
          footer: { type: "box", layout: "vertical", contents: [
            { type: "button", style: "primary", height: "sm", color: "#1d4f91", action: { type: "uri", label: tr("btn", l), uri: LIFF_URL + "?tab=voice" } },
          ] },
        };
}

Deno.serve(async (req) => {
  try {
    const opt = await req.json().catch(() => ({}));
    if (opt?.test === "owner") return json(await testToOwner());
    const r = await fetch(SB_URL + "/rest/v1/rpc/refresh_review_praise", { method: "POST", headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" }, body: "{}" });
    const added = r.ok ? await r.json() : null;

    const voices: Rev[] = await db("cleaning_voices?select=review_id,kind&order=submitted_at.desc").then(async (cv: Array<{ review_id: number; kind: string }>) => {
      if (!cv.length) return [];
      const kindOf = Object.fromEntries(cv.map((x) => [x.review_id, x.kind]));
      const rows: Rev[] = [];
      for (let i = 0; i < cv.length; i += 100) {
        rows.push(...await db("reviews?id=in." + inList(cv.slice(i, i + 100).map((x) => x.review_id)) + "&select=id,property_id,channel,overall,scale,scores,tags,headline,positive,negative,private_feedback,language,tr,submitted_at,owner_notified_at"));
      }
      return rows.map((v) => Object.assign(v, { kind: kindOf[v.id] }));
    });
    const rOf = Object.fromEntries(voices.map((v) => [v.id, v]));
    const praise = await db("review_praise?select=review_id,cleaner_id,job_date,notified_at,silent,kind&order=created_at.asc");
    const cleaners = praise.length ? await db("cleaners?id=in." + inList([...new Set<string>(praise.map((p: { cleaner_id: string }) => p.cleaner_id))]) + "&select=id,name,lang,line_user_id,active") : [];
    const cOf = Object.fromEntries(cleaners.map((c: { id: string }) => [c.id, c]));
    const props = await db("properties?select=id,name");
    const pName: Record<number, string> = Object.fromEntries(props.map((p: { id: number; name: string }) => [p.id, p.name]));

    // 翻訳:オーナー用の日本語(新しいものから)と、各清掃員の言語
    let translated = await ensureTr(voices, "ja", true);
    // レビュー分析画面(オーナー用)のため、清掃以外のレビューも日本語に訳しておく(1回最大75件)
    const rest: Rev[] = await db("reviews?tr->ja=is.null&or=(language.is.null,language.not.like.ja*)&order=submitted_at.desc&limit=75&select=id,headline,positive,negative,private_feedback,language,tr");
    for (let i = 0; i < rest.length; i += 25) translated += await ensureTr(rest.slice(i, i + 25), "ja", true);
    for (const l of LANGS) {
      const ids = new Set(praise.filter((p: { cleaner_id: string }) => asLang(cOf[p.cleaner_id]?.lang) === l).map((p: { review_id: number }) => p.review_id));
      if (l !== "ja" && ids.size) translated += await ensureTr(voices.filter((v) => ids.has(v.id)), l, false);
    }

    // ここから通知。週1回(月曜)だけ、たまった1週間分をまとめて送る
    const dow = new Date(Date.now() + 9 * 3600e3).getUTCDay();
    if (dow !== SEND_DOW && opt?.send !== true) return json({ ok: true, added, translated, sent: 0, owner: 0, note: "notify on day " + SEND_DOW });

    // 清掃員:まだ知らせていないものを清掃員ごとに1通(最大10件)
    let sent = 0;
    const byCleaner: Record<string, Array<{ review_id: number; job_date: string; kind: string }>> = {};
    for (const p of praise) if (!p.notified_at && !p.silent && rOf[p.review_id]) (byCleaner[p.cleaner_id] ??= []).push(p);
    for (const [cid, list] of Object.entries(byCleaner)) {
      const c = cOf[cid]; if (!c?.active || !c.line_user_id || !LINE_TOKEN) continue;
      const l = asLang(c.lang);
      const bubbles = list.slice(0, 10).map((p) => bubble(rOf[p.review_id], p, l, pName));
      const hasIssue = list.some((p) => p.kind === "issue");
      const msg = { type: "flex", altText: tr(hasIssue ? "iTitle" : "title", l), contents: bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles } };
      const res = await fetch("https://api.line.me/v2/bot/message/push", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + LINE_TOKEN },
        body: JSON.stringify({ to: c.line_user_id, messages: [msg] }),
      });
      if (!res.ok) { console.error("push failed", res.status, (await res.text()).slice(0, 200)); continue; }
      await db("review_praise?cleaner_id=eq." + cid + "&review_id=in." + inList(list.map((p) => p.review_id)), "PATCH", { notified_at: new Date().toISOString() });
      sent++;
    }

    // オーナー:新しく届いた清掃のレビューを1通にまとめる(担当がわからないものも含む)
    const fresh = voices.filter((v) => !v.owner_notified_at);
    let owner = 0;
    if (fresh.length) {
      const who = (id: number) => {
        const ps = praise.filter((p: { review_id: number }) => p.review_id === id);
        return ps.length ? "清掃 " + md(ps[0].job_date + "T03:00:00Z") + " " + ps.map((p: { cleaner_id: string }) => (cOf[p.cleaner_id]?.name ?? "") + "さん").join("・") : "担当不明";
      };
      const line = (v: Rev) => {
        const issue = v.kind === "issue";
        const txt = (issue ? [pick(v, "ja", "negative"), pick(v, "ja", "positive")] : [pick(v, "ja", "positive")]).filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 90);
        const priv = pick(v, "ja", "private_feedback").replace(/\s+/g, " ").slice(0, 60);
        return (issue ? "⚠ " : "👍 ") + md(v.submitted_at) + " " + (pName[v.property_id] ?? "") + "(" + who(v.id) + ")清潔さ " + cleanScore(v) + "\n " + whyText(v, v.kind ?? "praise", "ja") +
          (txt ? "\n 「" + txt + (txt.length >= 90 ? "…" : "") + "」" : "") + (priv ? "\n 非公開コメント:「" + priv + "」" : "");
      };
      const iss = fresh.filter((v) => v.kind === "issue"), good = fresh.filter((v) => v.kind !== "issue");
      const body = "【お客様の声・清掃(この1週間)】ご意見 " + iss.length + "件 / ほめ言葉 " + good.length + "件\n" +
        [...iss, ...good].slice(0, 15).map(line).join("\n") + (fresh.length > 15 ? "\nほか " + (fresh.length - 15) + "件" : "") +
        "\n清掃スケジュールの「お客様の声」で全件を見られます。";
      await db("cleaning_messages", "POST", { audience: "owner", kind: "review", body: body.slice(0, 4800) });
      for (let i = 0; i < fresh.length; i += 100) await db("reviews?id=in." + inList(fresh.slice(i, i + 100).map((v) => v.id)), "PATCH", { owner_notified_at: new Date().toISOString() });
      owner = fresh.length;
    }
    return json({ ok: true, added, translated, sent, owner });
  } catch (e) {
    console.error("review-praise", String(e));
    return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
  }
});

// テスト送信:オーナーの LINE に、清掃員に届くカード(日本語、ほめ言葉とご意見を1件ずつ)を送る。データは変更しない
// 呼び方:POST {"test":"owner"}
async function testToOwner() {
  const owners: Array<{ line_user_id: string | null }> = await db("owner_line?select=line_user_id");
  const to = owners.map((o) => o.line_user_id).filter(Boolean) as string[];
  if (!to.length || !LINE_TOKEN) return { ok: false, error: "no owner line" };
  const pr = await db("review_praise?select=review_id,job_date,kind&order=job_date.desc");
  const pick1 = (k: string) => pr.find((p: { kind: string }) => p.kind === k);
  const ps = [pick1("praise"), pick1("issue")].filter(Boolean);
  if (!ps.length) return { ok: false, error: "no attributed voices yet" };
  const rv: Rev[] = await db("reviews?id=in." + inList(ps.map((p: { review_id: number }) => p.review_id)) + "&select=id,property_id,channel,overall,scale,scores,tags,headline,positive,negative,private_feedback,language,tr,submitted_at,owner_notified_at");
  const props = await db("properties?select=id,name");
  const pName: Record<number, string> = Object.fromEntries(props.map((p: { id: number; name: string }) => [p.id, p.name]));
  const bubbles = ps.map((p: { review_id: number; job_date: string; kind: string }) => bubble(rv.find((v) => v.id === p.review_id)!, p, "ja", pName));
  // オーナー向けのまとめ(見本):本番と同じ書式
  const cl = await db("review_praise?review_id=in." + inList(ps.map((p: { review_id: number }) => p.review_id)) + "&select=review_id,job_date,cleaner_id");
  const cn = cl.length ? await db("cleaners?id=in." + inList([...new Set<string>(cl.map((c: { cleaner_id: string }) => c.cleaner_id))]) + "&select=id,name") : [];
  const nm = Object.fromEntries(cn.map((c: { id: string; name: string }) => [c.id, c.name]));
  const sum = ps.map((p: { review_id: number; kind: string }) => {
    const v = rv.find((x) => x.id === p.review_id)!, issue = p.kind === "issue";
    const who = cl.filter((c: { review_id: number }) => c.review_id === v.id);
    const txt = (issue ? [pick(v, "ja", "negative"), pick(v, "ja", "positive")] : [pick(v, "ja", "positive")]).filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 90);
    const priv = pick(v, "ja", "private_feedback").replace(/\s+/g, " ").slice(0, 60);
    return (issue ? "⚠ " : "👍 ") + md(v.submitted_at) + " " + (pName[v.property_id] ?? "") + "(" + (who.length ? "清掃 " + md(who[0].job_date + "T03:00:00Z") + " " + who.map((c: { cleaner_id: string }) => (nm[c.cleaner_id] ?? "") + "さん").join("・") : "担当不明") + ")清潔さ " + cleanScore(v) +
      "\n " + whyText(v, p.kind, "ja") + (txt ? "\n 「" + txt + (txt.length >= 90 ? "…" : "") + "」" : "") + (priv ? "\n 非公開コメント:「" + priv + "」" : "");
  });
  const iss = ps.filter((p: { kind: string }) => p.kind === "issue").length;
  const summary = "【テスト送信・オーナー向けまとめの見本】\n【お客様の声・清掃(この1週間)】ご意見 " + iss + "件 / ほめ言葉 " + (ps.length - iss) + "件\n" + sum.join("\n") + "\n清掃スケジュールの「お客様の声」で全件を見られます。";
  const msgs = [
    { type: "text", text: summary },
    { type: "text", text: "【テスト送信】清掃員には、次のようなカードが本人の言語で届きます(担当した清掃のレビューだけ。ホストへの非公開コメントは含みません)。左右にスワイプできます。" },
    { type: "flex", altText: "【テスト】お客様の声(清掃員向け)", contents: { type: "carousel", contents: bubbles } },
  ];
  const res = await fetch("https://api.line.me/v2/bot/message/multicast", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + LINE_TOKEN },
    body: JSON.stringify({ to, messages: msgs }),
  });
  return { ok: res.ok, status: res.status, sentTo: to.length, cards: bubbles.length, detail: res.ok ? null : (await res.text()).slice(0, 300) };
}

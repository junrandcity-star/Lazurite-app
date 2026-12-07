// 清掃へのほめ言葉を、その部屋を清掃した清掃員に届ける(毎日 10:05 JST に pg_cron から呼ぶ)
// 1. refresh_review_praise():清掃をほめるレビューを、そのお客様が泊まる前に清掃した清掃員にひも付ける
// 2. 清掃員の言語に Google 翻訳(Secrets: GOOGLE_TRANSLATE_KEY)して reviews.tr に保存(清掃員アプリで表示)
// 3. まだ知らせていないものを、清掃員ごとに LINE で1通にまとめて送る(Secrets: LINE_CHANNEL_ACCESS_TOKEN, LIFF_URL)
// 清掃員に送るのは、点数・清掃のよかった点のタグ・レビューの本文(良かった点)だけ。ゲストの名前は持っていない。
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const GKEY = Deno.env.get("GOOGLE_TRANSLATE_KEY") ?? "";
const LINE_TOKEN = Deno.env.get("LINE_CHANNEL_ACCESS_TOKEN") ?? "";
const LIFF_URL = Deno.env.get("LIFF_URL") ?? "https://liff.line.me/2012785420-TTEQZ4p7";
type Lang = "ja" | "en" | "th" | "ne" | "vi";
const LANGS: Lang[] = ["ja", "en", "th", "ne", "vi"];
const asLang = (l: unknown): Lang => (LANGS.includes(l as Lang) ? (l as Lang) : "ja");
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

const T: Record<string, Record<Lang, string>> = {
  title: { ja: "お客様からのほめ言葉", en: "Praise from a guest", th: "คำชมจากแขก", ne: "पाहुनाबाट प्रशंसा", vi: "Lời khen từ khách" },
  lead: { ja: "{d}にあなたが清掃した{p}のお客様が、清掃をほめてくれました。", en: "A guest at {p}, which you cleaned on {d}, praised the cleaning.", th: "แขกที่ {p} ซึ่งคุณทำความสะอาดเมื่อ {d} ชมเรื่องความสะอาด", ne: "तपाईंले {d} मा सफा गर्नुभएको {p} का पाहुनाले सरसफाइको प्रशंसा गर्नुभयो।", vi: "Khách ở {p} (bạn dọn ngày {d}) đã khen việc dọn dẹp." },
  thanks: { ja: "いつもありがとうございます!", en: "Thank you for your great work!", th: "ขอบคุณสำหรับงานที่ยอดเยี่ยม!", ne: "उत्कृष्ट कामका लागि धन्यवाद!", vi: "Cảm ơn bạn vì công việc tuyệt vời!" },
  btn: { ja: "お客様の声を見る", en: "See guest reviews", th: "ดูรีวิวจากแขก", ne: "समीक्षा हेर्नुहोस्", vi: "Xem đánh giá" },
  clean: { ja: "清潔さ", en: "Cleanliness", th: "ความสะอาด", ne: "सफाइ", vi: "Độ sạch" },
};
const tr = (k: string, l: Lang, v: Record<string, string> = {}) => T[k][l].replace(/\{(\w+)\}/g, (_, x) => v[x] ?? "");
const dateLabel = (ymd: string, l: Lang) => new Date(ymd + "T12:00:00+09:00").toLocaleDateString({ ja: "ja-JP", en: "en-US", th: "th-TH-u-ca-gregory", ne: "ne-NP-u-nu-latn", vi: "vi-VN" }[l], { month: "numeric", day: "numeric", timeZone: "Asia/Tokyo" });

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

Deno.serve(async (_req) => {
  try {
    const r = await fetch(SB_URL + "/rest/v1/rpc/refresh_review_praise", { method: "POST", headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" }, body: "{}" });
    const added = r.ok ? await r.json() : null;

    const praise = await db("review_praise?select=review_id,cleaner_id,job_date,notified_at,silent&order=created_at.asc");
    if (!praise.length) return json({ ok: true, added, translated: 0, sent: 0 });
    const cleaners = await db("cleaners?id=in." + inList([...new Set<string>(praise.map((p: { cleaner_id: string }) => p.cleaner_id))]) + "&select=id,lang,line_user_id,active");
    const cOf = Object.fromEntries(cleaners.map((c: { id: string }) => [c.id, c]));
    const reviews = await db("reviews?id=in." + inList([...new Set<number>(praise.map((p: { review_id: number }) => p.review_id))]) + "&select=id,property_id,channel,overall,scale,scores,headline,positive,tr");
    const rOf = Object.fromEntries(reviews.map((v: { id: number }) => [v.id, v]));

    // 翻訳:清掃員の言語ごとに、まだ訳していないレビューをまとめて訳す
    let translated = 0;
    if (GKEY) {
      const need: Record<string, Set<number>> = {};
      for (const p of praise) {
        const c = cOf[p.cleaner_id], v = rOf[p.review_id]; if (!c || !v) continue;
        const l = asLang(c.lang); if (v.tr?.[l]) continue;
        (need[l] ??= new Set()).add(v.id);
      }
      for (const [l, ids] of Object.entries(need)) {
        const list = [...ids].slice(0, 50).map((id) => rOf[id]);
        const texts = list.flatMap((v) => [v.headline ?? "", v.positive ?? ""]);
        const out = texts.some(Boolean) ? await translate(texts, l as Lang) : texts;
        for (let i = 0; i < list.length; i++) {
          const v = list[i];
          v.tr = { ...(v.tr ?? {}), [l]: { headline: v.headline ? out[i * 2] : null, positive: v.positive ? out[i * 2 + 1] : null } };
          await db("reviews?id=eq." + v.id, "PATCH", { tr: v.tr });
          translated++;
        }
      }
    }

    // LINE:まだ知らせていないものを清掃員ごとに1通(カルーセル、最大10件)
    let sent = 0;
    const props = await db("properties?select=id,name");
    const pName = Object.fromEntries(props.map((p: { id: number; name: string }) => [p.id, p.name]));
    const byCleaner: Record<string, typeof praise> = {};
    for (const p of praise) if (!p.notified_at && !p.silent) (byCleaner[p.cleaner_id] ??= []).push(p);
    for (const [cid, list] of Object.entries(byCleaner)) {
      const c = cOf[cid]; if (!c?.active || !c.line_user_id || !LINE_TOKEN) continue;
      const l = asLang(c.lang);
      const bubbles = list.slice(0, 10).map((p: { review_id: number; job_date: string }) => {
        const v = rOf[p.review_id]; const t = v.tr?.[l];
        const text = String(t?.positive ?? v.positive ?? "").slice(0, 300);
        const score = v.scale === 5 ? "★".repeat(Math.round(Number(v.overall))) : v.overall + " / 10";
        const cleanS = (v.channel === "airbnb" ? v.scores?.cleanliness : v.scores?.clean) + (v.scale === 5 ? " / 5" : " / 10");
        return {
          type: "bubble",
          body: { type: "box", layout: "vertical", spacing: "sm", contents: [
            { type: "text", text: tr("title", l), weight: "bold", size: "md", color: "#a06a00", wrap: true },
            { type: "text", text: tr("lead", l, { d: dateLabel(p.job_date, l), p: pName[v.property_id] ?? "" }), size: "sm", wrap: true, color: "#18202c" },
            { type: "text", text: score + "  " + tr("clean", l) + " " + cleanS, size: "sm", color: "#d99a00", weight: "bold" },
            ...(text ? [{ type: "text", text: "“" + text + "”", size: "sm", wrap: true, color: "#5b6676" }] : []),
            { type: "text", text: tr("thanks", l), size: "sm", wrap: true, color: "#18202c", weight: "bold" },
          ] },
          footer: { type: "box", layout: "vertical", contents: [
            { type: "button", style: "primary", height: "sm", color: "#1d4f91", action: { type: "uri", label: tr("btn", l), uri: LIFF_URL + "?tab=voice" } },
          ] },
        };
      });
      const msg = { type: "flex", altText: tr("title", l), contents: bubbles.length === 1 ? bubbles[0] : { type: "carousel", contents: bubbles } };
      const res = await fetch("https://api.line.me/v2/bot/message/push", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + LINE_TOKEN },
        body: JSON.stringify({ to: c.line_user_id, messages: [msg] }),
      });
      if (!res.ok) { console.error("push failed", res.status, (await res.text()).slice(0, 200)); continue; }
      await db("review_praise?cleaner_id=eq." + cid + "&review_id=in." + inList(list.map((p: { review_id: number }) => p.review_id)), "PATCH", { notified_at: new Date().toISOString() });
      sent++;
    }
    return json({ ok: true, added, translated, sent });
  } catch (e) {
    console.error("review-praise", String(e));
    return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
  }
});

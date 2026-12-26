// LINE のメニュー(リッチメニュー)の設定(試験・本番とも同じコード。SUPABASE_URL で見分ける)
// - action "richmenu":5言語のメニューを作り直す。画像は GitHub Pages の img/richmenu-{lang}.png(試験は test/img/)。
//   日本語を全員の既定にし、メニューの ID を line_richmenus に記録する
// - action "link":清掃員1人に、その人の言語のメニューを付ける(連携したとき・言語を変えたときにデータベースから呼ばれる)
// - action "link_all":連携済みの清掃員とオーナー全員に付け直す
// - action "owner_menu":オーナー用のメニュー(清掃スケジュール・運営ボード・レビュー分析。オーナーが清掃員も兼ねるときは「清掃員の画面」も)を
//   作り直し、オーナー全員に付ける。管理画面はふだん使うブラウザで開く(openExternalBrowser=1)
// - action "link_line":LINE の利用者1人に、その人に合うメニューを付ける(オーナーの LINE 連携が変わったときにデータベースから呼ばれる)
// 呼び出しの確認は合言葉(cleaning_dispatch.key)。verify_jwt は false
import { db, LINE_TOKEN } from "../_shared/line.ts";

// the test project uses the test page and pictures; production uses the pages at the top of the site
const IS_TEST = (Deno.env.get("SUPABASE_URL") ?? "").includes("rthvrsyawbmetkrvcazi");
const LIFF_URL = Deno.env.get("LIFF_URL") ?? Deno.env.get("STAFF_LIFF_URL") ?? "https://liff.line.me/2012785420-TTEQZ4p7";
const IMG_BASE = Deno.env.get("RICHMENU_IMG_BASE") ?? "https://junrandcity-star.github.io/Lazurite-app/" + (IS_TEST ? "test/img/" : "img/");
const LANGS = ["ja", "en", "th", "ne", "vi"];
const BAR: Record<string, string> = { ja: "メニュー", en: "Menu", th: "เมนู", ne: "मेनु", vi: "Menu" };
const TABS = ["today", "jobs", "guide", "pay"];
const SITE = "https://junrandcity-star.github.io/Lazurite-app/" + (IS_TEST ? "test/" : "");
const OWNER_PAGES = ["cleaning.html", "index.html", "reviews.html"].map((p) => SITE + p + "?openExternalBrowser=1");

async function line(method: string, url: string, body?: BodyInit, type = "application/json") {
  const r = await fetch(url, { method, headers: { Authorization: "Bearer " + LINE_TOKEN, ...(body ? { "Content-Type": type } : {}) }, body });
  if (!r.ok) throw new Error(method + " " + url.replace(/^https:\/\/[^/]+/, "") + " " + r.status + " " + (await r.text()).slice(0, 200));
  const t = await r.text();
  return t ? JSON.parse(t) : {};
}

async function makeMenus() {
  const old = (await db("line_richmenus?select=lang,richmenu_id")).filter((o: { lang: string }) => LANGS.includes(o.lang));
  const made: Record<string, string> = {};
  for (const lang of LANGS) {
    const w = 625;
    const menu = {
      size: { width: 2500, height: 843 }, selected: true, name: "staff-" + lang, chatBarText: BAR[lang],
      areas: TABS.map((tab, i) => ({ bounds: { x: i * w, y: 0, width: w, height: 843 }, action: { type: "uri", uri: LIFF_URL + "?tab=" + tab } })),
    };
    const { richMenuId } = await line("POST", "https://api.line.me/v2/bot/richmenu", JSON.stringify(menu));
    const img = await fetch(IMG_BASE + "richmenu-" + lang + ".png");
    if (!img.ok) throw new Error("image " + lang + " " + img.status);
    await line("POST", "https://api-data.line.me/v2/bot/richmenu/" + richMenuId + "/content", new Uint8Array(await img.arrayBuffer()), "image/png");
    made[lang] = richMenuId;
  }
  await line("POST", "https://api.line.me/v2/bot/user/all/richmenu/" + made.ja); // default for everyone (owners, people not linked yet)
  for (const lang of LANGS) {
    await db("line_richmenus?lang=eq." + lang, "DELETE");
    await db("line_richmenus", "POST", { lang, richmenu_id: made[lang] });
  }
  await linkAll();
  for (const o of old) await line("DELETE", "https://api.line.me/v2/bot/richmenu/" + o.richmenu_id).catch((e) => console.error(String(e)));
  return made;
}

// owners: 3 buttons to the owner pages; an owner who also cleans gets a 4th button to the cleaner screen
async function makeOwnerMenus() {
  const old = await db("line_richmenus?lang=in.(owner,owner_staff)&select=lang,richmenu_id");
  const made: Record<string, string> = {};
  for (const [key, img, uris] of [["owner", "owner", OWNER_PAGES], ["owner_staff", "owner-staff", [...OWNER_PAGES, LIFF_URL + "?tab=today"]]] as const) {
    const w = Math.floor(2500 / uris.length);
    const menu = {
      size: { width: 2500, height: 843 }, selected: true, name: key, chatBarText: "メニュー",
      areas: uris.map((uri, i) => ({ bounds: { x: i * w, y: 0, width: i === uris.length - 1 ? 2500 - i * w : w, height: 843 }, action: { type: "uri", uri } })),
    };
    const { richMenuId } = await line("POST", "https://api.line.me/v2/bot/richmenu", JSON.stringify(menu));
    const pic = await fetch(IMG_BASE + "richmenu-" + img + ".png");
    if (!pic.ok) throw new Error("image " + img + " " + pic.status);
    await line("POST", "https://api-data.line.me/v2/bot/richmenu/" + richMenuId + "/content", new Uint8Array(await pic.arrayBuffer()), "image/png");
    made[key] = richMenuId;
  }
  for (const key of Object.keys(made)) {
    await db("line_richmenus?lang=eq." + key, "DELETE");
    await db("line_richmenus", "POST", { lang: key, richmenu_id: made[key] });
  }
  const owners = await db("owner_line?line_user_id=not.is.null&select=line_user_id");
  const linked: Record<string, string> = {};
  for (const o of owners) linked[o.line_user_id.slice(0, 6) + "…"] = await linkUser(o.line_user_id).catch((e) => String(e));
  for (const o of old) await line("DELETE", "https://api.line.me/v2/bot/richmenu/" + o.richmenu_id).catch((e) => console.error(String(e)));
  return { made, linked };
}

// the right menu for one LINE user: owner (or owner who cleans) → owner menu; cleaner → their language; otherwise the default
async function linkUser(lineUserId: string) {
  const u = encodeURIComponent(lineUserId);
  const [owner, cl] = await Promise.all([
    db("owner_line?line_user_id=eq." + u + "&select=user_id"),
    db("cleaners?line_user_id=eq." + u + "&select=lang,active"),
  ]);
  const key = owner.length ? (cl.length ? "owner_staff" : "owner") : cl.length ? (LANGS.includes(cl[0].lang) ? cl[0].lang : "ja") : null;
  if (!key) { await line("DELETE", "https://api.line.me/v2/bot/user/" + u + "/richmenu").catch(() => {}); return "default"; }
  let m = await db("line_richmenus?lang=eq." + key + "&select=richmenu_id");
  if (!m.length && key.startsWith("owner")) m = await db("line_richmenus?lang=eq.ja&select=richmenu_id"); // owner menu not made yet
  if (!m.length) return "no_menu";
  await line("POST", "https://api.line.me/v2/bot/user/" + u + "/richmenu/" + m[0].richmenu_id);
  return "linked:" + key;
}
async function linkOne(cleanerId: string) {
  const c = await db("cleaners?id=eq." + cleanerId + "&select=line_user_id");
  if (!c.length || !c[0].line_user_id) return "no_line";
  return await linkUser(c[0].line_user_id);
}
async function linkAll() {
  const [cs, os] = await Promise.all([db("cleaners?line_user_id=not.is.null&select=line_user_id"), db("owner_line?line_user_id=not.is.null&select=line_user_id")]);
  const ids = [...new Set<string>([...cs, ...os].map((x: { line_user_id: string }) => x.line_user_id))];
  const out: Record<string, string> = {};
  for (const id of ids) out[id.slice(0, 6) + "…"] = await linkUser(id).catch((e) => String(e));
  return out;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("ok");
  const key = req.headers.get("x-dispatch-key") ?? "";
  const d = await db("cleaning_dispatch?id=eq.1&select=key");
  if (!key || !d.length || d[0].key !== key) return new Response("forbidden", { status: 403 });
  let b: Record<string, string> = {};
  try { b = await req.json(); } catch (_) { /* empty body */ }
  try {
    let result: unknown;
    if (b.action === "richmenu") result = await makeMenus();
    else if (b.action === "link" && b.cleaner_id) result = await linkOne(b.cleaner_id);
    else if (b.action === "link_all") result = await linkAll();
    else if (b.action === "owner_menu") result = await makeOwnerMenus();
    else if (b.action === "link_line" && b.line_user_id) result = await linkUser(b.line_user_id);
    else return new Response(JSON.stringify({ error: "unknown_action" }), { status: 400 });
    return new Response(JSON.stringify({ ok: true, result }), { headers: { "Content-Type": "application/json" } });
  } catch (e) {
    console.error("line-setup", b.action, String(e));
    return new Response(JSON.stringify({ ok: false, error: String(e).slice(0, 300) }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});

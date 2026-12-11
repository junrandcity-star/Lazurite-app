// 清掃のお客様の声が「なぜ清掃員に届いたか」(判定理由)を各言語の文章にする
// review-praise(LINE)と staff-api(清掃員アプリ)で共通に使う
export type WLang = "ja" | "en" | "th" | "ne" | "vi";
export const CLEAN_TAGS = ["SPOTLESS_FURNITURE_AND_LINENS", "SQUEAKY_CLEAN_BATHROOM", "FREE_OF_CLUTTER", "PRISTINE_KITCHEN"];
export const ISSUE_TAGS = ["DIRTY_OR_DUSTY", "NOTICEABLE_SMELL", "TRASH_LEFT_BEHIND", "STAINS", "CLEANLINESS_OTHER"];

const TAG: Record<string, Record<WLang, string>> = {
  SPOTLESS_FURNITURE_AND_LINENS: { ja: "家具・リネンが清潔", en: "Spotless furniture & linens", th: "เฟอร์นิเจอร์และผ้าปูสะอาด", ne: "फर्निचर र तन्ना सफा", vi: "Đồ nội thất và ga giường sạch" },
  SQUEAKY_CLEAN_BATHROOM: { ja: "浴室がピカピカ", en: "Squeaky-clean bathroom", th: "ห้องน้ำสะอาดเอี่ยม", ne: "बाथरुम चम्किलो सफा", vi: "Phòng tắm sạch bóng" },
  FREE_OF_CLUTTER: { ja: "散らかっていない", en: "Free of clutter", th: "เป็นระเบียบ ไม่รก", ne: "अव्यवस्थित छैन", vi: "Gọn gàng" },
  PRISTINE_KITCHEN: { ja: "キッチンがきれい", en: "Pristine kitchen", th: "ห้องครัวสะอาด", ne: "भान्सा सफा", vi: "Bếp sạch sẽ" },
  DIRTY_OR_DUSTY: { ja: "汚れ・ほこり", en: "Dirty or dusty", th: "สกปรกหรือมีฝุ่น", ne: "फोहोर वा धुलो", vi: "Bẩn hoặc bụi" },
  NOTICEABLE_SMELL: { ja: "におい", en: "Noticeable smell", th: "มีกลิ่น", ne: "गन्ध", vi: "Có mùi" },
  TRASH_LEFT_BEHIND: { ja: "ごみが残っていた", en: "Trash left behind", th: "มีขยะเหลือ", ne: "फोहोर छोडिएको", vi: "Còn rác" },
  STAINS: { ja: "しみ・汚れ", en: "Stains", th: "มีคราบ", ne: "दाग", vi: "Vết bẩn" },
  CLEANLINESS_OTHER: { ja: "清潔さ(その他)", en: "Cleanliness (other)", th: "ความสะอาด (อื่นๆ)", ne: "सफाइ (अन्य)", vi: "Độ sạch (khác)" },
};
const W: Record<string, Record<WLang, string>> = {
  label: { ja: "届いた理由", en: "Why you got this", th: "เหตุผลที่ได้รับ", ne: "यो किन आयो", vi: "Lý do bạn nhận được" },
  praiseA: {
    ja: "総合★5・清潔さ5点で、清掃に関する良かった点「{tags}」が付きました。",
    en: "Overall 5 stars, cleanliness 5/5, and the guest chose cleaning highlights: {tags}.",
    th: "คะแนนรวม 5 ดาว ความสะอาด 5/5 และแขกเลือกจุดเด่นด้านความสะอาด: {tags}",
    ne: "समग्र ५ तारा, सफाइ ५/५, र पाहुनाले सफाइका राम्रा कुरा छाने: {tags}।",
    vi: "Tổng thể 5 sao, độ sạch 5/5, và khách đã chọn điểm tốt về dọn dẹp: {tags}.",
  },
  praiseB: {
    ja: "清潔さ{c}点・総合{o}点(清潔さ9点以上・総合8点以上)を獲得しました。",
    en: "Cleanliness {c}/10 and overall {o}/10 (cleanliness 9+ and overall 8+).",
    th: "ความสะอาด {c}/10 และคะแนนรวม {o}/10 (ความสะอาด 9 ขึ้นไป และรวม 8 ขึ้นไป)",
    ne: "सफाइ {c}/10 र समग्र {o}/10 (सफाइ ९ वा बढी र समग्र ८ वा बढी)।",
    vi: "Độ sạch {c}/10 và tổng thể {o}/10 (độ sạch từ 9 và tổng thể từ 8).",
  },
  issueAT: {
    ja: "清潔さ{c}点(5点満点)で、清掃に関する気になる点「{tags}」が付きました。",
    en: "Cleanliness {c}/5, and the guest chose cleaning issues: {tags}.",
    th: "ความสะอาด {c}/5 และแขกเลือกปัญหาด้านความสะอาด: {tags}",
    ne: "सफाइ {c}/5, र पाहुनाले सफाइका समस्या छाने: {tags}।",
    vi: "Độ sạch {c}/5, và khách đã chọn vấn đề về dọn dẹp: {tags}.",
  },
  issueA: {
    ja: "清潔さが{c}点(5点満点中4点以下)でした。",
    en: "Cleanliness was {c}/5 (4 or lower).",
    th: "ความสะอาดได้ {c}/5 (4 หรือต่ำกว่า)",
    ne: "सफाइ {c}/5 थियो (४ वा कम)।",
    vi: "Độ sạch là {c}/5 (từ 4 trở xuống).",
  },
  issueB: {
    ja: "清潔さが{c}点(10点満点中7点以下)でした。",
    en: "Cleanliness was {c}/10 (7 or lower).",
    th: "ความสะอาดได้ {c}/10 (7 หรือต่ำกว่า)",
    ne: "सफाइ {c}/10 थियो (७ वा कम)।",
    vi: "Độ sạch là {c}/10 (từ 7 trở xuống).",
  },
};
type R = { channel: string; overall: number | string; scores: Record<string, unknown> | null; tags: unknown };
export const whyLabel = (l: WLang) => W.label[l];
export function whyText(v: R, kind: string, l: WLang): string {
  const issue = kind === "issue";
  const tagText = JSON.stringify(v.tags ?? {});
  const tags = (issue ? ISSUE_TAGS : CLEAN_TAGS).filter((k) => tagText.includes(k));
  const sep = l === "ja" ? "」「" : ", ";
  const tagStr = tags.map((k) => TAG[k][l]).join(sep);
  const c = String((v.channel === "airbnb" ? v.scores?.cleanliness : v.scores?.clean) ?? "-");
  const key = v.channel === "airbnb" ? (issue ? (tags.length ? "issueAT" : "issueA") : "praiseA") : (issue ? "issueB" : "praiseB");
  return W[key][l].replace("{tags}", tagStr).replace("{c}", c).replace("{o}", String(v.overall));
}

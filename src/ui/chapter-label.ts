import { getUiLanguage } from "./i18n.js";

/** Titres hors numérotation, absents des données traduites. */
const SPECIAL: Record<string, { fr: string; en: string }> = {
  "誰も眠ったりはしていいけど笑ってはいけない久遠寺邸": {
    fr: "Au manoir Kuonji, on peut dormir mais pas rire",
    en: "At the Kuonji mansion, you may sleep but not laugh",
  },
};

/** Traduit les titres japonais du scénario (`第5章・前半`) dans la langue de l'interface. */
export function chapterLabel(label: string): string {
  const lang = getUiLanguage();
  if (lang === "ja") return label;
  const special = SPECIAL[label];
  if (special) return special[lang === "fr" ? "fr" : "en"];
  const match = /^第([\d.]+)章(・前半|・後半)?( \(.+\))?$/.exec(label);
  if (!match) return label;
  const [, num, half, suffix = ""] = match;
  const fr = lang === "fr";
  const part = !half ? "" : half === "・前半" ? (fr ? " — partie 1" : " — part 1") : fr ? " — partie 2" : " — part 2";
  return `${fr ? "Chapitre" : "Chapter"} ${num}${part}${suffix}`;
}

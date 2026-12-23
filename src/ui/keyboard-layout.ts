/**
 * Disposition du clavier et système, pour le dessin de l'écran Commandes.
 *
 * Trois sources, de la moins à la plus fiable : la langue du navigateur, les frappes observées (`code`
 * physique et caractère produit), puis `navigator.keyboard.getLayoutMap()` (Chromium seulement).
 */
export type LayoutFamily = "qwerty" | "azerty" | "qwertz";

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const PUNCTUATION = [
  "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash",
  "Semicolon", "Quote", "IntlBackslash", "Comma", "Period", "Slash",
];

const QWERTY: Record<string, string> = {
  ...Object.fromEntries(LETTERS.map((l) => [`Key${l}`, l.toLowerCase()])),
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", IntlBackslash: "<", Comma: ",", Period: ".", Slash: "/",
};

const FALLBACKS: Record<LayoutFamily, Record<string, string>> = {
  qwerty: QWERTY,
  azerty: {
    ...QWERTY,
    KeyQ: "a", KeyW: "z", KeyA: "q", KeyZ: "w", KeyM: ",", Semicolon: "m",
    Backquote: "²", Minus: ")", BracketLeft: "^", BracketRight: "$", Backslash: "*",
    Quote: "ù", Comma: ";", Period: ":", Slash: "!",
  },
  qwertz: {
    ...QWERTY,
    KeyY: "z", KeyZ: "y", Backquote: "^", Minus: "ß", Equal: "´", BracketLeft: "ü", BracketRight: "+",
    Backslash: "#", Semicolon: "ö", Quote: "ä", Slash: "-",
  },
};

type LayoutMap = { get(code: string): string | undefined };
type KeyboardNavigator = Navigator & { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } };

const observed = new Map<string, string>();
const listeners = new Set<() => void>();
let requested = false;

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function observe(code: string, char: string): void {
  if (!(code in QWERTY) || char.length !== 1 || observed.get(code) === char.toLowerCase()) return;
  observed.set(code, char.toLowerCase());
  notify();
}

/** Interroge le navigateur une fois, puis apprend des frappes sans modificateur. */
function detect(): void {
  if (requested || typeof window === "undefined") return;
  requested = true;
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    observe(e.code, e.key);
  }, { capture: true, passive: true });
  void (navigator as KeyboardNavigator).keyboard
    ?.getLayoutMap?.()
    .then((map) => {
      for (const code of [...LETTERS.map((l) => `Key${l}`), ...PUNCTUATION]) {
        const char = map.get(code);
        if (char) observed.set(code, char.toLowerCase());
      }
      notify();
    })
    .catch(() => undefined); // Refusé (iframe) : repli.
}

function family(): LayoutFamily {
  const q = observed.get("KeyQ");
  const w = observed.get("KeyW");
  const y = observed.get("KeyY");
  if (q === "a" || w === "z") return "azerty";
  if (y === "z") return "qwertz";
  if (q || w || y) return "qwerty";
  const language = (typeof navigator === "undefined" ? "" : navigator.language).toLowerCase();
  // La Belgique est en AZERTY, le Québec et la Suisse romande ne le sont pas.
  if (language === "fr" || language === "fr-fr" || language.endsWith("-be")) return "azerty";
  if (language.startsWith("de") || language === "fr-ch") return "qwertz";
  return "qwerty";
}

export function keyboardLayout(): { family: LayoutFamily; char: (code: string) => string } {
  detect();
  const kind = family();
  return { family: kind, char: (code) => observed.get(code) ?? FALLBACKS[kind][code] ?? "" };
}

/** Prévient quand la disposition connue change ; renvoie le désabonnement. */
export function onKeyboardLayout(listener: () => void): () => void {
  detect();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isApplePlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

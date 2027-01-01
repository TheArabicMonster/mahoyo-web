import type { Page } from "playwright";
import type { ChainChapter, StoryChain } from "../src/core/story-chain.js";

type CaptureOptions = {
  chapter: ChainChapter;
  next?: StoryChain["next"];
  language: string;
  instantText: boolean;
  stopAnimations: boolean;
};

export async function prepareCapture(page: Page, options: CaptureOptions): Promise<void> {
  const { chapter, next = {}, language, instantText, stopAnimations } = options;
  const settings = {
    language,
    skipUnread: true,
    display: {
      textSpeedUnread: instantText ? 0 : 30,
      textSpeedRead: 0,
      instantUnreadPage: instantText,
      instantReadPage: true,
      ...(!stopAnimations && { fastForwardScope: "all" }),
      stopAnimations,
      reduceMotion: false,
    },
    audio: { muted: true },
  };

  await page.addInitScript((serialized) => {
    try {
      sessionStorage.setItem("mahoyo-review-help-seen", "1");
      localStorage.setItem("mahoyo.settings", serialized);
    } catch {
      // Les cadres sans origine peuvent interdire le stockage.
      console.warn("Stockage indisponible, réglages de capture ignorés.");
    }
  }, JSON.stringify(settings));

  const chain: StoryChain = { version: 1, first: chapter.file, next, chapters: [chapter] };
  await page.route("**/story-chain.json", (route) => route.fulfill({ json: chain }));
}

// La page peut changer entre la lecture de son état et l'action Playwright.
// La boucle relit l'état au tour suivant, jusqu'à sa limite de temps.
export function captureInputWarning(script: string): (error: unknown) => void {
  let reported = false;
  return (error) => {
    if (reported) return;
    reported = true;
    console.warn(`[${script}] Première interaction Playwright échouée`, error);
  };
}

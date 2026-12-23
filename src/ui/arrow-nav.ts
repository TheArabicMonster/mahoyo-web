/**
 * Navigation spatiale aux flèches : va au contrôle le plus proche dans la direction demandée.
 * Les contrôles qui consomment eux-mêmes une flèche (onglets, curseurs) gardent la main.
 */
const FOCUSABLE = "button:not([tabindex='-1']), select, input, [tabindex='0']";

type Box = { el: HTMLElement; x: number; y: number; top: number; bottom: number };

function box(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  return { el, x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom };
}

/** Voisin de `current` ; `null` s'il n'y en a pas dans cette direction. */
export function neighbour(root: HTMLElement, current: HTMLElement, key: string): HTMLElement | null {
  const from = box(current);
  const vertical = key === "ArrowUp" || key === "ArrowDown";
  const sign = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  let best: HTMLElement | null = null;
  let score = Infinity;
  for (const el of root.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (el === current || el.matches(":disabled") || el.closest("[hidden]")) continue;
    if (el instanceof HTMLInputElement && el.type === "radio" && !el.checked) continue;
    const to = box(el);
    const sameRow = to.y > from.top && to.y < from.bottom;
    const ahead = ((vertical ? to.y - from.y : to.x - from.x) * sign) > 1;
    if (!ahead || vertical === sameRow) continue;
    // Vertical : d'abord la ligne la plus proche, puis la colonne la mieux alignée.
    const value = vertical ? Math.abs(to.y - from.y) + Math.abs(to.x - from.x) * 0.5 : Math.abs(to.x - from.x);
    if (value < score) {
      score = value;
      best = el;
    }
  }
  return best;
}

export function bindArrowNavigation(root: HTMLElement, enabled: () => boolean): void {
  root.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.key.startsWith("Arrow")) return;
    const current = e.target;
    if (!(current instanceof HTMLElement) || !enabled()) return;
    // Raccourci en cours de capture : la flèche est la touche à affecter, elle doit atteindre `document`.
    if (root.querySelector(".capturing")) return;
    // Un curseur change de valeur avec les quatre flèches (comportement natif) ; Tab en sort.
    if (current instanceof HTMLInputElement && current.type === "range") return;
    const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const ownsHorizontal =
      current instanceof HTMLSelectElement || (current instanceof HTMLInputElement && current.type !== "checkbox");
    if (horizontal && ownsHorizontal) return;
    const next = neighbour(root, current, e.key);
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    next.focus();
  });
}

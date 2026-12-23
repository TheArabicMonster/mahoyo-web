/**
 * Planificateur de timeline ancré sur une horloge monotone (#158).
 *
 * L'ancienne implémentation armait un `setTimeout(entry.at)` par entrée : chaque minuteur
 * dérivait indépendamment (rafraîchissement en arrière-plan, boucle d'événements chargée,
 * application asynchrone d'une entrée précédente) et la fin pouvait tomber avant la dernière
 * entrée. Ici, un seul minuteur est ré-armé à chaque tick sur le temps réellement écoulé depuis
 * un instant de départ unique (`now()` monotone, ex. `performance.now()`) : aucune dérive ne
 * s'accumule, et les entrées en retard sont rattrapées dans l'ordre du calendrier, avant la fin.
 */

export type TimelineClockEntry = { at: number };

export type TimelineClockOptions = {
  /** Horloge monotone en ms (`performance.now()` par défaut). */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Appelé pour chaque entrée due, dans l'ordre du calendrier ; `lateness` = retard en ms (>= 0). */
  onEntry: (index: number, lateness: number) => void;
  /** Appelé une fois, quand `duration` est écoulée et toutes les entrées appliquées. */
  onEnd: () => void;
};

export type TimelineClockHandle = {
  /** Arrête le planificateur sans appeler `onEnd`. */
  cancel: () => void;
};

/**
 * Démarre la lecture d'un calendrier. Les entrées doivent être triées par `at` croissant.
 * Les entrées dont `at >= duration` sont appliquées avant `onEnd` (jamais perdues).
 */
export function runTimelineClock(
  entries: readonly TimelineClockEntry[],
  duration: number,
  options: TimelineClockOptions,
): TimelineClockHandle {
  const now = options.now ?? (() => performance.now());
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const start = now();
  let next = 0;
  let handle: unknown = null;
  let stopped = false;

  const tick = (): void => {
    handle = null;
    if (stopped) return;
    const elapsed = now() - start;
    while (next < entries.length && (entries[next]!.at <= elapsed || elapsed >= duration)) {
      const index = next++;
      options.onEntry(index, Math.max(0, elapsed - entries[index]!.at));
      if (stopped) return;
    }
    // Passé `duration`, les entrées restantes ont été rattrapées ci-dessus : on termine.
    const target = next < entries.length ? Math.min(entries[next]!.at, duration) : duration;
    if (next >= entries.length && elapsed >= duration) {
      stopped = true;
      options.onEnd();
      return;
    }
    const wait = Math.max(0, target - elapsed);
    handle = setTimer(tick, wait);
  };

  // Premier tick synchrone : les entrées à `at = 0` s'appliquent sans attendre un tour de boucle.
  tick();

  return {
    cancel: () => {
      stopped = true;
      if (handle !== null) clearTimer(handle);
      handle = null;
    },
  };
}

/**
 * Horloge calée sur la musique (#425) : retire à `now` le retard de démarrage du son, mesuré une
 * seule fois. Sans mesure (pas de musique, lecture refusée), l'horloge reste inchangée.
 */
export function audioAlignedNow(lagMs: () => number | null, now: () => number = () => performance.now()): () => number {
  let lag: number | null = null;
  return () => {
    lag ??= lagMs();
    return now() - (lag ?? 0);
  };
}

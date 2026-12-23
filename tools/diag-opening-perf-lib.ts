/** Statistiques pures de la passe de fluidité `diag:opening --perf` (#421). */

export type Percentiles = { count: number; p50: number | null; p95: number | null; p99: number | null; max: number | null };

export function percentiles(values: readonly number[]): Percentiles {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number): number | null =>
    sorted.length === 0 ? null : Math.round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]! * 100) / 100;
  return { count: sorted.length, p50: at(50), p95: at(95), p99: at(99), max: at(100) };
}

/** Intervalles rAF → images longues (> 33 ms) et part d'images perdues à `refreshMs` par image. */
export function frameStats(intervals: readonly number[], refreshMs = 1000 / 60): Percentiles & { over33: number; droppedPct: number } {
  let shown = 0;
  let dropped = 0;
  for (const interval of intervals) {
    shown += 1;
    dropped += Math.max(0, Math.round(interval / refreshMs) - 1);
  }
  return {
    ...percentiles(intervals),
    over33: intervals.filter((interval) => interval > 33).length,
    droppedPct: shown + dropped === 0 ? 0 : Math.round((dropped / (shown + dropped)) * 10000) / 100,
  };
}

export type TraceEvent = { name?: string; ph?: string; dur?: number };

const TRACE_NAMES = ["Layout", "UpdateLayoutTree", "Paint", "RasterTask", "Decode Image", "Decode LazyPixelRef"];

/** Nombre et durée cumulée (ms) des événements de rendu d'une trace Chrome. */
export function traceStats(events: readonly TraceEvent[]): Record<string, { count: number; ms: number }> {
  const stats: Record<string, { count: number; ms: number }> = {};
  for (const event of events) {
    if (event.ph !== "X" || !event.name || !TRACE_NAMES.includes(event.name)) continue;
    const entry = (stats[event.name] ??= { count: 0, ms: 0 });
    entry.count += 1;
    entry.ms += (event.dur ?? 0) / 1000;
  }
  for (const entry of Object.values(stats)) entry.ms = Math.round(entry.ms * 10) / 10;
  return stats;
}

/**
 * Fond attendu à un instant clé. Pile sur un changement de fond (187 000 ms : début d'un fondu de
 * 5 s), l'écran montre encore l'ancien fond : on le compare alors à l'état d'avant la bascule.
 */
export function expectedAtSwitch<T extends { storage: string }>(
  expectedAt: (time: number) => T,
  time: number,
  observedStorage: string,
): T {
  const now = expectedAt(time);
  if (observedStorage === "" || observedStorage === now.storage) return now;
  const before = expectedAt(time - 1);
  return before.storage === observedStorage ? before : now;
}

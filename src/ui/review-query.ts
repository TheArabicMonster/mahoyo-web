/** Actif seulement avec `?review=1` ou `?mark=1` (valeur stricte). */
export function isReviewMode(search: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  return params.get("review") === "1" || params.get("mark") === "1";
}

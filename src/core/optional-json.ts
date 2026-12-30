/** Un serveur de développement peut renvoyer index.html pour un fichier absent. */
export async function loadOptionalJson<T>(url: string, parse: (data: unknown) => T): Promise<T | null> {
  try {
    const response = await fetch(url);
    return response.ok ? parse(await response.json()) : null;
  } catch {
    return null;
  }
}

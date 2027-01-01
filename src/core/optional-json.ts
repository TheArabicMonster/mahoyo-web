export async function loadOptionalJson<T>(url: string, parse: (data: unknown) => T): Promise<T | null> {
  const file = url.split(/[?#]/, 1)[0]!.split("/").pop();
  let phase = "réseau";
  try {
    const response = await fetch(url);
    if (!response.ok) {
      if (response.status !== 404) console.warn("Fichier facultatif inaccessible", file, response.status);
      return null;
    }
    // En développement, le serveur peut répondre avec index.html pour un fichier absent.
    phase = "décodage JSON";
    const data: unknown = await response.json();
    phase = "validation";
    return parse(data);
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) {
      console.warn("Fichier facultatif inutilisable", file, phase);
    }
    return null;
  }
}

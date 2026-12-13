/**
 * Types du manifest d'assets.
 *
 * Le manifest est généré par le pipeline (`tools/manifest.ts`) et chargé par
 * le player au démarrage. Il mappe les clés de storage normalisées (voir
 * `storage-key.ts`) vers les URLs réelles des fichiers convertis.
 */

export type AssetKind = "bg" | "image" | "rule" | "bgm" | "se" | "scenario";

/** Entrée d'un asset visuel ou audio dans le manifest. */
export type ManifestEntry = {
  /** URL relative au baseUrl du resolver (ex: "bg/山城01(近).webp"). */
  url: string;
  /** Fichier source d'origine (ex: "bg/山城01(近).tlg"). */
  source: string;
  /** Kind original pour débogage. */
  kind: AssetKind;
  /**
   * Métadonnées **facultatives de l'utilisateur** pour la galerie sonore (HUD-16, #209) :
   * titres et compositeurs ne sont jamais versionnés, le manifeste de l'utilisateur peut les porter.
   */
  title?: string;
  composer?: string;
  /** Taille du fichier produit, en octets (facultatif, renseignée par le pipeline #394). */
  size?: number;
  /** Miniature légère dédiée (ex. `thumbs/…webp` 256×144 pour le Flowchart, facultatif). */
  thumb?: string;
};

/** Entrée d'un scénario dans le manifest. */
export type ScenarioEntry = {
  url: string;
  source: string;
  /** Encodage d'origine détecté. */
  encoding: string;
};

/**
 * Entrée d'image aplatie (clé du manifeste + kind + source), pour les écrans qui listent les
 * images de l'utilisateur (galerie CG, HUD-15 / #208).
 */
export type ImageEntry = {
  /** Clé normalisée du manifeste (sans extension, en minuscules). */
  key: string;
  /** URL relative au baseUrl du résolveur (ex. `image/cg01.webp`). */
  url: string;
  /** Kind du manifeste (`bg`, `image`, `rule`). */
  kind: AssetKind;
  /** Fichier source d'origine (ex. `image/cg01.tlg`) : sert aux conventions de dossier. */
  source: string;
};

/** Manifest complet, sérialisable en JSON. */
export type AssetManifest = {
  version: 1;
  /**
   * Version des assets (hash du contenu du manifeste, hors `generatedAt`), écrite par le pipeline
   * (#372). Le service worker nomme son cache `mahoyo-assets-<assetsVersion>` et purge les anciens
   * à l'activation ; absente (manifeste ancien/placeholder brut) → cache `unversioned`.
   */
  assetsVersion?: string;
  /** Horodatage de génération (ISO 8601). */
  generatedAt: string;
  /** Images : backgrounds, sprites, rules, UI. */
  images: Record<string, ManifestEntry>;
  /** Audio : BGM et SE. */
  audio: Record<string, ManifestEntry>;
  /** Scripts KAG normalisés. */
  scenarios: Record<string, ScenarioEntry>;
};

/**
 * Clé « repliée » : forme Unicode compatible (NFKC), sans espace en bordure, en minuscules.
 *
 * Les noms de fichiers du jeu et les références des scripts ne s'accordent pas toujours au
 * caractère près : un `ｌ` pleine chasse d'un côté et `l` de l'autre, ou un espace avant
 * l'extension (`nom .png`) conservé dans une clé de manifest générée avant que `storageKey`
 * ne le retire. Le repli rapproche ces deux cas sans toucher aux clés du manifest.
 */
export function foldKey(key: string): string {
  return key.normalize("NFKC").trim().toLowerCase();
}

/** Index replié (clé repliée -> clé du manifest) par section, construit à la première recherche. */
const foldedIndexes = new WeakMap<object, Map<string, string>>();

function getFoldedIndex<T extends { url: string }>(
  section: Record<string, T>,
): Map<string, string> {
  let index = foldedIndexes.get(section);
  if (!index) {
    index = new Map();
    for (const k of Object.keys(section)) {
      const folded = foldKey(k);
      // En cas de collision, la première clé gagne (aucune dans les assets connus).
      if (!index.has(folded)) index.set(folded, k);
    }
    foldedIndexes.set(section, index);
  }
  return index;
}

function lookupEntry<T extends { url: string }>(
  section: Record<string, T>,
  key: string,
): string | null {
  const direct = section[key];
  if (direct?.url) return direct.url;

  const index = getFoldedIndex(section);
  const match = index.get(foldKey(key));
  return match !== undefined ? (section[match]?.url ?? null) : null;
}

/**
 * Ordre de proximité visuelle des plans de sprites KiriKiri (`(遠)`/`(中)`/`(大)`/`(近)`/`(全)`).
 * Utilisé uniquement en dernier recours quand un script issu du Remaster demande une variante
 * de distance absente de l'édition PC 2012.
 */
const DISTANCE_FALLBACKS: Readonly<Record<string, readonly string[]>> = {
  "(遠)": ["(全)", "(中)", "(近)", "(大)"],
  "(中)": ["(近)", "(全)", "(大)", "(遠)"],
  "(大)": ["(近)", "(中)", "(全)", "(遠)"],
  "(近)": ["(中)", "(全)", "(大)", "(遠)"],
  "(全)": ["(中)", "(近)", "(遠)", "(大)"],
};

/**
 * Génère les clés de repli compatibles Remaster → PC 2012 pour une clé repliée déjà absente du
 * manifeste :
 * 1. Bascule du suffixe de préfixe `l` (`imNNl…` ↔ `imNN…`, `bgNNl…` ↔ `bgNN…`) ;
 * 2. Variante de livre illustré `02` (`im<nom>02<a-z>` → `im<nom><a-z>`) ;
 * 3. Retrait de lettre de sous-pose avant le cadrage (`…05b(全)` → `…05(全)`) ;
 * 4. Plan de sprite voisin (`(遠)`/`(中)`/`(大)`/`(近)`/`(全)`), avec et sans lettre de sous-pose.
 */
function imageFallbackCandidates(folded: string): string[] {
  const out: string[] = [];

  // 1. Préfixe imNNl / bgNNl (HD Remaster ↔ PC 2012).
  const withL = /^(im|bg)(\d+)l(.+)$/.exec(folded);
  if (withL) {
    out.push(`${withL[1]}${withL[2]}${withL[3]}`);
  } else {
    const withoutL = /^(im|bg)(\d+)(.+)$/.exec(folded);
    if (withoutL) out.push(`${withoutL[1]}${withoutL[2]}l${withoutL[3]}`);
  }

  // 2. Suffixe 02 sur illustrations sans chiffre (ex. variante Remaster `im…02a` → `im…a`).
  const book02 = /^(im[^\d]+)02([a-z])$/.exec(folded);
  if (book02) out.push(`${book02[1]}${book02[2]}`);

  // 3. Lettre de sous-pose avant parenthèse de cadrage (ex. `…05b(全)` → `…05(全)`, `…02b(大)` → `…02a/c(大)`).
  const poseLetter = /^(.+\d)([a-z])(\([^()]+\))$/.exec(folded);
  if (poseLetter) {
    out.push(`${poseLetter[1]}${poseLetter[3]}`);
    for (const alt of ["a", "b", "c"]) {
      if (alt !== poseLetter[2]) out.push(`${poseLetter[1]}${alt}${poseLetter[3]}`);
    }
  }

  // 4. Plan de sprite voisin (`(遠)`, `(中)`, `(大)`, `(近)`, `(全)`).
  for (const [dist, alts] of Object.entries(DISTANCE_FALLBACKS)) {
    if (folded.endsWith(dist)) {
      const stem = folded.slice(0, -dist.length);
      for (const alt of alts) out.push(`${stem}${alt}`);
      const strippedStem = /^(.+\d)([a-z])$/.exec(stem);
      if (strippedStem) {
        for (const alt of alts) out.push(`${strippedStem[1]}${alt}`);
        for (const letter of ["a", "b", "c"]) {
          if (letter === strippedStem[2]) continue;
          for (const alt of alts) out.push(`${strippedStem[1]}${letter}${alt}`);
        }
      }
      break;
    }
  }

  // 5. Variante numérotée adjacente (ex. `…02` → `…01`/`…01b`/`…01a`, `…a1` → `…a2`, `…b_e1` → `…_e1`).
  const num02 = /^(.+\D)02$/.exec(folded);
  if (num02) {
    out.push(`${num02[1]}01`, `${num02[1]}01b`, `${num02[1]}01a`);
  }
  const suffix1 = /^(.+[a-z])1$/.exec(folded);
  if (suffix1) out.push(`${suffix1[1]}2`);
  const beforeUnderscore = /^(.+)[a-z](_[a-z]\d+)$/.exec(folded);
  if (beforeUnderscore) out.push(`${beforeUnderscore[1]}${beforeUnderscore[2]}`);

  return out;
}

/**
 * Recherche un asset dans le manifest par clé normalisée.
 * Retourne l'URL relative, ou null si non trouvé.
 *
 * Une clé absente est cherchée sous sa forme repliée (voir `foldKey`), puis via les replis
 * structurels Remaster → PC 2012 si nécessaire. Une correspondance exacte est toujours prioritaire.
 */
/**
 * Recherche l'URL de la miniature dédiée (`entry.thumb`) d'une image, ou null si absente.
 */
export function lookupImageThumb(
  manifest: AssetManifest | undefined,
  key: string,
): string | null {
  if (!manifest) return null;
  if (key in manifest.images) return manifest.images[key]?.thumb ?? null;
  const index = getFoldedIndex(manifest.images);
  const folded = foldKey(key);
  const match = index.get(folded);
  if (match !== undefined) return manifest.images[match]?.thumb ?? null;
  for (const candidate of imageFallbackCandidates(folded)) {
    const fb = index.get(candidate);
    if (fb !== undefined) return manifest.images[fb]?.thumb ?? null;
  }
  return null;
}

export function lookupImage(
  manifest: AssetManifest | undefined,
  key: string,
): string | null {
  if (!manifest) return null;
  const exact = lookupEntry(manifest.images, key);
  if (exact) return exact;

  const index = getFoldedIndex(manifest.images);
  const folded = foldKey(key);
  for (const candidate of imageFallbackCandidates(folded)) {
    const match = index.get(candidate);
    if (match !== undefined) {
      const url = manifest.images[match]?.url;
      if (url) return url;
    }
  }
  return null;
}

export function lookupAudio(
  manifest: AssetManifest | undefined,
  key: string,
): string | null {
  if (!manifest) return null;
  return lookupEntry(manifest.audio, key);
}

export function lookupScenario(
  manifest: AssetManifest | undefined,
  key: string,
): string | null {
  if (!manifest) return null;
  const entry = manifest.scenarios[key];
  return entry?.url ?? null;
}

/**
 * Entrée audio aplatie (clé du manifeste + kind + source, et métadonnées utilisateur éventuelles).
 * Utilisée par la galerie sonore (HUD-16, #209).
 */
export type AudioEntry = {
  key: string;
  /** URL relative au baseUrl du résolveur. */
  url: string;
  kind: AssetKind;
  source: string;
  /** Titre fourni par l'utilisateur (jamais commité) ; absent = libellé neutre côté interface. */
  title?: string;
  /** Compositeur fourni par l'utilisateur (jamais commité). */
  composer?: string;
};

/**
 * Liste les images du manifeste, aplaties en entrées triées par clé.
 *
 * Utilisé par la galerie CG (#208) : les clés et les chemins sources sont des données du
 * manifeste de l'utilisateur, jamais des assets versionnés.
 */
export function listImages(manifest: AssetManifest | undefined): ImageEntry[] {
  if (!manifest) return [];
  return Object.entries(manifest.images)
    .map(([key, entry]) => ({ key, url: entry.url, kind: entry.kind, source: entry.source }))
    .sort((a, b) => a.key.localeCompare(b.key, "ja", { numeric: true }));
}

/**
 * Liste les sons du manifeste, aplatis en entrées triées par clé (galerie sonore, #209).
 * Seuls les BGM sont retenus par l'appelant : les SE ne sont pas des morceaux de la galerie.
 */
export function listAudio(manifest: AssetManifest | undefined): AudioEntry[] {
  if (!manifest) return [];
  return Object.entries(manifest.audio)
    .map(([key, entry]) => ({
      key,
      url: entry.url,
      kind: entry.kind,
      source: entry.source,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      ...(entry.composer === undefined ? {} : { composer: entry.composer }),
    }))
    .sort((a, b) => a.key.localeCompare(b.key, "ja", { numeric: true }));
}

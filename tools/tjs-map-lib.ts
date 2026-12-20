/**
 * Cartographie des commandes KAG vers les sources TJS du moteur d'origine (#439).
 *
 * Fonctions pures : comptage des commandes d'un corpus `.ks` et repérage du fichier TJS (ou de la
 * macro `.ks` système) qui définit chaque commande. Aucune source n'est recopiée : seuls des noms
 * de fichiers et des compteurs sortent de ces fonctions.
 */

export type CommandUsage = { name: string; count: number; scripts: number };

export type CommandMapEntry = CommandUsage & {
  /** Fichiers TJS (sans extension) qui définissent la commande comme balise. */
  definedIn: string[];
  /** Fichier `.ks` système qui la déclare comme macro, le cas échéant. */
  macroIn?: string;
};

/** Commandes d'un script : `@nom` en début de ligne et balises en ligne `[nom …]`. */
export function scanCommands(source: string): string[] {
  const names: string[] = [];
  const re = /^[ \t]*@([a-z_][\w]*)|\[([a-z_][a-z0-9_]*)[\s\]]/gm;
  for (let m = re.exec(source); m; m = re.exec(source)) names.push((m[1] ?? m[2])!);
  return names;
}

/** Occurrences et nombre de scripts par commande, triés par occurrences décroissantes. */
export function countCommands(scripts: ReadonlyMap<string, string>): CommandUsage[] {
  const count = new Map<string, number>();
  const files = new Map<string, Set<string>>();
  for (const [file, source] of scripts) {
    for (const name of scanCommands(source)) {
      count.set(name, (count.get(name) ?? 0) + 1);
      if (!files.has(name)) files.set(name, new Set());
      files.get(name)!.add(file);
    }
  }
  return [...count]
    .map(([name, n]) => ({ name, count: n, scripts: files.get(name)!.size }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function escape(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Formes de définition d'une balise rencontrées dans les TJS de Mahoyo :
 * `tagHandlers.nom =`, `kt.nom =` (keyframeactionplugin), `.nom = function(elm|mp)` ou
 * `.nom = "macro"` dans un `with(tagHandlers)`, `nom : function(elm)` dans le dictionnaire de
 * `mainwindow.tjs`, `function tag_nom`, `conductor.macros["nom"] =` et la table de glyphes
 * `[ "nom", … ]` de `macro.tjs`.
 */
export function definesTag(tjs: string, name: string): boolean {
  const n = escape(name);
  return [
    new RegExp(`tagHandlers\\s*\\.\\s*${n}\\s*=[^=]`),
    new RegExp(`\\bkt\\s*\\.\\s*${n}\\s*=[^=]`),
    new RegExp(`^\\s*\\.${n}\\s*=\\s*(function\\s*\\(\\s*(elm|mp|\\))|")`, "m"),
    new RegExp(`^\\s*${n}\\s*:\\s*function\\s*\\(\\s*(elm|mp)`, "m"),
    new RegExp(`function\\s+tag_${n}\\b`),
    new RegExp(`macros\\s*\\[\\s*"${n}"\\s*\\]\\s*=`),
    new RegExp(`^\\s*\\[\\s*"${n}"\\s*,`, "m"),
  ].some(re => re.test(tjs));
}

/** Macros déclarées par `@macro name=…` dans un script système. */
export function scanMacros(source: string): string[] {
  return [...source.matchAll(/@macro\s+name\s*=\s*"?([\w]+)/g)].map(m => m[1]!);
}

export function mapCommands(
  usage: readonly CommandUsage[],
  tjs: ReadonlyMap<string, string>,
  systemKs: ReadonlyMap<string, string>,
): CommandMapEntry[] {
  const macros = new Map<string, string>();
  for (const [file, source] of systemKs) for (const m of scanMacros(source)) if (!macros.has(m)) macros.set(m, file);
  return usage.map(u => {
    const definedIn = [...tjs].filter(([, s]) => definesTag(s, u.name)).map(([f]) => f).sort();
    const macroIn = macros.get(u.name);
    return { ...u, definedIn, ...(macroIn ? { macroIn } : {}) };
  });
}

# État audio — BGM, voix et sons d'ambiance

> Issue de suivi : **#355** (2026-11-11). Diagnostic sur **assets réels non commités** ; aucun fichier audio du jeu
> n'est stocké dans le dépôt. Ce document décrit l'état constaté, les causes et la procédure pour fournir les
> voix si le propriétaire possède le remaster.

## Résumé

Le propriétaire signale « pas de musique de fond, pas de voix, pas de sons d'ambiance ». Diagnostic du
2026-11-11 : les trois symptômes ont des causes **distinctes**.

| Élément | État | Cause |
|---|---|---|
| **BGM** | ✅ **OK** | 60 pistes 2012 lues ; les 3 réfs casse/extension se résolvent par normalisation (`storageKey`) ; `bgm101` (générique) et `typemoon_ci` réellement absents |
| **Voix** | ⚠️ **Prêtes, fichiers à fournir** | le player sait les jouer, mais les **assets PC 2012 n'en contiennent aucune** : elles viennent des patchs de voix de la traduction (`npm run voices`) |
| **Sons d'ambiance** | ⚠️ **Partiels** | les 810 SE 2012 jouent ; les `@sestop` de la traduction ne coupent plus les ambiances ; **pool multi-canaux `se:0`…`se:7`** (#358, une ambiance n'est plus coupée par un one-shot) |

Le correctif de résolution BGM est suivi par **#354**.

## BGM — OK

- **60 pistes** dans le manifeste audio installé (`bgm/`), 60 entrées `kind: "bgm"`.
- **Lecture vérifiée** dans Chromium headless sur assets réels : `m19.ogg` est `paused: false`, `currentTime`
  avance, `loop: true`, `volume: 0.7`, `readyState: 4`. La boucle et le volume fonctionnent.
- **Références casse/extension** : trois réfs des scripts ne correspondaient pas littéralement au manifeste —
  `M19` (3 occurrences, `8.5.ks`…), `M39` (2 occurrences), `m50.ogg` (2 occurrences, `wik_fin.ks`). La
  normalisation `storageKey` (nom de fichier seul, extension et casse retirées) les résout :
  `M19 → m19 → bgm/m19.ogg`, `M39 → m39`, `m50.ogg → m50`. Suivi : **#354**.
- **`bgm101.ogg`** (générique de fin, `staffroll.ks`) : **réellement absent** de l'archive PC 2012. Le player
  affiche un avertissement unique et joue le générique sans musique (limite déjà documentée dans
  [`BUGS_PROLOGUE.md`](BUGS_PROLOGUE.md), B9).
- **`typemoon_ci`** (timeline de l'ouverture) : absent des assets convertis, même limite (pas de piste).

Vérifications reproductibles (assets locaux non commités, `jq`) :

```bash
# 60 BGM et 810 SE dans le manifeste
jq '.audio | to_entries | map(select(.value.kind=="bgm")) | length' public/assets/asset-manifest.json   # 60
jq '.audio | to_entries | map(select(.value.kind=="se"))  | length' public/assets/asset-manifest.json   # 810
# M19/M39/m50 résolus par la clé normalisée
jq -r '.audio | keys[]' public/assets/asset-manifest.json | grep -E '^(m19|m39|m50)$'
# bgm101 et typemoon_ci absents
jq -r '.audio | keys[]' public/assets/asset-manifest.json | grep -E '^(bgm101|typemoon_ci)$' || echo "absents (attendu)"
```

## Voix — à fournir par l'utilisateur

### Origine

- Le jeu **PC 2012 n'est pas doublé** : aucune voix dans ses archives. Le doublage date du remaster 2022/2023.
- Les scripts de la traduction (`Texte/Complete` du dépôt IDerr) visent bien la **version PC 2012** : ce sont les
  scripts KiriKiri d'origine, complétés d'appels de voix. Les fichiers correspondants sont ceux des **patchs de
  voix 4 à 7** (`patch4.xp3` à `patch7.xp3`), voix de la version Switch renommées pour ces scripts. Le README du
  dépôt les mentionne, mais **ni le dépôt ni ses releases ne les contiennent**.
- Mesure sur les scripts installés : **8 969 voix distinctes** (`.opus`), appelées une fois chacune.

### Installer des voix

1. Extraire les fichiers `.opus` des patchs de voix que l'on possède dans un dossier **hors dépôt**. Les archives
   `.xp3` de la traduction sont chiffrées comme celles du jeu : utiliser le même extracteur que pour le jeu
   (voir [`PIPELINE.md`](PIPELINE.md)).
2. `npm run voices -- <dossier>` : copie les voix appelées par les scripts dans `public/assets/voice/`, écrit
   `public/assets/voices.json` et liste ce qui manque. Rien n'est téléchargé ni converti ; plusieurs lots
   peuvent être installés à la suite. Un fichier qui n'est ni Opus ni Vorbis (encore chiffré) est refusé.
3. `npm run voices -- --check` : redonne seulement le nombre de voix installées et manquantes.

L'index est séparé d'`asset-manifest.json` : relancer le pipeline ne le perd pas.

### Comportement du player

- Un nom de voix (`isVoiceStorage`, `src/kag/events.ts`) passe par le canal `voice`, avec son propre volume
  (Réglages, onglet Son, visible si des voix sont installées).
- La voix continue pendant les clics **dans la page** (une réplique couvre parfois deux `[l]`). La voix suivante
  la remplace ; le changement de page demandé par le joueur et l'avance rapide la coupent (fondu de 150 ms).
- Lecture automatique : la page attend la fin de la voix, puis 300 ms (60 s au plus).
- Historique : « Réécouter » rejoue les voix de la page. Retour arrière et chargement rejouent la dernière.
- Voix absente : aucune requête, aucune attente. Sans aucune voix installée, un seul avertissement en console.
- Safari ne lit l'Opus en conteneur Ogg que dans ses versions récentes.

> ⚠️ **Légal** : les fichiers de voix ne doivent **jamais** être commités ; `npm run check:assets` protège le dépôt.

## Sons d'ambiance — natifs OK, pool de canaux SE

- Les **810 SE natifs 2012** sont présents et jouent (fichiers `.wav`/`.ogg` selon conversion).
- Les sons **ajoutés par la traduction FR** et absents du manifeste sont **tous des voix** (8 969).
- **Pool de canaux SE** (#358) : `se:0`…`se:7` (`SE_CHANNEL_COUNT`, `src/kag/events.ts`) ; une boucle reçoit un
  canal dédié par storage, un one-shot prend le premier canal libre sinon le plus ancien one-shot (jamais une
  ambiance), `se:8+` en dernier recours. Les voix passent par le canal `voice`. Détails de sémantique
  (`@sestop`, `@fadese`, `@seact`) : [`KAG_MAHOYO_SEMANTICS.md`](KAG_MAHOYO_SEMANTICS.md) §9.
- `@sestop` sans `storage` (`allSe`) annule aussi les SE différés (`delay=`) pas encore démarrés.

## Avertissements du player

- Un asset audio absent produit **un seul** `console.warn` `Asset introuvable (audio) : <clé>` par clé
  distincte (déduplication dans le resolver), jamais une exception ; le jeu continue.
- Pour visualiser les manques : ouvrir la console (F12), filtrer `Asset introuvable (audio)` ; le détail des
  réfs absentes est aussi dans `reports/` (audit/lecture complète) et dans
  `.pipeline-work/report.json` (`missingStorages`) quand le pipeline est relancé.
- Les avertissements ne sont pas des erreurs : ils ne doivent pas être confondus avec une panne audio.

## Limites connues et suivi

| Limite | État | Suivi |
|---|---|---|
| Voix absentes des assets 2012 | lecture prête ; fichiers à fournir par l'utilisateur (ci-dessus) | #355 |
| `bgm101.ogg` (générique) absent | générique sans musique | B9 / #110 |
| `typemoon_ci` (timeline ouverture) absent | pas de piste | B9 |
| Canal SE unique `se:0` | **résolu** par le pool de canaux (#358) | — |
| 3 réfs BGM casse/extension (`M19`, `M39`, `m50.ogg`) | résolues par normalisation | #354 |

## Voir aussi

- [`BUGS_PROLOGUE.md`](BUGS_PROLOGUE.md) — B9 (voix) et le son `bgm101`.
- [`TRADUCTION.md`](TRADUCTION.md) — patch Moon-Trad, voix, images et réfs supplémentaires.
- [`PIPELINE.md`](PIPELINE.md) — conversion audio du pipeline (`--audio-cmd`, `.wav`/`.ogg`).
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — `audio-manager.ts`, canaux audio et pool SE.
- [`DESIGN.md`](DESIGN.md) §9.16 — Sound mode (galerie BGM).
- `src/core/asset-resolver.ts`, `src/renderer/audio-manager.ts`, `src/kag/runtime.ts` — code concerné.

# Diagnostic de l'ouverture — flash, panoramique final, synchro (#352)

Outil : **`npm run diag:opening`** (`tools/diag-opening.ts`). But : mesurer de façon reproductible
l'ouverture du jeu sur les **assets réels locaux**, pour instruire et valider **#254** (flash blanc,
panoramique final décalés) et **#158** (synchro musique / timeline), y compris **avant** de recevoir
l'enregistrement OP du propriétaire.

> Aucun asset, capture ou texte original n'est commité : les images, vidéos et rapports restent dans
> un dossier **hors dépôt** (`--out`, défaut `/tmp/mahoyo-opening`). L'outil n'est pas lancé en CI
> (assets réels requis).

## Usage

```bash
# Prérequis : assets réels locaux (public/assets) et Chromium Playwright.
MAHOYO_E2E_ASSETS=/chemin/vers/public npm run diag:opening
# options
npm run diag:opening -- --assets /chemin/vers/public --out /tmp/mahoyo-opening
npm run diag:opening -- --reference /chemin/vers/op-owner.mp4   # comparaison à l'OP du propriétaire
npm run diag:opening -- --strict                                 # exit 1 si flash absent ou pan non mesuré
```

Sorties : `rapport.json` + images de capture dans `--out`. Le rapport contient `flash`, `finalPan`,
`logoOnSky`, `layers`, `sync`, `title`, `referenceComparison`.

## Méthode

1. Le player est lancé avec les **assets réels**, l'enchaînement forcé sur `opening.ks`, et l'ouverture
   jouée **jusqu'au retour à l'écran titre**.
2. Pendant la lecture : une image toutes ~100 ms (analyse de luminance / fondus), et un échantillon
   DOM + audio toutes ~100 ms (fond `storage`/`left`/`top`, calques de timeline x/y/opacité, animations
   WAAPI `duration`, événements `HTMLAudioElement.play/pause`).
3. **Flash blanc** : luminance par image ; un flash = luminance > **0,7** durant ≥ **120 ms** ; on
   relève début/fin/durée/pic, le ratio vs médiane, et si le pic précède la **première image** du jeu.
   Une **coupure** = saut de luminance > **0,3** hors intervalle de flash.
4. **Panoramique final** : position du fond observée aux instants clés (`162 400`, `173 750`,
   `176 900`, `187 000` ms du modèle) comparée à `timelines.json` (`bg`/`moves`/`accel`, même loi
   d'interpolation que le renderer) → Δ en px ; idem pour le logo `00_タイトル` et les calques
   `12_手前c`/`00_タイトル`.
5. **Synchro** : horodatage des changements de fond observés vs `at` du modèle, lancement audio vs
   `audio[].at`, durées d'animation demandées vs `fade` attendus.
6. **Ouverture → titre** : durée totale vs `duration` du modèle, phases (`black`/`in`/`idle`/`out`),
   transition de fermeture.
7. **Mode `--reference <video>`** : extraction ffmpeg d'images de la vidéo OP du propriétaire,
   alignement temporel grossier (~0,1 s) par corrélation des luminances, puis comparaison des flashs.

## Mesures du build courant (référence, `main` = `8aef924`, CI 4/4 verte)

| Mesure | Valeur |
|---|---|
| Flash(s) détecté(s) | **1** — 8 445 → 9 798 ms, durée **1 453 ms**, pic 9 246 ms, L=1,00, ratio ×2,43 |
| Flash avant première image | **non** (pic après) |
| Coupures hors flash | **1** |
| Panoramique final — Δ observé−modèle | t=162 400 ms : (0 ; **+30,0**) px · t=173 750 ms : (0 ; **+27,8**) px · t=176 900 ms : (0 ; **0**) px · t=187 000 ms : (0 ; **0**) px |
| Logo `00_タイトル` (t=176 750 ms) | fond attendu top=−173,8 ; observé −154,1 ; **Δ=19,7 px** |
| Calques (t=173 750 ms) | `L8` Δ=(0 ; 17,9) px · `L11` Δ=(0 ; 0) |
| Synchro fonds | **16/16** changements appariés ; offsets ms = [28, 0, 15, 63, 1, −91, −58, −141, −39, −90, −106, −75, −91, −129, −143, −113] |
| Synchro audio | 2/3 événements appariés ; offsets [−3, −11, n/a] ms |
| Durée ouverture | 196,46 s (modèle 197,30 s, **Δ=−844 ms**) ; fermeture → titre **83 ms** ; phases : black=216 ms, in=869 ms, idle=196 042 ms, out=414 ms |
| Animations demandées | 147 durées (100–25 150 ms) ; fondus attendus [1350, 2000, 5000] ms |

**Lecture** : la mesure confirme **#254** (flash d'environ 1,45 s en début d'ouverture, pic à
~9,2 s) et **#158** (offsets de synchro des changements de fond jusqu'à ~±140 ms, durée d'ouverture
écourtée de 844 ms ; panoramique final correct en fin mais décalé d'environ +28/+30 px sur les poses
intermédiaires, logo décalé de ~20 px). Ces chiffres servent de base d'analyse et de comparaison
avant/après correctif.

## Correctif de synchro (#158) — horloge monotone unique

`playTimeline` (`src/ui/player.ts`) n'arme plus un `setTimeout` par entrée : `runTimelineClock`
(`src/core/timeline-clock.ts`) ré-arme **un seul** minuteur sur le temps réellement écoulé depuis un
départ unique (`performance.now()`). Les entrées en retard sont rattrapées dans l'ordre, et celles
placées après `duration` sont appliquées avant la fin. Couvert par `tests/unit/core/timeline-clock.test.ts`.
Les chiffres du tableau ci-dessus sont **antérieurs** à ce correctif ; ils doivent être re-mesurés avec
`npm run diag:opening` sur les assets réels (non disponibles sur le VPS). Le décalage du panoramique
(+28/+30 px) et du logo (~20 px) n'est pas encore instruit : il dépend de la mesure sur assets réels.

## Limites

- Précision temporelle ≈ 1 échantillon (~100 ms) ; les grosses variations sont fiables, les offsets
  < 100 ms sont à interpréter avec prudence.
- L'alignement du mode `--reference` est grossier (~0,1 s) ; il suffit à comparer flash et ordre des
  événements, pas les durées à l'image près.
- La scène de référence (`雨アニメあり`) est celle du modèle `timelines.json` ; un décalage
  d'ordonnancement (~1,2 s) est mesuré et appliqué à la calibration.
- Les captures ne sont jamais commitées ; seuls les chiffres de ce document et le rapport local
  (hors dépôt) servent de preuve.

## Références

- #254 (flash/pan de l'ouverture), #158 (fidélité timeline/musique), #352 (outil).
- Outil voisin : [`VALIDATION_VISUELLE.md`](VALIDATION_VISUELLE.md) (sprites/transitions, #315/#316/#347).
- `tools/diag-opening.ts`, `timelines.json` (généré par `npm run timelines`), `docs/ARCHITECTURE.md`.

## Fluidité : `npm run diag:opening -- --perf` (#421)

Aucune capture pendant la lecture ; rapport dans `<out>/perf.json`. Le player pose
`mh:timeline:start|end` et `mh:tl:apply` (avec `?perf=1` seulement). Le `--screencast` demandé par le
ticket n'est pas ajouté : la passe sans `--perf` reste la passe de fidélité.

Référence du 22/12/2026 (Chromium sans tête, serveur de développement, assets réels) :

| Mesure | Valeur |
|---|---|
| Intervalle rAF p50 / p95 / p99 / max | 16,7 / 16,7 / 16,8 / 183 ms |
| Images > 33 ms ; perdues | 2 ; 0,09 % |
| Images longues (LoAF) > 50 ms | 1 |
| Retard des entrées de timeline p99 / max | 4,4 / 4,5 ms |
| Dérive audio max | 65 ms |
| Layout / recalculs de style | 9 695 / 11 763 |
| Peinture / rastérisation | 0,9 s / 81,5 s (rendu logiciel, cumul sur tous les fils) |
| Décodages d'images | 84 (0,47 s) |
| Tas JS en fin d'ouverture | 9,5 Mo |

Après passage de la position des calques de timeline dans `transform` (#425) : 8 à 98 recalculs de
mise en page au lieu d'environ 9 700. Les images > 33 ms varient de 0 à 36 d'un passage à l'autre,
ancien code compris : ce chiffre ne départage pas les deux versions sur ce banc.

`audioOffsetSignedMs` (négatif = son en retard) : -57 à -254 ms selon le passage, stable pendant un
même passage. C'est un retard au démarrage et non une dérive qui s'accumule ; à vérifier sur un vrai
navigateur avant de caler l'horloge sur la musique (#425, B3). Essai non retenu : un `<img>` par
image de calque ne réduit pas les changements de `src` (76 → 75).

Essai : `/?tlclock=audio` retarde les entrées de la timeline du retard de démarrage de la musique,
mesuré une fois. Désactivé par défaut ; à juger à l'oreille sur un vrai navigateur.

## Composition par pages (#423, #425)

L'ouverture est composée page par page par défaut : le fond mesuré est le calque `@bgN` de la page
entrante et l'opacité des calques est multipliée par celle de leur page. `npm run diag:opening -- --no-pages`
mesure l'ancienne composition (`?tlpages=0`).

# Cartographie des règles TJS du moteur d'origine

Issue [#439](https://github.com/TheArabicMonster/mahoyo-web/issues/439). Ce document recense chaque commande du corpus avec :

- le plugin TJS de la version PC 2012 qui la définit ;
- le module du port qui la réalise ;
- son état de fidélité.

Il sert de file de travail : on audite une règle dans le TJS, on la corrige pour tout le jeu, puis la vidéo PS5 sert à valider sur quelques scènes.

## Méthode

`npm run tjs:map -- --data <dossier data déchiffré>` (`tools/tjs-map.ts`) lit les TJS et les `.ks` système de l'utilisateur ainsi que les scripts de `public/assets/scenario`. L'outil écrit `reports/tjs-map.json`, qui n'est pas versionné et ne contient que des noms de fichiers et des compteurs.

- **Dernière mesure** : 121 TJS (`system/`, `scenario/`, `override/`, 2,2 Mo), 254 scripts (221 narratifs et les scripts système), 169 noms de commande.
- **Commandes sans définition TJS** : seules les commandes natives de l'analyseur KAG (`if`, `else`, `elsif`, `endif`, `call`, `return`, `jump`, `macro`, `endmacro`, `iscript`, `endscript`, `emb`, `set`) et quelques faux positifs (`[i]`, `[o …` dans le texte).
- **Formes de définition reconnues** :
  - `tagHandlers.nom =` ;
  - `kt.nom =` (actions) ;
  - `.nom = function(…)` dans un `with(tagHandlers)` ;
  - `nom : function(elm)` dans `mainwindow.tjs` ;
  - `conductor.macros["nom"]` ;
  - `@macro name=` des `.ks` système.

Aucun extrait de source d'origine ne doit être versionné : on décrit le comportement et on cite fichier et fonction.

### Légende des états

| État | Sens |
|---|---|
| ✅ vérifié | Règle relue dans le TJS et portée, avec tests et validation vidéo |
| ◐ partiel | Une partie des règles est vérifiée ; le reste est listé dans « À auditer » |
| ≈ approximé | Écart assumé et inscrit dans [`APPROXIMATIONS.md`](APPROXIMATIONS.md) |
| ○ à auditer | Implémenté sans relecture systématique du TJS |
| — natif | Commande de l'analyseur KAG, sans plugin |

## Plugins par domaine

| Domaine | Sources d'origine principales | Port |
|---|---|---|
| Calques et composition | `override/compositionlayer`, `animationlayer(.override)`, `characterlayer.override`, `graphiclayer(.override)`, `affinesourcelayer`, `baselayer.override`, `scenario/fgplugin` | `src/kag/runtime.ts`, `src/renderer/stage-renderer.ts`, `sprite-placement.ts`, `sprite-compose.ts` |
| Extraits de fond | `scenario/partbgplugin`, `objectvalues`, `easyaffinetransform` | `runtime.ts`, `stage-renderer.ts`, `transform-helpers.ts` |
| Actions à keyframes | `scenario/keyframeactionplugin`, `keyframeactionhandler`, `override/action`, `actionmanager` | `src/kag/action.ts`, `src/renderer/action-compiler.ts`, `easing-track.ts` |
| Transitions et pages | `override/mainwindow`, `kagwindow.override`, `tagex` (`trans`, `dotrans`, `backlay`) | `runtime.ts`, `stage-renderer.ts` |
| Texte et fenêtre de message | `override/messagelayer`, `messagecharlayer`, `mainwindow` (`r`, `l`, `p`, `ruby`, `font`), `scenario/textonoffplugin`, `macro.ks` (`pg`, `rf`, `italic`) | `src/renderer/text-*.ts`, `src/ui/` |
| Audio | `override/bgm`, `se(.override)`, `tagex` (`se`, `sestop`, `seact`, `play`, `playstop`) | `src/renderer/audio-manager.ts` |
| Effets d'écran | `tagex` (`quake`, `shock`, `haze`, `shake`), `scenario/noiseplugin`, `focuslineplugin`, `snowplugin`, `fallnoteplugin`, `hearttoneplugin` | `stage-renderer.ts` |
| Timeline (TLA) | `scenario/timelineplugin`, `timelinedata`, `tlobjectdata` | `src/player/` (TimelinePlayer) |
| Divers scénario | `staffrollplugin`, `macro.tjs` (horloge, glyphes), `robinserifplugin`, `tracerplugin`, `suspectlayer` | `runtime.ts`, `src/ui/` |
| Menus et système (hors fidélité moteur) | `menuplugin`, `configmenu*`, `savemenu`, `loadmenu`, `cgmenu`, `soundmenu`, `titlemenu`, `backlogmenu`, `historylayer*`… | `src/ui/` (voir [`ANALYSE_HUD_ORIGINAL.md`](ANALYSE_HUD_ORIGINAL.md)) |

## Commandes

Commandes du corpus avec au moins 5 occurrences, triées par fréquence. Le décompte complet est dans `reports/tjs-map.json`.

| Commande | Occ. | Scripts | Définition d'origine | État | Références |
|---|---:|---:|---|---|---|
| `fg` | 20 268 | 189 | `fgplugin`, `compositionlayer` | ◐ | ✅ expression et placement #426, #315 ; calques #431. À auditer : `zoom`, `opacity`, `index` implicites |
| `r` | 19 369 | 225 | `mainwindow` | ○ | Saut de ligne et retrait du texte |
| `l` | 15 667 | 203 | `mainwindow` | ○ | Attente de clic : affichage de l'icône, mode auto, saut |
| `bg` | 8 192 | 209 | `tagex` | ◐ | ✅ pivot #429. À auditer : transitions implicites, `noclear` |
| `pg` | 7 227 | 210 | macro `macro.ks` (`p` + `cm4pg`), `inittag` | ○ | Effacement de page de `cm4pg` |
| `fgact` | 6 814 | 152 | `keyframeactionplugin`, `keyframeactionhandler` | ◐ | ✅ `~` #427, page arrière #435. #424 : rattachement, `accel`, cadence |
| `clall` | 6 395 | 195 | macro `macro.ks` (`clfg` + `clpartbg` + `trans`) | ○ | Transition conditionnelle à `time` |
| `se` | 4 553 | 173 | `tagex`, `se.override` | ○ | Tampons, volume, boucles |
| `ruby` | 3 886 | 169 | `mainwindow`, `tagex` | ≈ | `ruby-proportional` |
| `wait` | 3 738 | 187 | `mainwindow`, `tagex`, `animationlayer.override` | ○ | Surcharges d'`animationlayer` (attente des animations) |
| `chgfg` | 2 511 | 145 | `fgplugin`, `partbgplugin` | ◐ | ✅ expressions #426, #431 |
| `partbg` | 2 184 | 164 | `partbgplugin` | ✅ | #169, #428, #437 ; limite `extraCopyFrame` (pivot décentré sans zoom) |
| `stopaction` | 1 462 | 147 | `tagex`, `keyframeactionplugin` | ✅ | #435 |
| `sestop` | 1 087 | 156 | `tagex` | ○ | Fondu de sortie |
| `trans` | 1 069 | 134 | `mainwindow`, `tagex`, `textonoffplugin` | ≈ | `trans-nowait-timing` ; #409 (flashs, règles) |
| `staffrolltext` | 812 | 3 | `staffrollplugin` | ○ | Générique |
| `bgact` | 720 | 107 | `keyframeactionplugin` | ✅ | #437 (fond de départ) |
| `movefg` | 652 | 118 | `fgplugin`, `partbgplugin` | ≈ | `action-modules-subset` |
| `wact` | 474 | 81 | `tagex`, `keyframeactionplugin` | ○ | Fin d'action et `canskip` |
| `quake` | 408 | 64 | `tagex`, `mainwindow` | ○ | Amplitude, période, cible |
| `partbgact` | 394 | 100 | `partbgplugin` | ✅ | #428, #437 (pivot et rotation animés) |
| `fadese` | 372 | 85 | `mainwindow`, `tagex` | ○ | Courbe du fondu |
| `ploysay` | 343 | 6 | `tagex` | ≈ | `pauseploy-font` |
| `playstop` | 334 | 156 | `tagex` | ○ | |
| `play` | 317 | 151 | `tagex` | ○ | Lecture de BGM, reprise |
| `eval` | 312 | 224 | `mainwindow` | ○ | Variables moteur utilisées par le corpus |
| `wt` | 278 | 67 | `mainwindow`, `tagex` | ○ | Attente de transition et `nowait` |
| `stopquake` | 266 | 56 | `tagex`, `mainwindow` | ○ | |
| `textoff` | 260 | 96 | `textonoffplugin` | ○ | Fondu de la fenêtre, interaction avec `trans` |
| `clfg` | 227 | 67 | `fgplugin`, `partbgplugin` | ○ | |
| `fadebgm` | 173 | 46 | `mainwindow` | ○ | |
| `backlay` | 135 | 54 | `mainwindow` | ○ | Copie fore → back, y compris actions et pivots (cf. #429) |
| `shock` | 127 | 58 | `tagex` | ○ | |
| `seact` | 126 | 27 | `tagex` | ○ | Volume et panoramique animés |
| `stopnoise` | 125 | 21 | `noiseplugin` | ○ | |
| `wm` | 106 | 34 | `mainwindow` | ○ | |
| `playtimeline` | 96 | 17 | `timelineplugin` | ◐ | #422, #423, #425 en cours |
| `position` | 90 | 30 | `mainwindow` | ○ | Géométrie de la fenêtre de message |
| `invisibleframe` / `visibleframe` | 73 / 66 | 49 / 43 | `tagex` | ○ | |
| `p` | 73 | 15 | `mainwindow`, `tagex` | ○ | |
| `movepartbg` | 67 | 27 | `partbgplugin` | ≈ | `action-modules-subset` |
| `beginploy` / `endploy` | 63 / 7 | 6 / 7 | `tagex` | ≈ | `pauseploy-font` |
| `noise` | 57 | 9 | `noiseplugin` | ○ | |
| `rf` / `italic` / `font` / `resetfont` / `deffont` | 51 / 32 / 28 / 13 / 6 | — | macros `macro.ks`, `mainwindow` | ≈ | `text-font-metrics` |
| `stophaze` / `haze` | 48 / 30 | 17 / 12 | `tagex` | ○ | |
| `clpartbg` / `chgpartbg` | 24 / 22 | 11 / 7 | `partbgplugin` | ○ | |
| `dispclock` / `tickclock` | 20 / 11 | 15 / 7 | `macro.tjs` | ≈ | `clock-runtime-vars` |
| `s` | 20 | 11 | `mainwindow` | ≈ | `s-click-wait` |
| `cm` | 14 | 8 | `mainwindow` | ○ | |
| `texton` | 11 | 9 | `textonoffplugin` | ○ | |
| `setdefaultmessageaction` / `resetdefaultmessageaction` | 11 / 11 | 3 | `tagex` | ≈ | `message-actions-non-swing` |
| `autocache` | 11 | 4 | `tagex` | ○ | Préchargement, sans effet visible attendu |
| `rclick` | 9 | 3 | `mainwindow`, `menuplugin` | ○ | |
| `playpause` / `playresume` | 8 / 8 | 5 | `tagex` | ○ | |
| `cm4pg` | 7 | 6 | `tagex` | ○ | Voir `pg` |
| `noiseact` | 7 | 1 | `noiseplugin` | ○ | |
| `xchgbgm` | 7 | 6 | `mainwindow` | ≈ | `xchgbgm-volume` |
| `cancelautomode` / `cancelskip` | 6 / 6 | 5 | `mainwindow` | ○ | |
| `layopt` / `waittrig` / `stopswing` | 6 / 6 / 6 | 2 / 3 / 1 | `mainwindow`, `tagex` | ○ | `stopswing` : voir `shake-fullscreen` |
| `startchart` | 6 | 2 | macro `tracerplugin.ks` | ○ | |
| `infg` / `outfg` | 5 / 3 | 2 | `fgplugin` | ≈ | `infg-outfg-fore-page` |
| `heart` / `swel` | 5 / 3 | 3 / 2 | table de glyphes `macro.tjs` | ○ | |
| `stoptrans` | 5 | 3 | `mainwindow` | ○ | |
| Natives KAG | — | — | analyseur KAG | — natif | `if`/`else`/`endif`, `call`/`return`/`jump`, `macro`, `iscript`, `emb` |

## Priorités d'audit

Ordre proposé, du plus fréquent et visible au plus rare :

1. **Transitions** (`trans`, `wt`, `backlay`, macro `clall`) : types de règle, durée, échange fore/back à la fin (`trans-nowait-timing`), interaction avec `textoff`. Toutes les scènes sont touchées. Issue #409.
2. **Actions à keyframes** (`fgact`, `wact`, partie restante de `bgact`) : formule `accel`, cadence, rattachement des calques, fin et saut d'action. Environ 8 000 occurrences. Issue #424.
3. **Texte et attentes** (`r`, `l`, `p`, `pg`/`cm4pg`, `wait`, `textoff`/`texton`, `position`) : rythme d'affichage, effacement de page, icône d'attente, fondus de la fenêtre. Sources : `messagelayer.tjs`, `textonoffplugin.tjs`.
4. **Sprites** (`fg`, `clfg`) : paramètres implicites (`index`, `opacity`, `zoom`) et transition implicite de `@fg`.
5. **Audio** (`se`, `sestop`, `fadese`, `seact`, `play`/`playstop`/`fadebgm`) : courbes de fondu, volumes, tampons. Sources : `bgm.tjs`, `se.override.tjs`.
6. **Effets** (`quake`, `shock`, `haze`, `noise`) : amplitude, période, cible, arrêt.
7. **Timeline** (`playtimeline`) : chantier en cours, issues #422, #423 et #425.
8. **Approximations** (≈) : réduire le registre de [`APPROXIMATIONS.md`](APPROXIMATIONS.md) lorsqu'une source rend l'écart corrigeable.

Pour chaque règle :

- résumer le comportement d'origine dans [`KAG_MAHOYO_SEMANTICS.md`](KAG_MAHOYO_SEMANTICS.md), avec fichier et fonction ;
- corriger et ajouter un test unitaire ;
- comparer le rejeu de tous les scripts avant et après, sans navigateur ;
- vérifier en vidéo les scènes modifiées ;
- mettre à jour l'état dans ce tableau.

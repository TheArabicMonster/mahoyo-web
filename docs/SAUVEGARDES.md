# Sauvegarder et transférer une partie

Le lecteur conserve les sauvegardes dans le navigateur. Pour changer de machine ou de navigateur, utilisez **Exporter** puis **Importer** dans l’écran de chargement. Conservez le fichier JSON en lieu privé. Il peut contenir du texte, des vignettes et des commentaires personnels.

Pour renommer une sauvegarde, cliquez sur son titre. Entrée valide et Échap annule. Effacez le nom pour retrouver le titre de la scène.

## Contenu d'une sauvegarde et ce qu'elle restaure (#91)

Un enregistrement (`SaveRecord`, `src/player/save-store.ts`) contient :

- **le runtime** : script courant, position (`pc`, page, instruction, segment), **variables KAG** (portées
  `f`/`sf`/`tf`), pages `fore`/`back` (fond, calques), `bgm`/`se`, pile d'appels et macros. C'est ce qui
  permet de reprendre la lecture au milieu d'une scène, d'un appel ou d'un choix ;
- **la scène affichée** (`StageSnapshot`) : fond, **calques** (sprites, `partbg` avec leur crop), état
  de la boîte de texte, **texte de la page** et staffroll ;
- **l'audio** (`AudioSnapshot`) : boucles BGM/SE en cours avec leur volume ;
- **la partie** : chemin de choix (`choices`), file d'interlude (`chainQueue`) et métadonnées de la
  fiche (titre de scène, commentaire, verrou, vignette).

Le **chargement** (`Player.load`) et le **retour arrière** passent par le même chemin
(`restoreEntry`) : runtime restauré par `loadSaveData`, puis `stage.restore(snapshot)` et
`audio.restore(snapshot)`. Les quatre familles — texte, calques, audio, variables — sont donc
restaurées ensemble, et une sauvegarde faite pendant un interlude garde la suite prévue
(`chainQueue`). Les tests unitaires (`tests/unit/ui/player.test.ts`, bloc « persistance complète
(#91) ») vérifient chaque famille séparément, le test e2e `tests/e2e/save-load.spec.ts` vérifie en
plus que le calque `partbg` de l'ouverture est réaffiché après un chargement réel.

## Retour arrière

Chaque clic de lecture ou choix crée un point de reprise. Pendant la partie, le lecteur conserve les 100 derniers points. Une sauvegarde locale enregistre jusqu’à 50 points antérieurs en plus du point courant. Si le navigateur signale un dépassement de quota (`QuotaExceededError`), le lecteur réessaie une seule fois sans cet historique. Pour toute autre erreur, il conserve l’historique et signale l’échec dans la console. La lecture continue.

La flèche gauche et la molette vers le haut permettent de remonter la lecture, y compris après un changement de script. L’écran Historique affiche la dernière version de chaque page pour éviter de répéter le début des paragraphes.

## Texte déjà lu et skip

- Une position (`script:page:instruction:segment`, `positionKey`) est marquée **lue dès que son point
  d'arrêt est affiché** (`readSet` dans `Player`).
- Le statut est persisté dans `localStorage` (`mahoyo.read`, `settingsStore.saveRead`) **au retour au
  titre** et **quand l'onglet passe en arrière-plan** (`visibilitychange`), puis rechargé à la
  construction du player (`loadRead`) : il survit donc à un rechargement de page ou à une nouvelle
  session.
- En mode **skip**, le player enchaîne les points d'arrêt déjà lus et **s'arrête sur le premier texte
  non lu** (toast « skip interrompu : texte non lu »), sauf si le réglage `skipUnread` est actif. Le
  saut automatique des scènes déjà lues (`autoSkipRead`) suit la même règle, après confirmation
  optionnelle.
- Une attente non interruptible (`@wait canskip=0`, `@wact canskip=0`) se déroule en entier avant que
  le skip reprenne : elle ne le coupe pas.


## Stockage

| Priorité | Stockage | Quand |
|---|---|---|
| 1 | IndexedDB, base `mahoyo-saves` | cas normal |
| 2 | `localStorage`, clés `mahoyo.save.<slot>` | IndexedDB absente, refusée, bloquée ou sans réponse en 4 s (navigation privée) |
| 3 | Mémoire (perdue au rechargement) | aucun stockage accessible (un avertissement est écrit dans la console) |

`createSaveStore()` (`src/player/save-store-idb.ts`) choisit au premier accès et ne lève aucune exception à cause de l'indisponibilité du stockage. `await store.backend()` indique le stockage retenu. Les réglages (`mahoyo.settings`, `mahoyo.read`, `mahoyo.progress`, `mahoyo.story-progress`) restent dans `localStorage`, inchangés.

Dans IndexedDB, deux object stores indexés par emplacement (`"auto"`, `"quick"`, `"3"`) : `saves` (l'enregistrement sans vignette) et `thumbnails` (la data-URL). Écriture, suppression et mise à jour sont atomiques sur les deux stores, et le verrou est vérifié dans la même transaction (`SaveLockedError`). Un dépassement de quota annule la transaction : l'ancien contenu reste intact et l'appelant reçoit une erreur (le player affiche « Échec de la sauvegarde »).

## Migration depuis localStorage

À l'ouverture d'IndexedDB, chaque clé `mahoyo.save.<slot>` est :

1. lue, passée par `migrateSaveRecord` (titre de scène, commentaire, verrou et choix complétés) ;
2. écrite dans IndexedDB, puis **relue et comparée** à ce qui devait être écrit ;
3. retirée du `localStorage` **seulement si** la comparaison est exacte.

Garanties : sans perte (toute clé non vérifiée reste en place), idempotente (relancée après une interruption, elle ne crée ni doublon ni perte), jamais d'écrasement (si IndexedDB contient déjà une autre sauvegarde pour l'emplacement, elle est plus récente : l'ancienne clé est conservée), clés illisibles laissées en place. `await store.migration()` renvoie le bilan (`migrated`, `alreadyPresent`, `kept`, `unreadable`).

## Export / import JSON

Le format `mahoyo-saves` (version 1) contient la date d’export, les emplacements occupés et la progression de l’organigramme.

À l’import, le lecteur écarte l’historique de retour arrière et les macros du fichier. Les macros proviennent du scénario installé. Les points de reprise se reconstituent pendant la lecture.

- **Un emplacement verrouillé n'est jamais écrasé** : il est conservé et rapporté (`skippedLocked`). Les emplacements non verrouillés sont écrasés (`overwritten` les liste). Pour importer sur un emplacement verrouillé, le déverrouiller d'abord.
- Un emplacement importé avec `locked: true` reste verrouillé.
- La progression du flowchart est **fusionnée** (union avec `mergeStoryProgress`), jamais remplacée.
- Une entrée invalide (emplacement hors `auto`/`quick`/entier positif, enregistrement sans script, position, runtime, audio, arrêt ou scène) est ignorée et comptée (`invalid`).
- Une vignette qui n'est pas une data-URL `png`/`jpeg`/`webp` est retirée : un fichier importé ne peut pas faire charger une URL externe.
- Les métadonnées manquantes sont complétées par `migrateSaveRecord`.

Le rapport (`ImportReport`) contient `imported`, `overwritten`, `skippedLocked`, `failed` (écriture impossible, quota), `invalid` et `progressMerged`.

## Console du navigateur

Les mêmes opérations sont accessibles depuis la console.

```js
await mahoyoSaves.export(); // télécharge mahoyo-saves-AAAA-MM-JJ.json
await mahoyoSaves.import(); // ouvre le sélecteur de fichier, renvoie le message récapitulatif
await mahoyoSaves.backend(); // "indexeddb" | "localstorage" | "memory"
```

L’interface recharge la page après l’écriture d’un emplacement. Après un import depuis la console, rechargez la page pour que le lecteur récupère la progression fusionnée.

## Tests

`tests/unit/player/save-store-idb.test.ts` (IndexedDB factice `fake-indexeddb`, migration, quota, repli), `save-transfer.test.ts` (aller-retour, verrou, entrées invalides), `save-store.test.ts` (contrat commun aux quatre magasins), `tests/unit/ui/save-transfer.test.ts`.

Persistance (#91) : `tests/unit/ui/player.test.ts` — bloc « persistance complète (#91) » (sauvegarde →
chargement des texte/calques/audio/variables, retour arrière sur plusieurs pas dont un changement de
script, statut « lu » persistant entre deux sessions et arrêt du skip sur le texte non lu) ;
`tests/e2e/save-load.spec.ts` (aller-retour réel avec vignette, commentaire, verrou et calques) et
`tests/e2e/full-playthrough.spec.ts` (parcours complet).

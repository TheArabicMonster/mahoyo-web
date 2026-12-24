# Pipeline d'assets — Documentation

## Vue d'ensemble

Le pipeline convertit les assets du jeu original (PC 2012, KiriKiri/KAG3) en fichiers compatibles web. Il ne **génère ni ne distribue** d'assets sous copyright — l'utilisateur doit fournir ses propres fichiers extraits du jeu.

## Prérequis

| Outil | Rôle | Requis ? |
|---|---|---|
| Node.js ≥ 18 | Exécution du pipeline | ✅ Oui |
| `tsx` (installé via npm) | Exécution des scripts TypeScript | ✅ Oui (devDep) |
| Extracteur XP3 (`xp3extract`, `krkrExtract`, GARbro CLI, script Python…) | Extraction des archives `.xp3` | ✅ Si `--input` contient des `.xp3` (prérequis externe, non fourni) |
| Convertisseur TLG (`tlg2png` + `cwebp`, ou convertisseur TLG→WebP) | Conversion `.tlg` → `.webp` | ⬚ Recommandé pour WebP ; sans lui, décodeur intégré → `.png` (`TLG0.0`/`TLG5` seulement) |
| `ffmpeg` | Conversion audio `.wav` → **Opus/Ogg** (96 kbps stéréo / 64 kbps mono) ou AAC `.m4a` (repli Safari) | ⬚ Recommandé : activé **automatiquement** s'il est présent dans le PATH (sans lui, les `.wav` sont copiés tels quels) |

> Les outils externes sont appelés par des **gabarits de commande** (`{in}` et
> `{out}` remplacés argument par argument, sans shell) : adaptez-les à votre
> extracteur/convertisseur. Un extracteur en GUI (krkrExtract) se lance une fois
> à la main ; passez ensuite le dossier extrait à `--input` (sans `--xp3-cmd`).
>
> Les outils optionnels sont des **wrappers** : le pipeline les appelle s'ils sont
> fournis, sinon il se rabat sur la copie/décodage intégré et le signale.

## Parcours complet E1 (de l'archive au jouable)

Il faut posséder une copie du jeu PC 2012 ; le dépôt ne contient aucun asset.

1. **Extraire et convertir les assets** (`.xp3` → fichiers bruts → assets web +
   manifest) en une commande :

   ```bash
   npm run pipeline -- \
     --input ./jeu \
     --output ./public/assets \
     --work .pipeline-work \
     --xp3-cmd "<extracteur> {in} {out}" \
     --tlg-cmd "<convertisseur TLG→WebP> {in} {out}"
   ```

   - `./jeu` contient les archives (`data.xp3`, `bg.xp3`, …) **ou** les fichiers
     déjà extraits (dans ce cas, omettre `--xp3-cmd`).
   - L'extraction va dans `<work>/extracted/<archive>/`, puis le pipeline
     inventorie, convertit et écrit `public/assets/asset-manifest.json`.
   - Sans `--tlg-cmd`, les `.tlg` sont décodés en `.png` par le décodeur intégré
     (voir « Étapes »).
   - **Audio** : si `ffmpeg` est détecté, les `.wav` sont convertis en **Opus/Ogg**
     (96 kbps stéréo, 64 kbps mono ; durées vérifiées à ±20 ms) — les BGM `.ogg`
     sont copiées sans réencodage. Sans `ffmpeg`, les `.wav` sont copiés tels
     quels. Un gabarit `--audio-cmd` reste possible et prioritaire (encodeur
     personnalisé).
   - **Repli Safari** : les anciens Safari ne lisent pas Ogg/Opus. Pour cibler ces
     navigateurs, relancer la conversion avec `--audio-format aac` : les `.wav`
     sont alors produits en `.m4a` (AAC 128 kbps) ; le manifeste reflète
     l'extension réelle et le résolveur d'assets le suit (aucun changement du
     player).
   - Le gabarit audio doit **forcer le format de sortie** (`-f ogg` avec ffmpeg) :
     le pipeline écrit d'abord `<sortie>.tmp` (écriture atomique), et ffmpeg ne
     peut pas déduire le conteneur de cette extension.
   - Le résumé final liste les fichiers non convertis et le rapport
     `<work>/pipeline-report.json` (code de sortie 1 en cas d'échec).

2. **Générer les tables** (non couvertes par `npm run pipeline`) :

   ```bash
   # main.gc se trouve dans data.xp3 (dossier others/) une fois l'archive extraite
   npm run chain -- <chemin/main.gc> public/assets
   npm run timelines -- public/assets
   ```

3. **Lancer** : `npm run dev`, puis ouvrir l'adresse affichée.

Voir `npm run pipeline -- --help` pour toutes les options.

### Pipeline complet

```bash
npm run pipeline -- --help
# ou :
npm run pipeline -- \
  --input <dossier_jeu> \
  --output <dossier_web> \
  [--work .pipeline-work] \
  [--dry-run] [--strict] [--force] [--no-translation] \
  [--xp3-cmd "<extracteur> {in} {out}"] \
  [--tlg-cmd "<convertisseur TLG→WebP> {in} {out}"] \
  [--audio-cmd "<encodeur> {in} {out}"] \
  [--audio-format opus|aac] [--no-audio]
```

**Exemple :**

```bash
npm run pipeline -- \
  --input ./raw-assets \
  --output ./public/assets \
  --xp3-cmd "/usr/local/bin/xp3extract {in} {out}" \
  --tlg-cmd "/usr/local/bin/tlg2webp {in} {out}"

# Audio : conversion Opus automatique si ffmpeg est présent.
# Repli Safari (Ogg/Opus non supporté) : ajouter --audio-format aac (.m4a).
```

Les gabarits sont exécutés **sans shell** (`execFile`), avec `{in}` et `{out}`
substitués argument par argument : les noms d'assets japonais ou avec espaces ne
posent pas de problème de quoting.

### Mode dry-run

Passe `--dry-run` pour simuler le pipeline sans écrire aucun fichier. Utile pour vérifier quels fichiers seraient traités.

### Étapes individuelles

Chaque étape peut être lancée seule :

```bash
# Extraction XP3
npm run extract-xp3 -- <inputDir> <outputDir> [extractorPath]

# Conversion TLG → PNG (décodeur intégré) ou WebP (convertisseur externe)
npm run convert-tlg -- <inputDir> <outputDir> [converterPath]

# Conversion/copie audio
npm run convert-audio -- <inputDir> <outputDir> [encoderPath]

# Normalisation des scripts KAG
npm run normalize-ks -- <input.ks>
```

## Optimiser une installation existante (`npm run assets:optimize`)

Si `public/assets/` est déjà installé (pipeline déjà lancé) et que les transferts sont lourds
(images PNG de plusieurs Mo, SE WAV, `asset-manifest.json`/`image-dimensions.json` non compressés),
inutile de ré-extraire : `npm run assets:optimize` optimise **en place**, sans relancer le pipeline
(#393, plan v2 §B3).

```bash
npm run assets:optimize -- --assets public/assets
```

| Action | Détail |
|---|---|
| **Audio** | `public/assets/se/*.wav` → **Opus/Ogg** via ffmpeg (libopus 96 kbps stéréo / 64 kbps mono, durée vérifiée ±20 ms, écriture atomique). Les `.wav` sont supprimés (sauf `--keep-originals`). Les **BGM `.ogg` ne sont pas réencodées.** |
| **Images** | PNG de `bg/` et `image/` → **WebP sans perte** (suppression des PNG, sauf `--keep-originals`). `--webp-lossy` : q90 + garde-fou **SSIM ≥ 0,99** pour `bg/` et `image/ev*` seulement. **`rule/`, `lang/`, `scenario/` jamais touchés.** |
| **Manifeste** | URLs = extensions **réelles** (`.ogg`/`.webp`), `assetsVersion` recalculée, `image-dimensions.json` régénéré à partir des fichiers convertis. |
| **Rapport** | poids **avant/après par catégorie** (SE, bg, image, rule, JSON) et total, affiché en console. |

Options :

| Option | Effet |
|---|---|
| `--assets <dir>` | Dossier des assets installés (défaut : `public/assets`). |
| `--keep-originals` | Conserve les `.wav`/`.png` d'origine (utile pour comparer). |
| `--no-audio` / `--no-webp` | Désactive une des deux optimisations. |
| `--webp-lossy` | WebP avec perte q90 + SSIM ≥ 0,99 (bg/ et image/ev* uniquement). |
| `--repair` | Répare un manifeste incohérent : pour chaque URL absente, bascule vers l'extension alternative **existante** (`.png` → `.webp`, `.wav` → `.ogg`) ; rapporte les réparations et vérifie la cohérence. |
| `--check` | Vérifie que chaque entrée du manifeste a son fichier ; **code 1** si des entrées manquent (sauf `--force`). |
| `--manifest-flush-every <n>` | Réécrit le manifeste (atomiquement) tous les `n` conversions (défaut 25 ; 0 = à la fin). |
| `--force` | Autorise un dossier sans `asset-manifest.json` ou non ignoré par git ; tolère des entrées manquantes en `--check`. |
| `--dry-run` | Simule sans écrire. |

Garde-fous : le dossier doit être une installation d'assets (`asset-manifest.json`) et **ignoré par
git** (`public/assets/` l'est), sinon il faut `--force` — rien n'est jamais commité. Le script ne
touche ni aux scripts `.ks`, ni à `lang/`, ni aux tables (`story-chain.json`, etc.).

### Crash-safety et fidélité pixel (#398)

- **Manifeste incrémental/atomique** : il est réécrit (`writeManifest`, fichier `.tmp` + rename) tous
  les `--manifest-flush-every` conversions, et **les originaux (`.wav`/`.png`) ne sont supprimés
  qu'après l'écriture finale du manifeste**. Un run interrompu (Ctrl-C, crash) laisse donc toujours
  des fichiers **référencés par le manifeste** — au pire des `.webp`/`.ogg` non référencés en plus,
  sans 404.
- **Garde de fidélité** : en mode **sans perte**, l'identité pixel PNG ↔ WebP est vérifiée
  (hash des pixels RGBA décodés via ffmpeg) **avant** toute suppression ; si elle n'est pas prouvée,
  la conversion est **refusée**, le PNG est conservé et un avertissement est émis. (Le mode
  `--webp-lossy` garde son garde-fou SSIM ≥ 0,99.)

### Réparer une installation incohérente

Si une exécution précédente a laissé des entrées pointant vers des fichiers absents (cas réel #398 :
806 entrées audio `.wav` supprimés, 1 109 entrées images `.png` supprimés) :

```bash
npm run assets:optimize -- --assets public/assets --check   # diagnostic : liste les MANQUANT, code 1
npm run assets:optimize -- --assets public/assets --repair  # bascule vers .webp/.ogg existants
npm run assets:optimize -- --assets public/assets --check   # doit afficher « 0 entrée manquante »
```

`--repair` réécrit le manifeste (`assetsVersion` recalculée) et régénère `image-dimensions.json`.

### Restaurer une installation fidèle (si les images converties ne sont pas identiques)

Si le doute subsiste sur la fidélité (ancien script avec perte, échantillon non pixel-identique) :

1. Régénérer les assets **depuis les sources du jeu** avec le pipeline :
   `npm run pipeline -- --input <dossier_jeu> --output ./public/assets ...` (voir
   « Parcours complet E1 ») — les `.tlg` sources ne sont pas altérés par l'optimisation.
2. Relancer l'optimisation **durcie** : `npm run assets:optimize -- --assets public/assets`
   (identité pixel vérifiée avant chaque suppression) ;
3. Vérifier : `npm run assets:optimize -- --assets public/assets --check` doit sortir **0 entrée
   manquante**, puis smoke test navigateur (`?perf=1`) — **0 réponse 404** attendue pour
   `asset-manifest.json`/`image-dimensions.json` et les assets.

**Gains de référence** (mesurés sur l'installation réelle, 806 SE WAV + échantillon d'images) :
SE **591,8 Mo → 35,9 Mo (−94 %)** ; `se13010` 2,93 Mo → 181 Ko ; WebP sans perte des PNG de
`bg/`+`image/` réduit fortement leur poids (les PNG 1-4 Mo passent à quelques centaines de Ko) ;
`image-dimensions.json` est régénéré. Relancer le pipeline complet ensuite (`npm run build`) suffit
pour que le player et le service worker prennent la nouvelle `assetsVersion` (cache `mahoyo-assets-<version>`).

> Safari et Ogg/Opus : `assets:optimize` produit de l'Opus. Pour un build destiné aux anciens Safari,
> relancer l'installation avec `--audio-format aac` (voir section audio) plutôt que d'utiliser
> `assets:optimize` pour l'audio.

## Étapes du pipeline

### 1. extract-xp3

- **Entrée** : archives `.xp3` dans le dossier d'input (recherche récursive)
- **Déclenchement** : `--xp3-cmd "<extracteur> {in} {out}"` ; sans cette option,
  le pipeline attend un `--input` déjà extrait (sinon message explicite).
- **Sortie** : `<work>/extracted/<arborescence>/<archive>/` (un sous-dossier par
  archive), puis l'inventaire repart de là.
- **Échecs** : chaque archive est tentée ; si une extraction échoue, le pipeline
  s'arrête avec la liste des archives en échec (code de sortie 1). Aucune archive
  trouvée alors que `--xp3-cmd` est fourni = erreur explicite.
- Un extracteur en **GUI** (krkrExtract) ne convient pas comme gabarit : lancez-le
  à la main et passez le dossier extrait à `--input` sans `--xp3-cmd`.

### 2. convert-tlg

- **Entrée** : fichiers `.tlg` (images KiriKiri)
- **Sortie** : même arborescence relative
  - **sans convertisseur** : **WebP sans perte par défaut** si un encodeur est détecté
    (`sharp` en dépendance optionnelle, sinon `cwebp`), par le décodeur intégré
    `tools/tlg-decode.ts` puis encodage ; repli `.png` si aucun encodeur (#374) ;
  - **avec `--tlg-cmd`** (ou l'argument `converterPath`) : `.webp`, par l'outil externe, comme
    avant. L'outil externe prime toujours sur le décodeur intégré.
- **Décodeur intégré** (écrit pour le projet d'après la spécification publique du format, sans dépendance, PNG via le zlib de Node) :
  - `TLG0.0` (conteneur « sds », `TLG0.0\0sds\x1a` + taille) : l'image interne est décodée, les tags sont ignorés ;
  - `TLG5.0` : bandes de `blockHeight` lignes ; chaque composante (B, G, R, éventuellement A) est compressée en LZSS (fenêtre de 4096 octets, qui se poursuit d'une bande à l'autre) ou stockée brute ; reconstruction par prédicteur vertical puis cumul horizontal, couleurs décorrélées autour du vert ;
  - `TLG6.0` : blocs de 8×8 pixels, résidus en Golomb-Rice, prédicteur MED ou moyenne, 16 filtres de couleur. Vérifié au pixel près sur 8 images de la traduction dont le dépôt fournit aussi le PNG. Une variante rare (table de Golomb externe) est signalée en échec, sans bloquer les autres fichiers ;
  - fichier chiffré ou inconnu : échec avec « signature TLG inconnue ».
- **Corpus de référence** : les 32 `TLG0.0` + `TLG5.0` de l'archive (dont 15 jamais convertis, #155) sont décodés ; pour les 17 qui avaient déjà un PNG, le décodeur le reproduit au pixel près.
- **Réparer une installation existante** (assets déjà générés par l'ancien POC) : `npm run convert-tlg -- <dossier des .tlg restants> <dossier temporaire>`, copier les `.png` manquants dans `assets/image/`, puis ajouter au manifest, pour chacun, `"<nom en minuscules>": { "url": "image/<nom>.png", "source": "fg/<nom>.png", "kind": "image" }`. Sans ajout au manifest, le resolver ne les voit pas.
- Le manifest généré ne prédit plus d'échec : un `.tlg` sans outil externe devient une tâche interne (`convert-image`, sortie `.png`).
- **WebP sans perte par défaut** (#374) : les `.tlg` et `.png` des catégories
  `bg`/`image` sont convertis en WebP si `sharp` ou `cwebp` est disponible ; les rules restent en
  PNG (peu utilisées à l'exécution). Le manifest porte l'extension réelle (`.webp` ou `.png`).
  `--no-webp` force l'ancien comportement PNG.
- **WebP avec perte (optionnel, désactivé par défaut)** : `--webp-lossy bg,ev` (qualité
  `--webp-quality`, ≥ 90, `sharp_yuv`/4:4:4) réserve la perte aux fonds et images d'événement.
  Un garde-fou calcule le **SSIM ≥ 0,99** contre le PNG via `ffmpeg` ; sous le seuil, le fichier
  est ré-encodé sans perte. Sans `ffmpeg`, l'option avec perte est ignorée (message) et la
  conversion reste sans perte.
- **Obtenir du WebP avec un outil externe** : `--tlg-cmd` qui écrit directement le `.webp` reste
  prioritaire. Un convertisseur TLG natif vers WebP est rare : le plus simple est un petit script
  qui décode puis encode, par exemple avec ImageMagick ou `cwebp` :

  ```bash
  # /usr/local/bin/tlg2webp (chmod +x)
  #!/usr/bin/env bash
  set -euo pipefail
  tlg2png "$1" "/tmp/tlg-$$.png"      # décodeur TLG (externe)
  cwebp -quiet "/tmp/tlg-$$.png" -o "$2"
  rm -f "/tmp/tlg-$$.png"
  ```

  Puis `--tlg-cmd "/usr/local/bin/tlg2webp {in} {out}"`. Si votre décodeur a
  besoin d'un autre format intermédiaire, adaptez le script : le pipeline ne fait
  que substituer `{in}`/`{out}` dans les arguments.

### 3. convert-audio

- **Entrée** : fichiers `.ogg`, `.mp3`, `.wav`
- **Sortie** : `.ogg` (Opus) par défaut, `.m4a` (AAC) avec `--audio-format aac`,
  dans la même arborescence relative (le manifeste porte l'extension réelle).
- **Par défaut, sans option** : si `ffmpeg` est détecté dans le PATH, les `.wav`
  sont convertis en **Opus/Ogg** (`libopus`, 96 kbps stéréo, 64 kbps mono),
  durées vérifiées à ±20 ms (avertissement au-delà). Les `.ogg`/`.mp3` existants
  sont copiés : **les BGM déjà en OGG ne sont pas réencodées** (perte évitée sur
  un format déjà compressé).
- **Sans `ffmpeg`** : les `.wav` sont copiés tels quels (comportement de repli).
- **Avec gabarit `--audio-cmd`** : encodeur personnalisé prioritaire, ex.
  `ffmpeg -y -i {in} -c:a libopus -b:a 96k -f ogg {out}`. La sortie est d'abord
  écrite en `<sortie>.tmp` (écriture atomique) : forcez le conteneur (`-f ogg`).
- **Repli Safari (`.m4a` AAC)** : tester `canPlayType('audio/ogg; codecs=opus')`
  dans le navigateur cible ; s'il répond `""`, regénérer les assets avec
  `--audio-format aac` (AAC 128 kbps). Le manifeste contient alors
  `.m4a` et le résolveur d'assets (lecture du manifeste) est déjà tolérant à
  l'extension : c'est un **build dédié**, pas un double encodage.
- **Mesure** : le pipeline affiche en fin d'exécution le poids audio avant/après
  (ex. `596,0 Mo → 45,0 Mo (−92 %)`). Référence : ~806 SE WAV de 596 Mo
  deviennent ~45 Mo en Opus (x14), `se13010` de 3,07 Mo → ~210 Ko.

### 4. normalize-ks

- **Entrée** : fichiers `.ks` (scripts KAG en Shift_JIS)
- **Sortie** : fichiers `.ks` en UTF-8, normalisés
- **Transformations** :
  1. Détection d'encodage (Shift_JIS par défaut) → décodage en UTF-8
  2. Suppression du BOM
  3. Normalisation des fins de ligne (CRLF/CR → LF)
  4. Suppression des commandes non supportées (`@eval`, `@iscript`, `@endscript`) — remplacées par des lignes vides pour préserver les numéros de ligne
  5. Normalisation des attributs `storage=` : suppression des extensions d'image/audio, conversion en minuscules, remplacement des séparateurs de chemin par des `_`

  Exemple de transformation :
  ```
  # Avant
  @bg storage=bg/night.tlg
  [playbgm storage=bgm/rain.ogg]

  # Après
  @bg storage=bg_night
  [playbgm storage=bgm_rain]
  ```

### 4 bis. Données du moteur (`data/`)

Certains fichiers du jeu ne sont **ni des images ni des sons** mais des données lues par le
moteur à l'exécution. Le pipeline les copie tels quels (aucune conversion, aucune entrée au
manifeste) de `input/` vers `output/`, en conservant leur chemin :

| Fichier | Rôle |
|---|---|
| `data/others/envcolor.ksc` | table des **effets d'ambiance** (`@fg effect=屋外深夜`…) : gamma par canal + calques de couleur translucides. Chargée par le player (`/assets/data/others/envcolor.ksc`) ; absente, les effets d'ambiance ne sont pas appliqués (avertissement). |

- Implémentation : `tools/data-files.ts` (`ENGINE_DATA_FILES`, `installEngineDataFiles`),
  appelée par `tools/pipeline.ts` juste avant l'écriture du manifeste ;
- `--dry-run` liste les données qui seraient installées (ou absentes) sans rien écrire ;
- une donnée absente de l'entrée n'est pas une erreur : le pipeline l'ignore avec un
  avertissement, le player fonctionne sans (issue #260).

### 5. Manifest et vérification des références

Le pipeline écrit `asset-manifest.json` (clé de storage normalisée → URL web), puis
vérifie les références des scripts dans `<work>/report.json` :

- `missingStorages` : clé de base absente du manifest (image ou son) ;
- `emptyStorageRefs` : références `storage` vides (calques sans image), comptées à part ;
- `macroStorageRefs` : paramètres de macro `%…`, non résolubles statiquement (le
  runtime les résout à l'exécution).

La vérification résout comme le player (`src/core/asset-resolver.ts`) : le parser a
déjà normalisé chaque `storage` avec `storageKey` — suffixe de variante `|x`, dossier,
extension, casse et espaces retirés — puis la clé est cherchée dans le manifest, avec
un repli NFKC (casse, espaces de bordure) pour les clés d'anciens manifests (par
exemple un espace resté avant l'extension). Une référence à variante (`nom|x`) ou une
clé à espace final n'est donc pas signalée à tort. Le manifest **généré** n'écrit que
des clés normalisées (`storageKey` dans `tools/inventory.ts`) : le repli ne sert
qu'aux installations antérieures, sans régénération obligatoire. `--strict` échoue
s'il reste des `missingStorages`.

## Rapport d'exécution, erreurs et code de sortie

En fin d'exécution, le pipeline écrit trois fichiers (tous hors du dépôt) :

| Fichier | Contenu |
|---|---|
| `<output>/asset-manifest.json` | Assets produits (clé normalisée → URL web), scénarios et encodages |
| `<work>/report.json` | Vérification des références des scripts (`missingStorages`, `emptyStorageRefs`, `macroStorageRefs`, erreurs `@eval`) |
| `<work>/pipeline-report.json` | Rapport d'exécution complet : plan, totaux, **fichiers non convertis** (source, action, erreur), compteurs de vérification |

Le résumé final (console) affiche le plan, les totaux, les 20 premiers fichiers
non convertis et le chemin du rapport complet.

**Codes de sortie** :

- `0` : tous les fichiers planifiés sont produits (et, en `--strict`, aucun
  storage manquant) ;
- `1` : au moins un fichier n'a pas été converti/copié/transcodé (liste dans le
  résumé et `pipeline-report.json`), ou `--strict` avec des storages manquants,
  ou une erreur bloquante (archive `.xp3` non extraite, gabarit invalide, dossier
  de sortie non ignoré par git).

**Diagnostic** : un `.tlg` « TLG6 … non prise en charge » ou « signature TLG
inconnue » apparaît comme fichier non converti ; utilisez `--tlg-cmd` avec un
convertisseur externe pour ces fichiers.

## Sorties et dossiers ignorés par git

Aucun asset du jeu ne doit être commité. Les dossiers recommandés sont déjà dans
`.gitignore` :

- `public/assets` (sortie recommandée, aussi en lien symbolique) ;
- `.pipeline-work/` (travail par défaut : extraction brute, rapports) ;
- `decrypted/`, `tmp-*/` (anciens dossiers du POC).

Le pipeline **refuse de démarrer** si le dossier de sortie ou de travail est dans
le dépôt sans être ignoré par git : l'extraction écrirait des fichiers du jeu
committables. Le contrôle fonctionne aussi quand le dossier n'existe pas encore :
le premier lancement avec les valeurs par défaut (`./public/assets`,
`.pipeline-work/`) est donc accepté, le pipeline créant les dossiers au besoin.

Utilisez `public/assets`, `.pipeline-work/` (ou un autre dossier ignoré), ou
travaillez hors du dépôt (`/tmp/…`). `--dry-run` ne fait qu'avertir, puisqu'il
n'écrit rien.

## Structure des dossiers

```
input/            ← Dossier fourni par l'utilisateur (assets du jeu)
├── data.xp3      ← Archives KiriKiri
└── ...

output/           ← Généré par le pipeline
├── bg/           ← Images de fond (WebP)
├── bgm/          ← Musique (OGG)
├── se/           ← Effets sonores (OGG)
├── scenario/     ← Scripts KAG normalisés (UTF-8)
└── ...
```

> ℹ️ `data/scenario/` de l'archive 2012 contient, à côté des scripts `.ks`, des
> plugins `.tjs`, des scripts système chiffrés `.ttd`, des timelines `.tla` et des
> médias (`.tlg`, `.wav`) utilisés par les plugins moteur. L'inventaire ne classe
> en scénario que les `.ks` ; les médias suivent leur extension (image/son) et les
> fichiers moteur sont ignorés. Avant cette règle, tous étaient transcodés en
> `.ks` illisibles (issue #111).
>
> ⚠️ `public/assets` (dossier **ou** lien symbolique) est ignoré par git grâce à la règle `.gitignore` `public/assets`, **sans barre finale** : une règle avec barre finale (`public/assets/`) ne s'applique pas à un lien symbolique.
>
> - Un lien symbolique local vers les assets du jeu est autorisé pour le développement : il reste non suivi (donc ignoré).
> - **Ne pas lancer `npm run build` tant qu'un tel lien existe** : Vite copie le contenu du dossier lié (plusieurs Go) dans `dist/`.
> - `npm run check:assets` échoue si un lien symbolique `public/assets` a été **suivi** (commité) par git, avec un message actionnable. La correction est `git rm --cached public/assets` (le lien local reste en place).

### Contrôle anti-assets (`npm run check:assets`)

`npm run check:assets` liste les entrées suivies par git (`git ls-files -s`) et applique quatre contrôles :

- **extension d'asset hors allowlist** (`.tlg`, `.xp3`, `.ks`, `.png`, `.ogg`, polices…) ;
- **empreinte SHA-256** des placeholders : un fichier autorisé dont le contenu ne correspond plus à son empreinte est signalé, car un vrai asset peut remplacer un placeholder au même chemin ;
- **gros binaires** (plus de 256 Kio, détectés par la présence d'un octet NUL) hors allowlist, quelle que soit leur extension ;
- **lien symbolique `public/assets` suivi** par git (voir la note ⚠️ ci-dessus).

Les placeholders autorisés et leurs empreintes sont dans `tools/allowed-assets.txt` ; après ajout ou modification d'un placeholder, mettre à jour les empreintes avec `npm run check:assets -- --update`, puis relire le diff.

## Architecture technique

Chaque outil (`tools/*.ts`) exporte :
- Des **fonctions pures** testables unitairement (sans I/O)
- Une **fonction `run*(context: PipelineContext)`** pour l'intégration dans le pipeline
- Un **point d'entrée CLI** en bas de fichier (via `import.meta.url`)

Le `PipelineContext` partagé (`tools/pipeline-utils.ts`) contient :
```typescript
type PipelineContext = {
  inputDir: string;       // Dossier source
  outputDir: string;      // Dossier cible
  dryRun: boolean;        // Mode simulation
  xp3Extractor?: string;  // Chemin vers l'extracteur XP3
  tlgConverter?: string;  // Chemin vers le convertisseur TLG
  audioEncoder?: string;  // Chemin vers l'encodeur audio
};
```

## Tests

Les fonctions pures de normalisation sont testées dans `tests/unit/tools/normalize-ks.test.ts` (17 tests).
Le décodeur TLG est testé dans `tests/unit/tools/tlg-decode.test.ts` sur des `TLG5` et `TLG6` **inventés** par des encodeurs écrits dans le test (LZSS, RGB/RGBA, bandes partielles, composantes brutes, conteneur `TLG0.0`, TLG6/fichiers tronqués, PNG) : aucun asset du jeu n'est versionné.
L'outil d'audit headless est testé dans `tests/unit/tools/audit-scenario.test.ts` et `tests/unit/tools/audit-binary.test.ts` (dont la détection des fichiers binaires/médias).
Le contrôle anti-assets est testé dans `tests/unit/tools/check-no-assets.test.ts` et `tests/unit/tools/check-assets-symlink.test.ts` (lien symbolique `public/assets` ignoré par git ; lien suivi par git détecté).
L'extraction `.xp3` et le rapport d'exécution du pipeline sont testés dans `tests/unit/tools/extraction.test.ts`, `tests/unit/tools/pipeline-report.test.ts` et `tests/unit/tools/pipeline-integration.test.ts` (faux extracteur, échec de conversion, sortie non ignorée).
Le parser KAG est testé dans `tests/unit/kag/parser.test.ts` (27 tests, dont 5 pour les inline tags).

```bash
npm test           # Lance tous les tests unitaires et d'intégration
npm run audit      # Audit headless du corpus KAG complet
```

## Audit headless

L'outil `tools/audit-scenario.ts` parcourt tous les scripts `.ks` narratifs
via le moteur KAG et produit un rapport JSON + Markdown dans `reports/`.

- Les scripts système (menus, config, plugins, teatime, tracerplugin) sont ignorés.
- Les fichiers `.ks` en réalité binaires (médias de `data/scenario/`) sont détectés
  automatiquement (`detectBinaryAsset()`) : signatures PNG/TLG/RIFF (décodées en
  Shift-JIS ou UTF-16), caractères de contrôle et katakana demi-chasse. Ils sont
  exclus du cache de scripts pour empêcher le chargement via `@call`/`@jump`, et
  listés avec leur nature (image/son) dans le rapport. Voir `docs/LECTURE_COMPLETE.md`.
- Chaque script est exécuté jusqu'à `@end` ou 10 000 steps maximum.
- Les commandes inconnues, warnings et assets manquants sont collectés et agrégés.
- Les rapports sont dans `.gitignore` (ils citent des noms d'assets du jeu).

```bash
npm run audit      # Génère reports/scenario-audit.json et .md
```

## Sprites sans tags de position

Quelques TLG extraits n'ont pas de tags (`centerCorrect`, `verticalCorrect`) et s'afficheraient trop
bas ou décalés. Après `assets:sprite-meta`, lancer `npm run assets:sprite-align` (nécessite `dwebp`) :
la position est déduite en alignant le visage sur la même pose dans une autre tenue, et marquée
`estimated` dans `sprite-meta.json`. Contrôle sur les sprites connus : avec au moins deux références
concordantes, 96 cas sur 97 tombent à 2 px près. Relancer la commande après toute régénération.

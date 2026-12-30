# Notes sur les premières implémentations

Ces notes consignent les choix initiaux. Pour le comportement actuel, consultez le code et les tests du module concerné.

## Rendu

Choix faits pour `src/renderer/stage-renderer.ts` là où les contrats ne tranchent pas. Chaque point prend l'hypothèse la plus simple.

### Transitions

- **`universal`** : implémentée (#409) par un masque SVG de luminance animé (seuil sur la règle, largeur `vague`), sans canvas ; voir `docs/KAG_MAHOYO_SEMANTICS.md` §2.
- **Mécanisme du crossfade.** L'ancien fond est cloné dans un overlay qui s'estompe, révélant le nouveau fond en dessous.
- `method: "none"` ou `time: 0` applique la scène instantanément.

### Sprites

- Les sprites sont triés par `z` croissant.
- Leur position (`x`, `y`) est exprimée en pixels logiques 1280×720 et appliquée telle quelle.
- Un sprite manquant laisse un `<img>` avec une URL invalide ; le navigateur affiche une icône de rupture sans bloquer le player.

### Animations

- Mode `instant` : les animations sont ignorées.
- Sinon une `AnimationController` maintient une promesse qui se résout à la fin de la durée totale.
- `waitFor("animation", target)` attend la promesse associée.
- `hurry()` résout immédiatement toutes les animations en cours.

### Quake

- Le décalage est appliqué sur `.mh-stage` via `transform: translate(...)`.
- Un nouveau décalage est tiré toutes les 40 ms dans `±hmax` / `±vmax`.
- `quake: null` arrête le tremblement.

### Effets

- `noise.opacity` : si > 1, divisé par 255 ; sinon utilisé tel quel.
- `noise.monocro` applique un filtre `grayscale(100%)`.
- `haze` : rendu par un dégradé radial pulsé ; `power` → opacité (`power / 20`).

### Texte / Typewriter

- Les segments `{ pause: true }` sont ignorés (les pauses `[l]` sont des `StopReason`).
- `textSpeed` est le délai entre deux caractères.
- `hurry()` affiche le texte entier immédiatement.

### Textbox

- `visible: false` ou `setUserHidden(true)` passe l'opacité à 0 mais garde `pointer-events: auto`.
- `frame: false` masque le cadre.
- `textboxOpacity` règle l'opacité du fond noir.
- `fontScale` règle la taille de police de `#text`.

### Staffroll

- Rendu simple : le conteneur défile de `top: 720px` vers le haut sur `time` ms.
- `cmx` est ignoré.

### Préchargement

- `AssetRef` est un simple `string` ; on le résout comme une image.
- Un échec est loggé et résolu (pas de rejet).

### Vignette

- `captureThumbnail` utilise un canvas 2D (fond noir) puis `canvas.toBlob()`.
- En jsdom, elle retourne un Blob simulé.

### Général

- `mount()` lève une erreur au second appel.
- Les styles sont injectés dans `<head>` via une balise `<style>` unique.

## Audio

1. **Résolution des voix** : `AssetResolver` n'a pas de méthode `voice()`. Hypothèse : les voix (`voice`) sont résolues via `resolver.se()`. À trancher si un dossier `voice/` dédié est ajouté.
2. **Mode instant** : seuls les sons non bouclés des canaux `se:*` et `voice` sont ignorés. Un BGM non bouclé est joué normalement.
3. **Autoplay** : une lecture refusée par le navigateur est marquée « bloquée » et retentée par `unlock()` ou `resume()`. Un `waitFor` sur un son bloqué reste en attente jusqu'à la fin du son ou l'abort du signal.
4. **Backend** : `HTMLAudioElement` (pas de Web Audio API). Il est injectable via le 2ᵉ argument du constructeur de `WebAudioPlayer` (fonction `(url) => AudioElementLike`), pour les tests. Le contrat `AudioPlayerDeps` reste inchangé.
5. **stop avec fondu** : le canal est libéré tout de suite (un nouveau `play` peut démarrer pendant le fondu) et les `waitFor` sont réveillés immédiatement.
6. **Volume** : `master * volume du canal * volume de l'événement` ; `muted` force 0. Un `fade` modifie le volume de l'événement, pas les réglages.

## Interface

Points non couverts par les contrats ; hypothèse la plus simple retenue.

1. **Continuer (title)** : `hasContinue` → `commands.load("auto")`. Le contrat n'indique pas quel slot reprendre.
2. **Voix du backlog** : `PlayerCommands` n'a pas de commande pour rejouer une voix. `BacklogEntry.voice` est exposé en `data-voice` sans action. Il faudrait une commande `playVoice(ref)`.
3. **Flowchart** : `ScriptSummary` ne contient pas de liens entre chapitres, donc pas d'arêtes tracées, uniquement des nœuds positionnés (x/y sur 1280×720). Un nœud est cliquable s'il est `unlocked` ou `completed`.
4. **Écrans overlay vs `closeScreen`** : Échap sur `title` ne fait rien ; sur tout autre écran non-jeu → `closeScreen()`. C'est au Player de rappeler `show()` avec l'écran précédent.
5. **Sauvegarde/suppression** : confirmation gérée par l'UI (`confirm`) avant écrasement/suppression ; « Retour au titre » demande aussi confirmation.
6. **Settings** : `Partial<GameSettings>` étant superficiel, l'UI renvoie le groupe `display` ou `audio` complet à chaque changement.
7. **Ctrl-skip** : à l'appui, `setMode("skip")` ; au relâchement, retour au mode précédent si le mode courant est encore `skip`.
8. **Choix** : touches 1–9 sélectionnent un choix (ajout non demandé). Clic/Espace/molette n'avancent pas tant que des choix sont affichés.
9. **Layout** : `init(root)` crée (ou réutilise) `#ui-overlay` sous `root` ; le clic de lecture est capté par l'overlay (qui recouvre `#textbox`).
10. **CSS** : `ui-manager.css` est importé depuis `ui-manager.ts` (aucun fichier interdit modifié).

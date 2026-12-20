# Oracle PC : comparer le port au vrai moteur (#442)

L'oracle compare l'**état logique** du jeu PC 2012, exécuté par son moteur KiriKiri d'origine, à
celui du port, arrêt de lecture par arrêt de lecture. C'est la référence la plus fiable dont on
dispose :

- elle ne dépend pas de notre lecture des sources TJS (le rejeu sans affichage du port, lui, ne
  compare le port qu'à lui-même) ;
- elle ne dépend pas des vidéos PS5, dont le remaster a d'autres timings et d'autres effets.

## Principe

1. Un petit plugin TJS (`tools/oracle-pc/Override2.tjs`, code original du projet) est chargé par le
   jeu PC. À chaque `[l]`, `[p]` et `[s]`, il écrit une ligne JSON : script, label, rang de
   l'arrêt dans la page, transitions en cours, et pour les pages fore et back, le fond et chaque
   calque visible (fichier, position, opacité, z, zoom, rotation, recadrage des partbg).
2. `npm run oracle:port` écrit le même journal pour le port, en rejouant les **scripts d'origine**
   (même structure de `[l]`/`[p]` que le jeu PC).
3. `npm run oracle:compare` aligne les deux journaux par (script, label, rang) et liste les écarts
   par script et par type : fond, position du fond, calque manquant ou en trop, position, opacité,
   z, zoom/rotation, recadrage de partbg.

Les journaux ne contiennent que des noms de fichiers et des nombres, jamais de texte du jeu. Ils
restent sous `reports/` (non versionné) ; ne jamais les commiter ni les publier.

## Côté PC : produire le journal

Prérequis : la version PC 2012 installée, sur Windows ou via Wine/CrossOver sur macOS.

1. Copier `tools/oracle-pc/Override2.tjs` **tel quel** dans le dossier du jeu, à côté de
   l'exécutable. Le moteur charge de lui-même un `Override2.tjs` placé là
   (`override/Initialize.tjs`) : aucune archive `.xp3` n'est modifiée.
2. Lancer le jeu **à la main** (pas de tâche planifiée), commencer une partie et lire normalement
   ou en avance rapide (le mode « skip » du jeu convient : chaque arrêt est journalisé).
3. Les journaux apparaissent dans le **dossier de sauvegarde** du jeu (`System.dataPath`), un
   fichier par script : `mhoracle_1-0.ks.jsonl`, `mhoracle_1-1.ks.jsonl`…
4. Copier ces fichiers sur le Mac, par exemple dans `reports/oracle/pc/`.
5. Retirer `Override2.tjs` du dossier du jeu pour revenir au jeu normal.

Si rien n'apparaît : ouvrir la console du moteur (`Shift+F4` dans les builds KiriKiri qui
l'activent) et chercher la ligne `mhOracle: PC oracle loaded`. Une erreur de journalisation y
est écrite avec le préfixe `mhOracle:` ; le jeu continue de tourner.

### Lancement sans surveillance

Si un fichier `mhoracle_run.txt` est posé à côté de l'exécutable (ligne 1 : script à lancer,
ex. `1-0.ks` ; ligne 2 : nombre maximal d'arrêts), le plugin démarre ce script depuis l'écran
titre, active l'avance rapide et passe chaque `[l]`/`[p]` sans clic. Les journaux et
`mhoracle_status.txt` sont alors écrits à côté de l'exécutable. Penser à sauvegarder `savedata`
avant et à retirer les deux fichiers après.

### Quels scripts le jeu PC joue-t-il ?

Le jeu installé peut charger des archives de patch (`savedata/patches/*.xp3`) qui **remplacent**
les scripts d'origine. Sur le PC de référence, `patch1.xp3` est une traduction française : le PC
joue donc ces scripts-là, pas ceux de `data.xp3`. Le port doit rejouer **les mêmes scripts**,
sinon les arrêts `[l]` ne s'alignent pas.

Pour les obtenir tels que le moteur les lit (archives, patchs et chiffrement compris), poser à
côté de l'exécutable un fichier `mhoracle_dump.txt` (un nom de script par ligne) : au démarrage,
le plugin écrit `mhoracle_dump_<script>` (UTF-16) à côté de l'exécutable. Ces copies du texte du
jeu restent **locales** (scratchpad) : ne jamais les commiter ni les publier.

## Côté port : produire le journal et comparer

```bash
# Journal du port (scripts d'origine déchiffrés, encodage UTF-16/Shift-JIS détecté)
npm run oracle:port -- --scenario <data déchiffré>/scenario --scripts 1-0.ks,1-1.ks
# Option --chain : enchaîne les scripts comme une partie, depuis le premier de --scripts.

# Comparaison → reports/oracle/compare.md (+ compare.json)
npm run oracle:compare -- --pc reports/oracle/pc
```

## Lire le rapport

- **Alignés** : arrêts présents des deux côtés. **PC seul** / **Port seul** : branche non jouée
  d'un côté (les choix du port prennent la première option), page relue, ou `[l]` en plus ou en
  moins, ce qui est un écart en soi.
- Pendant une transition `nowait` encore en cours, le moteur n'a pas encore échangé les pages :
  le comparateur prend alors la page back du PC (l'image d'arrivée).
- Tolérances par défaut : 2 px, 3/255 d'opacité, 1 % de zoom, 0,5° de rotation.

## Limites de la version 1

- Le port rejoue chaque script depuis un état vide (sauf `--chain`) : les tout premiers arrêts
  d'un script peuvent différer du PC, qui arrive avec l'état du script précédent.
- En lancement sans surveillance, le plugin termine les animations finies avant chaque
  enregistrement (`actmgr.stopAll(false)`, ce que fait `[wact]` en avance rapide) : les valeurs
  journalisées sont les valeurs finales, comme celles du port. Un calque encore animé au moment
  de l'arrêt (cas d'une partie jouée à la main) est marqué `acting` : seule sa profondeur est
  alors comparée.
- Les calques logés dans un partbg (`partbgid=`) ne sont pas encore journalisés côté PC.
- Les choix (`[link]`, sélections) ne sont pas journalisés ; seuls `[l]`, `[p]` et `[s]` le sont.
- Le rendu pixel n'est pas comparé ici : étape suivante, captures d'écran du jeu PC aux mêmes
  arrêts, comparées à celles du navigateur.

# Mahoyo Web

Mahoyo Web permet de lire *Mahoutsukai no Yoru* (*Witch on the Holy Night*, TYPE-MOON) dans un navigateur. Le lecteur interprète les scripts KAG3 de l’édition PC japonaise de 2012. Il gère les choix, l’historique, la lecture automatique et les sauvegardes locales.

**Pour jouer, il faut une copie du jeu PC de 2012.** Le dépôt fournit le lecteur et les outils de conversion. Les scénarios, les images, les sons et les polices restent sur votre machine. Vous pouvez [tester le lecteur sans le jeu](CONTRIBUTING.md).

## Jouer

### Installer le lecteur

Utilisez Git et Node.js 22 avec npm, comme dans la [CI](docs/CI.md).

```sh
git clone https://github.com/TheArabicMonster/mahoyo-web.git
cd mahoyo-web
npm ci
```

### Préparer les fichiers du jeu

Extrayez les archives `.xp3` avec un outil compatible KiriKiri de votre choix. Conservez l’arborescence des dossiers. Dans cet exemple, les fichiers extraits se trouvent dans `../mahoyo-extrait`, à côté du dépôt.

```sh
npm run pipeline -- --input ../mahoyo-extrait --output public/assets
```

Par défaut, la commande tente aussi de télécharger la [traduction française de Moon-Trad](docs/TRADUCTION.md). Ajoutez `--no-translation` pour garder uniquement le japonais et éviter cette connexion.

Le [guide de conversion](docs/PIPELINE.md) explique comment appeler un extracteur en ligne de commande, convertir les images TLG6 et compresser les sons avec FFmpeg. En cas d’échec, consultez `.pipeline-work/pipeline-report.json` avant de poursuivre.

### Générer les chapitres et lancer la lecture

Repérez `main.gc` dans le dossier `others` extrait de `data.xp3`. Adaptez le chemin de la première commande à votre arborescence. Les deux premières commandes génèrent l’ordre des scènes, les choix et les animations de l’ouverture.

```sh
npm run chain -- "../mahoyo-extrait/data/others/main.gc" public/assets
npm run timelines -- public/assets
npm run dev
```

Ouvrez l’adresse affichée par Vite. Si le titre apparaît sans les images, vérifiez que `public/assets/asset-manifest.json` et le dossier `public/assets/scenario/` existent. Lancez `npm run audit` pour repérer les références manquantes.

### Lire et sauvegarder

Cliquez ou appuyez sur Espace pour avancer. Échap ouvre le menu et R affiche l’historique. Sur écran tactile, maintenez le doigt appuyé pour ouvrir le menu ou balayez vers le haut pour relire le texte.

Consultez les [raccourcis et les commandes de sauvegarde](docs/COMMANDES.md).

Les [sauvegardes](docs/SAUVEGARDES.md) restent dans le navigateur, à l’adresse utilisée pour jouer. Exportez-les depuis l’écran de chargement avant de changer de navigateur, de port ou de machine.

Pour essayer le mode hors ligne, lancez `npm run build` puis `npm run preview`. Seuls les fichiers déjà consultés et encore en cache sont disponibles hors ligne.

> **Gardez le dossier `dist/` privé.** La compilation y copie aussi le contenu de `public/assets/`. Après conversion, publier ce dossier reviendrait à distribuer les fichiers du jeu.

## Limites connues

L’ouverture peut présenter des écarts de rythme et de cadrage. Relancer un chapitre depuis les archives réinitialise les variables du scénario. L’édition de 2012 ne contient pas les voix du remaster et les voix du patch français nécessitent une [installation séparée](docs/AUDIO.md).

Consultez les [écarts de rendu](docs/APPROXIMATIONS.md), les [notes sur l’audio](docs/AUDIO.md) et les [problèmes ouverts](https://github.com/TheArabicMonster/mahoyo-web/issues).

## Contribuer

Le [guide de contribution](CONTRIBUTING.md) explique comment lancer les tests, signaler un problème et proposer une modification. La [documentation](docs/README.md) détaille le moteur, le rendu et les outils de diagnostic.

L’architecture du projet s’inspire de [tsukiweb-public](https://github.com/requinDr/tsukiweb-public).

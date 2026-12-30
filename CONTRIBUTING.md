# Contribuer à Mahoyo Web

## Signaler un problème

Cherchez d’abord le problème dans les [issues](https://github.com/TheArabicMonster/mahoyo-web/issues). Indiquez le navigateur, le système, la langue, les étapes pour reproduire le problème, le résultat attendu et le résultat obtenu. Pour un défaut de lecture, précisez le chapitre et l’action qui provoque le défaut.

Retirez les chemins personnels des journaux. Ne joignez ni scénario, ni capture du jeu, ni sauvegarde contenant du texte ou une miniature. Un exemple fictif suffit pour reproduire un problème du moteur.

## Tester sans le jeu

Depuis la racine du dépôt, avec Node.js 22 et npm, lancez les commandes suivantes.

```sh
npm ci
npm run lint
npm test
npm run build
npm run check:assets
npm run check:generated
```

Certains tests d’intégration sont ignorés en l’absence des fichiers du jeu. Pour exercer le parcours de lecture dans un navigateur, Playwright génère ses propres scènes dans un dossier temporaire et démarre Vite.

```sh
npx playwright install chromium firefox
npm run test:e2e -- full-playthrough
npm run test:e2e
```

Pour vérifier l’enchaînement de tous les scripts avec des données fictives, suivez le [guide de lecture complète](docs/LECTURE_COMPLETE.md). Pour tester une installation locale, consultez le [guide de revue](docs/REVIEW.md).

## Proposer une modification

1. Associez la tâche à une issue, à un épic et à une priorité. Précisez comment vérifier le résultat et mettez à jour le tableau GitHub.
2. Travaillez sur une branche dédiée, par exemple `fix/lecture-automatique`. Respectez les [conventions du dépôt](AGENTS.md).
3. Ajoutez un test ou décrivez une démonstration reproductible. Mettez à jour les guides concernés.
4. Relisez `git diff --cached` et lancez `npm run check:assets` après avoir préparé le commit. Le contrôle examine les chemins suivis et les empreintes des fichiers autorisés. Il ne détecte pas le texte du jeu copié dans du code.
5. Ouvrez une PR en français. Référencez l’issue, indiquez les vérifications exécutées et signalez celles qui manquent. Suivez les [critères de validation](docs/DEFINITION_OF_DONE.md) avant la fusion.

# Vérifier le code avec ESLint

Lancez `npm run lint` depuis la racine du dépôt. La commande analyse `src/`, `tools/`, `tests/` et les fichiers de configuration. Une erreur bloque la CI. Pour appliquer les corrections automatiques, lancez `npm run lint:fix` puis relisez le diff.

La [configuration](../eslint.config.js) reprend les règles recommandées de JavaScript et de TypeScript. Le compilateur vérifie les types pendant `npm run build`. La compilation vérifie aussi les outils, les tests et les configurations TypeScript. Elle signale les variables locales et les paramètres inutilisés. La mise en forme avec Prettier reste indépendante.

## Exceptions

- Préfixez par `_` un paramètre imposé par une interface et volontairement inutilisé.
- Expliquez chaque directive `@ts-expect-error` ou `@ts-ignore` sur la même ligne.
- Limitez une désactivation ESLint à la règle et à la ligne concernées. Justifiez-la dans le code et consignez-la ici.

Dans [la simulation de l’historique](../tests/unit/mocks/fake-browser-history.ts), deux accesseurs utilisent un alias de `this` pour accéder à l’instance depuis l’objet retourné. Les deux exceptions à `@typescript-eslint/no-this-alias` restent locales.

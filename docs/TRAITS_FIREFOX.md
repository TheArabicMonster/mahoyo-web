# Traits pendant la lecture sous Firefox (#451)

La capture du chapitre 1-2, page 90, montre deux bords fins aux colonnes 1756 et 2011 et aux lignes 122 et 377. Le carré mesure 256 pixels de côté, bords inclus. Cette forme suggère un problème de rafraîchissement partiel de l’image. La cause précise dans Firefox reste à confirmer.

Le moteur demande une couche distincte pour le texte animé. Les témoins de ligne et de page déplacent une bande de 40 cases par transformation CSS dans une fenêtre fixe. Le déplacement du fond obligeait le navigateur à repeindre le témoin toutes les 50 ms. La frappe, les ombres, le glyphe de secours et la durée du cycle restent inchangés. Le mouvement réduit garde la première case.

## Reproduction et contrôle

- Avec les ressources locales, lancer 1-2 en français, page 90, avec frappe progressive. Observer le visage pendant la première phrase et attendre au moins deux cycles du témoin. Recommencer après redimensionnement et en plein écran.
- Comparer les pixels hors du témoin une fois la phrase terminée, sur une scène immobile. Vérifier également le témoin de page et le mouvement réduit.
- Avec les ressources fictives, exécuter `npx playwright test tests/e2e/text-indicator.spec.ts tests/e2e/text-layout.spec.ts --project=chromium`. Répéter avec `--project=firefox` si disponible.

Sur Chromium, à 1188 × 708 et densité 2, une trace de 2,2 secondes en attente a enregistré 90 événements Paint et 90 RasterTask avant correction, zéro de chaque après. Deux captures après correction diffèrent uniquement dans la zone du témoin. Ces mesures caractérisent le travail de peinture sur Chromium. Elles ne prouvent pas la disparition de tout artefact intermittent sur Firefox.

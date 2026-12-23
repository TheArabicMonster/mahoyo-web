# Plan de refonte des interfaces

Statut au 22/12/2026 : **socle et cinq écrans faits** (dans l'arbre de travail, non commités) ; **Titre et Menu en jeu attendent un choix**.

| Élément | Choix | Statut |
|---|---|---|
| Socle « Aube sombre », forme Galet, survol Feuille | validé | Fait (`src/ui/theme.css`) |
| Confirmation | B, Bandeau bas | Fait |
| Charger, sauvegarder | B, Liste et aperçu | Fait |
| Réglages | A, Catégories à gauche | Fait |
| Historique | A, Page de livre | Fait |
| Flowchart | A, Chapitres en lignes | Fait |
| Titre | à choisir | En attente |
| Menu en jeu | à choisir | En attente |

Description des écrans faits : [`DESIGN.md`](DESIGN.md) §9.0, §9.4, §9.5, §9.7, §9.10 et §9.17.
Méthode : guides du skill `impeccable` (refonte, mode *Operate* pour les menus, socle qualité).

Maquette interactive, locale et non versionnée (elle lit les images du jeu de l'utilisateur) :
`reports/maquette-ui/index.html`, servie par `npm run dev` à l'adresse `/reports/maquette-ui/index.html`.

## 1. Constat de départ (avant la refonte)

| Écran | Constat |
|---|---|
| Titre | Six entrées de même poids ; « Continuer » n'arrive qu'en troisième ; anglais et français mélangés ; la mention légale touche « Extra ». |
| Menu en jeu | Dix entrées à plat, sans groupe ni état pour Auto et Skip. |
| Charger | Les emplacements vides dominent ; nom de fichier affiché (`1-2.ks`) ; boutons répétés sur chaque fiche ; bande vide à droite. |
| Réglages | Blocs dispersés sur deux colonnes, titres incrustés dans les bordures. |
| Historique | Titre anglais, barre de défilement massive, trois icônes sans libellé, aucun moyen de revenir à un passage. |
| Flowchart | La colonne unique laisse la carte presque vide ; la légende occupe beaucoup de place. |
| Tous | « Retour » change de place, de forme et de taille d'un écran à l'autre. |

## 2. Règles communes proposées

- « Retour » toujours en bas à droite, avec le rappel de la touche Échap.
- Une seule action principale par écran.
- Tous les libellés dans la langue du jeu ; aucun nom de fichier affiché.
- Une seule famille de commandes (bouton, interrupteur, choix segmenté, curseur) sur tous les écrans.
- Un seul effet de survol et de focus clavier, sans cadre, en fondu.
- Icônes SVG dessinées, d'une même épaisseur.
- Contraste d'au moins 4,5:1 pour le texte ; « réduire les animations » reste respecté.

## 3. Alternatives proposées et choix

| Écran | A | B | C |
|---|---|---|---|
| Titre | **Reprise en tête** | Colonne et vignette | Nuit au manoir |
| Menu en jeu | **Volet groupé** | Barre basse | Page de pause |
| Charger, sauvegarder | Mur de scènes | **Liste et aperçu** | Fil de l'histoire |
| Réglages | **Catégories à gauche** | Aperçu vivant | Tout sur une page |
| Historique | **Page de livre** | Passages illustrés | |
| Flowchart | **Chapitres en lignes** | Un chapitre à la fois | |
| Confirmation | **Boîte centrée** | Bandeau bas | |

Style commun : survol (Lueur, Filet, **Feuille**), forme (**Galet**, Net), ambiance (**Nuit**, Aube).
En gras : la recommandation.

**Choix de l'utilisateur (22/12/2026)** : Charger B, Réglages A, Historique A, Flowchart A, Confirmation B ; survol Feuille.
Forme Galet, moins courbée : rayons de 10 px (panneaux) et 6 px (commandes), au lieu de 14 et 9.
Ambiance « Aube sombre » : le ciel de l'écran titre assombri, bleu ardoise et accent pêche.
Titre et Menu en jeu : pas encore choisis.

## 4. Mise en œuvre

Une issue et une livraison par étape, le jeu restant utilisable entre chaque.

| Étape | Statut |
|---|---|
| 1. Socle : tokens, forme, survol, fond | Fait |
| 2. Titre et confirmation | Confirmation faite ; Titre en attente |
| 3. Menu en jeu | En attente (seuls le voile et la feuille du socle s'appliquent) |
| 4. Charger et sauvegarder | Fait |
| 5. Réglages | Fait |
| 6. Historique | Fait |
| 7. Flowchart | Fait |
| 8. Bonus (Archive, CG, musiques) | Non fait : alignement sur le socle |
| 9. Finition : clavier, tactile, portrait, contraste, tests e2e, documentation | Documentation à jour ; vérification d'ensemble à faire |

## 5. Points à trancher ou à créer

- **Fonctions nouvelles** montrées dans la maquette, non faites : revenir à un passage depuis l'historique, « Sauvegarder et quitter »,
  heure de la dernière sauvegarde dans la confirmation. Le son est déjà suspendu quand l'onglet est masqué.
- **Noms de scènes** (« Le lycée ») : les données n'ont que des identifiants (`1-2`). Les sauvegardes affichent le chapitre ;
  des noms de scènes resteraient à écrire.
- **Fonds selon la progression** (Titre C) : il faut choisir une image par étape de l'histoire.
- **Polices** : la maquette utilise celles de macOS. Pour un rendu identique ailleurs, il faudra embarquer des polices libres.
- **Fidélité** : cette refonte s'écarte volontairement des menus d'origine. La scène et le texte de lecture ne changent pas.


## Décision du 22/12/2026 (soir)

La palette reste celle du jeu d'origine (`tokens.css`, fond nuit de `night.css`). L'ambiance « Aube sombre » est abandonnée ; dispositions, coins galet et feuille sont conservés.

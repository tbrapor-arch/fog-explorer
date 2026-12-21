# Fog Explorer

Compagnon web pour [Fog of World](https://fogofworld.app) : il lit tes traces et montre les rues que tu n'as pas encore parcourues, avec le pourcentage de rues explorées par commune (Île-de-France). Il calcule aussi des itinéraires à pied (A → B ou boucle) qui passent par le plus de rues nouvelles possible.

## Fonctions

- **Commune** : rues faites ou à découvrir, pourcentage, liste des rues à finir.
- **Ma conquête de l'Île-de-France** : chaque commune est classée selon le % de km de rues faites : vierge, traversée (moins de 10 %), visitée (10 à 25 %), explorée (25 à 50 %), conquise (50 à moins de 90 %), finie (couleur dès 90 %). La progression réelle continue jusqu’à 100 %.
- **Mon plus grand réseau** : tes morceaux de traces d'un seul tenant, classés par distance à vol d'oiseau ; ceux hors Île-de-France sont signalés.
- **Ma plus grosse aire entourée** : la plus grande surface complètement enfermée par tes traces (une coupure de moins de ~12 m ne rouvre pas la boucle), avec les vides (morceaux de brouillard) qui restent à l'intérieur.

## Méthode de calcul

Fog of World mesure une surface dévoilée. Cette surface inclut les immeubles et les zones interdites, donc une ville parcourue à fond reste à quelques %. Ici, on compte plutôt les **km de rues accessibles à pied** (OpenStreetMap). Les autoroutes, les voies rapides, l'accès privé, les parkings et les voies de service sans nom sont exclus. Les trottoirs dessinés à part ne sont pas comptés, pour ne pas compter deux fois la même rue.

- Chaque tronçon est testé tous les 8 m. Un point compte s'il est près d'une trace : environ 12 m pour une rue, 18 à 25 m pour un boulevard, selon sa largeur.
- Chaque point représente une part égale du tronçon. Les portions couvertes sont bleues et les autres orange. Le calcul et les couleurs utilisent les mêmes échantillons, en Île-de-France comme à Hong Kong.
- Dans les Hauts-de-Seine, la Seine-Saint-Denis, le Val-de-Marne et à Versailles, les allées intérieures repérées dans les cimetières OpenStreetMap sont exclues des statistiques et des itinéraires. Elles restent visibles en vert clair ou en bleu si parcourues. Ce filtre nécessite les tuiles régionales mises à jour.
- Une rue est **finie** quand toute sa longueur échantillonnée est couverte. La fiche locale permet de comparer avec les anciens seuils sur les mêmes traces. Les anciens bilans sont conservés.
- Les chemins des parcs, les sentiers et les escaliers ont leur propre %.
- **Itinéraires** :
  - de A à B (direct, équilibré, aventure). Chaque point peut être choisi par adresse, GPS, gare ou sur la carte.
  - jusqu’à trois boucles distinctes de 2 à 12 km. Le calcul privilégie les rues nouvelles, la proximité de la distance choisie et les parcours avec peu de tronçons répétés. Si une boucle est trouvée à ±5 %, seules les variantes dans cette marge sont proposées. Sinon, la marge passe à ±15 %.
  - **cocher une commune** : on part d'une gare ou de sa position, on ramasse le plus de rues nouvelles de la commune, puis on finit à une gare ou on revient au départ.
- Option « charme » : petites rues, passages et escaliers privilégiés, grands axes évités.
- Export GPX et Google Maps. Synchro Dropbox automatique.

## Confidentialité

- **Ce dépôt ne contient aucune donnée personnelle.** Seulement du code.
- Tes traces sont décodées et analysées **dans ton navigateur**. Elles restent dans le stockage local de l'appareil (IndexedDB) et ne sont envoyées à aucun serveur.
- Les rues, les gares et les **limites des communes** sont publiées avec l'appli (construites une fois par mois par `tools/`, à partir d'OpenStreetMap et de geo.api.gouv.fr) puis **gardées sur le téléphone**. Ouvrir une commune, en chercher une par son nom ou trouver celle où tu es ne demande rien à aucun serveur.
- Services tiers appelés, sans tes traces :
  - Esri (gris clair) ou OpenStreetMap France : le fond de carte ;
  - Géoplateforme IGN : la recherche d'adresse ;
  - Overpass et geo.api.gouv.fr : seulement en secours, si les données publiées avec l'appli sont absentes.
- Le bouton « Ma position » place un point sur la carte. La position reste dans l'appareil et le GPS s'arrête quand l'appli passe en arrière-plan.
- La synchro Dropbox est en lecture seule (OAuth PKCE, sans serveur ni secret). Le jeton reste dans ton navigateur.
- Aucun traceur, aucun cookie, aucune police ou script externe. Leaflet, JSZip et la police Manrope (licence OFL) sont inclus dans `vendor/`.
- Le bouton « Effacer toutes mes données » vide tout le stockage local et révoque le jeton Dropbox.

## Fluidité

- Tous les calculs lourds (croisement des rues et des traces, pourcentages, itinéraires, plus grand réseau, plus grosse aire entourée) tournent dans un *worker* (`js/worker.js`) : la carte ne se fige plus pendant un calcul.
- L'aire entourée est calculée réseau par réseau, toujours à pleine résolution (chaque ligne de la grille est gardée en segments, pas case par case) : la tolérance de ~12 m est la même pour un quartier ou pour un réseau de 100 km, et quelques secondes au plus sur téléphone pour 1,5 million de pixels explorés.
- L'appli s'ouvre depuis son cache sans attendre le réseau. Une nouvelle version se télécharge en arrière-plan, puis l'appli propose de recharger.
- Les rues d'une commune sont dessinées en trois tracés au lieu d'un par tronçon, et la carte des 1 300 communes en une forme par couleur.
- Sur téléphone, le panneau se tire à trois hauteurs (réduit, moitié, plein écran). Réduit, il laisse toute la carte et garde le résumé en une ligne.

## Format Fog of World

Ce sont des tuiles zlib. La grille fait 512×512 tuiles de 128×128 blocs, et chaque bloc est un bitmap de 64×64 pixels, soit environ 6 m par pixel à Paris. Voir `js/fog.js`. Le format a été documenté par le projet [Fog Machine](https://github.com/CaviarChen/fog-machine).

## Fiabilité et tests

- Un snapshot ou une synchro Dropbox contenant une tuile reconnue mais illisible est refusé. La dernière sauvegarde reste disponible. Un fichier entièrement absent de la source ne peut pas être détecté sans inventaire de référence.
- Dans Données, « Vérifier mes cartes hors ligne » relit les fichiers locaux. Le téléchargement ne remplace que les fichiers manquants, endommagés ou périmés. La vérification utilise les empreintes SHA-256 publiées, ou la décompression et le contrôle du contenu pour les anciens lots.
- La publication exécute les tests avant de construire le site. Si le téléchargement Geofabrik échoue, elle réutilise les rues du cache ou les fichiers déjà en ligne, en conservant leur date. Si aucune copie valide n’est disponible, le site existant reste en place.
- Tests locaux avec Node 24 et Python équipé de Playwright et Chromium. La variable facultative `CHROMIUM_PATH` permet de choisir un exécutable local.

```sh
node --test tools/test_*.mjs
python -B tools/test_release.py
python -B tools/test_storage.py
python -B tools/test_route_menu.py
python -B tools/test_offline.py
node tools/bench_history.mjs
```

## Mesures de performance

- `node tools/bench_history.mjs` mesure les réseaux et les aires entourées sur 1 612 800 pixels simulés.
- `node tools/bench_communes.mjs /chemin/vers/communes.json.gz` utilise le [fichier public des communes](https://tbrapor-arch.github.io/fog-explorer/data/communes.json.gz) en local. La première mesure inclut le décodage et la création des index. Les trois suivantes recalculent les compteurs avec les limites déjà chargées.
- Le repérage conserve les positions paires sur les deux axes. Les tests de limites utilisent les coordonnées originales, y compris pour les trous dans les polygones. La vérification complète des cartes téléchargées démarre à la première ouverture de Données.
- `node tools/bench_routes.mjs` mesure séparément le rattachement de 121 gares et les deux sorties sur une grille simulée de 10 000 points. Comparer les médianes de neuf passages sur la même machine et vérifier les longueurs obtenues.

## Organisation du code

`app.js` initialise la carte et coordonne les onglets. `routingUI.js` gère les choix de départ, d’arrivée et les itinéraires. `conquest.js` gère la carte régionale, les filtres et le recalcul des communes. `history.js` conserve les six communes récentes et `sync.js` gère les imports et la synchronisation Dropbox.

`initWorker.js` transmet les demandes et les annulations à `worker.js`. Les recherches de parcours peuvent s’arrêter entre deux étapes. Les téléchargements partagés continuent pour les autres utilisateurs du cache. Les pourcentages enregistrés deviennent obsolètes quand la version des cartes change.

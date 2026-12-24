# Dré

« Dré dans l'pentu », en Savoie : tout droit dans la pente.

Application web qui génère des parcours de course à pied autour d'un point de départ en **maximisant le dénivelé positif**.

En ligne : https://roovaadii.github.io/D-Routing-/

## Fonctionnalités

- **Départ** : adresse ou lieu avec propositions pendant la frappe, position GPS ou toucher la carte (le marqueur se déplace).
- **Objectif** : *distance* (curseur 2–42 km) ou *dénivelé* (curseur 50–1 500 m de D+ : le parcours le plus court qui atteint ce dénivelé). Marge ±5 / ±10 / ±20 %, avec la plage affichée (« entre 11,4 et 12,6 km »).
- **Type de sortie**
  - *Parcours varié* : une boucle qui enchaîne les vraies montées du coin.
  - *Répétitions de côte* : en « Auto », la meilleure côte du coin, montée autant de fois que la distance (ou le dénivelé visé) le demande ; avec N montées par côte, un circuit de plusieurs côtes, chacune montée N fois.
- **Arrivée ailleurs** : finir à une gare, ou rentrer du travail ; 9 km au plus à vol d'oiseau entre les deux.
- **Côtes du coin** : les 12 plus belles montées autour du départ, avec nom, longueur, pente et profil, chacune entière du pied au sommet (un replat ou un petit creux ne la coupe pas) ; la sortie se construit autour de celle qu'on touche.
- **Points d'eau et toilettes** à moins de 70 m du parcours, avec le kilomètre du premier point d'eau.
- **Partage** : un lien qui contient tout le parcours (rien n'est stocké sur un serveur), et une affiche avec tracé, profil et chiffres.
- **Options** : remonter une même côte 1 fois / 2 / 3 / sans limite et nombre de montées au plus 2 / 3 / 5 / sans limite (parcours varié), ne pas repasser au même endroit, éviter les escaliers. Surface : mixte, route ou chemin.
- **Résultat** : D+ / D−, altitude min–max, D+/km, nombre de montées, profil altimétrique interactif synchronisé avec la carte, 3 variantes, export **GPX**.
- **Recherche visible** : vague de petites tuiles pendant le téléchargement, rues qui apparaissent à leur arrivée, courbes de niveau dévoilées depuis le départ, parcours testés qui se dessinent puis s'éliminent jusqu'aux 3 retenus. Rejouée en accéléré si le terrain est déjà là ; réduite au minimum si le système demande moins d'animations.
- **Application installable (PWA)** : icône, écran de lancement, ouverture instantanée, fonctionnement hors connexion dans les zones déjà chargées, mise à jour proposée dans l'appli, dernier parcours retrouvé à la réouverture.

## Données (gratuites / ouvertes)

| Besoin | Source |
|---|---|
| Réseau routes et chemins | OpenStreetMap via les tuiles vectorielles OpenFreeMap (zoom 14, couche *transportation*), topologie recalculée (`js/ofmnet.js`) |
| Altitude en France | IGN RGE ALTI (modèle du **sol nu**, licence ouverte), via le WMS de la Géoplateforme |
| Altitude ailleurs / secours | Tuiles Terrarium (Mapzen / AWS Open Data : SRTM, etc.) |
| Adresses | Géoplateforme (Base adresse nationale, IGN) en France ; Nominatim (OpenStreetMap) ailleurs |
| Points d'eau, toilettes | OpenStreetMap, couche *poi* des mêmes tuiles |
| Fond de carte | Tuiles vectorielles OpenFreeMap (OpenMapTiles / OpenStreetMap), affichées par MapLibre GL JS (copié dans `vendor/`) avec un style maison |

## Comment le D+ est calculé (et pourquoi c'est fiable)

Les modèles d'altitude gratuits ont du « bruit » de quelques mètres. En ville, le SRTM mesure en partie le haut des bâtiments. Additionner toutes les petites variations gonfle le D+, et un optimiseur qui cherche le D+ va justement chercher ce bruit (ou une suite de petits escaliers). Pour l'éviter :

1. le modèle de terrain est lissé, et l'IGN (sol nu) est utilisé en France ;
2. le D+ affiché utilise un **seuil d'hystérésis de 5 m**, comme une montre GPS : une variation n'est comptée qu'une fois confirmée ;
3. l'optimiseur maximise une **qualité de montée** : une bosse de moins de 6 m ne rapporte rien, une montée de 25 m ou plus compte pleinement. Les parcours en « dents de scie » perdent donc face aux vraies côtes ;
4. sur les ponts et dans les tunnels, galeries et puits de secours compris, l'altitude est interpolée entre les extrémités, au lieu de suivre le fond de vallée ;
5. en bord de mer, les cases IGN faussées par l'absence de donnée sont écartées et l'altitude du rivage est prolongée sur les quais et jetées.

## Algorithme (rapide plutôt qu'exact)

- Graphe piéton construit depuis OSM, avec l'altitude échantillonnée tous les 15 m.
- **Montées candidates** : programmation dynamique sur les arêtes montantes (coût linéaire). Pour chaque nœud et chaque tranche de longueur, elle garde la montée la plus haute qui y aboutit.
- **Boucle** : recherche heuristique en environ 3 s dans un Web Worker. Les solutions sont des suites de points de passage et de montées, reliées par un A\* attiré par les pentes et pénalisant les tronçons déjà empruntés. On combine générations aléatoires, réparation de la distance, mutations et « niches » pour garder des variantes différentes.
- **Ne pas repasser au même endroit** (option, active par défaut) : revenir sur les mêmes mètres est interdit par une règle, pas une préférence ; reprendre plus loin la même rue (même nom OSM) sur une autre portion est seulement évité. Les voies jumelles (trottoir et chaussée, deux sens d'un boulevard) comptent comme une seule (`findTwins`), les mètres répétés sont mesurés sur le tracé lui-même (`repeats`), et un parcours qui en a plus de 120 passe après tous les autres. Si l'objectif de D+ devient inatteignable, l'appli le dit.
- **Plage respectée** : les parcours dans la marge demandée passent toujours avant les autres.
- **Côte ×N** : score = N × gain de la côte, avec pénalités si l'accès est trop long ou la distance hors plage.
- **Pas d'allers-retours en impasse** (parcours varié) : chaque retour sur ses pas coûte (15 points + 0,15 par mètre), y compris par une voie parallèle (trottoir et chaussée, escalier et rue), et les points de passage ne sont jamais placés au bout d'une impasse.
- **Compter les montées** (`mainClimbs`) : une montée compte si elle fait au moins un dixième du relief de la sortie, et au moins 10 m. Un replat ou une petite descente au milieu d'un col ne le coupe pas en deux. Le D+, lui, garde son seuil fin de 5 m.
- **Nombre de montées limité** (option) : au-delà des N plus grandes montées, une montée ne rapporte plus rien et coûte.
- **Objectif dénivelé** (ajout, le mode distance est inchangé) : le score vise la valeur de D+ demandée (forte pénalité sous la marge, plus légère au-dessus), puis départage par la longueur : plus court = mieux. Les réparations de la recherche visent le D+ au lieu de la distance ; en répétitions « Auto », N est le nombre de montées juste suffisant.

## Organisation du code

Aucune compilation : modules JavaScript natifs, bibliothèques copiées dans `vendor/`.

| Fichier | Rôle |
|---|---|
| `js/app.js` | Chef d'orchestre : départ, préchargement, génération, résultat |
| `js/sheet.js`, `js/controls.js`, `js/place.js`, `js/results.js`, `js/profile.js` | Interface : feuille, réglages, adresse, résultats, profil |
| `js/hills.js`, `js/pois.js`, `js/share.js` | Côtes du coin ; eau et toilettes ; lien et affiche |
| `js/map.js`, `js/scene.js` | Fond de carte ; tout ce qui s'anime dessus (deux calques WebGL) |
| `js/terrain.js` ↔ `js/worker.js` | Dialogue avec le Web Worker, qui charge le terrain et cherche les parcours |
| `js/ofmnet.js`, `js/elevation.js`, `js/graph.js`, `js/router.js` | Réseau, altitudes, graphe, recherche |
| `sw.js`, `js/pwa.js` | Hors connexion, mises à jour, installation |
| `js/diag.js` | Journal de diagnostic : ajouter `#diag` à l'adresse |

## Style

Il découle du logo : lames droites séparées par 3 px, coupes nettes, noir franc, aucun arrondi. L'orange est réservé à la pente et au tracé. Le profil est fait de lames, comme le symbole ; le curseur est une règle graduée à aiguille fine ; le bouton principal a le pan coupé d'un de ses immeubles. Grands chiffres en Anybody (comme le mot du logo), tout le reste en Archivo.

## Lancer en local, publier

```
python3 -m http.server 8080
node tools/release.mjs      # avant chaque publication
```

`tools/release.mjs` inscrit une nouvelle version dans `sw.js`. **Sans lui, les appareils qui ont déjà ouvert l'appli gardent l'ancienne version.** `--check` vérifie qu'il n'a pas été oublié. `tools/icons.cjs` régénère icônes, écrans de lancement et logo d'`index.html` à partir de `tools/logo.cjs` (seulement si le dessin change). Le dépôt et l'adresse gardent l'ancien nom, D-Routing, pour ne pas casser les applis installées ; les clés de stockage `dplus-*` aussi.

## Tests

```
node tests/synthetic.mjs                 # moteur sur un relief synthétique
node tests/goal.mjs                      # objectif dénivelé, relief synthétique
node tests/places.mjs dulong             # réglages respectés sur un vrai terrain (dulong, montmartre, montmorency, lyon, brest)
node tests/features.mjs lyon             # côte imposée, arrivée ailleurs, tunnels
node tests/bench.mjs                     # qualité et vitesse de la recherche
NODE_PATH=$(npm root -g) node tests/app.cjs phone <dossier>   # l'appli dans Chromium : phone, desktop, features, share, geo, dulong, pwa, update
```

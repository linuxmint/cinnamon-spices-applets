<img src="https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/files/atlas-meteo@fran/icons/logo.svg" width="128" alt="Logo d'Atlas Meteo : un soleil derrière la Terre et un nuage">

# Atlas Meteo

[English](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/atlas-meteo%40fran/README.md) · **Français**

**La météo de la France et du monde dans votre panneau Cinnamon : 15 jours de prévisions, la pluie dans l'heure, un globe animé et des cartes cliquables de tous les pays.**

Une applet pour Linux Mint Cinnamon, en français, allemand, anglais, espagnol, italien et portugais. Elle utilise les modèles de Météo-France (AROME) via Open-Meteo, sans compte ni clé d'API.

![Fenêtre d'Atlas Meteo pour New York : alerte officielle, conditions actuelles, pluie dans l'heure, prochaines 24 heures et prévisions sur 15 jours](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot.fr.png)

![Le globe va de Paris à Tokyo en zoomant, puis affiche la météo des villes voisines](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-flight.gif)

Le panneau affiche l'icône du temps et la température. Cliquez dessus pour ouvrir les prévisions complètes.

---

## Fonctions

- **Panneau** : icône météo et température, et `☂ 14h25` quand la pluie arrive dans l'heure.
- **Conditions actuelles** : température, ressenti, vent et rafales, humidité, pression, indice UV, visibilité, lever et coucher du soleil.
- **Pluie dans l'heure** : courbe d'intensité et bandeau de 12 cases de 5 minutes (modèles Météo-France AROME et AROME-PI), avec un résumé du type « Pluie faible à partir de 23h15 » et une notification si vous le souhaitez.
  - Anti fausses alertes : une trace isolée est ignorée, et la pluie doit être confirmée par AROME HD (1,3 km) à ±15 minutes. Sinon l'applet indique « bruine / averse possible ».
  - À l'étranger : modèles DWD ICON-D2 (Europe centrale) et NOAA HRRR (États-Unis, sud du Canada). Là où aucun modèle ne calcule au quart d'heure, l'applet affiche « Non disponible ».
- **Alertes officielles** : vigilances des services météo nationaux (toute l'Europe dont la France par département, États-Unis), avec leur texte complet, un `⚠` dans le panneau et une notification à partir du niveau orange. Ailleurs, l'applet affiche « non disponible ».
- **Prochaines 24 heures** : icônes, courbe de température et précipitations, heure par heure.
- **15 jours** : icônes jour et nuit, cumul de pluie, minimales et maximales avec une barre de températures, vent (alerte dès 60 km/h de rafales). Un clic sur un jour affiche son détail heure par heure.
- **Indice de confiance** de 1 à 5 pour chaque jour : l'accord entre les 51 scénarios du modèle d'ensemble ECMWF, sur les températures et la pluie. Le détail d'un jour montre les fourchettes de températures et la part de scénarios pluvieux.
- **Carte de France** : régions colorées selon la température, et 22 villes avec leur météo en direct, plus celle du lieu choisi. Les étiquettes ne se chevauchent pas. Un clic n'importe où sur la carte donne les prévisions de la commune.
- **Globe terrestre animé** : à l'ouverture de la carte, la Terre arrive, tourne et zoome jusqu'à votre pays. Il va ensuite directement au lieu choisi dans la recherche ou les favoris et zoome sur lui, avec son pays en surbrillance et la nuit en temps réel. À l'arrivée, les grandes villes voisines affichent leur météo du moment. Un clic passe l'animation, et un réglage la désactive.
- **Cartes cliquables de tous les pays** : à l'arrivée, un clic n'importe où sur le globe, ou sur une ville, donne les prévisions de cet endroit.
- **Recherche** par nom de ville ou code postal, et **favoris** (☆ à côté du nom du lieu).
- **Menu des favoris** : le bouton « Favoris (n) ▾ » montre la météo actuelle de chaque favori. Un clic affiche le lieu, ✕ le retire.
- **Unités au choix** : °C ou °F, km/h, mph, m/s, nœuds ou Beaufort, hPa, inHg ou mmHg, mm ou pouces, 24 h ou AM/PM. Par défaut, celles de votre région.
- **Toujours à jour** : actualisation dès le retour du réseau ou à la sortie de veille, et prévisions de secours de MET Norway si Open-Meteo ne répond pas.
- **Trois tailles de fenêtre** : compacte, moyenne ou complète, avec le petit curseur en bas à droite des prévisions (clic, glisser ou molette).
- **Petits écrans** : la page défile quand elle dépasse la hauteur de l'écran.
- **Huit thèmes de couleurs** : Nuit, Graphite, Noir, Aurore, Crépuscule, Lavande, Plein jour et Papier, avec l'icône palette à côté du curseur.
- **Info-bulles** sur les icônes météo et les barres de confiance.
- **Notes de version** : un clic sur le numéro de version montre ce qui a changé.
- **Menu ⋮** : À propos (crédits, licences), Sources des données et aide, Signaler un problème, Paramètres.

## Captures d'écran

**Dans le panneau : pluie, alerte orange et température**

![Dans le panneau : pluie, alerte orange et température](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-panel.fr.png)

**Alertes officielles pour New York, avec leur texte complet**

![Alertes officielles pour New York, avec leur texte complet](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-warnings.fr.png)

**La fenêtre compacte dans les huit thèmes de couleurs**

![La fenêtre compacte dans les huit thèmes de couleurs](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-themes.fr.png)

**Le globe en vol, avec la nuit en temps réel**

![Le globe en vol, avec la nuit en temps réel](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-globe.fr.png)

**Météo du moment dans les grandes villes d'un pays**

![Météo du moment dans les grandes villes d'un pays](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-country.fr.png)

**Carte de France détaillée**

![Carte de France détaillée](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-france.fr.png)

## Prérequis

- **Linux Mint** avec le bureau **Cinnamon**, ou toute distribution qui utilise Cinnamon, en version 6.0 ou plus (Linux Mint 21.3 ou plus). Testé sur Linux Mint 27 (Cinnamon 6.8, X11 et Wayland), 22.3 (Cinnamon 6.6) et 21.3 (Cinnamon 6.0).
- Une connexion Internet. Rien d'autre à installer.

## Installation

Ouvrez **Paramètres système → Applets → Télécharger**, cherchez **Atlas Meteo** et installez-la, puis ajoutez-la au panneau depuis l'onglet **Gérer**.

## Paramètres

Au premier lancement, le lieu de départ est la ville de référence de votre fuseau horaire (Paris en France), sans aucune requête de géolocalisation. Il suffit ensuite de chercher votre ville.

Le plus simple est de choisir le lieu depuis la recherche ou la carte de l'applet. Les autres réglages sont dans *clic droit → Configurer* :

| Paramètre | Rôle |
|---|---|
| Nom affiché, sous-titre, latitude, longitude | Le lieu des prévisions (d'après le fuseau horaire au départ) |
| Animer le globe terrestre | Jouer l'animation à l'ouverture de la carte et au changement de lieu |
| Taille de la fenêtre | Compacte, moyenne ou complète (aussi réglable avec le curseur de la fenêtre) |
| Thème de couleurs | Huit thèmes, dont deux clairs |
| Raccourci clavier | Ouvrir la fenêtre au clavier (aucun par défaut) |
| Température dans le panneau | Afficher ou masquer la température à côté de l'icône |
| Temps en toutes lettres, icône monochrome | Deux options d'affichage du panneau |
| Arrivée de la pluie dans le panneau | Afficher `☂ 14h25` quand la pluie arrive dans l'heure |
| Notification de pluie | Prévenir quand la pluie arrive dans l'heure |
| Alertes officielles, notification d'alerte | Afficher les alertes ; prévenir pour une alerte orange ou rouge |
| Langue, unités, format de l'heure | Automatiques par défaut |
| Actualisation des prévisions | De 5 à 180 minutes (20 par défaut) |
| Actualisation de la pluie dans l'heure | De 5 à 30 minutes (5 par défaut) |

## Sources des données

Toutes gratuites et sans clé d'API :

- **Prévisions** et **pluie dans l'heure** : [Open-Meteo](https://open-meteo.com) (modèles Météo-France AROME, AROME HD et ARPEGE, ECMWF, DWD…).
- **Indice de confiance** : API d'ensemble d'Open-Meteo, modèle ECMWF IFS (51 scénarios).
- **Prévisions de secours** : [MET Norway](https://api.met.no), CC BY 4.0.
- **Alertes** : [MeteoAlarm](https://meteoalarm.org) (EUMETNET, CC BY 4.0), DWD via [Bright Sky](https://brightsky.dev), [National Weather Service](https://www.weather.gov). Les zones (`alertzones.json`) sont simplifiées : tout près d'une limite de zone, l'alerte voisine peut s'afficher.
- **Recherche et géocodage** : Open-Meteo Geocoding et [geo.api.gouv.fr](https://geo.api.gouv.fr) (communes, codes postaux, clic sur la carte en France). À l'étranger, un clic sur la carte prend le nom de la ville la plus proche dans une liste incluse dans l'applet.
- **Contours des régions** : [gregoiredavid/france-geojson](https://github.com/gregoiredavid/france-geojson), simplifiés par `tools/build_meteo_assets.py` (à la racine du dépôt), qui dessine aussi les 14 icônes météo.
- **Contours du globe et villes du monde** (`worldmap.json`, `worldcities.json`) : [Natural Earth](https://www.naturalearthdata.com), domaine public, préparés par le même script.

## Développement

Pour travailler directement dans le dépôt, remplacez la copie par un lien, puis rechargez l'applet après chaque modification :

```bash
ln -sfn "$PWD/atlas-meteo@fran" ~/.local/share/cinnamon/applets/atlas-meteo@fran
gdbus call --session --dest org.Cinnamon --object-path /org/Cinnamon \
  --method org.Cinnamon.ReloadXlet 'atlas-meteo@fran' 'APPLET'
```

Les erreurs sont écrites dans `~/.xsession-errors`.

### Signaler un problème

Le menu ⋮ → *Signaler un problème* ouvre un formulaire GitHub prérempli. L'applet n'envoie rien elle-même et montre d'abord les informations techniques : versions, langue, unités, écran, processeur, erreurs récentes. Les lieux, coordonnées, favoris et recherches en sont retirés.

### Traductions

L'allemand, l'espagnol, l'italien et le portugais (orthographe brésilienne) ont été rédigés avec Claude et n'ont pas encore été relus par des natifs : les corrections sont bienvenues.

Les textes du code sont en anglais et les traductions dans `po/`. Pour ajouter une langue, copiez `po/atlas-meteo@fran.pot` en `po/<langue>.po`, traduisez-le, puis lancez `tools/update_po.py`. La fenêtre de paramètres suit la langue du système et a besoin du fichier compilé :

```bash
mkdir -p ~/.local/share/locale/fr/LC_MESSAGES
msgfmt -o ~/.local/share/locale/fr/LC_MESSAGES/atlas-meteo@fran.mo atlas-meteo@fran/po/fr.po
```

## Crédits

- Créé par **François Billard**.
- ✦ **Made with Claude.** Cette applet a été développée avec l'aide de Claude (Anthropic). L'auteur l'a conçue, testée et validée.
- Données météo : Open-Meteo (CC BY 4.0), à partir des modèles de Météo-France, de l'ECMWF et du DWD.

## Licence

Code sous licence MIT — voir [LICENSE](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/atlas-meteo%40fran/files/atlas-meteo@fran/LICENSE).

Les contours des régions (`francemap.json`) proviennent d'IGN Admin Express via france-geojson, sous Licence Ouverte 2.0 / Etalab. Les données météo (Open-Meteo) et la recherche de lieux (GeoNames) sont sous CC BY 4.0 et sont créditées dans le menu « À propos ».

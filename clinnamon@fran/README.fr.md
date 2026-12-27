<img src="https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/files/clinnamon@fran/icon.png" width="112" alt="Icône de Clinnamon : deux anneaux d'utilisation concentriques">

# Clinnamon

[English](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/clinnamon%40fran/README.md) · **Français**

**Le chat, les sessions Claude Code et l'usage du forfait, réunis dans une seule applet.**

Voyez quand Claude Code vous attend, discutez avec lui et gardez un œil sur votre forfait Claude, depuis votre panneau Cinnamon.

Une applet pour le bureau Cinnamon (Linux Mint), en treize langues. Elle utilise la connexion du Claude Code déjà présent sur votre ordinateur : aucune clé à copier, aucun mot de passe à saisir.

*Projet indépendant, sans lien avec Anthropic ni approbation de sa part. « Claude » et « Claude Code » sont des marques d'Anthropic.*

![Clinnamon ouverte sur ses deux onglets : Usage, avec les limites de session et de semaine, et Chat, avec une réponse à propos d'un script](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot.fr.png?v=1.9.1-graphite)

**Trois fonctions dont vous ne voudrez plus vous passer :**

1. 🔔 [**Savoir quand un Claude Code vous attend**](#-savoir-quand-un-claude-code-vous-attend), même dans un terminal caché derrière dix fenêtres.
2. 🎯 [**Des prompts système en un clic**](#-des-prompts-système-en-un-clic) : une réponse courte, un traducteur, un expert qui voit vos angles morts, et tous ceux que vous ajoutez.
3. 🪟 [**Des fenêtres qui se détachent**](#-des-fenêtres-qui-se-détachent) : plusieurs chats Claude côte à côte sur votre bureau.

Le panneau, lui, affiche deux anneaux et deux pourcentages : votre session de 5 heures (anneau extérieur) et votre semaine (anneau intérieur). Un clic dessus ouvre la fenêtre.

## 🔔 Savoir quand un Claude Code vous attend

Vous lancez une tâche dans un terminal, vous passez à autre chose, et vous découvrez dix minutes plus tard que Claude attendait un « oui » depuis la deuxième minute. C'est fini : **le panneau change de couleur**.

![L'applet dans le panneau : au repos, bleue quand Claude travaille, orange et clignotante quand il attend une réponse, verte quand il a fini, rouge quand une réponse a échoué](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-activity.fr.gif?v=1.9.1-graphite)

- **Toutes les sessions Claude Code de l'ordinateur** sont suivies, dans les terminaux et les éditeurs, ainsi que les chats de l'applet.
- **Rien à configurer** : aucun *hook*, aucun changement dans vos réglages Claude Code, et rien n'est décompté de votre forfait.

**Laquelle attend ?** Ouvrez la fenêtre : chaque session de terminal a sa ligne, avec son nom et son état. **Un clic met son terminal au premier plan.**

![Trois sessions Claude Code en haut de la fenêtre : l'une attend une réponse, une autre a fini, la dernière travaille](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-sessions.fr.png?v=1.9.1-graphite)

**Simple coup d'œil ?** Passez la souris sur l'applet : vos limites, le temps avant leur réinitialisation, et ce que fait chaque session.

![L'infobulle au-dessus du panneau : limites de session, de semaine et de Fable avec leur réinitialisation, puis trois sessions avec leur état](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-tooltip.fr.png?v=1.9.1-graphite)

**Vous préférez les notifications ?** Celles du système ont un bouton *Y aller* qui mène à la bonne fenêtre. Choisissez les couleurs, les notifications, les deux ou rien, et votre couleur pour chaque état, dans *Réglages → Activité*.

## 🎯 Des prompts système en un clic

Ne tapez plus sans cesse les mêmes consignes. Écrivez-les une fois, donnez-leur un nom, et appliquez-les à n'importe quelle conversation.

![À gauche, la liste des prompts système. À droite, l'éditeur de prompt](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-prompts.fr.png?v=1.9.1-graphite)

**Trois prompts sont fournis par défaut. Ce n'est qu'un début : modifiez-les, supprimez-les, et ajoutez autant des vôtres que vous voulez.**

| Prompt fourni | Ce qu'il demande à Claude |
|---|---|
| **Réponse courte** | Réponds par oui ou non si la question le permet, sinon en une phrase. |
| **Traducteur** | Traduis tout ce que je t'envoie en français, ou en anglais si c'est déjà du français. Dans une autre langue, l'applet associe cette langue à l'anglais. |
| **Expert** | Sois précis et complet, donne le pourcentage de fiabilité de ta réponse, envisage les alternatives et signale les angles morts. |

Créez ensuite les vôtres : un relecteur, un réviseur de code, un professeur pour vos enfants, le ton des mails de votre entreprise…

- **Changez quand vous voulez**, même au milieu d'une conversation : le prompt s'applique dès le message suivant.
- **Un prompt par conversation** : un traducteur dans une fenêtre, un assistant de programmation dans une autre.
- **Un prompt par défaut**, marqué d'une étoile, pour chaque nouvelle conversation.

## 🪟 Des fenêtres qui se détachent

Sortez une conversation, ou votre utilisation, du panneau et laissez-la sur le bureau. Ouvrez autant de fenêtres que vous voulez.

![Trois fenêtres détachées : l'utilisation en bleu, un chat traducteur en gris, un chat de programmation en violet](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-windows.fr.png?v=1.9.1-graphite)

- **Chaque fenêtre est indépendante** : sa conversation, son modèle, son prompt système, son dossier de travail et son thème.
- **Toujours sous la main** : elles restent au-dessus des autres fenêtres, se déplacent et se redimensionnent.
- **Déposez-y des fichiers** pour les joindre à votre message.
- **Elles reviennent à leur place** à la prochaine ouverture de session ; les conversations précédentes sont dans l'historique.

## Et aussi

### Votre forfait

- **Session en cours et semaine**, avec l'heure de réinitialisation et un compte à rebours.
- **Repère de rythme régulier** sur chaque barre : au-delà, vous consommez votre forfait plus vite qu'il ne se recharge. Passez la souris dessus : une petite carte compare le temps écoulé et ce que vous avez utilisé, et dit où mène le rythme actuel.
- **Limites par modèle**, répartition de la semaine, et crédits supplémentaires si votre forfait en a.
- **Alertes** à 75 % et 90 %, réglables.

### Discuter avec Claude Code

![À gauche, l'historique des conversations d'un dossier. À droite, le choix du modèle, avec les versions d'Opus](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-chat.fr.png?v=1.9.1-graphite)

- **Réponses affichées au fil de l'écriture**, avec tableaux, blocs de code et bouton Copier.
- **Historique des conversations**, dossier par dossier, y compris celles commencées dans un terminal.
- **Choix du modèle** pour chaque conversation, à tout moment.
- **Images et fichiers** : collez une image, joignez des fichiers, ou déposez-les sur une fenêtre détachée.
- **Sélection du texte à la souris**, collé d'un clic du milieu comme partout sous Linux.
- **Droits toujours visibles** : jaune en lecture seule (par défaut), orange si Claude peut modifier des fichiers, rouge pour l'accès complet.

### Douze thèmes

![Le chat dans les douze thèmes de couleur](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/clinnamon%40fran/screenshot-themes.png?v=1.9.1-graphite)

Minuit, Océan, Forêt, Violet, Rose, Braise, Couchant, Nord, Graphite, Contraste élevé, Clair et Papier.

*Les chiffres et les conversations de ces captures sont fictifs.*

## Prérequis

- Le bureau **Cinnamon**. Testé sur Linux Mint 22.3 (Cinnamon 6.6, X11).
- **Claude Code** (la commande `claude`), récent, installé et connecté avec un forfait **Pro, Max, Team ou Enterprise**. L'applet ne l'installe pas. Avec une clé API, il n'y a pas de limite de forfait à afficher.

## Installation

Ouvrez **Paramètres système → Applets → Télécharger**, cherchez **Clinnamon** et installez-la, puis ajoutez-la au panneau depuis l'onglet **Gérer**.

## Réglages

Tout se trouve dans *clic droit → Configurer* :

| Page | Ce que vous choisissez |
|---|---|
| **Général** | langue, pourcentages et anneau dans le panneau, thème, seuils d'alerte, fréquence d'actualisation |
| **Activité** | couleurs, notifications, les deux ou rien ; la couleur de chaque état ; l'animation |
| **Chat** | ce que Claude peut faire, modèle par défaut, dossier de travail |
| **À propos** | version, auteur, licence, code source, signalement d'un problème |

⚠️ **L'accès complet** permet à Claude de lancer des commandes sur votre ordinateur sans demander. Le chat n'a pas de fenêtre de confirmation : restez en lecture seule si vous n'avez pas besoin de plus.

## Vie privée

- **Votre connexion** : l'applet lit le fichier où Claude Code la conserve (`~/.claude/.credentials.json`), ne le modifie jamais, et ne l'utilise qu'avec `api.anthropic.com`.
- **Vos messages** passent par la commande `claude`, exactement comme dans un terminal, et comptent dans votre forfait.
- **Le suivi des sessions** est local : il utilise `claude agents --json`, qui n'envoie rien et ne consomme rien.
- Aucune statistique, aucun autre serveur.

Si votre connexion a expiré, l'applet demande à Claude Code de la renouveler, avec une commande qui n'appelle pas le modèle. Cela se désactive dans les réglages.

## Bon à savoir

- Les chiffres d'utilisation viennent de l'adresse que Claude Code utilise pour son propre écran `/usage`. Ce n'est **pas une interface publique documentée** : elle peut changer sans prévenir, et l'applet devrait alors être mise à jour.
- Une session de terminal passe au vert même si sa dernière phrase est une question : seules les questions et les demandes d'autorisation propres à Claude Code la font passer à l'orange. Dans les chats de l'applet, une réponse qui se termine par une question suffit.
- Si une fenêtre de terminal a plusieurs onglets, l'applet met la fenêtre au premier plan, pas l'onglet.

## Langues

Français, anglais, allemand, espagnol, italien, néerlandais, polonais, portugais (Brésil), russe, turc, japonais, chinois simplifié et arabe (affiché de droite à gauche). L'applet suit la langue du système ; choisissez-en une autre dans *Réglages → Général → Langue*, le changement est immédiat. La fenêtre des réglages, elle, suit toujours la langue du système.

Le français et l'anglais sont tenus à jour par l'auteur. Les autres langues ont été écrites avec Claude et n'ont pas encore été relues par des personnes dont c'est la langue : les corrections sont bienvenues. Pour en ajouter une, copiez `po/clinnamon@fran.pot` vers `po/<langue>.po` et traduisez-le.

## Crédits et licence

Créée par **François Billard**. ✦ **Faite avec Claude** : développée avec l'aide de Claude (Anthropic), conçue, testée et validée par l'auteur.

Code sous licence MIT, voir [LICENSE](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/clinnamon%40fran/files/clinnamon@fran/LICENSE).

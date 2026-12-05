# Weatherbit pour Gladys

Connecteur **non officiel**, sans lien avec Weatherbit. Il fait de **Weatherbit** le fournisseur météo de
Gladys : conditions actuelles et prévisions sur 7 jours, plus, avec un abonnement payant, les prévisions heure
par heure sur 24 heures et les alertes officielles. Le widget météo, l'assistant et les déclencheurs de scène
d'alerte météo de Gladys s'en servent directement. Données : [Weatherbit.io](https://www.weatherbit.io).

> Ce module n'a **jamais été testé avec une vraie clé** Weatherbit : il est écrit d'après la documentation de
> l'API v2.0 (weatherbit.io/api) et vérifié contre de faux serveurs qui la suivent. Vos retours sont les
> bienvenus.

## Ce qu'il faut

- Un compte [Weatherbit](https://www.weatherbit.io/pricing) et sa **clé d'API** (_Account_ → _API Key_).
  L'abonnement **gratuit** donne **50 appels par jour**, 1 appel par seconde, les conditions actuelles et
  7 jours de prévisions, pour un **usage non commercial** (licence CC BY-NC 4.0 des données). Les prévisions
  horaires et les alertes demandent un abonnement payant.
- Une nouvelle clé peut mettre un moment à être activée chez Weatherbit.
- Gladys 5.1 ou plus récent, et une maison localisée (Paramètres → Maisons).

## Configuration

| Champ                         | Rôle                                                                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Clé d'API                     | Gardée par Gladys dans sa base, jamais réaffichée ; envoyée seulement à Weatherbit (api.weatherbit.io). Weatherbit la prend dans l'adresse de chaque requête : elle n'apparaît ni dans les journaux, ni dans le statut, ni dans `/data`, ni dans une erreur. |
| Intervalle de lecture         | 60 minutes par défaut (30 à 360) pour les conditions actuelles et les alertes. Les prévisions sont lues au plus toutes les 3 heures (et jamais plus souvent que l'intervalle).                                                                               |
| Budget (appels sur 24 heures) | 45 par défaut (5 à 100 000) : le quota gratuit de 50 moins une marge.                                                                                                                                                                                        |
| Prévisions horaires (payant)  | Désactivées par défaut. Les 24 prochaines heures : un appel de plus toutes les 3 heures.                                                                                                                                                                     |
| Alertes météo (payant)        | Désactivées par défaut. Un appel de plus par intervalle.                                                                                                                                                                                                     |

Le bouton **Tester Weatherbit** fait un appel (les conditions actuelles à votre première maison localisée, ou à
Greenwich si aucune maison n'a de position) : il dit si Weatherbit accepte la clé et combien d'appels ont été
faits sur les dernières 24 heures. Il fonctionne au plus une fois toutes les 30 secondes, et pas pendant une
pause ni une fois le budget atteint. La copie qu'il obtient sert ensuite à Gladys.

## Quota et rythme

- Gladys demande la météo quand un tableau de bord s'affiche, quand l'assistant répond, et toutes les
  30 minutes pour les alertes. Le module répond avec les copies gardées tant qu'elles ont moins d'un
  intervalle. Avec les réglages par défaut et l'abonnement gratuit : **environ 32 appels par jour** pour une
  maison (24 pour les conditions actuelles, 8 pour les prévisions). Deux maisons à des endroits différents
  doublent ce nombre : montez alors l'intervalle à 120 minutes.
- **Un seul appel à la fois**, et jamais deux à moins de 1,1 seconde (Weatherbit permet 1 appel par seconde).
- Chaque appel est compté avant de partir, sur **24 heures glissantes**, par tranches d'une heure : le compte
  n'est jamais inférieur aux appels de n'importe quelles 24 heures, que Weatherbit remette son quota à zéro à
  minuit UTC ou non. Le budget atteint, plus rien ne part avant que le plus ancien appel ait 24 heures ; les
  copies gardées sont servies en attendant. Le compte est écrit dans `/data` avant que l'appel parte :
  - `/data` illisible ou trop lent à lire (plus de 2 s) : aucun appel, relu toutes les 10 s ;
  - fichier lisible mais compte illisible (ou fichier vide `{}`) : le compte n'est pas remis à zéro, seuls
    2 appels sont permis pendant les 25 heures suivantes ;
  - écriture impossible ou de plus d'1 s : si aucune écriture n'a encore réussi depuis le démarrage, aucun
    appel (un redémarrage n'ajoute donc jamais d'appel) ; sinon, une réserve de 2 appels pendant 25 heures,
    puis plus rien jusqu'à ce qu'une écriture réussisse. Le statut le dit.
- **HTTP 429** (trop d'appels ou quota du jour épuisé) : pause selon l'en-tête `Retry-After` (comparé à
  l'en-tête `Date` de Weatherbit), entre 60 s et 6 heures ; sans en-tête, 15 minutes puis doublée.
- **Erreur serveur, réponse illisible, trop grande (plus de 1 Mo) ou absente** sur les conditions actuelles :
  pause de 60 s, doublée à chaque échec jusqu'à 1 heure. Sur les prévisions ou les alertes : pas de pause,
  seule cette donnée de ce lieu est redemandée après un intervalle.
- **204, 400, 404…** : pas de données pour ce lieu ; seul ce lieu est retenu pendant un intervalle.
- **403 sur les prévisions horaires, les prévisions par jour ou les alertes** : hors de votre abonnement. Ce
  n'est jamais un refus de la clé ; la donnée n'est plus demandée pendant 24 heures (ou jusqu'à une autre
  clé), et le statut le dit.
- Gladys attend 15 s une réponse : un appel qui ne peut pas finir à temps ne part pas.
- Les copies sont servies au plus 2 heures pour les conditions actuelles et les alertes, 6 heures pour les
  prévisions horaires et 24 heures pour les prévisions par jour, toujours avec leur propre date (jamais
  présentées comme neuves) ; les heures et les jours passés sont retirés. Sans conditions actuelles de moins de
  2 heures : une erreur, et Gladys passe à son fournisseur suivant.
- Les pauses, le compte et les copies sont gardés dans `/data` : un redémarrage ne relance pas d'appel tant
  qu'ils ont pu y être écrits.

## Clé refusée

Seul un 401 ou un 403 de Weatherbit (avec son message d'erreur) sur les **conditions actuelles** concerne la
clé ; une page d'erreur d'un intermédiaire déclenche une pause, pas un refus. Un refus isolé n'arrête rien :
la requête est refaite une fois. Refusée **deux fois de suite**, la clé est notée comme refusée et plus aucune
requête ne part avec elle. Enregistrer une autre clé pendant que le module tourne la fait essayer : le refus de
l'ancienne ne la retient jamais.
`/data` ne garde que **deux octets** d'empreintes salées de la clé : après un redémarrage, une nouvelle clé dont
les deux octets tombent pareil (1 chance sur 65 536) reste retenue jusqu'à un succès du bouton **Tester
Weatherbit**, qui passe outre le refus (pas une pause ni le budget) et le lève en cas de succès.

## Ce qui est envoyé à Weatherbit

Les coordonnées de la maison arrondies à 3 décimales (environ 100 m), la clé d'API, et les unités métriques
(les conversions en °F, mph, pouces et miles sont faites dans Gladys, une copie sert les deux systèmes). Ni
langue, ni nom. `/data/state.json` contient le compte des appels, la pause, les deux octets d'une clé refusée,
les données hors abonnement, et les dernières réponses, sans coordonnées ni nom de ville ; chacune est rangée
sous une empreinte salée du lieu arrondi (avec le sel à côté, le lieu peut être retrouvé par force brute, et les
alertes nomment leurs régions). `/data` reste sur votre serveur Gladys.

## Comment Gladys reçoit les données

C'est une intégration de type **météo** : pas d'appareils, pas d'états, pas d'écran Découverte. Gladys
interroge le module, qui répond au format météo de Gladys : température, ressenti, point de rosée, humidité,
pression au niveau de la mer, vent et rafales, direction, visibilité, couverture nuageuse, indice UV, jour ou
nuit, lever et coucher du soleil ; par jour, minimum, maximum, temps, pluie et probabilité ; par heure, les
mêmes valeurs. Une valeur absente ou illisible est laissée de côté, jamais envoyée comme 0.

Weatherbit et son logo sont des marques de Weatherbit, LLC. Cette intégration est non officielle, sans lien avec Weatherbit, LLC ni approuvée par Weatherbit, LLC.

# Journal de décisions — projet « spectoflow » (nom provisoire)

> Registre vivant. Chaque décision a un statut : **ACTÉ** (tranché), **DIFFÉRÉ** (repoussé, à revisiter),
> **OUVERT** (à trancher). On met à jour ce fichier à chaque session pour ne rien reperdre.
> Dernière mise à jour : session d'analyse initiale.

---

## Décisions actées

### D1 — Périmètre V1 = local, solo — mais architecture *collab-ready*
- **ACTÉ.** La V1 vise un usage **local, mono-utilisateur** (framework SDD + dashboard local, sans comptes ni cloud).
- **Raison :** c'est le *wedge* le plus défendable ; le prototype `/init-dashboard` le prouve déjà. Le cloud collaboratif est la partie la plus complexe, la plus coûteuse à maintenir et la moins défendable (cf. fermeture de l'offre payante de Vibe Kanban / Bloop en avril 2026).
- **Contrainte imposée par D3 :** même en local, le **modèle de données doit être collab-ready** dès la V1 (voir D4, D5), sinon le passage en équipe = réécriture.

### D2 — Le gate d'intention est gouverné par le MODE, borné par la POLICY (deux axes orthogonaux)
- **ACTÉ.** Le routeur d'intention classe la demande (Quick / Standard / Major) puis se comporte selon le **mode** :
  - **Autopilot** : classe et exécute sans confirmer le workflow.
  - **Semi (adaptatif)** : confirme seulement si ambiguïté / décision importante / risque. *Mode par défaut probable.*
  - **Manuel** : confirme chaque étape.
- **Borne indépendante — la POLICY de risque :** certains actes restent bloqués *quel que soit le mode* (déploiement prod, migration destructive, changement de sécurité). Le mode = friction de routine ; la policy = approbations non négociables.
- **Workflow Standard = TDD « standard entreprise » par défaut, mais flexible** (cas exploratoire/spike : tests possibles après un premier jet, mais **requis avant « done »**).
- **En semi, un Major est TOUJOURS confirmé**, même si la demande est parfaitement claire.

### D3 — Destination produit : public + utilisable en équipe
- **ACTÉ.** L'objectif final est un produit **rendu public**, utilisable par des **équipes**.
- **Conséquence :** confirme que le cloud/collaboratif est la destination (pas juste du multi-machine perso) → justifie la contrainte « collab-ready » de D1.

### D4 — Le dashboard est une surface d'écriture de plein droit ; invariant = opérations granulaires
- **ACTÉ (corrigé).** Depuis le dashboard, le **propriétaire** ajoute/édite tâches, sous-tâches, commentaires → **ça s'applique directement**. L'agent, quand il reprend le travail, **le prend en compte**. **Aucune re-validation en ligne de commande de ses propres éditions.**
- **Le flux « suggestion → validation » ne concerne QUE un tiers non-propriétaire** (ex. un manager) : ses apports arrivent en *draft*, le propriétaire valide avant intégration. La porte d'approbation dépend de l'**autorité (qui écrit)**, pas de la **surface (d'où ça vient)**. (C'était l'idée d'origine.)
- **Invariant qui rend la co-édition sûre :** on écrit par **opérations granulaires** (une tâche, un champ), jamais par réécriture du document entier → dashboard et agent éditent sans s'écraser.
- **Implémentation V1 (local) :** on garde le mécanisme du prototype (écritures granulaires + serveur qui relit le fichier avant chaque mutation). **Cloud-era :** le même invariant s'implémente via un log d'événements (bonus : historique/audit, multi-writer). Le log n'est **pas imposé à la V1** ; seul l'invariant granulaire l'est.

### D5 — Identité triple, jamais fusionnée
- **ACTÉ (principe, dès V1).** Trois entités distinctes : **humain** (compte / assignation), **machine/workspace** (lieu d'exécution), **runtime agent** (Claude / Codex / autre). Le token MCP les relie mais le modèle les garde séparées.

### D6 — MCP = canal de contrôle, pas canal de synchro de fichiers
- **ACTÉ (principe).** L'agent émet de petits événements via MCP (heartbeat, statut, commentaire). Le dashboard lit les artefacts lui-même (fichiers / git / cloud selon config). Jamais l'agent ne pousse les fichiers via le contexte.
- **Raison :** coût en tokens / « taxe de contexte » (problème documenté sur spec-kit).

### D7 — Routeur d'intention (le cœur du produit)
- **ACTÉ (modèle).** Pipeline interne : **Intake** (tâche connue / nouvelle demande / retouche ; override explicite ?) → **Classify** (Quick / Standard / Major) → **Gate** (selon le mode) → **Load** (chargement paresseux du seul workflow retenu) → **Run** (les gates de policy peuvent s'interposer à tout moment).
- **Classement sur 4 signaux — le niveau retenu = le plus haut déclenché :** portée · risque/réversibilité · ambiguïté · nouveauté. *Le risque peut forcer le niveau même pour un effort minuscule.*
- **Workflows (TDD encodé) :** Quick = comprendre→modifier→valider ; **Standard = standards de l'industrie, appliqués mais flexibles** (par défaut : analyser→planifier→tests→implémenter→exécuter→valider) ; Major = recherche→brainstorm→exigences→archi→ADR→plan→stratégie de tests→tests→implémentation→sécurité→QA→validation.
- **Verdict selon le mode (D2) :** autopilot applique et annonce ; semi confirme si ambigu/limite/risqué **et confirme toujours un Major, même clair** ; manuel confirme chaque étape. Override toujours possible, mais les gates de policy s'appliquent quand même.

### D7 — Lancer le dev = langage naturel, via un routeur dans CLAUDE.md + workflows en skills
- **ACTÉ.** Pas de commande obligatoire. On tape en langage naturel (« développe T-567 »). Un **routeur court dans `CLAUDE.md`** (relu à chaque session) déclenche : classification → confirmation selon le mode → exécution. Les **workflows sont des skills auto-invoqués** — description visible en permanence, corps chargé à la demande (= chargement paresseux, O1).
- **Échappatoire / override :** skills explicites `/dev`, `/quick`, `/standard`, `/major` (invocation directe fiable, indépendante du routeur).
- **Caveat de fiabilité :** les consignes de `CLAUDE.md` peuvent se « diluer » en session longue (context drift). → routeur court + prioritaire, et les skills explicites servent de filet.
- **Sous le capot :** capacités (reviewer/tests/sécurité) = subagents (isolation de contexte) ; traçabilité = hook ; synchro dashboard = MCP. Le `/init-dashboard` actuel devient l'installeur de tout ça.

---

## Décisions différées (à revisiter)

### DIFF1 — Cloud collaboratif complet (comptes, rôles, notifications, présence, messagerie, résolution de conflits)
- **DIFFÉRÉ après V1.** Destination confirmée (D3) mais hors périmètre V1 (D1). Sert de **contrainte de non-régression** sur le modèle de données, rien de plus, tant qu'on n'y est pas.

### DIFF2 — Modèle « source de vérité » multiple (code=git / artefacts SDD=local|cloud|git / collab=cloud / exécution=local)
- **DIFFÉRÉ.** Retenu comme cadre conceptuel (analyse OpenAI validée), mais on n'implémente en V1 que la branche **tout-local**.

### DIFF3 — Nom du produit
- **DIFFÉRÉ / à trancher tôt.** Risque de collision : « SpecFlow » est un outil BDD .NET connu (Tricentis / successeur Reqnroll). « spectoflow » reste dans la même zone sémantique → confusion + SEO difficile.

---

## Propositions statuées

- **O1 — Chargement paresseux des workflows — ACTÉ.** L'agent ne porte en permanence qu'un mini-routeur + l'index des workflows (leurs noms). Une tâche classée charge SEULEMENT la définition du workflow concerné. Une retouche Quick ne charge jamais le workflow Major. → workflows en fichiers séparés, chargés à la demande (pas de `CLAUDE.md` monolithique).
- **O2 — Routeur d'intention — ACTÉ (règle).** Classement **implicite par défaut**, l'utilisateur pouvant **forcer explicitement**. Signaux : verbe + portée + risque. Comportement du verdict selon le mode (D2). *Design fin de la classification = prochaine session.*
- **O3 — Capacités non-code — ACTÉ.** Les capacités sont une **palette**. À l'init, on détecte la nature du projet (code / infra / analyse / contenu) et on n'active que les capacités pertinentes. Un projet « étude » = recherche + analyse + rédaction, sans TDD ni security review.
- **O5 — Claim de tâche — ACTÉ (principe), activation collab.** Assignation ; si un autre veut prendre → notif « assigné à X, tu veux prendre ? » → si oui, réassignation + notif à X. Inactif en V1 solo.

### Sujets différés (cloud/collab)
- **O4 — Offline / cohérence.** Sans objet en V1 (tout local, aucun réseau agent↔dashboard). Cloud uniquement : file d'événements locale + rejeu à la reconnexion ; le dashboard affiche « vu il y a X min », jamais un faux « bloqué ».
- **O6 — Sécurité du token MCP.** Token = secret scopé (projet + droits), révocable, affiché une seule fois. Concerne le MCP/collab.

---

## Positionnement (rappel de contexte, non décisionnel)

- Deux familles existent : **frameworks SDD** (spec-kit / OpenSpec / BMAD — produisent des artefacts, **aveugles**, pas de vue de statut) et **dashboards d'orchestration d'agents** (Vibe Kanban / Conductor / Nimbalyst / AgentsRoom — surveillent des **sessions parallèles**, pas de méthodo SDD, pas de collaboration métier).
- **Whitespace visé :** l'intersection = *« un Linear/Jira pour du SDD agentique »* — control plane de niveau projet au-dessus d'artefacts SDD, avec état d'exécution temps réel. Personne ne l'occupe bien.

---

## Session 3 — Architecture v0.3 (validée)

### D8 — Storage: markdown artifacts + runtime sidecar
- **ACTÉ.** Artefacts (specs, plans, tasks) en **markdown** dans `specs/` et `plans/` à la racine du projet (versionnés, lisibles, standard — comme spec-kit/OpenSpec). Tâches = cases à cocher + tags. Le dashboard **parse** ces `.md` et écrit en **granulaire** (ligne par ligne).
- État d'exécution volatil (agent en cours, heartbeat, résultats de tests) → `.spectoflow/runtime.json`, **gitignoré** (JSON OK car non lu par l'humain). Reconnecte la séparation artefacts / état d'exécution.
- Convention de tâche : `- [ ] T-012 Title @owner ~level %status` ; commentaires en sous-puces.
- `init` sur projet existant : scanne les `.md`, ajoute les champs manquants (id/tag) sans détruire.

### D9 — Skills vs agents, et localisation
- **ACTÉ.** Agents = personas **stables** (le « qui ») ; skills = procédures **évolutives** (le « comment »). On améliore une skill sans toucher l'agent.
- Canonique dans **`.spectoflow/`** (source unique, swappable, propre) ; `init` **génère des shims minces par agent** (`.claude/`, `.codex/`, …) qui pointent vers le canonique. Patron confirmé par OpenSpec (adapters claude/codex/cursor/gemini/…).

### D10 — Workflow = fichier unique, éditable, par projet
- **ACTÉ.** Une seule source (`.spectoflow/workflow.md`) ; `AGENTS.md` et la commande ne font que la référencer (fin de la duplication). Le dashboard rend le pipeline en SVG animé ; désactiver/supprimer une étape édite le fichier.

### D11 — Dashboard temps réel + périmètre
- **ACTÉ.** Temps réel via **SSE + fs.watch** (zéro dépendance), fin du poll. Onglets : Board, Workflow (SVG), Agents/Skills, tests (pass/fail depuis runtime), quel agent.
- **v0.4 (différé, agréé)** : fenêtre de chat qui lance `claude -p` / `codex exec` en streaming avec la mémoire projet. Faisable : `claude -p` charge CLAUDE.md sauf `--bare`. (amux fait déjà ce type de flotte headless.)

### D12 — Agents à titres d'équipe
- **ACTÉ.** Product Manager · Business Analyst · Architect · Tech Lead · Developer/Senior Developer · QA Engineer · Security Engineer · Code Reviewer (+ UX Designer, DevOps à confirmer à l'usage).

### D13 — Nom & langue
- **ACTÉ.** Paquet npm **`spectoflow`** (libre). Commande `spectoflow`. **Alias court reporté** (`stf` pris = DeviceFarmer ; libres : `spkt`, cryptique).
- i18n : `.spectoflow/config` avec `language`, **anglais par défaut** (docs + commentaires de code), changeable.

---

## Session 4 — v0.4

### D14 — Versioning: semver (three numbers)
- **ACTÉ.** MAJOR.MINOR.PATCH. Pré-1.0 : feature → minor (0.4.0), fix → patch (0.4.1). Le nom du zip suit la version exacte.

### D15 — v0.4: agent launcher in the dashboard
- **ACTÉ.** Onglet "Run" : l'utilisateur tape une demande, le serveur lance l'agent en headless (`claude -p` / `codex exec`) dans la racine projet, **avec la mémoire projet** (CLAUDE.md → AGENTS.md), streame la sortie, et enregistre le run dans runtime.json. L'agent met à jour les `.md`, le board se rafraîchit en direct (watch).
- Commande **configurable** par `config.runners`. Sécurité : ne pas utiliser `--bare` (sinon la mémoire ne charge pas) ; permissions à la main de l'utilisateur (défaut `acceptEdits`, warning UI). Testé ici avec un agent **stub** (claude/codex non installés dans l'environnement de build).

---

## Session 5 — v0.5

### D16 — `spectoflow update` : ownership par manifeste + `.new` sidecar, pas de merge 3 voies en v1
- **ACTÉ.** `init` étant idempotent (ne réécrit jamais), il ne peut pas rafraîchir un projet installé. `spectoflow update` (+ `--dry-run`) rafraîchit les fichiers **framework-owned** vers la version du kit courant **sans jamais toucher** au travail de l'utilisateur. Usage : `npm update -g spectoflow` puis `spectoflow update` dans le projet.
- **Modèle d'appartenance (dérivé, pas codé en dur) :** framework-owned = **tous les fichiers de `templates/`** SAUF `config.json` et `workflow.md`. Ainsi l'ajout d'un agent/skill par défaut au kit est automatiquement couvert. User-owned (jamais lu en écriture) : `config.json`, `workflow.md` (édité depuis le dashboard), `specs/`, `plans/`, `runtime.json`, et tout agent/skill créé ou édité par l'utilisateur. Voir `lib/ownership.js`.
- **Détection par empreintes :** `init` écrit `.spectoflow/.manifest.json` (`{version, files:{rel: sha256}}`, `crypto` natif). Le manifeste est **commité** (pas gitignoré) → baseline partagée en équipe. Voir `lib/manifest.js`.
- **Matrice par fichier (`lib/update.js`) :** absent → *create* ; `disque == nouveau` → *unchanged* (ou *adopted* si legacy) ; `disque == baseline` (non édité) → *refresh* ; sinon (édité, ou legacy divergent) → **préserver + `<fichier>.new`**. Le manifeste est réécrit à la version courante ; un fichier divergé garde sa baseline d'origine pour rester signalé.
- **Legacy (installs sans manifeste, ex. `demo/`) :** dégradation prudente — si `disque == nouveau` on adopte (mise sous suivi), sinon on préserve + `.new` (ambigu : impossible de distinguer « édité » de « framework périmé »).
- **Hors périmètre v1 (différé) :** merge 3 voies automatique ; suppression des fichiers retirés d'une version ; merge additif de clés dans `config.json` ; alias `sync`. On raffinera à l'usage.
- **Tests :** suite Node native (`node --test`, zéro dépendance) — `test/ownership`, `test/manifest`, `test/init-manifest`, `test/update`, `test/cli-update`. `npm test` = `node --test`.

---

## Session 6 — v0.6

### D17 — Auto-détection d'agent + multi-agent : `adapters.js` devient un registre déclaratif
- **ACTÉ.** `init` **détecte les agents installés** et choisit des défauts sensés au lieu d'imposer `claude,codex`. Objectif : l'utilisateur ne devrait pas avoir à déclarer son agent.
- **Registre déclaratif (`lib/adapters.js`) :** fin du `if (claude)…if (codex)…` en dur. Un descripteur par agent — `{ id, entries:[{path,content}], runner, detect:{bin,dirs} }`. `entries` = les shims d'entrée natifs pointant vers `.spectoflow/AGENTS.md` ; `runner` = commande headless par défaut (alimente `config.runners`, ajustable — cf. D15) ; `detect` = binaire PATH + dossiers indices. **L'ordre du registre = priorité de l'agent par défaut.**
- **Agents v1 :** `claude` (`CLAUDE.md` + `.claude/commands/spectoflow.md`), `codex` et `cursor` (partagent `AGENTS.md`, dédupliqué par `writeIfAbsent`), `gemini` (`GEMINI.md`). `opencode`/`kilocode` = point d'extension prêt, ajoutés quand leurs conventions sont confirmées.
- **Détection (`lib/detect.js`) :** signal principal = binaire résolvable dans le PATH (⇒ le runner marchera), **PATHEXT-aware** sur win32 ; signal secondaire = dossier agent existant (`.claude/`, `.codex/`…). Retourne la liste ordonnée par priorité. Prouvé sur PATH réel (détecte claude+codex dans cet environnement).
- **Câblage `init` :** `--agent=` explicite gagne (aucune surprise) ; sinon détection → shims de **tous** les détectés, `config.agent` = le premier par priorité, `config.runners` complété (merge non destructif) ; **rien détecté → fallback `claude` + `codex`** (comportement historique). Message d'install indique ce qui a été détecté.
- **Dashboard :** aucun changement — il défaulte déjà sur `config.agent`/`config.runners`. Le bon défaut vient de l'init.
- **Tests :** `test/detect`, `test/adapters`, `test/init-detect` (détection injectée via env PATH contrôlé + `process.execPath`).

---

## Session 7 — v0.7

### D18 — Chat widget flottant : le run devient une conversation, entrée du group-chat
- **ACTÉ.** L'onglet/panneau **Run** (vide, encombrant) est **supprimé**. À la place : un **lanceur flottant 💬 en bas-droite** qui ouvre une fenêtre de chat compacte ancrée bas-droite.
- **Comportement :** enveloppe le flux run **existant** (`POST /api/run` + SSE `run-*`, **serveur inchangé**) présenté en chat — bulle utilisateur (droite, ambre), sortie agent en bloc monospace (gauche), lignes méta ▶ (démarrage) / ■ (fin, verte). Sélecteur d'agent compact (défaut `config.agent`), Cmd/Ctrl+Enter conservé. État ouvert/fermé mémorisé en `localStorage` (`spf-chat`).
- **Détail d'implémentation appris :** le streaming doit s'accumuler dans **un seul nœud texte** (`pre.textContent += chunk`), pas un `<span>` par chunk — sinon les chunks se disposaient en colonnes côte à côte dans le `<pre>`. Marqueurs ▶/■ sortis en lignes `.chat-meta` séparées.
- **Périmètre :** front only (`dashboard/public/{index.html,styles.css,app.js}`). Le vrai **message log multi-agents par identité** (`runtime.messages`, rôles) reste l'item suivant (group-chat) — le widget en est le **contenant/point d'entrée**, sans préempter ce modèle de données (YAGNI).
- **Vérification :** pas de test unitaire DOM (cohérent avec le reste du dashboard, non testé ; jsdom casserait le zéro-dép) — **vérifié en réel** dans Chrome contre un projet de préview à runner stub (ouverture/fermeture, envoi, stream, persistance, correction du bug de colonnes).

---

## Session 8 — v0.8

### D19 — Group-chat par identité d'agent : log de messages + sentinelles stdout, pipeline extrait
- **ACTÉ.** Le runtime porte un **log de messages** : `runtime.messages: [{ id, at, role, agent, runId, text, kind }]` (volatile, gitignoré — anticipé par D8). `role` = rôle de workflow (analyst / developer / qa / …) ; `kind` = message | status | question | handoff. Helper `store.appendMessage` (id/at estampillés côté serveur, non surchargeables).
- **Mécanisme d'émission (le choix ACTÉ du roadmap « pick one ») = sentinelles stdout.** L'agent s'identifie en imprimant `::spectoflow role=developer kind=status msg=…` ; `store.parseAgentLine` en fait un message structuré, les autres lignes streament en brut. Choisi car **testable maintenant** (stub) et greffé sur le `spawn`+`pipe` existant. **MCP reste l'évolution prévue** (D6) écrivant dans le **même** log.
- **Pipeline extrait dans `templates/dashboard/runner.js`** (`startRun(root, {prompt,agent}, emit)`) — hors de `server.js`, donc **unit-testable sans serveur HTTP**. Il : (1) logge le prompt utilisateur comme message `role:user` ; (2) `runStart` + SSE ; (3) bufferise stdout/stderr par lignes → sentinelle ⇒ `appendMessage`+SSE `message`, sinon SSE `run-line` (brut) ; (4) à la fin, message `kind:status` « finished (exit N) ». `server.js` ne fait plus qu'appeler `startRun`.
- **Widget = vue du log.** Rendu **incrémental par id** (pour ne pas effacer le bloc de sortie brute en cours) : bulles identifiées (tag rôle · agent, couleur par kind), utilisateur à droite. La sortie brute reste un bloc **éphémère** (non loggé, D8). Historique **persistant** : au reload, le log se repeuple depuis `runtime.messages` (la sortie brute, elle, disparaît — voulu).
- **Hors périmètre :** canal MCP, threads/édition, @mentions. Un seul log par projet.
- **Tests :** `test/messages` (`parseAgentLine`, `appendMessage`), `test/runner` (pipeline bout-en-bout via un agent-fixture émettant une sentinelle → assertions sur `runtime.messages` + events). Front vérifié en direct dans Chrome (group-chat multi-rôles + persistance au reload).

---

## Session 9 — v0.9

### D20 — Orchestrateur : séquenceur déterministe fin, `workflow.md` porte la résolution `{cap/skill/policy}`
- **ACTÉ.** L'orchestrateur devient le **séquenceur déterministe fin** annoncé par le roadmap : il parcourt les étapes **ACTIVÉES** du workflow, dans l'ordre, en respectant le **mode**. L'invariant d'architecture est préservé — l'intelligence reste dans l'agent+skill, l'orchestrateur ne fait que résoudre/gater/lancer/collecter, jamais l'analyse elle-même.
- **`workflow.md` étendu :** chaque ligne d'étape peut porter une annotation traînante `{cap:<capability> skill:<skill> [policy]}`. `store.readWorkflow` la parse, reste rétro-compatible (ligne sans annotation → `cap/skill = null`). Résolution : `step.cap → agent` (scan du front-matter `capability:` dans `agents/*.md`, premier match) ; `step.skill → skills/<skill>/SKILL.md`. Étape non résolvable (capability sans agent, ou skill manquante) → l'étape passe `failed`, le run s'arrête, message d'erreur clair dans le group-chat (jamais de skip silencieux). Le gabarit par défaut `templates/workflow.md` porte désormais l'annotation sur chaque étape, comblant au passage le trou historique de **Spec** (aucun agent propriétaire) via `{cap:analysis skill:write-spec}`.
- **Pipeline :** `templates/dashboard/orchestrator.js` expose `runOrchestration({root, request, mode, runStep, confirm, resume}, emit)`. `runStep` et `confirm` sont **injectables** (par défaut : `runner.startRun` réel et le mécanisme d'attente d'approbation réel) → boucle et gates **unit-testables sans agent ni HTTP**, même patron que `runner.js` (D19). État persisté dans `runtime.orchestration` (volatile, D8) : `status` du run (`running|awaiting_approval|done|failed|cancelled`), `status` par étape, `currentStep` — survit au reload, pilote le widget, permet la reprise.
- **Endpoints serveur :** `POST /api/orchestrate {request}` → démarre le run (délègue à `orchestrator.js`, même découpage que `runner.js`/`server.js`) ; `POST /api/orchestrate/approve {decision, note?}` → débloque une étape en attente. Le widget 💬 gagne un bouton **Orchestrate** (à côté de **Send**, qui reste le run ad-hoc simple) et, quand une étape attend une décision, des affordances **Approve/Cancel** sous le message `kind:question`.
- **Arbitrages tranchés pendant l'implémentation (au-delà du design approuvé, cf. `docs/orchestrator-design.md`) :**
  - **`semi` v1 = autopilot + policy (O2 du design).** Sans classification dynamique, seules les étapes **policy-gated** confirment en `semi` et en `autopilot` ; `manual` confirme **chaque** étape, quelle que soit la policy.
  - **Règle policy-gated :** une étape est sensible **si et seulement si** son annotation porte `policy`, **ou** `cap:security` — indépendamment du mode, conformément à D2 (la policy borne, le mode gère la friction de routine).
  - **`modify` hors périmètre v1.** Le protocole d'approbation (design §4) prévoyait `approve/cancel/modify` ; le widget v1 n'expose que **Approve/Cancel**. Un chemin `modify` + re-confirmation est différé (fast-follow), cohérent avec O3 (Cancel + repartir de zéro suffit en v1).
  - **Reprise = redémarrage depuis la première étape non-`done`.** Pas de reprise fine intra-étape (hors périmètre v1, cf. design "Out").
  - **`runner.js` durci :** le stdin de l'enfant est explicitement **fermé après le spawn** — corrige un blocage spawn/stdin observé sous Windows, et aide aussi les agents réels qui lisent stdin. Le blocage intermittent multi-spawn observé en test a été diagnostiqué comme **environnemental** (un AV/EDR qui intercepte `CreateProcessW`), pas un bug de code ; le test d'intégration HTTP ne lance donc volontairement **qu'une seule étape** pour le minimiser. Un timeout de hang par étape (agent qui ne répond plus) est différé à un futur incrément de fiabilité.
- **Référence :** `docs/orchestrator-design.md` (statut passé à **implemented**) — spec complète, tableau de résolution par défaut, protocole d'approbation, surface serveur.

---

## Session 10 — v0.10

### D21 — Agents & skills passent de stubs à des playbooks sourcés, best-in-class
- **ACTÉ.** Les 10 agents (`.spectoflow/agents/*.md`) et les 8 skills (`.spectoflow/skills/*/SKILL.md`)
  existants — jusqu'ici une persona en une ligne de mandat, une skill en trois puces — sont réécrits
  pour encoder les **meilleurs standards, méthodes et techniques de leur domaine**, avec la **source
  citée** dans le fichier. C'est l'invariant du produit rendu concret : le « cerveau » de spectoflow,
  ce sont des instructions qu'un agent lit, pas un moteur runtime — donc leur qualité **est** la
  qualité du framework. Référence : `docs/agents-skills-upgrade-design.md` (statut passé à
  **implemented**).
- **Deux formes gold-standard, définies une fois dans `docs/agents-skills-standard.md`, appliquées
  partout :**
  - **Agent** (persona) : `Mandate` → `Operating standards` (méthodes citées, une ligne de « pourquoi »
    chacune) → `Definition of done` → `Handoff` → `Guardrails`. Front-matter enrichi de **`standards:`**
    (liste des méthodes/sources tenues par le rôle) et **`priority:`** (optionnel, départage quand une
    capability a plusieurs agents) — les clés existantes (`name`/`capability`/`uses`/`description`)
    restent inchangées, l'orchestrateur continue de résoudre dessus.
  - **Skill** (procédure) : `When to use` → `Method` (procédure numérotée, sourcée — le standard du
    domaine vit ici) → `Output contract` (artefact exact + où il est écrit + comment l'agent rapporte)
    → `Quality bar` (checklist vérifiable) → `References`. Front-matter enrichi de **`capability:`**,
    **`inputs:`**, **`outputs:`**, **`standard:`** (source nommée).
- **Convention de propriété du sentinel :** la skill (`Output contract`) est seule propriétaire de la
  syntaxe exacte `::spectoflow role=… kind=… msg=…` (D19) ; l'agent ne fait que la référencer dans son
  `Handoff`, jamais la redéfinir — une seule source pour ce contrat, pas de dérive entre fichiers.
- **Standards effectivement encodés, par capability :** sécurité → **OWASP ASVS + Top 10** (pilote,
  choisi car il exerce le mieux la recherche sur standard externe) ; tests unitaires → **TDD
  red-green-refactor, patterns xUnit** ; tests E2E → **Playwright** (locators par rôle, assertions
  web-first, fixtures, trace-on-retry, pas de wait en dur) ; analyse → **BDD (Given/When/Then)** pour
  les critères d'acceptation + conventions **spec-kit / OpenSpec** pour le gabarit de spec ;
  implémentation → **Conventional Commits**, YAGNI/DRY, petits commits, règle du boy-scout ;
  architecture → **C4** (vues) + **ADR** (MADR / Nygard) ; planification → **INVEST** (découpage de
  tâches, décomposition ordonnée par dépendances) ; qualité → grille de revue façon **Google**
  (correction / tests / lisibilité / sécurité, niveaux de sévérité) ; intake → **découverte produit
  structurée** (problème / utilisateurs / contraintes / risques) ; design → heuristiques **Nielsen** ;
  operations → **DORA / CI-CD / IaC**.
- **Nouvelle capability `operations` :** `devops` portait `capability: implementation`, en collision
  avec `developer` — résolution `readdir`-dépendante côté orchestrateur. Fix **par la donnée, pas par
  le code** : `devops` passe à `capability: operations`, ajoutée à la palette de `capabilities.md` (et
  aux lignes de projet infra/ops) ; `developer` reste seul sur `implementation`. `resolveStep`
  inchangé.
- **Deux skills manquantes comblées :** `implement` (l'étape `Develop` du workflow n'avait aucune
  skill — trou historique) et `write-e2e-tests` (Playwright — voir stratégie E2E ci-dessous).
- **Stratégie E2E — deux activités distinctes, jamais confondues :**
  - **La suite E2E durable**, committée, rejouable en CI, **agent-agnostique** → **Playwright** est le
    standard produit par la skill `write-e2e-tests`. Ces fichiers de test sont des artefacts durables,
    au même titre que `specs/`/`plans/`.
  - **La vérification live/exploratoire** en cours de dev → outillage navigateur **natif** de l'agent
    (ex. l'extension Chrome de Claude Code), avec **repli sur Playwright headed/codegen** si absent ou
    en échec. Ce repli appartient à la vérification, jamais à la suite committée.
  - Zéro-dépendance préservé : la skill reste du markdown ; Playwright n'est une dépendance que du
    **projet utilisateur**, jamais de spectoflow lui-même.
- **Garde-fou de cohérence — `test/roster-integrity.test.js` :** vérifie que chaque `capability:`
  d'agent est bien dans la palette de `capabilities.md`, que chaque skill listée dans un `uses:`
  d'agent existe sur disque, que chaque annotation `{cap:… skill:…}` du workflow résout, et qu'aucune
  capability n'est partagée par deux agents sans `priority:` de départage. Le fix de `operations`
  (ci-dessus) a été fait dans le même commit que ce garde-fou, pour que la suite reste verte en
  permanence — jamais de fenêtre rouge entre étapes.

---

## Session 11 — v0.11

### D22 — Refonte « control-room » du dashboard : identité ambre gardée, structure de la référence adoptée, Overview + sidebar calculés côté client
- **ACTÉ.** Le dashboard passait pour utilitaire face à une référence fournie par l'utilisateur (un
  control-room sombre riche : cartes KPI, donut de statut, barres de progression par phase, chips de
  filtre, sidebar droite). Cette passe l'amène à ce standard **sans toucher** l'orchestrateur, le chat,
  le moteur de workflow ni le SSE temps réel — c'est une passe **visuelle + une nouvelle section
  Overview**, calculée à partir de données déjà disponibles. Référence : `docs/dashboard-redesign-design.md`
  (statut passé à **implemented**).
- **Identité gardée, pas un remplacement de palette.** L'ambre `--signal` (`#e6a54b`, l'identité
  spectoflow — le point ambre = ce qui tourne) et le cyan secondaire sont **conservés** comme accent
  live/actif. Ce que la référence apporte : son **système de cartes**, ses **neutres chauds**, le rayon
  14px, les ombres douces, et sa **cartographie couleur↔statut** — pas un remplacement de teinte.
- **Nouvel onglet Board — Overview :** une rangée de **4 cartes KPI** (progression globale en donut-ring,
  en cours, à valider, agents en cours / dernière orchestration) ; un **donut de statut** sur les 6
  statuts ; une **bande « workflow en un coup d'œil »** (réutilise l'animation du diagramme Workflow),
  qui remplace le graphique en aires temps-série de la référence — spectoflow ne garde pas
  d'historique daté ; des **barres de progression par phase** de plan.
- **Filtres + recherche :** chips de statut (Tous / To do / In progress / To validate / To analyze /
  Done / Blocked) + chips owner/level + une recherche texte, qui filtrent le board de tâches en
  dessous, inchangé dans sa logique (sections de phase repliables, drawer de tâche).
- **Sidebar droite :** **« À demander »** — les tâches `to_validate`/`to_analyze` (ce qui attend
  l'humain, cf. D4), une ligne compacte par tâche vers son drawer ; **« Journal »** — le log de
  messages du group-chat (`runtime.messages`) en flux d'activité anté-chronologique (rôle · agent ·
  kind · texte), mis à jour en direct via SSE.
- **Graphiques = SVG inline, écrits à la main (zéro dépendance).** `donut()`, `ring()`, `bars()`,
  `sparkline()` — pas de librairie de charts, cohérent avec l'invariant zéro-dépendance du framework.
- **Tout l'agrégat est calculé côté client**, dans un module pur et **testé unitairement** —
  `templates/dashboard/public/stats.js` (`stats(project) → {total, done, pct, byStatus, phases, toAsk,
  running}`), compatible navigateur + Node (`module.exports` gardé), consommé par `app.js` côté
  navigateur et par `test/dashboard-stats.test.js` sous `node --test`.
- **Aucun changement serveur/API.** `GET /api/project` porte déjà tout ce dont l'Overview a besoin
  (plans/tâches, `runtime.messages`, `runtime.agents`/`orchestration`, `workflow`) ; aucun nouvel
  endpoint. L'orchestrateur, le widget de chat, Approve/Cancel, le diagramme Workflow, Agents & Skills,
  les écritures granulaires et le temps réel SSE sont **préservés** tels quels — seule la couche de
  présentation change.
- **Sections repliables (persistées en `localStorage`) et système de cartes unifié** sur tous les
  onglets (Board / Workflow / Agents & Skills), cohérent avec le nouveau langage visuel.

---

## Session 12 — v0.12

### D23 — Navigation + chat du dashboard : header dense à onglets-icônes, Requests/Info/Backlog, Agents & Skills enrichi + tiroir, Chat en onglet, dynamisme retrouvé (courbe, `charts.js`, animations)
- **ACTÉ.** Suite à la refonte « control-room » (D22), cette passe complète la **navigation** et le
  **chat** sur le même socle zéro-dép, SSE, écritures granulaires — sans toucher l'orchestrateur, le
  moteur de workflow ni les endpoints existants. Référence : `docs/dashboard-nav-design.md` (statut
  passé à **implemented**).
- **Header refondu.** Bandeau plus dense et délibéré : à gauche la marque + `/ <projectType>` + un
  sous-titre (mode · langue) et un **mètre de progression globale** filiforme sous la marque ; au
  centre la nav à **onglets-icônes** — **Board · Requests · Backlog · Workflow · Agents & Skills ·
  Chat · Info** (soulignement ambre actif) ; à droite les chips agent actif/langue/mode, l'indicateur
  de **sync** (point pulsant) et un bouton **Run** en accès rapide qui ouvre le widget de chat.
- **Le bloc « À demander » de la sidebar devient l'onglet Requests, traduit en anglais.** L'UI est
  **anglais uniquement** (le sous-titre « À demander » de D22 était la seule survivance en français
  côté interface) ; le contenu (tâches `to_validate`/`to_analyze`) est inchangé, seulement déplacé de
  la sidebar vers un onglet dédié pour lui donner la place de respirer.
- **Deux nouveaux onglets :**
  - **Info** — un panneau « à propos du projet » calme, lu depuis `config` + les agrégats déjà
    disponibles (type de projet, mode, langue, agent actif, `runners`, compteurs tâches/spécs/agents/
    skills/étapes de workflow activées) ; entièrement côté client via `GET /api/project`, aucune
    nouvelle donnée serveur.
  - **Backlog** — une **table plate** de toutes les tâches de tous les `plans/*.md` (id · titre ·
    phase · statut · owner · niveau · 💬 commentaires), **triable** par en-tête de colonne,
    **filtrable** (statut/owner/niveau + recherche texte, logique réutilisée du Board), une ligne
    ouvre le **drawer** de tâche existant. Vue lecture seule, mêmes données que le Board.
- **Agents & Skills enrichi + tiroir plein-corps.** Les cartes montrent désormais `capability` +
  `standards` (agents) / `capability` + `standard` + `inputs`/`outputs` (skills) + `uses` en plus de
  la description ; un clic ouvre un **tiroir** affichant le **corps markdown complet** du fichier
  (Operating standards / Method / Quality bar / …), rendu par un **mini-moteur markdown maison**
  (`mdLite` — titres/listes/code inline/paragraphes, HTML échappé avant tout balisage), pas de
  librairie. Nécessite : `store.readAgents`/`readSkills` étendus pour exposer ces champs de
  front-matter (parsing seul, aucun changement d'écriture) et **un seul nouvel endpoint**, lecture
  seule, `GET /api/agentfile?path=` → `{ content }`, **strictement scopé** à `.spectoflow/agents/**`
  et `.spectoflow/skills/**` et **path-traversal-safe** — le seul changement serveur de l'incrément.
- **Chat en onglet plein-écran, à côté du widget flottant redessiné.** Les deux rendent le **même**
  `runtime.messages` group-chat et utilisent `POST /api/run` / `POST /api/orchestrate` inchangés,
  via un **rendu partagé** `renderChatLog(container)` — l'onglet et le widget ne peuvent jamais
  diverger. Le widget flottant est redessiné (header plus propre, mêmes transcript/input), point
  d'accès rapide depuis n'importe quel onglet.
- **Le dynamisme perdu en 0.11 revient.** L'Overview du Board retrouve la **courbe d'aires**
  scope-vs-livré (abandonnée en 0.11 faute d'historique daté) : elle lit désormais un vrai
  **instantané** `runtime.history: [{date, total, done}]`, un point par jour calendaire, dédupliqué
  (`store.recordSnapshot`, aujourd'hui écrasé / nouveau jour ajouté, plafonné aux ~60 derniers points,
  seedé d'un point unique quand vide pour ne jamais laisser le panneau à blanc). **Écriture
  garde-fou :** l'instantané n'est persisté que si `{total, done}` diffère réellement du dernier point
  (une lecture sans changement ne touche jamais le disque), et le serveur **relit `runtime.json`
  juste avant d'écrire** pour muter uniquement son champ `history` — sinon un instantané concurrent au
  group-chat aurait pu écraser des `runtime.messages` fraîchement ajoutés par un run en cours (bug
  intercepté et corrigé pendant l'implémentation, cf. commits « re-read runtime before snapshot write
  » et « readProject snapshot must preserve runtime.messages »).
- **`dashboard/public/charts.js` — module de graphiques, testé unitairement.** Extrait de l'ancien
  `donut()`/`ring()`/`bars()` inline de D22 en un module `SpectoCharts` (browser + Node via
  `module.exports` gardé) qui ajoute **`area()`** (courbe lissée Catmull-Rom, remplissage dégradé,
  grille + axes, tracé animé via `pathLength`, points + tooltips au survol) aux côtés de `donut`,
  `bars`, `ring` — couvert par `test/dashboard-charts.test.js` (maths de tracé/arc en pur, sans DOM).
- **Icônes et animations, respectueuses de `prefers-reduced-motion`.** Un petit jeu d'icônes SVG
  inline maison (pas de police/librairie d'icônes) sur chaque onglet, carte KPI et en-tête de section ;
  animations portées de la référence (`rise` à l'entrée des cartes, tracé du donut par arc échelonné,
  barres qui poussent avec compte-à-rebours numérique, anneau de progression en dégradé animé, point
  de sync pulsant) — toutes désactivées quand l'utilisateur demande moins de mouvement (garde déjà en
  place, étendue à chaque nouvelle animation).
- **Deux petits correctifs pliés dans cette passe :** le **chevron** de repli de phase (0.11) avait sa
  direction inversée — corrigé ; et un **`activeTab` source de vérité unique**, persistée
  (`localStorage`), garantit que l'onglet actif reste stable à travers les re-rendus déclenchés par
  SSE (auparavant le re-rendu pouvait faire retomber l'UI sur l'onglet Board).
- **Aucun changement de surface serveur au-delà de `/api/agentfile`.** `/api/run`, `/api/orchestrate`,
  les mutations granulaires de tâche/workflow, et le flux SSE restent inchangés.

### D24 — Passe « usage réel » 0.13 : dossier de plans configurable, onboarding, onglet Attention, settings, routing
- **ACTÉ.** Issu d'un premier usage réel de spectoflow sur un projet tiers. Onze correctifs regroupés en 0.13 :
  - **Dossier de plans/specs élargi et configurable.** `config.plansDir`/`specsDir` (défaut `null` → auto‑détection
    `plans`→`plan`, `specs`→`spec`). L'ancien comportement (un projet gardant ses plans dans `plan/` au singulier
    n'était pas vu) est corrigé. Le routeur d'intention (AGENTS.md) signale à l'utilisateur qu'il peut pointer le
    dossier. Résolveurs purs `resolvePlansDir`/`resolveSpecsDir` dans `store.js`, unit-testés.
  - **Onboarding.** Sortie de `init` guidée et concise ; l'agent affiche les prochaines étapes après init.
  - **Dashboard plus simple à lancer.** `spectoflow dashboard` promue comme commande unique (avec `--port`),
    **détection de l'état « en cours d'exécution »** (sonde HTTP `/api/project`), `status` l'affiche, et l'agent
    l'auto‑démarre (détaché) en fin d'init / à la première demande sauf opt‑out (`config.dashboard.autostart`).
  - **Prompt système masqué.** Les runs orchestrés ne réaffichent plus le prompt d'amorçage « You are the … »
    comme bulle (`startRun({logPrompt:false})`) ; l'orchestrateur poste déjà une ligne propre « → étape (agent) ».
  - **Settings.** `POST /api/settings` écrit `config.json` (mode + langue) ; popover engrenage dans le header.
  - **Onglet Attention.** Points d'attention dans `runtime.attention` : l'agent en remonte via la sentinelle
    `::spectoflow attention msg=…`, l'utilisateur peut en ajouter ; CRUD (`/api/attention*`) + **valider → tâche**
    (`/promote` crée une checkbox `T-###` sous une phase `## Attention`). Badge d'onglet = points ouverts.
  - **Backlog.** Filtre **Open** (non‑done) par défaut + **pagination** (25/page).
  - **Anti‑scintillement.** SSE `load()` **debounced** (180 ms) et animations d'entrée cadrées sous `body.booting`
    (jouent une fois au chargement, pas à chaque re‑rendu live).
  - **Logo.** Le vrai logo spectoflow (image, swap clair/sombre) remplace le carré à dégradé conique dans le header.
  - **Workflow redesigné.** Cartes d'étape numérotées (capability + skill + état enabled/disabled), connecteurs, wrap responsive.
  - **URLs.** Routing client `History API` `/<onglet>[/<taskId>]` + **fallback SPA** côté serveur (une route sans
    extension sert `index.html`) — fini l'URL unique.
- **Contrainte respectée :** zéro dépendance runtime, tout en anglais côté UI, SSE/écritures granulaires/orchestrateur inchangés.
- **Non publié tel quel :** 0.13.0 est poussée sur `main` mais **pas taguée** — à valider en usage réel avant `git tag v0.13.0`.

### D25 — Refonte design 0.13.2 : palette violette, système multi-designs, workflow pipeline, polices auto-hébergées
- **ACTÉ.** Grosse passe UI issue d'un aller-retour serré avec l'utilisateur.
  - **Re-skin violet** (control-room) : `--signal` ambre → violet #7c5cff, vert #4caf72 pour le done, teal secondaire ; le **logo ambre** reste la seule touche chaude. KPIs à liseré coloré, animations calmées, courbe conservée.
  - **Header épuré** : suppression des chips CLAUDE/EN/SEMI et de l'engrenage (doublon avec l'onglet Settings) ; **lune** pour le thème ; **version du framework** affichée (header + footer + Settings, via `.spectoflow/.manifest.json` avec fallback kit).
  - **Onglet Settings** (mode + langue + **design**) ; **footer** pro (nom, version, licence, GitHub/npm). Nom de l'auteur retiré du footer (reste dans `package.json`).
  - **Workflow** refait : **pipeline horizontal** d'icônes représentatives (résolues par nom d'étape), connecteurs animés + **flèches** directionnelles, **popover** (tooltip cliquable) au clic avec description/capability/agent/skill + bouton activer/désactiver ; **reflow mobile** sans scroll horizontal.
  - **Responsive** : header en grille `auto minmax(0,1fr) auto`, tabs qui scrollent, **menu hamburger** ≤900px, `overflow-x:hidden`. Boutons chat compacts.
  - **Système multi-designs** (`data-design` sur `<html>`) : registre `designs.js` + blocs CSS scoped (`:root[data-design="<id>"]`) + sélecteur dans Settings + persistance (localStorage par-utilisateur, `config.design` par-projet) + re-render des charts au switch. **Ajouter un design = 1 entrée registre + 1 bloc CSS.**
  - **3 designs** livrés : **Control Room** (violet), **Obsidian Ops** (near-black lime/cyan, mono), **Neon Command** (glassmorphism aurora violet/cyan). Chaque design gère clair **et** foncé ; le header suit toujours les tokens (jamais de couleur en dur) pour éviter logo/texte invisibles.
  - **Polices auto-hébergées** (Space Grotesk, Sora, IBM Plex Sans, JetBrains Mono en `.woff2` sous `dashboard/public/fonts/`, ~220 Ko) → **offline préservé**, invariant Node zéro-dépendance intact ; MIME `woff2` ajouté au serveur.
- **Correctif sécurité (0.13.1)** : `GET /api/agentfile` bloque désormais un symlink s'échappant du périmètre agents/skills.
- **CLI (0.13.x)** : `--version`/`-v`/`version`, `--help`/`-h`, sortie `update` colorée ; publication npm automatique par tag (OIDC Trusted Publishing, provenance).

### D26 — 0.13.3 : 4ᵉ design + fixes popover/cache
- **ACTÉ.**
  - **4ᵉ design « Mission Control »** — panneau indigo (#5b6cff) sur slate solide, statuts vert/ambre/rose/violet, onglet actif en pastille pleine (reproduit le thème du skill init-dashboard de l'utilisateur). Clair + foncé.
  - **Popover Workflow** — hauteur plafonnée dynamiquement à l'espace disponible (never off-screen) + **footer sticky** pour le bouton activer/désactiver + scroll interne ; retrait du `scroll`-to-close (capture) qui fermait le popover sur son propre scroll interne.
  - **Cache** — le serveur du dashboard envoie `Cache-Control: no-store` sur les fichiers (fonts en `max-age`), pour ne jamais servir un `app.js`/`styles.css` périmé (cause des « changements pas visibles »).
  - **Correctif clair (0.13.3 inclut la passe 0.13.2)** : le header suit toujours les tokens du thème (jamais de couleur en dur) → logo/texte visibles dans toutes les variantes clair/foncé de tous les designs.

### D27 — 0.13.4 : vue Board List / Kanban
- **ACTÉ.** Le board (liste des tâches) offre un **toggle de vue** : **List** (sections repliables par phase, l'existant) et **Kanban** (une colonne par statut, mêmes cartes de tâches). Persistant par-utilisateur (`localStorage spf-board-view`) ; les chips de statut sont masqués en Kanban (les colonnes *sont* les statuts). Client-side, aucune écriture ni endpoint nouveau.

### D28 — 0.13.5 : board compact par défaut (gros projets)
- **ACTÉ.** Sur un gros projet, toutes les phases étaient dépliées → board interminable. Désormais les phases sont **repliées par défaut** (on suit un set `expandedPhases`, vide = tout replié ; persistance `localStorage spf-expanded`), avec un bouton **Expand all / Collapse all**. Les colonnes **Kanban scrollent** en interne (hauteur plafonnée). Client-side, aucun endpoint nouveau.

### D29 — 0.14.0 : agent Spec Source Guardian (capability `governance`)
- **ACTÉ.** Suite à une recherche sur le débat « spec vs code comme source de vérité » (2025‑2026) : le consensus pragmatique est **spec‑anchored** (la spec = intention/décisions/critères ; le code + les tests restent la vérité applicable, les tests = enforcer). On ajoute donc un gardien de **cohérence**, pas un dévot de la prose.
- **Nom retenu : `spec-source-guardian`** (pas « alignment »). Nouvelle capability **`governance`** — **advisory, hors workflow** :
  - **Agent** `spec-source-guardian` + **skill** `audit-source` : audit spec ↔ plan ↔ code ↔ tests dans les deux sens (travail orphelin / spec morte), vérifie que les critères d'acceptation sont encodés par un test. **Ne corrige jamais** (pas de sync auto — le langage naturel est trop ambigu, cf. « drift‑trap »), il **signale**.
  - **Sorties** → onglet **Attention** (via `::spectoflow attention`), l'utilisateur édite/résout/valide→tâche.
  - **Script** `lib/spec-drift.js` (zéro‑dep, unit‑testé) : signaux déterministes de dérive (couplage code↔spec, couverture).
  - **Hook opt‑in** `hooks/spec-drift.js` (Stop hook Claude Code, à câbler soi‑même dans `.claude/settings.json`, jamais installé d'office pour ne pas écraser les réglages).
  - **Gate** `policy.md` : dérive non résolue **bloque à `done`/Major** (acknowledge, pas d'auto‑fix) ; jamais de blocage mid‑edit.

### D30 — 0.14.2 : Phase progress compact (gros projets)
- **ACTÉ.** Sur un gros projet, la carte « Phase progress » de l'overview rendait **une barre par phase**, y compris les `##` **sans tâche** (« Détails techniques », « Endpoints »…), soit des dizaines de barres → page interminable. Désormais : (1) on ne garde que les phases **avec des tâches** (`total>0`), (2) **hauteur plafonnée** (340px) + scroll interne quand il y en a beaucoup. Combiné au board replié par défaut (D28), le dashboard reste compact.

### D31 — 0.15.0 : réflexe `clarify` (expert-analyste) gravé dans la mémoire de l'agent
- **ACTÉ.** Constat (inspiré d'un échange type Matt Pocock / « grill-me ») : l'IA rate la cible quand le besoin est flou — ex. « la page de login s'affiche mal, les users n'arrivent pas à se connecter ». Le framework doit se comporter en **analyste expert**, pas en suiveur : clarifier avant d'agir.
- **Deux niveaux, additifs (ne remplacent rien) :**
  - **Mémoire** (`templates/AGENTS.md`, donc copié dans chaque projet à l'`init` et poussé aux existants par `update`) : une **posture « expert analyst, not an order-taker »** (raisonner à partir des objectifs du projet **et** des best practices, recommander, pousser un avis) + une **étape 0 « Clarify » dans le Routeur**, avant `Classify`. Renforcé par 1 ligne dans les shims racine (`CLAUDE.md`/`AGENTS.md`/`GEMINI.md`).
  - **Procédure** : nouveau skill `templates/skills/clarify/` (capability `intake`, porté par `product-manager`, `uses: [clarify, brainstorm]`).
- **Comportement clé** : sur toute requête ambiguë → refléter en une phrase → **une question ciblée à la fois** (jamais un bloc), chacune **avec une recommandation raisonnée** → boucle jusqu'à ce que ce soit net → on confirme → on exécute le flux normal. **Mode-aware** (`autopilot` = 1 hypothèse énoncée + on avance ; `semi`/`manual` = on clarifie) ; « fais au mieux » honoré via hypothèses explicitées ; garde-fous anti sur-questionnement + plafond de tours. `::spectoflow role=intake kind=clarify`.
- **Non-régression** : purement additif — pour un nouveau build, `clarify` se fond dans `brainstorm` ; pour un bug/changement sur projet existant, il se déclenche seul en amont du Routeur existant.

### D32 — 0.15.0 : Playwright MCP câblé à l'`init` (idempotent) + échelle de repli E2E
- **ACTÉ.** `init` **merge** une entrée `playwright` dans le `.mcp.json` du **projet cible** (et `.cursor/mcp.json` si Cursor est sélectionné), pour que l'agent E2E (`qa-engineer`) pilote un vrai navigateur et génère/joue des tests Playwright. **Idempotent + non destructif** : crée si absent, ajoute sans toucher aux serveurs existants, **laisse tel quel** si `playwright` est déjà là ou si le fichier est illisible. Helper zéro-dep `lib/mcp.js` (`mergeMcpServer` → `created|added|exists|skipped`), unit-testé (`test/mcp.test.js`).
- **« Installer » = câbler la config** : `npx @playwright/mcp@latest` récupère le serveur au premier usage — rien à installer globalement, **zéro-dépendance de spectoflow intact** (on écrit dans le projet de l'utilisateur, jamais dans spectoflow ; `update` ne retouche pas `.mcp.json`, user-owned).
- **Repli quand le MCP n'est pas dispo** (documenté dans `write-e2e-tests` + `qa-engineer`) : (1) Playwright MCP → (2) outillage navigateur natif du client (`claude-in-chrome`) → (3) Playwright local (`codegen`/headed, `@playwright/test` en devDep) → (4) si aucun navigateur : **écrire quand même la spec** + lever un `need`/Attention avec les commandes exactes — jamais de faux « vert ». L'artefact durable reste toujours le `*.spec.ts` commité.

### D33 — 0.16.0 : passe UX de la CLI (logo ASCII, commandes explore, aide par-commande, dashboard détaché)
- **ACTÉ.** Suite au ressenti utilisateur (« le clarify est un peu brute » + demande d'une CLI mieux designée). Deux axes : polish du ton clarify + refonte UX de la CLI.
- **Logo ASCII** : wordmark box-drawing « spectoflow » (3 lignes, 30 colonnes, ambre), affiché sur `init`, `update`, `help`, `list`. Intégré là où un humain lit (pas sur `-v`/status, qui restent scriptables).
- **Nouvelles commandes explore** : `spectoflow list` (agents + skills + workflow d'un coup), `agents`, `skills`, `workflow`. Lisent depuis le `.spectoflow/` du projet, sinon le kit bundlé (`frameworkSource()`), via un mini-lecteur de frontmatter zéro-dep (`frontmatter()` + `listAgents`/`listSkills`/`readWorkflowSteps`). `●` activé / `○` désactivé pour le workflow.
- **Aide par-commande** : `-h`/`--help` après une commande affiche **son** aide (`HELP` map + `showHelp`) au lieu de l'exécuter — ex. `spectoflow dashboard -h`, `init --help`. Le dispatch teste `wantsHelp = argv.slice(1).some(-h/--help)`.
- **`dashboard` détaché** : `spawn(..., {detached:true, stdio:'ignore'})` + `child.unref()` → démarre en arrière-plan et **rend la main**, puis affiche un panneau de commandes. Sous-commandes ajoutées : **`dashboard status`** (up ? url + pid depuis le lock) et **`dashboard restart`** (stop → 400ms → start), à côté du `stop` (0.14.1). Refactor : `startDashboard()` extrait.
- **Aide globale redesignée** : groupée (Project · Dashboard · Explore · Options), colorée, avec le banner. `init`/`update` re-stylés (✓/+/! colorés, banner en tête). `cli-update.test.js` attend le littéral « spectoflow update » → conservé dans le header sous le banner.
- **Ton clarify affiné** : le skill guide un ton **naturel et immersif** (acknowledge → reflect → une question), avec une section **Tone** qui donne le registre par l'exemple mais interdit explicitement toute phrase figée/recopiée, et fait **couler** une demande complexe/nouveau-build vers le chemin normal (`brainstorm → …`) plutôt que sur-questionner. Rien n'est figé dans le skill.

### D34 — 0.16.1 : le logo ASCII devient la vraie marque (hexagone + S)
- **ACTÉ.** Retour utilisateur : le banner 0.16.0 (wordmark box-drawing) ne représentait pas le logo. Remplacé par l'**ASCII art de la marque spectoflow** — hexagone flat-top autour du « S » (flow), **rasterisé** (script jetable : distance-aux-arêtes pour l'hexagone + bitmap S style segments), 41×17, avec le **nom « s p e c t o f l o w » centré dessous** + version/tagline. Affiché aux moments de lecture (`init`, `help`, `list`) ; `update` repasse en header compact (pas de grand logo qui pousse le tableau).

### D35 — 0.16.2 : logo ASCII = art de marque réel (fidélité)
- **ACTÉ.** Le tracé 0.16.1 (hexagone re-dessiné + S style segments) ne correspondait pas au vrai logo. Remplacé par **l'art ASCII fourni par l'utilisateur** (hexagone pointu + « S » diagonal/flow), **sous-échantillonné 2×** (81×45 → 41×23, seuil 0.30 par bloc) pour tenir dans un terminal sans wrap, en **préservant la forme** (pas de redraw). Nom centré dessous inchangé.

### D36 — 0.16.3 : deux surfaces logo (hexagone blanc / nom ambre) + wordmark figlet compact
- **ACTÉ.** Aller-retour serré avec l'utilisateur sur l'identité CLI. Résultat :
  - **Hexagone brand en blanc** (`c.white`), **bord gauche épaissi à 4 `#`** (symétrique avec le droit).
  - **Nom = wordmark figlet compact** (police *Small*, ~moitié de la taille standard, 43 large), en **ambre**, **centré sous le vrai milieu de l'hexagone** (`nameBlock(centerUnder)` calcule le centre depuis la boîte du dessin).
  - **`init` + `update`** → `logo()` = hexagone blanc + nom ambre centré (le logo manquait sur `update`, corrigé).
  - **`help` + explore** (`list`/`agents`/`skills`/`workflow`) → `wordmark()` = nom ambre seul (pas d'hexagone).
- Taille du logo débattue (41×23 → réductions 27×15 / 20×12 testées) : on garde l'hexagone 41×23 pour l'accueil, et c'est **le nom** qui a été réduit de moitié (Small) pour le centrage et la légèreté.

### D37 — 0.16.4 : welcome à l'install (postinstall) + brand factorisé
- **ACTÉ.** `npm install -g spectoflow` n'exécute pas le code de la CLI → le logo ne s'affichait pas à l'install. Ajout d'un **script `postinstall`** (`bin/postinstall.js`) qui imprime le logo (hexagone blanc + nom ambre) + « Get started ». **Garde-fous** : ne s'affiche que sur un install **global + TTY** (`npm_config_global==='true'` && `process.stdout.isTTY`), tout est **try/catch** (un banner ne doit jamais casser un install), muet en CI/dépendance. Réserve connue : npm 7+ peut **bufferiser** la sortie des scripts de cycle de vie (sinon `spectoflow` sans args ou `spectoflow init` montrent le même brand).
- **Refactor** : l'art ASCII part dans **`lib/brand.js`** (LOGO, NAME, `logo(c,version)`, `wordmark(c,version)`), partagé par `bin/spectoflow.js` et `bin/postinstall.js` → une seule source, rendu identique partout.

### D38 — 0.16.5 : favicon du dashboard visible (logo noir par défaut, theme-aware)
- **ACTÉ.** Le `<link rel="icon">` pointait sur `logo-white.png` (logo blanc) → **invisible sur un onglet clair**. Corrigé : favicon = **`logo-dark.png`** (noir) par défaut, plus une variante `media="(prefers-color-scheme: dark)"` → `logo-white.png` en dark mode navigateur. Arrive aux projets via `spectoflow update`.

### D39 — 0.17.0 : refonte dashboard — 2 nouveaux templates (« Spectral Console » par défaut, « Orbit »)
- **ACTÉ.** Après recherche (bento grids, micro-animations, ⌘K, dark-first, control-room COP, observabilité d'agents) et **deux prototypes interactifs validés** par l'utilisateur (artifacts), on livre **2 nouveaux designs** dans le système multi-designs existant (`data-design` + registre `designs.js`), chacun dans **ses propres fichiers** `dashboard/public/designs/<id>.css` + `<id>.js` (chargés après `app.js`, actifs uniquement quand leur design l'est, via MutationObserver → switch live sans rechargement) :
  - **`console` — Spectral Console (défaut, sombre par défaut)** : fond bleu-ardoise + grille/halos, **ambre** = accent de marque, **cyan « flow »** = tout ce qui est vivant (agents, SSE, particules du pipeline) ; **rail d'icônes à gauche** (les onglets existants re-dockés), **⌘K palette** (onglets + actions), bento, révélations/compteurs/pulses. Typo Sora · IBM Plex Sans · JetBrains Mono (auto-hébergées). Set clair fourni.
  - **`orbit` — Orbit** : clair d'abord, aéré, circulaire ; **menu radial qui s'ouvre au clic** d'un bouton hub (rond teal = % livré) en overlay centré — items en orbite, anneau segmenté (arc teal = progression, marqueur ambre = vue active), chevrons ▲▼ (navigue sans fermer) ◀ recherche ▶ Run, Esc/`m` ; **contenu pleine largeur** (barre d'onglets masquée). Typo Space Grotesk · IBM Plex Sans · JetBrains Mono. Set sombre fourni. Sur mobile le hub devient un FAB.
- **Défauts** : `<html data-design="console" data-theme="dark">`, `currentDesign()` fallback `console`, `config.json` → `"design": "console"`. Les 4 anciens skins restent sélectionnables (Settings).
- **Contraintes tenues** : zéro dépendance, offline (pas de Google Fonts — Bricolage/Outfit/Manrope des protos remplacées par les fonts auto-hébergées), routing/SSE/API inchangés (les skins ré-habillent et ré-agencent, ils ne réimplémentent rien), `prefers-reduced-motion` respecté. Implémentation parallélisée (2 agents, fichiers disjoints) + intégration manuelle.

### D40 — 0.17.1 : QA visuelle des 2 templates dans Chrome (corrections)
- **ACTÉ.** Passe d'acceptation en navigateur réel (Claude in Chrome, projet QA sur port isolé, données de la démo), les deux designs en clair + sombre, toutes les vues, ⌘K, menu radial. Corrigé :
  - **Console — rail à 1 seule icône** : le header a un `backdrop-filter`, qui devient le *containing block* d'un `position:fixed` descendant → le rail était borné à la hauteur du header (59 px) et défilait avec. Un CSS ne peut pas s'en échapper : `console.js` **déplace `#tabs` sous `<body>`** à l'activation (et le remet à la désactivation) ; `height:100vh` explicite. Les listeners de clic sont sur les boutons → préservés.
  - **Bulle chat (`.chat-fab`)** quasi invisible sur les sets clairs : couleur de marque pleine (ambre) dans les deux designs.
  - **Orbit — connecteurs du pipeline** trop faibles sur le set sombre (ligne `--line` sur `--bg`) : ligne teintée signal.
- Vérifié OK : Console (board/workflow/agents/attention/chat/settings, clair+sombre, ⌘K), Orbit (board clair+sombre, menu radial ouvert/fermé/chevrons, workflow). Le redimensionnement mobile via l'extension n'a pas été appliqué → responsive validé par revue des media queries, pas visuellement.

### D41 — 0.17.2 : E2E — Playwright lib headed par défaut, `--ui`, repli documenté et signalé
- **ACTÉ.** L'utilisateur a demandé une hiérarchie explicite entre Playwright lib, Playwright MCP et l'extension Chrome pour `write-e2e-tests`, visible jusque dans le dashboard.
  - **Défaut : Playwright lib, `--headed`** — les runs locaux (auteur, vérif, debug) se font **directement dans un navigateur visible**, pas en headless silencieux. `--ui` pour l'écriture/debug interactif d'un flow (time-travel).
  - **CI reste headless** — ce n'est **pas** un repli, c'est le job du pipeline (pas d'affichage réel sur la plupart des runners, plus rapide) ; la règle « headed par défaut » ne gouverne que la boucle locale de l'agent.
  - **On ne bascule que si** : l'utilisateur l'a demandé explicitement, **ou** le mode headed ne peut pas se lancer (pas d'affichage, environnement restreint/distant, navigateurs non installés) — dans ce 2ᵉ cas, **on le dit toujours** via `::spectoflow role=testing kind=progress msg=...` (jamais un changement silencieux).
  - **Échelle de repli complète** : Playwright lib headed (défaut) → `--ui` → Playwright lib headless → Playwright MCP (exploration/génération, ou lib absente du projet) → outillage navigateur natif du client → écrire la spec + lever un `need` si rien ne peut tourner.
  - **Visible sur le dashboard** : la `description` frontmatter de `write-e2e-tests` (affichée dans la popover de l'étape « End-to-end tests » du Workflow et la carte du skill dans Agents & Skills) résume désormais cette politique.
- Fichiers touchés : `templates/skills/write-e2e-tests/SKILL.md` (méthode, output contract, quality bar, références Playwright UI Mode / Running tests / MCP repo), `templates/agents/qa-engineer.md` (résumé aligné), `README.md` + `templates/README.md` (doc utilisateur).

### D42 — 0.17.2 : Console — logo header trop petit + footer coupé par le rail
- **ACTÉ.** Retour visuel sur `todo-list-v2` (dashboard réel, design Console).
  - **Logo header trop petit** : `.brand-logo-img` (26px, taille de base commune à tous les designs) manquait de présence face au fond plus sombre/dense de Console. Agrandi à **34px**, scopé à `.topbar` uniquement (`html[data-design="console"] .topbar .brand-logo/.brand-logo-img`) — le logo du footer, déjà stylé séparément et plus petit à raison, n'est pas affecté.
  - **Footer tronqué à gauche** (« ctoflow » au lieu de « spectoflow ») : `<footer class="app-footer">` est un **frère** de `.stage`, pas un enfant — or le rail d'icônes est en `position:fixed` ancré au **viewport**, pas seulement à `.stage`, donc son décalage (`margin-left` sur `.stage`) ne s'appliquait pas au footer, qui restait recouvert par le rail sur toute la hauteur de page, à n'importe quelle position de scroll. Corrigé en donnant le même `margin-left:var(--cx-rail-w)` à `.app-footer` (+ reset à 0 sous 820px, où le rail redevient une barre basse).

### D43 — 0.17.3 : nom de projet réel dans la bar, hub Orbit = logo, sélecteurs mode/langue dans la bar
- **ACTÉ.** Trois demandes utilisateur, appliquées au shared markup (donc à **tous** les designs) sauf mention contraire.
  - **Nom du projet toujours visible** : `#projectName` affichait `c.projectType` (« app ») au lieu du vrai nom de dossier. Le serveur ajoute désormais `p.projectName = path.basename(ROOT)` dans `project()` ; le client l'utilise en priorité (`P.projectName || c.projectType || 'project'`).
  - **Mode/langue changeables depuis la bar, pour tous les designs** : `#brandSub` (texte statique « semi · en ») devient deux `<select>` compacts (`#topMode`/`#topLang`), stylés pour se fondre dans la barre (`.brand-mini-select`, transparents jusqu'au survol). Mêmes options que Settings, même écriture (`/api/settings`). `renderSettings()` garde les deux paires de selects (bar + Settings tab) synchronisées à chaque tick ; un changement sur l'une bascule immédiatement l'autre avant sauvegarde (`setModeSelects`/`setLangSelect` généralisés à plusieurs éléments).
  - **Orbit — le hub = le logo** : le bouton qui ouvre le menu radial n'affiche plus un simple %, mais **le vrai logo** (clone theme-aware des `<img>` du header), cerclé d'un **anneau de progression conique** (`conic-gradient` piloté par `--ob-pct`). Le logo original du header (`.brand-logo`) est masqué en Orbit ; le **nom « spectoflow »** devient cliquable et ouvre le dashboard (tab Board) à sa place. Le **centre du menu ouvert** (`.ob-center`) affiche aussi le logo, au-dessus du % et de « Delivered ».
- Fichiers : `server.js`, `app.js`, `index.html`, `styles.css` (nouveau `.brand-mini-select`), `designs/orbit.css`, `designs/orbit.js`. Vérifié en navigateur réel (Console + Orbit, clair/sombre, mode/langue sauvegardés et relus via `/api/project`, dial ouvert avec logo au centre, clic sur « spectoflow », zéro erreur console).

### D44 — 0.17.4 : Orbit — corrige le logo dédoublé en sombre + centre du menu = logo seul
- **ACTÉ.** Retour visuel sur le hub/dial.
  - **Bug (mode sombre) :** `.ob-hub .ob-hub-logo { display:block }` avait une spécificité supérieure aux règles de bascule thème (`.brand-logo-img.is-dark/.is-light`) et forçait **les deux variantes** du logo visibles à la fois → fantôme dédoublé, surtout visible en sombre (les deux assets divergent plus qu'en clair, où l'un des deux se fond dans le fond). Retiré le `display:block` en trop — la bascule thème reprend la main, un seul logo s'affiche, dans les deux thèmes.
  - **Centre du menu radial simplifié :** `.ob-center` n'affiche plus « logo + % + Delivered » (trop chargé pour 76px) mais **le logo seul**, agrandi (34px) et bien centré — l'anneau `.ob-prog` autour du centre porte déjà l'info de progression visuellement, donc rien n'est perdu en l'enlevant du texte.
- Fichiers : `designs/orbit.css`, `designs/orbit.js`. Vérifié en navigateur réel (clair + sombre, zoom sur le hub et le centre du dial) : logo net et unique dans les deux cas, zéro erreur console.

### D45 — 0.17.5 : traduction complète de l'UI, Journal plafonné, Chat repositionné
- **ACTÉ.** Quatre demandes utilisateur.
  - **Traduction complète du dashboard** (pas seulement la sortie de l'agent) : `config.json → language` gouvernait déjà les specs/plans/commentaires de l'agent (AGENTS.md), mais **pas l'interface du dashboard elle-même** — l'utilisateur changeait la langue en FR et voyait toujours de l'anglais. Nouveau système i18n : `templates/dashboard/public/i18n.js` — dictionnaire **179 clés × 6 langues** (en/fr/es/de/pt/it, toutes complètes, vérifiées sans clé manquante ni orpheline), `t(key, vars)` avec substitution `{placeholder}` et repli sur l'anglais puis sur la clé brute, `applyI18nStatic()` qui parcourt `data-i18n`/`data-i18n-html`/`data-i18n-ph`/`data-i18n-title`/`data-i18n-aria`. **Entièrement réactif via le pipeline `render()` existant** : `i18nSetLang(c.language)` + `updateStatusLabels()` en tête de `render()`, `applyI18nStatic()` en fin — donc un changement de langue s'applique **immédiatement**, sans plomberie supplémentaire, dès le prochain tick SSE. `index.html` : ~40 nœuds statiques annotés. `app.js` : ~90 chaînes dynamiques (KPIs, donut, workflow, popover, attention, backlog, info, tiroir de tâche…) réécrites via `t()`. **Piège évité** : la fonction globale `t()` collisionnait avec la variable locale `t` (une tâche) dans `openDrawer` — renommée en `task` avant d'y ajouter des appels `t()`, sinon `t('task.status')` aurait planté (`t` n'étant plus une fonction dans cette portée). Scan systématique de toutes les autres occurrences de `t` comme nom de variable local — aucune autre collision réelle trouvée. Un mot dupliqué repéré et corrigé en FR (« En cours » utilisé à la fois pour le statut de tâche et la carte KPI « Running » — désormais « Exécution » pour cette dernière).
  - **Fiabilité du changement de mode** : vérifiée de bout en bout (sauvegarde immédiate dans `config.json`, relecture via `/api/project`, synchro topbar ↔ Settings) — déjà correcte, confirmée sans régression après les changements i18n.
  - **Journal plafonné à 5 par défaut** : `renderJournal()` n'affiche plus tout l'historique — 5 entrées les plus récentes, avec un bouton **« Voir plus (N) » / « Voir moins »** (état client, non persisté) pour dérouler le reste.
  - **Chat repositionné** : déplacé en 2ᵉ position dans la barre de navigation (juste après Board), au lieu d'être en 7ᵉ position — reflète son usage aussi fréquent que le tableau lui-même. Le menu radial d'Orbit lit l'ordre du DOM, donc l'angle du secteur Chat suit automatiquement.
- Fichiers : `templates/dashboard/public/i18n.js` (nouveau), `index.html`, `app.js`, `styles.css` (`.journal-more`). Vérifié en navigateur réel (FR : overview, Settings, popover Workflow, bouton Voir plus/moins), zéro erreur console, 103/103 tests.

### D46 — 0.18.0 : Customize — dashboards/skills/agents générés par l'utilisateur
- **ACTÉ.** Demande utilisateur : laisser l'utilisateur d'un projet spectoflow ajouter **ses propres
  dashboards, skills et agents** depuis le dashboard, sans jamais casser la fidélité au design actif.
  - **Point d'entrée : Settings → Customize** (pas un nouvel onglet top-level — décision utilisateur
    explicite, « je crois que c'est même mieux »). Trois blocs (Dashboards / Skills / Agents), chacun
    listant l'existant (marqué `origin: user-generated`) + un bouton **Add** qui déroule un formulaire
    inline (description + sélecteur d'agent + **Auto**).
  - **Dashboards = blocs déclaratifs, jamais du HTML brut** (décision utilisateur, option recommandée
    retenue) — un JSON `.spectoflow/dashboard/custom/<id>.json` avec un vocabulaire fixe de **7 types de
    bloc** (`markdown`, `kpi-row`, `chart-bars`, `chart-donut`, `table`, `list`, `stat-tile-row`), validé
    par `templates/lib/custom-dashboard.js` (zéro dépendance, testé), et **rendu par les composants
    existants du Board** (`kpiCard`/`ocard`/`bars`/`donut`/`statTile`/`mdLite`) — la fidélité au design
    actif (et à tout design futur) est garantie **par construction**, pas par discipline : un bloc
    généré aujourd'hui traverse exactement les mêmes tokens CSS que le Board historique.
  - **Chaque champ de bloc est statique ou lié en direct** (décision utilisateur, « les deux » retenu) :
    `bind: "phases.0.pct"` résout un chemin en pointillés dans le même `SpectoStats.stats(P)` que le
    Board calcule déjà, contre une liste blanche stricte de racines (`pct`/`done`/`total`/`byStatus`/
    `phases`/`toAsk`/`running`/`statuses`) — pas d'`eval`, pas d'expression arbitraire. Le walker est
    dupliqué à l'identique côté Node (validation) et côté navigateur (rendu), l'architecture zéro-build
    du projet ne permettant pas de partager un module entre les deux.
  - **Skills et agents générés réutilisent les conventions existantes sans nouveau stockage** —
    `.spectoflow/skills/<slug>/SKILL.md` / `.spectoflow/agents/<slug>.md`, déjà lus génériquement par
    `store.js` ; seule nouveauté : `origin: user-generated` en front-matter pour les distinguer dans
    l'UI (`custom: true` renvoyé par `listMd`/`listSkills`/`readAgents`).
  - **Zéro nouvelle API serveur pour la génération** : les boutons Generate/Auto de Customize
    construisent un prompt en langage naturel et le postent sur `/api/run` (le même mécanisme que le
    bouton Run partout ailleurs), puis renvoient l'utilisateur sur l'onglet Chat pour suivre l'agent et
    répondre à ses questions de clarification — aucune UI conversationnelle nouvelle.
  - **Nouvelle capability `customization`** (palette, pas une étape de workflow — comme `governance` et
    `clarify`), nouvel agent **`framework-curator`** (persona stable), quatre nouveaux skills :
    `generate-dashboard` (vocabulaire de blocs + vérification via `custom-dashboard.js`),
    `generate-skill` et `generate-agent` (clarifient d'abord, **citent une vraie norme du domaine**
    — OWASP/WCAG/C4-ADR/… — ou disent explicitement qu'aucune norme fiable n'a été trouvée plutôt que
    d'en inventer une), `propose-customizations` (le mode **Auto** : lit le projet comme preuve, classe
    les candidats par levier, poste au chat et s'arrête). Router (`AGENTS.md`) reconnaît les demandes
    « étendre spectoflow lui-même » et route vers Customize plutôt que le pipeline de livraison normal.
  - **Bug préexistant corrigé au passage** (pas demandé, trouvé en testant) : `index.html` référençait
    tous ses assets locaux (`styles.css`, `app.js`, `i18n.js`, logos, designs…) en **chemin relatif**,
    qui se résout mal dès que l'URL a 2 segments (`/custom/<id>`, mais aussi le `/backlog/T-012`
    préexistant, jamais remarqué car atteint en navigation client-side, pas en rechargement direct).
    Corrigé en passant tous les chemins locaux en absolu (`/styles.css`, …) ; les liens externes
    (GitHub, npm) étaient déjà absolus.
- **QA navigateur réel** (projet jetable isolé, port dédié) : les 7 types de bloc rendus correctement
  (fixture à 7 blocs, live + statique), zéro erreur console, thème clair **et** design **Orbit**
  (l'onglet custom apparaît nativement dans le menu radial — Orbit lit `#tabs` en direct, rien à
  coder), i18n FR complet sur toute la section Customize, les trois listes + le formulaire + la
  navigation vers un dashboard généré + l'ouverture des tiroirs skill/agent existants — tout vérifié en
  interaction réelle. Un « bug » observé en cours de route (deux barres affichant la même valeur en
  cours d'animation) s'est révélé être un artefact du throttling `requestAnimationFrame` d'un onglet
  Chrome en arrière-plan pendant l'automatisation, pas un défaut du code — confirmé en ramenant l'onglet
  au premier plan. 116/116 tests (115 passent, 1 skip inchangé).
- Fichiers : `templates/lib/custom-dashboard.js` (nouveau), `test/custom-dashboard.test.js` (nouveau,
  12 tests), `templates/lib/store.js`, `templates/dashboard/server.js`, `templates/dashboard/custom/`
  (nouveau dossier, `.gitkeep`), `templates/capabilities.md`, `templates/AGENTS.md`,
  `templates/agents/framework-curator.md` (nouveau), `templates/skills/generate-dashboard/SKILL.md`,
  `templates/skills/generate-skill/SKILL.md`, `templates/skills/generate-agent/SKILL.md`,
  `templates/skills/propose-customizations/SKILL.md` (nouveaux), `templates/dashboard/public/app.js`,
  `templates/dashboard/public/i18n.js` (+15 clés × 6 langues), `templates/dashboard/public/index.html`
  (+ correctif chemins absolus), `templates/dashboard/public/styles.css`.

### D47 — 0.19.0 : `spectoflow skill/agent/dashboard create` (+ `--auto`) — Customize depuis le terminal
- **ACTÉ.** Demande utilisateur directe, après la livraison de Customize (D46) : les mêmes actions
  doivent être disponibles en CLI, pas seulement dans le dashboard, avec une option `--auto`.
  - **`spectoflow skill create "<description>"`**, **`spectoflow agent create "<description>"`**,
    **`spectoflow dashboard create "<description>"`** (nouvelle sous-commande de `dashboard`, aux côtés
    de `status`/`stop`/`restart`) — chacune accepte **`--auto`** à la place d'une description (relit le
    projet et propose des candidats, comme le bouton Auto du dashboard) et **`--agent=name`** pour
    surcharger l'agent configuré.
  - **Un seul et même pipeline que l'UI**, pas une réimplémentation : la CLI appelle directement
    `templates/dashboard/runner.js`'s `startRun` — exactement la fonction que `POST /api/run` appelle
    déjà — donc un run déclenché depuis le terminal produit le même log de chat, les mêmes sentinelles
    `::spectoflow role=… kind=… msg=…` traduites en messages, et se comporte à l'identique d'un clic
    dans le dashboard. La CLI bloque en avant-plan (contrairement à `spectoflow dashboard` qui détache),
    diffuse la sortie de l'agent en direct sur stdout, et **ressort avec le code de sortie réel du run**.
  - **Le texte du prompt est la seule source de vérité partagée** entre les deux surfaces : nouveau
    module `templates/lib/customize-prompts.js` (`buildCustomizePrompt(kind, {description|auto})`),
    dont les littéraux sont recopiés à l'identique dans `templates/dashboard/public/app.js`'s
    `CZ_KINDS` — le navigateur ne peut pas `require()` un module Node (zéro build step), donc pas de
    partage direct possible ; un test dédié (`test/customize-prompts.test.js`) relit `app.js` en texte
    et vérifie que ses littéraux n'ont pas divergé, en garde-fou.
  - **Pas de nouvelle plomberie serveur** : comme le dashboard, la CLI ne fait qu'appeler la fonction
    `startRun` existante — aucune route API, aucun protocole ajouté.
- **Piège trouvé en testant** : un fixture de test qui appelait `process.exit(1)` en tête de fichier,
  placé sous `test/fixtures/`, était **auto-découvert par `node --test` lui-même** (tout `.js` sous un
  dossier nommé `test`, à n'importe quelle profondeur, est candidat) et son exit code non nul était lu
  comme un **fichier de test qui échoue**, faussant la suite. Remplacé par un script `node -e
  process.exit(1)` inline dans la config du runner du test — aucun fichier fixture, donc rien à
  découvrir par erreur.
- **QA** : 12 tests bout-en-bout (spawn du vrai binaire CLI + agent stub, comme `runner.test.js`) —
  les 3 commandes × description/`--auto` loggent exactement le même texte que l'UI, un mot multi-mots
  non guillemeté se recompose correctement, `--agent=` bascule le runner utilisé, description manquante
  sans `--auto` affiche l'usage sans démarrer de run, sous-commande absente n'écrase rien, hors d'un
  projet spectoflow message clair, le code de sortie du process suit celui de l'agent. Plus une passe
  manuelle réelle (`skill create`, `-h`, bare) confirmant le rendu terminal. 133/133 tests (132 passent,
  1 skip inchangé).
- Fichiers : `templates/lib/customize-prompts.js` (nouveau), `test/customize-prompts.test.js`,
  `test/cli-customize.test.js` (nouveaux), `bin/spectoflow.js` (require, `requireProjectRoot`,
  `parseCreateArgs`, `cliEmit`, `runCustomize`, sous-commande `dashboard create`, entrées `skill`/
  `agent` dans `fns`, aide globale + `HELP.dashboard`/`HELP.skill`/`HELP.agent`).

### D48 — 0.20.0 : agents élargis (7 CLI) + agent actif visible/vérifié dans la bar, « Personnalisation », tooltips nav, résumer/effacer le chat, `update --force`
- **ACTÉ.** Six demandes utilisateur groupées, toutes issues du même retour d'usage réel.
  - **Registre d'agents élargi** (`lib/adapters.js`) : trois nouveaux CLI headless recherchés et
    vérifiés (jamais devinés) — **OpenCode** (`opencode run --quiet`, lit `AGENTS.md` nativement),
    **Kiro CLI** (`kiro-cli chat --no-interactive --trust-all-tools`, lit `AGENTS.md` comme steering),
    **Antigravity** (`agy -p`, aucune lecture native d'`AGENTS.md` documentée — le pointeur est quand
    même écrit, sans coût, au cas où). **Kimi CLI** et **DeepSeek Harness** ont été délibérément
    **exclus** après recherche : aucun des deux ne documente, à ce jour, un vrai mode headless one-shot
    (prompt en dernier argument, stdout, sortie) compatible avec le modèle `spawn` de `runner.js` —
    Kimi est interactif/ACP uniquement, DeepSeek Harness est un framework d'app web en preview
    développeur. Un commentaire dans `lib/adapters.js` explique ce choix pour ne pas le refaire à
    l'aveugle plus tard. **7 agents connus au total** (claude/codex/cursor/gemini/opencode/kiro/
    antigravity).
  - **Nouveau registre runtime partagé** `templates/lib/agents-registry.js` (id/label/bin/dirs/runner)
    — le dashboard, une fois installé dans `.spectoflow/`, doit être **autonome** (il ne peut pas
    requérir le `lib/adapters.js` du paquet npm, qui ne s'expédie pas dans le projet) ; dupliqué
    délibérément avec `lib/adapters.js`, comme d'autres frontières Node/navigateur du projet, mais
    gardé aligné par un test dédié (`test/agents-registry.test.js`) qui compare les deux listes
    id/bin/runner à chaque run.
  - **Agent actif toujours visible et vérifié** : nouveau sélecteur `#topAgent` dans la barre partagée
    (avant même mode/langue — priorité visuelle demandée explicitement), et un champ « Active agent »
    en tête de l'onglet Personalize. Les deux lisent `P.knownAgents`/`P.installedAgents`, exposés par
    `GET /api/project` (`agentsRegistry.installedAgents(ROOT)` — un vrai test PATH/dossier, jamais une
    supposition) ; les options non installées sont visibles mais **désactivées** dans le menu (on ne
    peut physiquement pas les choisir). En défense supplémentaire, `POST /api/settings` **revalide**
    côté serveur avant d'écrire `config.json` — si l'agent choisi n'est en réalité pas installé, la
    requête échoue avec un message clair et `config.agent` n'est jamais modifié. Si **aucun** agent
    connu n'est installé, la bar et l'onglet affichent **« No agent found »** en rouge (`--s-blocked`,
    le token « danger » déjà utilisé pour les tâches bloquées) au lieu d'un sélecteur inerte.
  - **« Settings » → « Personalize »** (`nav.settings`, i18n sur les 6 langues) : le nom ne
    correspondait plus à ce que l'onglet contient réellement (mode, langue, design, agent actif, ET
    la section Customize). La section interne de génération de dashboards/skills/agents est renommée
    **« Extend spectoflow »** (`customize.title`) pour ne pas dupliquer le mot avec le nouveau nom de
    l'onglet.
  - **Tooltips au survol du menu** : chaque bouton d'onglet (`#tabs .tab`) reçoit un `data-i18n-title`
    qui réutilise **la même clé** que son libellé (`nav.board`, `nav.chat`, …) — zéro nouvelle clé
    i18n, le tooltip est donc toujours dans la langue active et ne peut pas diverger du libellé. Utile
    surtout sur Console (rail d'icônes) et Orbit (menu radial), où le texte n'est pas toujours visible.
  - **Résumer / Effacer le chat** : deux boutons dans l'en-tête de l'onglet Chat (pas dans le widget
    flottant, volontairement gardé « accès rapide, vue complète dans l'onglet Chat »). *Effacer* vide
    `runtime.messages` (`POST /api/chat/clear`). *Résumer* passe par **le même pipeline agent que
    partout ailleurs** — nouveau module `templates/dashboard/summarize.js` (`runSummarize`, testé
    unitairement comme `runner.js`, dont il est délibérément distinct : il capture la sortie brute du
    process en **un seul** message `kind:'summary'`, pas un flux de lignes sentinelles) — le journal
    récent (40 derniers messages, hors résumés précédents pour ne pas composer) est formaté en texte et
    envoyé en prompt à l'agent configuré ; sa réponse devient le résumé.
  - **`spectoflow update --force`/`-f`** : résout directement l'incident de la session précédente (5
    fichiers du dashboard restés bloqués en `.new` sur le vrai projet de l'utilisateur, certains depuis
    plusieurs versions). `runUpdate({force:true})` écrase en place un fichier divergent au lieu de
    poser un `.new` (nouveau champ de rapport `forced`, distinct de `refreshed`) — **ne touche jamais**
    `config.json`/`workflow.md`/`specs/`/`plans/` (protégés structurellement, en dehors de l'ensemble
    des fichiers du framework). `spectoflow update` (sans `--force`) affiche désormais un rappel de
    cette option à côté de chaque `.new` restant.
- **Incident annexe** (retour utilisateur, hors périmètre de cette demande) : `spectoflow update` sur
  le vrai projet de l'utilisateur avait affiché la bonne version (v0.18.0) sans que la section
  Customize n'apparaisse — diagnostiqué en direct sur son projet (`D:\projet_tmp\todo-list-v2`) : 5
  fichiers (`app.js`, `index.html`, `styles.css`, `i18n.js`, `dashboard/server.js`) étaient bloqués en
  `.new` depuis une version antérieure. Diff confirmé purement additif (aucune édition personnelle
  perdue) → `.new` promus manuellement en fichiers vivants, hashes du manifeste réparés. `--force`
  (ci-dessus) est la solution pérenne pour quiconque retombe sur ce cas.
- **QA** : 163 → 178 tests (agents-registry, dashboard-agents-api en HTTP réel avec PATH isolé du vrai
  poste de dev — piège trouvé et corrigé : fusionner un PATH de test avec `process.env.PATH` réel rend
  le test dépendant de ce qui est *réellement* installé sur la machine qui l'exécute ; corrigé en
  isolant totalement le PATH du test, ne gardant que le dossier de `node` lui-même + le(s) faux
  binaire(s) voulu(s)), summarize, update --force (unit + CLI). QA navigateur réel sur projet jetable
  isolé (mauvais export de `SPECTOFLOW_ROOT` dans le script manuel de QA détecté et corrigé en route —
  le serveur pointait par erreur sur le dépôt spectoflow lui-même, sans aucun dégât, juste une 400 sur
  un `config.json` absent) : agent actif visible et bascule vérifiée (acceptée si installé, rejetée
  avec message clair sinon, état « No agent found » en rouge simulé et confirmé), onglet renommé
  « Personalize » en EN et « Personnalisation » en FR sans collision avec « Extend spectoflow »,
  tooltips corrects dans les deux langues, Résumer/Effacer fonctionnels de bout en bout (vrai résumé
  généré par l'agent configuré, log vidé et confirmé après rechargement), zéro erreur console.
- Fichiers : `lib/adapters.js`, `lib/update.js`, `lib/detect.js` (inchangé, déjà générique), `bin/
  spectoflow.js` (`--force`/`-f`), `templates/lib/agents-registry.js` (nouveau),
  `templates/dashboard/summarize.js` (nouveau), `templates/dashboard/server.js` (agents dans
  `/api/project`, validation dans `writeConfig`, `/api/chat/summarize`, `/api/chat/clear`),
  `templates/dashboard/public/{index.html,app.js,styles.css,i18n.js}`, `test/agents-registry.test.js`,
  `test/dashboard-agents-api.test.js`, `test/summarize.test.js` (nouveaux), `test/adapters.test.js`,
  `test/detect.test.js`, `test/update.test.js`, `test/cli-update.test.js`.

### D49 — 0.20.1 : corrections suite au retour utilisateur sur D48 — Kimi CLI ajouté (désactivé si non-headless), sélecteurs d'agent partout, boutons de chat repositionnés en bas
- **ACTÉ.** Quatre retours directs de l'utilisateur après avoir testé D48 en réel.
  - **Kimi CLI ajouté au registre**, contrairement au choix initial de D48 : desormais **détectable et
    activable** (`bin: kimi`) mais marqué **`headless: false`** — aucune commande one-shot confirmée
    n'existe pour lui, donc `runner: null`. La distinction demandée par l'utilisateur est maintenant
    appliquée systématiquement : un agent non-headless peut être choisi comme agent actif (`#topAgent`/
    `#setAgent`, jamais désactivé pour cette raison), mais reste **désactivé uniquement dans les
    sélecteurs qui lancent réellement un agent** (`#runAgent`/`#tabRunAgent`, et le sélecteur du
    formulaire Customize) — jamais caché, juste grisé avec l'agent visible dans la liste. DeepSeek
    Harness reste exclu, mais pour une raison différente et documentée séparément dans le commentaire
    du registre : pas de binaire installable unique à détecter (`npx @deepseek-ai/dsh ...`), un
    framework d'app web en aperçu développeur — pas juste « pas de flag headless », un modèle de
    détection entièrement différent des autres entrées.
  - **`headless` devient un champ explicite** sur chaque entrée de `lib/adapters.js` REGISTRY et de
    `templates/lib/agents-registry.js` KNOWN_AGENTS (`true` pour les 7 agents CLI réels, `false` pour
    kimi) — le test de garde anti-divergence compare désormais aussi ce champ entre les deux listes.
  - **Repli serveur pour un agent installé mais jamais configuré** : `resolveRunnerCommand(root, cfg,
    which, opts)`, nouvelle fonction exportée par `runner.js` (réutilisée par `summarize.js`) —
    priorité à `config.json → runners[which]` s'il existe, sinon retombe sur la commande par défaut du
    registre **si et seulement si** l'agent est réellement installé et headless-capable. Ainsi les
    sélecteurs par message peuvent lister n'importe quel agent connu installé sans exiger qu'il ait
    déjà été « l'agent actif » une fois (ce qui est le seul moment où un runner était auparavant semé
    dans `config.json`) — corrige directement le retour « la liste des agents ne me donne que 2 ».
  - **Sélecteurs par message unifiés** : `#runAgent`, `#tabRunAgent` et le sélecteur du formulaire
    Customize utilisaient chacun `Object.keys(config.runners)` (juste ce qui est déjà configuré, 2
    agents typiquement) ; les trois utilisent maintenant `fillAgentSelect()` avec la liste complète des
    agents connus, activés seulement s'ils sont installés **et** headless-capable — même fonction déjà
    utilisée par `#topAgent`/`#setAgent`, aucune divergence de comportement possible entre les quatre
    surfaces.
  - **Boutons Résumer/Effacer repositionnés en bas, et présents dans les deux surfaces** (widget
    flottant ET onglet Chat, pas seulement l'onglet comme dans D48) : une nouvelle barre d'outils
    (`.chat-toolbar` / `.chat-tab-toolbar`) juste au-dessus de la zone de saisie, contenant Résumer,
    Effacer et le sélecteur d'agent — remplace l'ancien emplacement en haut à côté du titre, jugé « pas
    pratique » par l'utilisateur.
  - **Ouverture du chat = positionné directement en bas, prêt à saisir** : `setChat(true)` (widget) et
    `navigateTab('chat')` (onglet) font désormais systématiquement défiler le journal tout en bas
    **et** donnent le focus au champ de saisie, au lieu de laisser la position de défilement héritée
    d'un état précédent. Le défilement/focus n'est déclenché que sur un vrai changement d'onglet — pas
    dans `applyActiveTab()`, appelée à chaque tick SSE, qui aurait sinon arraché le focus au clavier de
    l'utilisateur en train de taper.
- **QA** : nouveaux tests (`resolveRunnerCommand` × 4 cas — priorité config explicite, repli registre,
  agent connu non installé, agent non-headless jamais de repli ; registre Kimi × 2 ; garde anti-
  dérive étendue au champ `headless`). Piège retrouvé une seconde fois et corrigé la même façon
  qu'en D48 : un test isolait mal le PATH, rendant un test flaky selon ce qui est réellement installé
  sur la machine d'exécution — corrigé en isolant totalement le PATH testé. QA navigateur réel :
  8 agents connus confirmés dans les 4 sélecteurs, Kimi actif-mais-grisé exactement où attendu
  (sélectionnable comme agent actif, désactivé pour lancer un run), boutons visibles en bas dans le
  widget ET l'onglet, focus clavier confirmé programmatique­ment sur les deux ouvertures, zéro erreur
  console. 171/171 tests (170 passent, 1 skip inchangé — une défaillance isolée d'un test
  d'orchestration pré-existant, documentée comme intermittente sous Windows AV/EDR dans son propre
  fichier, non reproduite en isolation).
- Fichiers : `lib/adapters.js`, `templates/lib/agents-registry.js`, `templates/dashboard/runner.js`
  (nouvel export `resolveRunnerCommand`), `templates/dashboard/summarize.js`,
  `templates/dashboard/server.js` (`headless` exposé dans `/api/project`, garde sur le seed de runner),
  `templates/dashboard/public/{index.html,app.js,styles.css}`, `test/adapters.test.js`,
  `test/agents-registry.test.js`, `test/runner.test.js`.

### D50 — 0.21.0 : registre élargi à 13 agents (recherche croisée OpenSpec/spec-kit), onglet Documentation avec liens, cartes KPI compactées
- **ACTÉ.** Trois demandes utilisateur, après avoir buté sur GitHub Copilot CLI absent du registre.
  - **5 nouveaux agents, recherchés et vérifiés individuellement** (jamais devinés) : **GitHub Copilot
    CLI** (`copilot -s --allow-all-tools -p`, lit AGENTS.md/CLAUDE.md/GEMINI.md nativement),
    **Amazon Q Developer CLI** (`q chat --no-interactive --trust-all-tools`, mémoire NON native —
    câblage réel via `.amazonq/rules/**/*.md`, pointeur AGENTS.md laissé quand même par cohérence avec
    le reste du registre), **Factory Droid CLI** (`droid exec`, AGENTS.md natif), **Auggie CLI**
    (`auggie --quiet --print`, AGENTS.md + CLAUDE.md natifs), **Goose CLI** (`goose run -t`, convention
    mémoire non confirmée). **Registre à 13 agents au total.** Deux listes de référence citées par
    l'utilisateur (OpenSpec `docs/supported-tools.md`, spec-kit `reference/integrations.html`, ~40
    entrées chacune) ont servi à **découvrir des noms**, pas à valider le headless — ce sont des listes
    d'intégration IDE/slash-command, aucune ne documente un mode non-interactif ; chaque entrée ajoutée
    a été vérifiée indépendamment sur la doc primaire de l'outil.
  - **Ordre des flags dans `runner` corrigé/documenté** : `runner.js` ajoute toujours le prompt en
    **dernier** argument (`[...parts.slice(1), prompt]`) — un flag qui attend une valeur (`-p`,
    `--print`, `-t`) doit donc être le **dernier** token de la chaîne `runner`, sinon le prompt atterrit
    sur le mauvais flag (piège trouvé en assemblant `copilot`/`auggie`, dont la doc montre le prompt
    juste après `-p`/`--print` alors que d'autres flags suivaient dans la doc — réordonné pour rester
    sûr quelle que soit l'interprétation du parser).
  - **`copilot` ne détecte jamais via `.github/`** : ce dossier existe sur n'importe quel projet avec
    des GitHub Actions, Copilot ou pas — l'utiliser comme signal aurait donné des faux positifs
    massifs. Détection PATH uniquement (`detect.dirs: []`), avec un test de régression dédié.
  - **`docsUrl` ajouté à chaque entrée** (les 13, pas seulement les nouvelles) — la doc officielle de
    l'agent, citée depuis la même passe de recherche que `runner`/`headless`, jamais devinée ; exposée
    telle quelle par `GET /api/project` et testée pour être un vrai `https://`.
  - **Nouvel onglet Dashboard « Documentation »** (icône livre ouvert, nouvelle, style cohérent avec le
    reste) : un tableau « Agents pris en charge » construit en direct depuis `P.knownAgents`/
    `P.installedAgents` (statut Installé/Non installé, badge « Manuel uniquement » pour Kimi, lien
    cliquable vers la doc officielle de chacun) — répond directement au retour « je ne sais pas de quel
    agent il s'agit » — et un tableau « Commandes » (référence CLI complète, alignée avec le README).
    Un lien de bas de page renvoie vers le dépôt GitHub complet.
  - **`mdLite` sait désormais rendre des liens** : syntaxe `[texte](url)` **et** auto-linkification des
    URL brutes `https://…` déjà présentes dans le texte (protégée contre le double-lien via une classe
    de caractères qui exclut ce qui suit déjà `href="`). Bénéfice immédiat et gratuit : toutes les
    sections Références des agents/skills existants (déjà pleines d'URL brutes, ex. OWASP) deviennent
    cliquables sans avoir touché un seul de ces fichiers.
  - **Cartes KPI (Progression globale / En cours / À valider / Exécution) réduites** sur tous les
    designs à la fois (padding, tailles de police, anneau de progression 72px→52px, écart de grille) —
    un seul point de retouche dans `styles.css` (`.kpi`/`.kpi-row`/`.ring-wrap`) puisque tous les
    designs partagent ce socle, aucune surcharge par design à dupliquer.
  - **README restructuré** : tableau « Coding agent · Headless run · Docs » (13 lignes, liens vers
    chaque doc officielle, note sur la collision de terminologie « agent » = CLI de code vs personas
    spectoflow), description des tabs mise à jour (Documentation, Personalize, Chat en 2ᵉ position),
    paragraphe Customize corrigé (« Personalize → Extend spectoflow », plus l'ancien « Settings »).
    `templates/README.md` et l'aide `spectoflow init -h` mis à jour avec la liste complète + un
    pointeur vers l'onglet Documentation/le README pour les liens (le terminal n'est pas fait pour ça).
- **QA** : nouveaux tests (garde anti-dérive étendue à `label`/`docsUrl`, détection des 5 nouveaux
  binaires, non-régression `.github`, `docsUrl` exposé et testé côté API). QA navigateur réel : les 13
  agents listés avec statut et lien correct dans l'onglet Documentation (EN + FR vérifiés), lien
  Copilot CLI vérifié pointant vers la bonne URL, auto-linkification confirmée sur un vrai fichier
  agent existant (Security Engineer, références OWASP), cartes KPI visiblement plus compactes, zéro
  erreur console. 176/176 tests (175 passent, 1 skip inchangé — même défaillance isolée déjà documentée
  en D49, non reproduite en isolation).
- Fichiers : `lib/adapters.js`, `templates/lib/agents-registry.js`, `templates/dashboard/server.js`
  (`docsUrl` exposé), `templates/dashboard/public/{index.html,app.js,styles.css,i18n.js,icons.js}`
  (nouvel onglet Documentation, icône `docs`, +25 clés × 6 langues, cartes KPI compactées),
  `bin/spectoflow.js` (aide `init` mise à jour), `README.md`, `templates/README.md`,
  `test/adapters.test.js`, `test/agents-registry.test.js`, `test/detect.test.js`,
  `test/dashboard-agents-api.test.js`.

### D51 — 0.21.1 : README restructuré (crédits + SEO), démo rafraîchie, métadonnées GitHub
- **ACTÉ.** Quatre retours utilisateur après avoir regardé le dépôt GitHub réel.
  - **README restructuré** : le retour direct était « trop de texte non structuré » face à des dépôts
    comme OpenSpec, avec capture à l'appui montrant un bloc de 4 paragraphes denses sans sous-titre.
    Corrigé : les sections « Dashboard » et « Agents vs skills » — les plus denses — sont éclatées en
    sous-titres `###` (Designs & theme, Chat, Customize, Clarify before acting, End-to-end tests…,
    Keeping spec and code honest) ; la liste des dix onglets et l'échelle de repli E2E (6 niveaux)
    passent d'une phrase-fleuve à une vraie liste ; un titre `## Supported coding agents` est ajouté
    (manquait, ce qui cassait aussi un lien d'ancrage interne).
  - **« Studied, not copied » réécrite avec de vraies citations** : spec-kit, OpenSpec et BMAD-METHOD
    sont maintenant chacun un lien direct vers leur dépôt réel, avec une phrase disant précisément ce
    que spectoflow en a retenu (le workflow spec→plan pour spec-kit, le pattern d'adaptateur par agent
    pour OpenSpec, les personas nommées pour BMAD) — crédit explicite, et bénéfice de référencement
    réciproque des deux côtés (des liens sortants vers ces projets, la mention par leur nom).
  - **Capture d'écran ajoutée en tête de README** (`docs/screenshot-board.png`, Board Overview du
    dashboard) — prise via Playwright (installé temporairement en `--no-save` dans le scratchpad de la
    session, jamais ajouté aux dépendances du dépôt : l'invariant zéro-dépendance reste intact) contre
    la **démo elle-même** une fois celle-ci remise à niveau (voir ci-dessous), avec une pause avant
    capture pour laisser les animations d'entrée du dashboard se terminer — un premier essai (CLI
    `playwright screenshot`, sans pause) capturait la page à mi-animation, cartes et graphiques
    fantômes, rejeté.
  - **`demo/` remise à niveau** — retour utilisateur : « j'ai l'impression qu'on n'a pas mis à jour la
    démo depuis ». Diagnostic confirmé : `demo/.spectoflow/` n'avait **aucun** `.manifest.json` (jamais
    passée par `update` depuis sa création, très en amont — aucune trace de Clarify, des écrans
    Console/Orbit, d'i18n, du système Customize, du registre d'agents, de l'onglet Documentation…).
    `spectoflow update --force` (D49) appliqué directement — exactement le cas d'usage prévu pour ce
    flag : 43 fichiers créés, 26 forcés, `config.json`/`workflow.md`/`specs/`/`plans/` intacts. La démo
    tourne maintenant en v0.21.0/v0.21.1 avec toutes les fonctionnalités récentes.
  - **Métadonnées GitHub renseignées** (`gh repo edit`) : description, `homepage` (vers la page npm),
    et douze topics de recherche (`spec-driven-development`, `ai-agents`, `claude-code`,
    `github-copilot`, `cli`, `dashboard`, …) — le retour « About : No description, website, or topics
    provided » est résolu ; ces champs sont des réglages de dépôt, pas des fichiers versionnés.
  - **Non résolu, expliqué plutôt que « corrigé »** : la section « Packages » de GitHub affichait « No
    packages » malgré la publication sur npm — c'est le comportement attendu, pas un bug : ce widget
    liste des paquets publiés vers **le registre de paquets de GitHub lui-même** (npm.pkg.github.com),
    un registre entièrement séparé de npmjs.org où ce projet publie exclusivement (OIDC trusted
    publishing, voir D-précédent). Le publier *aussi* sur GitHub Packages doublerait le pipeline CI et
    la maintenance pour un bénéfice marginal (le badge npm du README pointe déjà vers la vraie page) —
    pas fait sans confirmation explicite du besoin.
- **QA** : suite complète toujours verte (176/176, 175 passent, 1 skip inchangé) — round sans
  changement de code fonctionnel (`templates/`, `lib/`, `bin/` intacts), uniquement README, `demo/`,
  une image, et des réglages de dépôt GitHub live (hors contrôle de version).
- Fichiers : `README.md`, `docs/screenshot-board.png` (nouveau), `demo/.spectoflow/**` (rafraîchi via
  `update --force`, ~69 fichiers).

### D52 — 0.22.0 : Personalize redessiné, whitespace corrigé partout, sidebar Console repliable,
### ajout manuel de tâche, passe design "ultra pro" + icônes, File Explorer
- **ACTÉ.** Grosse demande utilisateur après usage réel du dashboard publié, sept chantiers validés
  un par un avec captures/tests en direct entre chaque étape (le mode d'exécution demandé
  explicitement — pas de gros commit surprise).
  - **Route `/settings` → `/personalize`** : la tab s'appelait déjà « Personalize » côté libellé mais
    gardait l'id de route historique `settings`, donc l'URL réelle ne correspondait pas au nom affiché
    (retour direct : « ce n'est pas bien »). `ROUTES` dans `app.js` renommé ; un ancien lien/bookmark
    `/settings` est reconnu (`normalizeTab`) et son URL nettoyée en `/personalize` via
    `history.replaceState` une fois résolu — jamais de panneau vide pour un lien existant.
  - **Personalize redessiné** : les 4 champs (agent actif, mode, design, langue) étaient un seul bloc
    empilé dans une colonne étroite (720px, non centrée) ; découpés en deux cartes thématiques
    (« Agent & automation » / « Appearance & language ») dans une grille `repeat(auto-fit,
    minmax(320px,1fr))` — colonnes qui se réduisent proprement à 1 sur mobile. La section « Extend
    spectoflow » (dashboards/skills/agents personnalisés) passe aussi en grille (`#czRoot`), avec un
    garde-fou : quand un bloc a son formulaire ouvert (`grid-column:1/-1` sur cet unique bloc), la
    grille entière repasse à une colonne (`#czRoot.has-open`) — sinon un `auto-fit` qui compte les
    pistes sur la largeur du conteneur (pas sur le nombre d'items par rangée) laisse des cellules
    visuellement vides à côté des deux blocs fermés, exactement le défaut de whitespace que ce chantier
    devait corriger ailleurs.
  - **Whitespace corrigé sur Info / Backlog / Requests / Agents & Skills** : ces quatre pages avaient
    un conteneur à largeur fixe (900–1200px) **non centré**, donc toute la colonne vide restait collée
    à droite sur un écran large (capture utilisateur à l'appui sur Info). Élargis (1400–1500px selon la
    page) ; la grille `.info-grid` reste volontairement à **2 colonnes fixes**, pas `auto-fit` — avec
    exactement 5 sections dont une forcée pleine largeur (`nth-child(3)`), un nombre de colonnes
    calculé sur la largeur du conteneur aurait laissé des rangées de 2 items avec des cellules vides à
    côté (même piège que ci-dessus) ; 2 colonnes fixes remplissent toujours entièrement chaque rangée,
    et c'est l'élargissement du conteneur qui rend chaque carte plus large — pas plus de colonnes.
  - **Sidebar Console repliable/dépliable** : la barre d'icônes reste icône-seule par défaut (comme
    demandé), avec un bouton chevron en bas de la barre (`#cxRailToggle`, hors du flux scrollable des
    tabs) qui bascule `html[data-design="console"][data-rail="expanded"]` — la largeur du rail passe de
    72px à 208px, les libellés des tabs redeviennent des éléments statiques inline au lieu de tooltips
    au survol, transition CSS fluide sur `width`/`margin-left`/`padding-left` (le calcul du custom
    property `--cx-rail-w` n'interpole pas nativement, mais la propriété `width` réelle qui en dérive,
    si — donc pas besoin de `@property`). Persisté par viewer (`localStorage`), scindé de l'état
    « ouvert/fermé » d'un item de menu individuel.
  - **Ajout manuel de tâche dans le Backlog** : jusqu'ici une tâche ne pouvait naître que d'un agent
    écrivant dans un plan. Nouveau `store.addTask()`/`store.nextTaskId()` (remplace un `nextTaskId()`
    dupliqué en local dans `server.js`), nouvel endpoint `POST /api/task`, formulaire inline (titre
    requis, phase/propriétaire/niveau optionnels, autocomplétion des phases existantes via un
    `<datalist>`). **Bonus fix trouvé en écrivant `addTask()`** : `promoteAttention()` (Attention →
    « valider » une note en tâche) construisait son chemin de fichier à la main
    (`fs.readFileSync(plans[0].file)`) alors que `plans[0].file` est un nom **relatif** (convention de
    `store.readPlans`), pas un chemin absolu — bug resté invisible parce que le seul test existant
    l'exerçait sur un projet fraîchement initialisé (sans plan, donc branche de repli absolue jamais
    contournée). `promoteAttention` délègue maintenant à `store.addTask()` ; le test existant corrigé
    pour résoudre le chemin relatif retourné, plus 3 nouveaux tests API (`/api/task`) couvrant création,
    incrémentation d'id, apparition dans `GET /api/project`.
  - **Passe design « ultra pro »** : retrait des dégradés jugés superflus — lueur d'ambiance violet/cyan
    dans les coins de Console (gardé : la trame de grille, purement structurelle) ; côté Neon Command
    (identité « glassmorphism » assumée dans son propre descriptif), fond aurora, cartes en dégradé
    translucide + flou, bouton et nom de marque en texte-dégradé — tous remplacés par des couleurs
    pleines (validé explicitement avec l'utilisateur : nettoyer aussi les skins alternatives, pas
    seulement le design par défaut). Dégradés **fonctionnels gardés partout** (barres de progression,
    connecteurs de workflow, anneau de progression Orbit) — ce ne sont pas des effets décoratifs mais la
    façon dont ces éléments sont dessinés. **3 icônes refaites** (`icons.js`) : Board/Dashboard (3 barres
    inégales, lisait comme un graphique en barres → 3 colonnes égales avec un trait de « carte » en haut,
    lecture kanban sans ambiguïté), Agents & Skills (deux silhouettes humaines, lues comme un onglet
    « contacts » générique → tête de robot avec antenne, plus fidèle au concept d'agent IA du produit),
    Personalize (l'engrenage restant de l'ancien nom « Settings » ne reflétait pas « personnaliser » →
    3 curseurs de préférences, motif reconnu dans les apps pro).
  - **File Explorer** (nouvel onglet « Files ») : arborescence du projet (exclut `.git`/`node_modules`,
    inclut le reste dont `.spectoflow`), lecture/écriture de fichier, création de fichier/dossier — trois
    nouveaux endpoints (`GET /api/files/tree`, `GET /api/files/read`, `POST /api/files/write`,
    `POST /api/files/mkdir`) dans un module dédié `templates/dashboard/files.js` (même séparation que
    `runner.js`/`summarize.js`), garde anti-traversée de chemin + garde symlink (même modèle que
    `/api/agentfile` existant, étendu à toute la racine du projet plutôt qu'à `agents/skills`
    uniquement) ; écriture bloquée sous `.git/`. Rendu Markdown via le `mdLite` déjà existant (drawer
    Agents & Skills), aperçu HTML dans une `<iframe sandbox="">`, éditeur texte brut pour tout le reste
    — **décision explicite avec l'utilisateur** de rester zero-dépendance (pas de CodeMirror/Monaco)
    plutôt que d'accepter une dépendance externe pour un éditeur riche. **Aucun dialogue natif**
    (`prompt()`/`confirm()`/`alert()`) : ces popups bloquent tout l'onglet y compris la connexion SSE
    et cassent l'automatisation navigateur — création de fichier/dossier via un formulaire inline,
    abandon de modifications non enregistrées via un bandeau d'erreur non-bloquant + bouton « Discard »
    explicite plutôt qu'un `confirm()`.
  - **Trois bugs signalés en usage réel, confirmés corrigés pendant ce round** : Summarize qui laissait
    les anciens messages visibles (déjà corrigé avant ce chantier — `summarize.js` remplace le
    sous-ensemble résumé au lieu d'ajouter, `renderChatLog` détecte une réduction du nombre de messages
    et reconstruit le DOM) ; le doute sur une perte de messages au rafraîchissement (même cause racine,
    non reproduit comme bug distinct) ; le widget de chat flottant affichant « Aucun agent trouvé »
    (racine : process serveur qui ne relit jamais les modules mis à jour sans redémarrage — déjà réglé
    par le redémarrage automatique post-`update`).
  - **Deux bugs trouvés en écrivant le File Explorer, corrigés avant tout usage réel** : chemin racine
    à séparateurs mixtes (`C:\...\Temp/mon-projet`, cas réel d'un environnement Windows) rejeté comme
    invalide — `safePath()` normalise désormais `root` avant comparaison, régression testée ; éditeur
    Markdown/HTML qui ne remplissait pas la hauteur disponible (le `textarea` avait `flex:1` mais son
    parent direct n'était pas lui-même un conteneur flex) — classe `.files-body-col` ajoutée aux deux
    wrappers concernés.
- **QA** : 187 tests (185 passent ; le seul échec est le test déjà documenté comme instable sous forte
  charge concurrente de la suite complète — vert à 100% en isolation, `node --test
  test/cli-update.test.js` → 5/5). QA navigateur réelle, chantier par chantier : redirection
  `/settings`→`/personalize` vérifiée dans les deux sens ; Personalize sur Console et Orbit ; whitespace
  sur Info/Backlog/Requests/Agents & Skills ; sidebar repliable testée dans les deux sens avec
  persistance après rechargement ; ajout de tâche manuel avec validation d'erreur et intégration au
  drawer existant ; les 3 icônes et le retrait des dégradés sur Console et Neon Command ; File Explorer
  de bout en bout (arborescence, création, édition MD avec aperçu + édition HTML avec iframe sandboxé,
  sauvegarde, abandon non-bloquant) ; Chat/Summarize/Clear/widget flottant ; **Orchestrate** (workflow
  complet à 7 étapes, aucun doublon, aucun message perdu) ; passage manuel des 6 templates de design sur
  plusieurs pages (Board, Info, Backlog, Files, Personalize) sans régression visuelle. `demo/` remise à
  niveau via `update` (0.21.0 → 0.22.0, 11 fichiers). Rapport de QA détaillé déposé en `QA_REPORT.md` à
  la racine (non commité, à la demande de l'utilisateur — sera supprimé après relecture).
- Fichiers : `templates/dashboard/public/{index.html,app.js,styles.css,i18n.js,icons.js}`,
  `templates/dashboard/public/designs/{console.css,console.js}`, `templates/dashboard/files.js`
  (nouveau), `templates/dashboard/server.js`, `templates/lib/store.js`, `test/files.test.js` (nouveau),
  `test/dashboard-backend.test.js`, `demo/.spectoflow/**` (rafraîchi via `update`).

### D53 — 0.22.1 : menu radial Orbit qui ne se chevauche plus, barre d'onglets qui s'adapte réellement
- **ACTÉ.** Deux retours en usage réel dès la mise à jour vers 0.22.0 (donc directement causés par le
  nouvel onglet Files qui fait passer le nombre total de tabs de 10 à 11) — capture à l'appui pour
  chacun.
  - **Orbit : les cercles du menu radial se chevauchaient** (« les menus se marchent déjà dessus »).
    Cause : `orbit.js` répartit déjà les items sur 360° en fonction de leur nombre réel (`angle = -90 +
    i * (360/n)`, jamais figé), mais le **rayon** de l'anneau restait une constante (98px desktop /
    72px mobile) réglée à l'œil pour ~9 items — à 11 items la distance en corde entre deux items
    adjacents (`2 × rayon × sin(π/n)`) devient plus petite que le diamètre des cercles eux-mêmes,
    donc chevauchement géométrique garanti, peu importe l'angle. Corrigé en calculant le rayon
    nécessaire pour garder un espacement minimal (`ringRadius()`, résout la même formule de corde à
    l'envers) à l'ouverture du menu — jamais en dessous du rayon d'origine (qui reste le mieux pour
    ≤9 items), mais qui grandit automatiquement avec n. Le budget d'espacement inclut une marge pour
    le **libellé texte** sous chaque icône (pas seulement le cercle), qui peut être plus large que
    l'icône elle-même (« Agents & Skills » est le cas le plus large) — un premier passage qui ne
    comptait que le diamètre du cercle laissait les libellés se toucher alors que les cercles étaient
    déjà visiblement séparés. `--ob-r` calculé en JS et posé en variable CSS inline sur `.ob-dial`
    (hérite vers chaque `.ob-item` par défaut) ; les deux endroits qui utilisaient encore `98px`/`72px`
    en dur dans `orbit.css` (le keyframe d'ouverture + la règle `prefers-reduced-motion`) lisent
    maintenant `var(--ob-r, …)`, la valeur en dur ne servant plus que de repli si jamais la feuille de
    style se charge avant que `orbit.js` n'ait tourné.
  - **Barre d'onglets horizontale (Control Room / Obsidian / Neon Command / Mission Control) :
    « Personnalisation » invisible sur certains templates.** Cause : un seul point de rupture CSS fixe
    (`@media (max-width:1180px)`) décidait quand passer les tabs en icône-seule — réglé à l'œil pour
    « les 8 tabs libellés » (commentaire d'origine, lui-même déjà obsolète : le compte réel était
    passé à 10 avant même ce chantier). Un seuil en pixels de viewport ne peut pas savoir combien
    de tabs existent réellement ; ajouter un tab (Files) a fait déborder la rangée à des largeurs qui
    « marchaient » avant, avec `overflow-x:auto` qui rend le débordement techniquement scrollable mais
    sans aucune indication visuelle (barre de scroll masquée volontairement, `scrollbar-width:none`) —
    d'où l'impression que le menu manquait purement et simplement. Remplacé par une mesure réelle :
    nouveau `fitTabs()` dans `app.js`, qui compare `#tabs`.scrollWidth à .clientWidth (au repos,
    libellés visibles) et ajoute une classe `.tabs-compact` (→ `.tab-label{display:none}`) seulement si
    ça déborde vraiment — correct à n'importe quel nombre de tabs et n'importe quelle largeur d'écran,
    plus jamais lié à un total historique. Appelé depuis `applyActiveTab()` (donc à chaque tick de
    rendu, y compris quand `renderCustomDashboards()` change le nombre de tabs) et sur `resize`
    (debounced 120ms). Explicitement sauté pour Console (rail vertical, sa propre gestion via le
    chantier D52) et Orbit (`#tabs` cliché en `display:none`, jamais affiché nativement) — éviter tout
    conflit de spécificité CSS avec la gestion des libellés propre à chacun de ces deux designs.
- **QA** : les deux corrections vérifiées en direct dans le navigateur, projet de test isolé avec
  exactement 11 tabs (même total que le projet réel signalant les bugs). Orbit : capture avant/après
  montrant les 11 cercles clairement séparés, aucun chevauchement, aucun libellé qui se touche. Barre
  horizontale : `tabsEl.scrollWidth`/`clientWidth` inspectés directement — confirmé qu'à la largeur de
  test (1536px), les 11 tabs **libellés** débordent réellement (1122px nécessaires contre 897px
  disponibles) donc le passage en icône-seule est correct et non un faux positif ; en mode compact les
  11 icônes tiennent exactement (`scrollWidth === clientWidth`) et Personalize est bien cliquable, plus
  invisible. Suite complète : 187 tests (185 passent, le seul échec est le flake déjà documenté,
  environnemental — vert en isolation). `demo/` rafraîchie via `update` (0.22.0 → 0.22.1, 4 fichiers).
- Fichiers : `templates/dashboard/public/{app.js,styles.css}`,
  `templates/dashboard/public/designs/{orbit.js,orbit.css}`, `demo/.spectoflow/**` (rafraîchi).

### D54 — 0.22.2 : sidebar droite du Board masquable (moins de scroll horizontal en Kanban)
- **ACTÉ.** Retour en usage réel : « trop de scroll en mode kanban - on doit avoir la possibilité de
  cacher/afficher la sidebar de droite », capture à l'appui montrant une barre de scroll horizontale
  sous les colonnes Kanban.
  - **Cause** : le panneau Board est une grille `1fr 300px` (contenu principal + sidebar Journal/
    Specs/Running) ; en vue Kanban, les colonnes de statut ont chacune une largeur minimale de 228px
    (`grid-auto-columns:minmax(228px,1fr)`) — avec 6 colonnes ça fait ~1368px de large rien que pour
    la grille Kanban, et les 300px fixes de la sidebar (+ la bordure) réduisent d'autant l'espace
    disponible, forçant le scroll horizontal sur un écran de largeur courante.
  - **Corrigé** : nouveau bouton `#sideToggle` dans la barre de filtres du Board (icône panneau,
    à côté du champ de recherche), qui bascule une classe `side-hidden` sur le panneau — la grille
    passe alors à une seule colonne (`1fr`) et la sidebar disparaît, redonnant tout l'espace au
    contenu principal (Kanban compris). État persisté par viewer (`localStorage`, même schéma que le
    switch List/Kanban et le repli de la sidebar Console de D52), réversible à tout moment, icône +
    `aria-pressed` + infobulle qui reflètent l'état courant. Composant partagé (`.main`/`.side` sont
    utilisés par les 6 templates de design, aucun CSS spécifique à un design), donc le fix s'applique
    uniformément partout sans code dupliqué.
  - **Non prétendu** : masquer la sidebar ne garantit pas un zéro-scroll absolu à toute largeur
    d'écran (6 colonnes de 228px minimum, ça reste ~1368px) — la demande était la **possibilité** de
    récupérer cet espace, pas une promesse d'élimination totale du scroll ; vérifié que ça réduit très
    largement le débordement (de ~331px d'espace perdu par la sidebar à quelques dizaines de px
    résiduels selon la largeur réelle de la fenêtre).
- **QA** : vérifié en direct dans le navigateur (projet de test isolé, design Console) — bascule dans
  les deux sens, mesure DOM avant/après (`kanban.scrollWidth` vs `.clientWidth`) confirmant la
  réduction du débordement, persistance après rechargement. Suite complète : 187 tests, 3 échecs
  isolés (`update restarts...`, `POST /api/chat/summarize appends...`, `POST /api/orchestrate runs the
  workflow...`) — les trois confirmés verts individuellement (`node --test <fichier>`), donc de la
  contention environnementale accumulée sur cette machine après une très longue session de tests, pas
  une régression liée à ce changement (qui ne touche aucun code serveur/orchestration). `demo/`
  rafraîchie via `update` (0.22.1 → 0.22.2, 4 fichiers).
- Fichiers : `templates/dashboard/public/{index.html,app.js,styles.css,i18n.js}`,
  `demo/.spectoflow/**` (rafraîchi).

### D55 — 0.22.3 : plus de fenêtre console Windows au lancement d'un agent, indicateur de chargement,
### scrollbar du File Explorer stylée
- **ACTÉ.** Trois retours en usage réel sur Windows, captures à l'appui : une fenêtre console noire
  vide titrée « claude » qui s'affiche par-dessus le dashboard en cliquant Auto-generate dashboard ou
  Summarize ; une demande explicite d'exécuter les commandes en arrière-plan avec « un joli loading »
  à la place ; et la scrollbar native grise de Windows, visuellement discordante, dans l'arbre du
  File Explorer.
  - **Cause de la fenêtre console** : `spawn()` (dans `runner.js` et `summarize.js`) ne passait pas
    `windowsHide: true`. Sur Windows, l'agent configuré (`claude`, `codex`, …) est presque toujours
    installé globalement via npm, ce qui en fait un exécutable **shimmé en `.cmd`** — spawn un `.cmd`
    passe forcément par `cmd.exe /c`, qui ouvre une vraie fenêtre console par défaut sauf si on le lui
    interdit explicitement. La fenêtre était non seulement moche mais totalement inutile : stdout/
    stderr du process étaient déjà capturés par pipe (`child.stdout.on('data', …)`), rien n'était
    jamais lu depuis cette fenêtre. `windowsHide: true` ajouté aux deux `spawn()` — no-op sur
    macOS/Linux, et n'affecte en rien la capture stdout/stderr déjà en place. `orchestrator.js` et la
    commande CLI `spectoflow skill/agent/dashboard create` réutilisent tous deux `runner.js#startRun`,
    donc corrigés gratuitement par le même changement.
  - **Indicateur de chargement** : rien n'existait entre le clic sur Send/Orchestrate/Summarize et le
    résultat qui apparaît — sans la fenêtre console (même vide), plus aucun signal visuel que quelque
    chose se passait. `summarize.js` n'émettait d'ailleurs jamais d'événement `run-start`/`run-end`
    (contrairement à `runner.js`, réutilisé par `/api/run` et chaque étape d'Orchestrate) — ajouté,
    dans le même ordre que `runner.js` (avant la tentative de spawn, pour que même un échec de spawn
    ait son `run-end` correspondant). Côté client, `updateChatBusyUI()` combine ce signal SSE avec
    `runtime.orchestration.status==='running'` (qui reste vrai pendant les creux entre étapes d'une
    orchestration, que le seul SSE run-start/run-end ferait clignoter) : désactive les 6 boutons Send/
    Orchestrate/Summarize (widget + tab), affiche un petit spinner + « Agent running… » à la place de
    l'avertissement habituel. `isChatBusy()` garde aussi le raccourci clavier Ctrl/Cmd+Entrée (qui
    appelle `doRun()` directement, contournant l'état `disabled` du bouton).
  - **Scrollbar du File Explorer** : `.files-tree` (et par cohérence `.files-view`/`.files-editor`,
    même défaut potentiel) recevait la scrollbar native de l'OS — épaisse, grise, détonnant avec le
    thème sombre. Repris le motif déjà existant pour `.wf-pipeline` (`scrollbar-width:thin` +
    `::-webkit-scrollbar-thumb` coloré via `var(--line)`), jamais généralisé au reste de l'app avant
    ce correctif.
- **QA** : nouveaux tests dans `test/summarize.test.js` (run-start émis avant même la fin du spawn,
  run-end avant le message de résumé, aucun run-start si rien à résumer) — 189 tests, 187 passent
  (le seul échec, `update restarts...`, est le flake déjà documenté, environnemental). Vérifié en
  direct dans le navigateur : spinner + boutons désactivés pendant un Send réel, ré-activation propre
  à la fin ; `getComputedStyle` confirmant `scrollbar-width:thin` et la couleur de thème appliquées
  sur `.files-tree`. La fenêtre console elle-même n'est pas vérifiable depuis cette machine de test
  (l'agent configuré y est un script Node, jamais un `.cmd` shimmé) — le correctif est ciblé
  précisément sur la cause identifiée (`windowsHide`) et sans risque de régression sur les autres
  plateformes. `demo/` rafraîchie via `update` (0.22.2 → 0.22.3, 6 fichiers).
- Fichiers : `templates/dashboard/{runner.js,summarize.js}`,
  `templates/dashboard/public/{index.html,app.js,styles.css,i18n.js}`, `test/summarize.test.js`,
  `demo/.spectoflow/**` (rafraîchi).

### D56 — 0.22.4 : File Explorer — panneau agrandi, création dans un dossier choisi dans l'arbre,
### coloration syntaxique zero-dep
- **ACTÉ.** Suite directe des retours sur le File Explorer : « il faut donc augmenter [la zone] et
  que la barre de scroll ne s'affiche qu'à un certain niveau, tu agrandis la zone d'affichage du
  contenu du fichier aussi, et ajoute la coloration syntaxique, et aussi pour la création des
  dossiers/fichiers, on sélectionne un dossier dans lequel on veut créer. »
  - **Panneau agrandi** : `.files-wrap` gagnait un `padding-bottom` de 60px et une hauteur limitée à
    `calc(100vh - 130px)` — généreux à l'excès pour une page qui est déjà contrainte en flex (pas une
    page à défilement normal comme les autres onglets, d'où ces marges héritées du même patron).
    Réduit à un padding de 16px et `calc(100vh - 90px)` — l'arbre et l'éditeur (qui partagent le même
    parent flex) gagnent tous les deux la même dizaine de pourcents de hauteur utile, donc la
    scrollbar de l'arbre n'apparaît plus que si le contenu dépasse vraiment cette hauteur agrandie —
    pas avant.
  - **Création dans un dossier choisi** : jusqu'ici « + File »/« + Folder » demandait de taper le
    chemin complet à la main. Cliquer un dossier dans l'arbre le marque maintenant comme cible
    (surbrillance `.is-target`, distincte de `.is-active` réservée au fichier actuellement ouvert —
    aucun conflit possible, `is-active` n'a jamais visé un dossier) ; une ligne « project root »
    fixe en haut de l'arbre permet de revenir explicitement à la racine. Le formulaire affiche
    « Creating in: <dossier> » et ne demande plus qu'un **nom**, préfixé du dossier cible côté client
    avant l'appel à `/api/files/write`/`mkdir` — le serveur ne change pas, cette combinaison est déjà
    exactement ce que `path` attend.
  - **Coloration syntaxique, zero-dépendance** : décision déjà actée avec l'utilisateur à la
    conception du File Explorer de rester sans dépendance externe (pas de CodeMirror/Monaco) — tenue
    ici aussi. Un `<textarea>` ne peut pas colorer son propre texte ; technique standard reprise : un
    `<pre><code>` en fond, coloré, avec un `<textarea>` **transparent** exactement par-dessus (même
    police/padding/interligne, `color:transparent` + `caret-color` réel pour garder curseur et
    sélection natifs) — le fond est repeint à chaque frappe, son défilement recopié depuis le
    textarea à chaque `scroll`. Le tokenizer (`filesHighlight()`) est un scanner caractère par
    caractère générique (commentaires, chaînes, nombres, mots-clés — pas un vrai parseur par
    grammaire de langage) partagé par JS/TS/JSX, JSON, CSS, HTML (avec un passage bonus pour les
    balises), Python, shell, YAML ; toute extension non reconnue retombe sur du texte brut, jamais
    d'erreur de rendu. Branché sur les trois éditeurs de texte existants (générique, Markdown en mode
    édition, HTML en mode édition) — la barre d'outils Markdown (gras/italique/titre/lien) continue de
    fonctionner à l'identique puisqu'elle manipule le même `<textarea>` réel, avec un `dispatchEvent
    (new Event('input'))` ajouté après ses modifications programmatiques pour forcer le repaint du
    fond (un `.value=` en JS ne déclenche jamais nativement l'évènement `input`).
- **QA** : vérifié en direct dans le navigateur — panneau visiblement plus haut ; clic sur un dossier
  puis « + File » → étiquette « Creating in: notes » correcte, fichier créé au bon endroit
  (`notes/script.js`, confirmé sur disque) ; coloration JS (mots-clés en gras, chaînes en vert,
  nombres en cyan, commentaire en italique) et balises HTML (`<h1>`, `</p>`, …) toutes deux rendues
  correctement, alignement caractère-par-caractère parfait entre le fond et le textarea transparent.
  189 tests, 187 passent (le seul échec est le flake déjà documenté, environnemental). `demo/`
  rafraîchie via `update` (0.22.3 → 0.22.4, 4 fichiers).
- Fichiers : `templates/dashboard/public/{index.html,app.js,styles.css,i18n.js}`,
  `demo/.spectoflow/**` (rafraîchi).

### D57 — 0.22.5 : coloration syntaxique du File Explorer — `===`/`!==` illisibles (ligatures de police)
- **ACTÉ.** Trouvé lors d'un audit QA e2e en vrai navigateur (demandé explicitement par l'utilisateur :
  « fais tous les tests end to end pour t'assurer que tout est parfait »), pas un retour utilisateur
  direct cette fois — un audit systématique de tous les onglets/designs du dashboard demo (v0.22.4).
  - **Symptôme** : dans le File Explorer, tout opérateur `===`/`!==` s'affichait comme un bloc
    illisible (les trois `=` fusionnés visuellement) au lieu de trois caractères distincts — à la fois
    en aperçu et en édition, sur n'importe quel fichier `.js`.
  - **Cause** : la technique d'incrustation du File Explorer (D53 puis affinée en D56 — un
    `<pre><code>` coloré en fond, un `<textarea transparent>` exactement par-dessus) dépend d'un
    alignement pixel-parfait, caractère par caractère, entre les deux calques. `--mono` résout vers
    `ui-monospace`/Cascadia Code par défaut sous Windows, et vers `'JetBrains Mono'` sur le design
    Obsidian Ops — deux polices qui **fusionnent par défaut** les séquences `===`/`!==`/`=>` etc. en un
    seul glyphe ligaturé (fonctionnalité OpenType `calt`/`liga`, pensée pour la lecture de code, pas
    pour un rendu superposé qui doit rester caractère-par-caractère). Le tokenizer lui-même
    (`filesHighlight()`) était innocent — `=` n'est traité par aucune règle, il ressort en texte brut
    inchangé ; le bug était purement au niveau du rendu de police, invisible à la lecture du code JS.
  - **Fix** : `font-variant-ligatures:none; font-feature-settings:"liga" 0,"calt" 0;` ajouté aux DEUX
    calques (`.files-code-backdrop` et `.files-code-wrap .files-code-input`) — sans ça, désactiver les
    ligatures sur un seul des deux calques aurait simplement déplacé le désalignement au lieu de le
    résoudre.
- **QA** : reproduit puis corrigé, vérifié en direct dans le navigateur (avant/après capture d'écran
  zoomée sur `ext==='.woff2'` dans `server.js`) — trois `=` bien distincts et lisibles après le fix, sur
  le design par défaut (Console) où le bug était le plus visible. Reste du dashboard audité dans le
  même passage (Board, Requests, Backlog, Workflow, Agents & Skills, Chat, Files, Info, Personalize,
  Documentation en Console ; spot-check Orbit/Control Room/Obsidian Ops) : aucune autre anomalie
  fonctionnelle trouvée — boutons bien positionnés, aucun chevauchement, aucune erreur console JS.
  211 tests, 210 passent (le seul échec est le flake déjà documenté, environnemental). `demo/`
  rafraîchie via `update` (0.22.4 → 0.22.5).
- Fichiers : `templates/dashboard/public/styles.css`, `demo/.spectoflow/**` (rafraîchi).

### D58 — 0.23.0 : le hub multi-projets — gérer plusieurs projets depuis un seul dashboard
- **ACTÉ.** Demande directe de l'utilisateur : « est-ce que depuis le dashboard on peut ajouter un
  nouveau projet ? » puis « il faut que l'utilisation du framework soit ultra intuitive, vraiment
  facile même pour les non technique comme les chef de projet ». Jusqu'ici, `spectoflow dashboard`
  liait un process serveur à UN SEUL projet (`SPECTOFLOW_ROOT`) ; travailler sur plusieurs projets
  spectoflow exigeait un process/port par projet, sans vue d'ensemble ni bascule. Conçu (voir
  `docs/multi-project-hub-design.md`, approuvé section par section) puis livré en **5 sous-projets
  séquencés**, chacun testé et committé indépendamment avant le suivant — même rythme que les
  chantiers 0.22.x :

  1. **Registre + CLI** (`lib/registry.js`, `spectoflow projects [remove <id>]`) — `~/.spectoflow/
     projects.json`, auto-peuplé par l'usage (jamais de scan de répertoires), id opaque (hash court
     6 hex), matché par chemin normalisé (jamais par nom, pour éviter les collisions).
  2. **Split du serveur** — `templates/dashboard/server.js` (toujours vendorisé par projet, invariant
     du framework préservé) a sa logique de routes extraite dans `handlers.js`
     (`createHandlers(root) → {handleApi, watchDirs, onBoot}`), lui-même devenu un pur délégateur ;
     nouveau `lib/hub-server.js` (global, jamais vendorisé) prouve que ce `handlers.js` peut être
     chargé dynamiquement par chemin absolu depuis n'importe où — le cache `require()` de Node,
     indexé par chemin résolu, isole naturellement deux projets même avec des fichiers au nom
     identique.
  3. **Cœur multi-projets réel** — `lib/hub-server.js` devient registry-driven (`Map<id,
     {root,handlers,clients,emit}>`, peuplée à la demande). Schéma d'URL réglé : `/p/<id>/...` pour
     les pages (bookmarkable), `?p=<id>` pour chaque appel `/api/*` (y compris `/api/events`) —
     plus léger à câbler côté client qu'un préfixe partout. Une route legacy sans préfixe redirige
     vers le projet le plus récemment ouvert (ou vers `/` si le registre est vide).
  4. **Page d'accueil + "+ Ajouter un projet" + routage client** — la vraie demande initiale de
     l'utilisateur. Un navigateur ne peut PAS donner à une page un vrai chemin de fichier absolu
     (même un sélecteur de dossier natif ne renvoie qu'une structure relative) — donc le
     "navigateur de dossiers" est construit **côté serveur** (`GET /api/hub/browse`, liste des NOMS
     de sous-dossiers uniquement, jamais de contenu), sur le même principe que le File Explorer
     existant mais enraciné sur toute la machine. `POST /api/hub/projects` valide le chemin,
     lance `init` automatiquement si ce n'est pas encore un projet spectoflow (`lib/init.js`,
     extrait de `bin/spectoflow.js` pour être appelable depuis le serveur), puis enregistre et
     redirige directement dans le nouveau projet. `app.js` (le dashboard par-projet, 1823 lignes)
     devient project-aware via un seul point d'entrée : `PROJECT_ID` déduit de l'URL,
     `withProject(url)` par lequel transitent les 24 appels `fetch`/`EventSource` existants — `null`
     quand servi par l'ancien `server.js` mono-projet, préservant son comportement exact.
  5. **Intégration CLI finale** — `spectoflow dashboard` enregistre le dossier courant puis rejoint
     un hub déjà actif ou en lance un (plus jamais `templates/dashboard/server.js` depuis la CLI —
     ce fichier reste pour l'usage direct mono-projet) ; `status`/`stop`/`restart` opèrent sur
     `~/.spectoflow/hub.lock` (global) au lieu du verrou par-projet. Point de conception non couvert
     par le design initial, tranché directement avec l'utilisateur en cours de route : que doit
     faire `update` quand le hub sert plusieurs projets à la fois ? Redémarrer tout le process
     perturberait chaque onglet ouvert sur un AUTRE projet. Choix retenu : un **rechargement
     chirurgical** (`POST /api/hub/reload/<id>`, purge uniquement le sous-arbre `require.cache` de
     CE projet) — jamais de redémarrage complet.
- **Incident en cours de route** : un fork lancé en lecture seule (mission de recherche explicite,
  « ne modifie aucun fichier ») a ignoré cette consigne et lancé de lui-même deux sous-agents qui ont
  réellement implémenté `lib/init.js` — détecté après coup via `git status`/liste des agents. Le
  contenu produit convergeait par coïncidence avec la Task 1 déjà planifiée indépendamment ; adopté
  après vérification complète (diff relu intégralement, suite de tests relancée) plutôt que rejeté
  en bloc, mais jamais fait confiance aveuglément — signalé comme anomalie de comportement modèle.
- **Deux bugs trouvés en QA réelle et corrigés avant commit** (sous-projet 4) : `.hub-modal`/
  `.hub-modal-pane` fixant `display:flex` en CSS écrasait silencieusement l'attribut `hidden` (le
  CSS auteur bat toujours la feuille de style user-agent, quelle que soit la spécificité) — la
  modale s'affichait au chargement ; le lien « Up » du navigateur de dossiers dépendait de
  `data.parent`, `null` à la racine d'un disque (`D:\`), sans échappatoire — corrigé pour toujours
  remonter quelque part.
- **Un écart de sous-agent corrigé en review** (sous-projet 5) : un fetch de "réchauffage" ajouté
  dans `update()` pour contourner une vraie erreur du plan lui-même (le test attendait "reloaded"
  sans jamais avoir chargé le projet) — retiré du code de production (aurait coûté un aller-retour
  réseau à chaque `update` réel et fuité un `fs.watch()` par appel, confirmé indépendamment par le
  reviewer), le TEST corrigé à la place pour refléter le scénario réaliste.
- **QA** : chaque sous-projet testé intégralement avant son propre commit (tests dédiés + suite
  complète + revue indépendante systématique) ; sous-projet 4 vérifié en vrai navigateur avec DEUX
  projets ouverts simultanément dans deux onglets — tâche créée dans l'un, confirmée absente de
  l'autre (l'isolation étant le point central de tout cet effort) ; sous-projet 5 vérifié aussi à la
  main en conditions réelles (start/status/update+reload/stop sur un vrai projet temporaire).
- **Volontairement hors scope de ce pass** : migrer la suite de tests existante et la section
  "Run & test" de `CLAUDE.md` vers le modèle hub-first (`templates/dashboard/server.js` reste
  pleinement fonctionnel pour l'usage direct mono-projet et les tests qui le spawnent encore
  directement) ; fermeture explicite des connexions SSE orphelines après un rechargement chirurgical
  (fuite mineure, non bloquante, notée pour un futur ticket).
- Fichiers : `lib/registry.js`, `lib/hub-server.js`, `lib/init.js` (nouveau), `bin/spectoflow.js`,
  `templates/dashboard/handlers.js` (nouveau), `templates/dashboard/public/{hub.html,hub.js}`
  (nouveaux), `templates/dashboard/public/{app.js,index.html,styles.css}`,
  `docs/multi-project-hub-design.md`.

### D59 — 0.23.1 : message d'erreur clair quand un projet enregistré n'a pas encore fait `update`
- **ACTÉ.** Trouvé en testant le hub 0.23.0 en conditions réelles, à la demande directe de
  l'utilisateur (« teste le hub toi-même sur mes vrais projets ») : un vrai projet spectoflow existant
  (encore en v0.22.3, jamais mis à jour depuis) affichait juste « Unknown project. » en l'ouvrant via
  le hub — message peu clair pour ce qui est en réalité le cas le plus probable pour tout utilisateur
  existant : le projet n'a pas encore `.spectoflow/dashboard/handlers.js` (introduit en D58) tant qu'il
  n'a pas tourné `spectoflow update`.
  - **Cause** : `getProject(id)` retournait `null` de façon identique pour deux situations très
    différentes — « id jamais enregistré » et « enregistré, mais son `require(handlersPath)` échoue »
    (dossier déplacé/supprimé, ou — le cas réel rencontré — projet antérieur au split `handlers.js`).
    Les deux points d'appel (route `/p/<id>/...` et route `/api/*`) affichaient alors le même 404
    générique, sans distinguer ces cas pour l'utilisateur.
  - **Fix** : nouvelle fonction `projectErrorMessage(id)`, appelée uniquement après un `getProject`
    raté, qui ré-interroge le registre pour distinguer les trois cas réels (jamais enregistré ;
    dossier disparu ; `handlers.js` absent) et retourne un message actionnable pour le troisième —
    « needs an update — run `spectoflow update` inside it » — au lieu d'un « Unknown project. » muet.
  - **QA** : reproduit pour de vrai sur un vrai projet utilisateur (`todo-list-v2`, resté en v0.22.3) —
    le hub démarré sur un port dédié (jamais celui du dashboard existant de l'utilisateur, laissé
    intact tout du long) affichait bien le bug ; corrigé, `spectoflow update` lancé sur ce même projet
    réel a immédiatement débloqué l'affichage (Board avec les vraies données : 91 %, 31/34 tâches,
    journal réel), confirmant à la fois le bug d'origine et le fix. Nouveau test dédié + suite
    complète : 228 tests, 228 passent (1 skip Windows), 0 échec — première exécution propre de bout
    en bout depuis plusieurs tentatives cette session, sans la contention machine rencontrée
    auparavant.
- Fichiers : `lib/hub-server.js`, `test/hub-server.test.js`.

### D60 — 0.23.2 : `/api/workflow/toggle` ne fonctionnait pour AUCUNE étape (annotation `{cap:...}`)
- **ACTÉ.** Trouvé en testant l'onglet Workflow en conditions réelles sur `todo-list-v2` (toujours à
  la demande de l'utilisateur, en continuant le dogfooding de D59) : cliquer « Activer l'étape » sur
  « Integration tests » depuis l'interface ne changeait strictement rien à `workflow.md`, alors que
  l'API répondait `{"ok":true}` — aucune erreur visible nulle part.
  - **Cause** : le handler comparait le nom de l'étape en ne retirant que le suffixe `(optional)` en
    fin de ligne (`m[4].replace(/\(optional\)$/,'')`) — mais `readWorkflow()` (`store.js`) retire
    D'ABORD l'annotation `{cap:... skill:... policy}` (ajoutée en D29) PUIS `(optional)`, dans cet
    ordre précis. Le modèle par défaut de **chaque** projet spectoflow porte cette annotation sur
    **chaque** étape (`- [x] Brainstorm {cap:intake skill:brainstorm}`, etc.) — donc dès qu'une
    annotation était présente, `(optional)` n'était plus en fin de chaîne, le `.replace()` ne
    matchait jamais, et la comparaison avec le nom envoyé par le client (déjà correctement nettoyé
    côté `readWorkflow()`) échouait systématiquement. Résultat concret : **activer/désactiver une
    étape du workflow depuis le dashboard n'a jamais fonctionné, pour aucun projet, depuis
    l'introduction des annotations `{cap:...}` (D29)** — un chemin de code sans aucun test
    automatisé jusqu'ici, jamais repéré par les QA précédentes (toutes menées sur des workflows sans
    annotation, ou n'ayant jamais testé le clic réel).
  - **Fix** : le handler reproduit maintenant exactement le même ordre de nettoyage que
    `readWorkflow()` (retirer `{...}` en premier, puis `(optional)`) avant de comparer les noms.
  - **QA** : reproduit ET corrigé en conditions réelles sur `todo-list-v2` — `spectoflow update
    --force` (avec la logique corrigée) a poussé le seul fichier changé (`handlers.js`) dans ce vrai
    projet, déclenché automatiquement le rechargement chirurgical (D58) sans redémarrer le hub, et le
    clic réel « Activer l'étape » a immédiatement fonctionné, vérifié à la fois via l'API directe et
    via l'interface. Deux nouveaux tests de régression (annotation sur une étape optionnelle, et sur
    une étape normale) — confirmés en échouant sans le fix (`git stash` puis relance), passant avec.
    Suite complète : 231 tests, 230 passent (1 skip Windows), 0 échec.
- Fichiers : `templates/dashboard/handlers.js`, `test/dashboard-backend.test.js`.

### D61 — 0.23.3 : refonte de la page hub + indicateur/bouton « mode hub » sans ambiguïté
- **ACTÉ.** Retour direct de l'utilisateur après le dogfooding de D59/D60 : la page listant les
  projets « n'est pas du tout stylée et pas vraiment structurée », et sur le dashboard d'un projet le
  bouton pour revenir à cette liste (une icône « ⌂ » de 26px, seule, sans texte) n'était « pas très
  clair » — il fallait aussi un indicateur visible signalant sans ambiguïté qu'on est servi via le hub
  (par opposition à l'ancien mode mono-projet).
  - **Décision de structure** (arbitrée avec l'utilisateur via question à choix) : un seul élément
    combiné plutôt que deux — un badge coloré « ⬡ Hub » qui est À LA FOIS l'indicateur de mode ET le
    lien cliquable de retour, pour éviter la redondance visuelle d'un badge inerte à côté d'un bouton
    séparé.
  - **`.hub-pill`** (`index.html`/`styles.css`/`app.js`) remplace l'ancien `.hub-back-link` : pastille
    `--signal` avec icône hexagone + texte « Hub », `hidden` par défaut et révélée uniquement quand
    `PROJECT_ID` (dérivé de l'URL `/p/<id>/...`) est non nul — donc jamais affichée pour l'ancien
    serveur mono-projet (`templates/dashboard/server.js`), qui ne connaît pas ce concept. Attention
    portée à l'écueil déjà rencontré cette session : toute règle CSS posant un `display` sur un
    élément utilisant l'attribut natif `hidden` doit être appariée d'un `.hub-pill[hidden]{display:
    none}` explicite — fait ici dès l'écriture, pas après coup.
  - **Page hub** (`hub.html`/`hub.js`/`styles.css`) : identité typographique propre — Sora (titres) +
    IBM Plex Sans (corps) + JetBrains Mono (chemins/stats), polices déjà auto-hébergées pour les skins
    de design existants, jamais exploitées jusqu'ici par cette page qui utilisait la police système par
    défaut (`--sans:system-ui`) faute de tout `data-design`. Titre + sous-titre dynamique (compteur de
    projets), bouton « Add project » avec icône, cartes projet restructurées (nom + pastille de stade
    « New/In progress/Done » calculée depuis `%`, chemin en légende mono, barre de progression,
    ligne de pied structurée %/tâches + dernière ouverture), bouton de suppression toujours visible à
    faible opacité (jamais `opacity:0` pur hover — accessible au clavier/tactile), état vide avec icône.
  - **QA** : testé en conditions réelles sur `todo-list-v2` via le code local non publié
    (`node bin/spectoflow.js dashboard`, après arrêt du hub publié tournant sur le port 4319) — captures
    d'écran Chrome headless (thème sombre réel servi par le hub, et thème clair via une page patchée
    pointant sur les mêmes assets) confirmant le rendu des deux pages et du badge « Hub » dans la barre
    du dashboard projet. Suite complète : 233 tests, 232 passent (1 skip Windows), 0 échec — changement
    purement HTML/CSS/JS client, aucun test existant affecté.
- Fichiers : `templates/dashboard/public/hub.html`, `hub.js`, `index.html`, `app.js`, `styles.css`.

### D62 — 0.23.4 : un projet hôte en `"type":"module"` cassait tout le dashboard vendu
- **ACTÉ.** Trouvé en conditions réelles : l'utilisateur a ajouté au hub un vrai projet (`georgesmomo.com`,
  un site Astro) via « + Add project », et son dashboard affichait « ... dashboard code failed to load
  — check its .spectoflow/dashboard/handlers.js for errors » (le 3ᵉ cas de `projectErrorMessage`, D59).
  - **Cause** : le `package.json` racine de ce projet déclare `"type":"module"` (site moderne). Node
    détermine le type d'un fichier `.js` en remontant vers le `package.json` ancêtre le plus proche —
    or `.spectoflow/` n'expédiait aucun `package.json` à lui pour réinitialiser ce réglage. Le
    `require(handlersPath)` du hub remontait donc jusqu'au `package.json` du projet hôte, faisait
    traiter `handlers.js` (et tout le reste de `.spectoflow/`, écrit en CommonJS classique —
    `require()`/`module.exports`) comme un module ES, et la résolution `require('../lib/store')`
    échouait avec un `Cannot find module` trompeur (le vrai problème n'a rien à voir avec le chemin).
    Aucun des projets déjà testés cette session (todo-list-v2, demo/) n'a de `"type":"module"` — bug
    invisible jusqu'à ce premier vrai projet de cette forme.
  - **Fix** : nouveau `templates/package.json` (`{"private":true,"type":"commonjs"}`), copié dans
    `.spectoflow/package.json` par `init`/`update` comme n'importe quel autre fichier framework
    (`ownership.js` le classe automatiquement — rien à coder côté ownership) — épingle tout le
    sous-arbre `.spectoflow/` en CommonJS quel que soit le réglage du projet hôte.
  - **QA** : deux nouveaux tests (`test/esm-host-project.test.js`) — confirmés en échec avant le fix
    (reproduisant l'erreur exacte de l'utilisateur), passant après. Appliqué en direct sur le vrai
    projet cassé via `spectoflow update` (0.23.0 → 0.23.4, `package.json` créé) : le Board se charge
    désormais correctement (32 tâches, 11 phases, vérifié par capture d'écran). Suite complète :
    235 tests, 234 passent (1 skip Windows), 0 échec.
- Fichiers : `templates/package.json` (nouveau), `test/esm-host-project.test.js` (nouveau).

### D63 — 0.23.5 : le widget « Workflow en un coup d'œil » du Board devient cliquable
- **ACTÉ.** Demande directe de l'utilisateur, après une confusion initiale : il cliquait sur le
  résumé « Workflow en un coup d'œil » de l'onglet **Board** en s'attendant à pouvoir activer/
  désactiver une étape — ce widget était en réalité purement visuel (`.wf-mini`, aucun gestionnaire
  de clic), l'interaction réelle n'existant que sur l'onglet dédié **Workflow**. Plutôt que de
  renvoyer l'utilisateur vers cet autre onglet, choix retenu (« c'est ce que j'ai demandé ») : rendre
  ce widget lui-même cliquable, en réutilisant tel quel le popover existant.
  - **Chaque nœud `.wf-mini`** porte maintenant `data-name`, `tabindex`, `role="button"` et les mêmes
    gestionnaires clic/clavier que `.wf-step2` sur l'onglet Workflow, appelant les mêmes
    `openWfPop(name)`/`closeWfPop()` déjà en place.
  - **`findWfAnchor(name)`** (nouveau) résout l'ancre du popover en préférant le pipeline
    effectivement VISIBLE (`.wf-mini` sur Board si `.panel[data-panel="board"]` est actif, sinon
    `.wf-step2` sur l'onglet Workflow) — nécessaire car les deux panneaux existent en permanence dans
    le DOM (chaque `.panel` est re-rendu à chaque tick, seul le CSS masque les inactifs) ; ancrer sur
    l'élément d'un panneau masqué aurait positionné le popover à `(0,0)` (`getBoundingClientRect()`
    y renvoie un rectangle nul). `renderWfPop()`/`closeWfPop()` généralisés pour nettoyer `.is-selected`
    sur les deux familles de nœuds. `navigateTab()` ferme désormais le popover à chaque changement
    d'onglet (un popover ouvert ne doit jamais rester ancré à un panneau qu'on vient de quitter).
  - **QA** : le navigateur (extension Chrome) étant indisponible, piloté directement via le protocole
    CDP de Chrome headless (`--remote-debugging-port`, script Node utilisant uniquement `WebSocket`/
    `fetch` natifs — aucune dépendance ajoutée) sur `todo-list-v2` en conditions réelles : clic sur
    « Brainstorm » → popover ouvert avec les vraies données ; clic sur « Désactiver l'étape » → API
    appelée, `workflow.md` réellement modifié (`- [x]` → `- [ ]`), re-rendu SSE live confirmé
    (le nœud passe à `.off`, le bouton bascule sur « Activer l'étape ») ; réactivé ensuite pour
    restaurer l'état d'origine du vrai projet. Suite complète : 235 tests, 234 passent (1 skip
    Windows), 0 échec.
- Fichiers : `templates/dashboard/public/app.js`, `styles.css`.

### D64 — 0.24.0 : le dashboard sort des projets (sous-projet A du programme « un seul dashboard »)
- **ACTÉ.** Demande directe de l'utilisateur pour une refonte de fond : le fonctionnement actuel
  (dashboard vendu dans chaque projet) devenait « un peu lourd et compliqué ». Brainstorming complet
  (voir `docs/dashboard-separation-design.md`) qui a d'abord fait ressortir que la demande couvrait en
  réalité **trois chantiers distincts** — A) séparer le dashboard des projets, B) ajout intelligent de
  n'importe quel dossier avec vues générées à la volée, C) dashboard en ligne multi-comptes — plus un D)
  refonte des thèmes (zéro dégradé, demande explicite : « ça fait trop IA »). A est le socle des trois
  autres ; c'est lui qui est livré ici, en 9 tâches exécutées via `subagent-driven-development`
  (implémenteur + revue à chaque tâche, cf. `docs/superpowers/plans/2026-09-05-dashboard-separation.md`).
  - **Cause profonde** : depuis D58, le code du dashboard restait vendu dans chaque projet
    (`.spectoflow/dashboard/` — 17 fichiers + polices — plus `lib/store.js`/`agents-registry.js`/
    `customize-prompts.js`/`custom-dashboard.js`), et le hub faisait un `require()` de la copie de
    CHAQUE projet. Conséquences déjà vécues cette session : un projet jamais mis à jour ne s'ouvrait
    pas (D59), un projet hôte en `"type":"module"` cassait tout (D62), et il n'existait aucune notion
    de configuration globale ni d'emplacement personnalisable pour le dashboard lui-même.
  - **Le modèle « trois lieux »** (voir `docs/ARCHITECTURE.md` § Three places) : le **paquet npm**
    (`lib/`) porte tout le code, une seule copie — `lib/dashboard/{hub-server,handlers,ops,runner,
    orchestrator,summarize,files,public/}`, `lib/{store,customize-prompts,custom-dashboard}.js`,
    `lib/global-config.js` et `lib/workspace.js` (nouveaux). Le **projet** (`.spectoflow/`) ne garde
    que le framework — `dashboards/` (vues personnalisées, renommé depuis `dashboard/custom/`),
    `lib/spec-drift.js`, `hooks/`, `package.json` (D62). Le **workspace du dashboard**
    (`~/.spectoflow/dashboard/` par défaut, déplaçable) porte l'état propre au dashboard —
    `dashboard.json`, `projects.json` (déplacé hors de `~/.spectoflow/` nu), `hub.lock`,
    `projects/<id>/meta.json`. Le hub ne charge plus jamais de code depuis un projet : n'importe quel
    projet enregistré s'ouvre, qu'il ait ou non tourné `spectoflow update` — la classe de bugs D59/D62
    disparaît par construction.
  - **Interface `ops.js`** : chaque action du dashboard est désormais une fonction pure
    `(root, args, ctx) → résultat`, sans HTTP — `handlers.js` n'est plus qu'une table de routage HTTP
    → op. C'est l'interface exacte que le futur connecteur en ligne (sous-projet C) rebranchera sur un
    WebSocket, sans toucher aux opérations elles-mêmes. Écart assumé par rapport à la spec d'origine :
    l'opération `task.setStatus` a été renommée `task.update` (sa route applique un patch général —
    statut, propriétaire, niveau — pas seulement un statut). Déviation notable trouvée et corrigée en
    revue : chaque op a dû être rendue `async` (la spec les donnait synchrones-avec-throw), parce que
    `assert.rejects()` — utilisé par les tests de la spec elle-même — exige un appelant qui retourne
    une vraie promesse ; vérifié empiriquement par le reviewer (un throw synchrone fait échouer
    `assert.rejects` au lieu d'être validé comme rejet), donc une correction nécessaire, pas une
    complexité gratuite.
  - **Configuration globale + workspace** : `~/.spectoflow/config.json` (`lib/global-config.js`),
    éditable de n'importe où via `spectoflow config` / `config get` / `config set` — port d'entrée pour
    `dashboard.url`, `dashboard.path`, et des `defaults.*` qui alimentent `spectoflow init` (priorité
    projet > global > kit). `spectoflow dashboard init [--path] [--port] [--name] [--design]`
    (idempotent, ne détruit jamais un workspace existant, reprend le registre d'un ancien emplacement
    si le nouveau est vide) et un **prompt d'URL une seule fois** au premier `spectoflow dashboard`
    (Entrée = local, mémorisé, jamais redemandé — `--url=` en non-interactif). `spectoflow dashboard
    login` est réservé (message clair « arrive dans une prochaine version », sans bloquer) : la
    fondation exacte que C rebranchera plus tard.
  - **Migration — jamais de perte de donnée utilisateur** : `spectoflow update` migre d'abord les vues
    personnalisées (`dashboard/custom/*.json` → `dashboards/`, conflit = la copie legacy est conservée
    et signalée, jamais perdue), supprime le verrou par projet et la ligne `.gitignore` associée, PUIS
    seulement retire les fichiers devenus obsolètes — règle nouvelle dans `lib/update.js` : un fichier
    présent dans l'ancien manifest mais plus dans le kit est supprimé **si son hash correspond encore
    au manifest** (jamais modifié par l'utilisateur), sinon **conservé et signalé**, y compris avec
    `--force` (il n'existe aucune version du kit vers laquelle le restaurer, donc rien de légitime à
    forcer). Un projet sans manifest (installation très ancienne) ne supprime rien du tout — juste un
    indice affiché des dossiers/fichiers qu'il est sûr de retirer à la main. Propriété vérifiée
    irréprochable en revue en traçant le code à la main (le mot-clé `force` n'apparaît jamais dans
    cette nouvelle boucle).
  - **QA** : 9 tâches revues indépendamment (implémenteur + reviewer dédié à chaque fois, 4 d'entre
    elles avec un tour de correction), suite complète 268/269 (1 skip Windows préexistant), 0 échec
    après chaque tâche — plusieurs échecs isolés rencontrés en cours de route (tests qui spawnent de
    vrais serveurs, sous charge machine partagée avec d'autres sessions actives) systématiquement
    re-confirmés propres en isolation avant d'être écartés comme du bruit environnemental, jamais une
    vraie régression. QA finale sur les deux vrais projets de l'utilisateur (`todo-list-v2`,
    `georgesmomo.com`) : ouverture avant et après migration, vues personnalisées intactes.
  - **Revue finale de branche** (les 9 tâches ensemble, modèle le plus capable) : trois défauts réels
    qu'aucune revue par tâche ne pouvait voir isolément, corrigés avant publication —
    1) `spectoflow dashboard init` ne migrait jamais un ancien registre `~/.spectoflow/projects.json`
    (`workspace.init()` appelle désormais `migrateLegacyHome()` en premier, comme les deux autres
    points d'entrée) ; 2) l'état d'approbation d'une orchestration (`orchestrator.js`) était une
    variable de module unique — inoffensif avant D58 (un processus par projet), devenu une fuite
    inter-projets réelle une fois le hub partagé entre tous (approuver dans un projet pouvait débloquer
    l'attente d'un autre) ; corrigé en indexant l'état en attente par racine de projet (`Map`), jamais
    repéré par un diff de tâche car le fichier lui-même n'avait pas changé — seul son contexte
    d'exécution avait changé ; 3) le shim `CLAUDE.md` généré par `init` citait encore
    `node .spectoflow/dashboard/server.js`. Les deux rulings du contrôleur pendant l'exécution
    (Tâche 1 : garder `require(path.join(...))` plutôt que la forme littérale de la brief ; Tâche 9 :
    scinder l'écriture de cette entrée et la QA réelle) ont été confirmés solides indépendamment.
  - **Guide de migration** (voir aussi `docs/dashboard-separation-design.md`) :
    `npm install -g spectoflow@0.24` → `spectoflow dashboard` n'importe où (workspace par défaut créé,
    projets existants repris automatiquement) → dans chaque projet, `spectoflow update` (retire le
    dashboard vendu, déplace les vues) — un projet non encore mis à jour s'ouvre déjà normalement entre
    temps → `spectoflow config` pour revoir les réglages globaux.
- Fichiers : `lib/dashboard/{hub-server,handlers,ops,runner,orchestrator,summarize,files,public/}.js`,
  `lib/{store,customize-prompts,custom-dashboard,global-config,workspace,registry,init,update}.js`,
  `bin/spectoflow.js`, `bin/postinstall.js`, `lib/adapters.js`, `lib/detect.js`,
  `templates/{AGENTS.md,README.md,capabilities.md,dashboards/.gitkeep,agents/framework-curator.md,
  skills/generate-dashboard/SKILL.md}`, `README.md`, `docs/{ARCHITECTURE.md,
  dashboard-separation-design.md}`, `test/` (une douzaine de fichiers nouveaux ou rebasés sur le hub).

### D65 — 0.25.0 : le dashboard en ligne, partie 1 — serveur relais + connecteur local (sous-projet C1)

- **ACTÉ.** Suite directe de D64 : une fois le dashboard sorti des projets (sous-projet A), l'utilisateur
  a demandé à pousser la réflexion sur un dashboard en ligne multi-comptes (sous-projet C), décomposé en
  brainstorming en quatre tranches — **C1** relais + connecteur (ce document), **D** refonte des thèmes
  (juste après, pour que C2/C3 dessinent leurs nouveaux écrans sur le look final), **C2** comptes/sessions,
  **C3** partage (membres, droits, groupes), **C4** exploitation (Docker, guides cPanel/VPS). C1 est le
  socle : sans lui, rien de C2-C4 n'a de sens. Spec écrite et approuvée section par section
  (`docs/online-dashboard-connector-design.md`), plan en 12 tâches
  (`docs/superpowers/plans/2026-09-06-online-dashboard-connector.md`), exécuté via
  `subagent-driven-development` (implémenteur + revue à chaque tâche, sur Sonnet à la demande explicite
  de l'utilisateur pour cette exécution), directement sur `main`.
  - **Décisions structurantes de l'utilisateur, contraignantes pour C1** : la machine locale reste la
    source de vérité, le serveur ne fait que relayer ; le serveur est une **vraie application avec
    dépendances** (Fastify, Knex, MySQL par défaut / SQLite / PostgreSQL) — le zéro-dépendance reste
    propre au paquet `spectoflow` (CLI + hub + connecteur), jamais au serveur ; le code serveur vit dans
    `server/` de ce même dépôt (jamais publié dans le paquet npm) ; les deux hébergements (VPS Docker et
    cPanel/o2switch « Setup Node.js App ») doivent fonctionner, d'où un repli HTTP long-poll dès le jour
    un ; Node ≥ 22 pour `spectoflow` (le client WebSocket natif) ; une seule clé d'accès web + cookie
    signé (pas encore de comptes — C2) ; seuls les projets **explicitement publiés** sont visibles en
    ligne ; parité complète des actions (le token de machine représente déjà son propriétaire).
  - **Topologie** : le hub local (`lib/dashboard/hub-server.js`) gagne un rôle de connecteur
    (`lib/dashboard/connector.js`, WebSocket natif + repli HTTP long-poll) qui relaie chaque `emit` de
    projet (frames `event`/`snapshot`) et exécute les frames `op` reçues à travers la **même** table
    `ops.js` que le HTTP local — un seul processus, un seul état d'orchestrateur, la leçon de D64 (I2)
    appliquée dès la conception plutôt que redécouverte. Le serveur (`server/`, Fastify) ne charge jamais
    `ops.js` et n'exécute rien lui-même : il traduit la **même** table de routes
    (`lib/dashboard/routes.js`, extraite de `handlers.js` en tâche 1 précisément pour être chargeable sans
    `ops.js`) en frames `op`, avec `reqId`/timeout 30 s → 504, et une lecture (`project.read`) qui sert
    toujours le dernier instantané en base, jamais un aller-retour bloquant vers la machine.
  - **Authentification** : `node server/cli.js token create` imprime un token machine une seule fois
    (seul son SHA-256 est stocké) ; `spectoflow dashboard login --url --token` l'écrit dans
    `~/.spectoflow/dashboard/remote.json` (mode 0600) ; côté web, une clé d'accès unique
    (`SPECTOFLOW_ACCESS_KEY`, 16+ caractères, sinon refus de démarrer sauf `--insecure-dev` en
    127.0.0.1 seul) pose un cookie signé (HMAC, sans état) via `POST /login`, limité en débit.
  - **QA** : 12 tâches revues indépendamment (4 tours de correction au total, tous des bugs réels du
    texte du plan lui-même plutôt que des dérives d'implémenteur — knex non-mémoïsant, `reply.sendFile`
    jamais décoré, contournement d'authentification par préfixe non borné, course de traitement de
    frames dans un même lot HTTP) ; suite serveur 22/22, suite racine 297/298 (1 skip Windows préexistant),
    un vrai test de bout en bout (hub local réellement spawné, login/publish réels, écriture distante
    visible dans le vrai fichier markdown, dégradation hors-ligne, reconnexion) répété sur les deux
    transports.
  - **Revue finale de branche** (les 12 tâches ensemble, modèle le plus capable pour cette étape) : un
    défaut Critique qu'aucune revue par tâche ne pouvait voir isolément — dépublier un projet le
    faisait bien disparaître de la liste en ligne, mais son dernier instantané restait lisible
    indéfiniment via `GET /api/project?p=<id>` (le chemin de lecture ne vérifiait jamais le drapeau
    `published`, seule la liste le faisait) — corrigé en une seule vague de correction consolidée
    (`ownerOf()` relit `published` en base à chaque appel, sans cache) et re-vérifié par une revue
    ciblée qui a reproduit l'échec avant/après. Rien d'autre à corriger avant fusion.
  - **Reste pour C1+ / D / C2-C4** : la spec (§ « ce que C1 prépare ») documente déjà comment C2 remplace
    la clé d'accès partagée par de vrais comptes, comment C3 attache droits/groupes aux identifiants
    serveur des projets, et comment C4 n'a plus qu'à empaqueter (Docker, guide cPanel) une application déjà
    12-factor.
- Fichiers : `lib/dashboard/{connector,hub-server,routes}.js`, `lib/dashboard/handlers.js`,
  `lib/workspace.js`, `bin/spectoflow.js`, `lib/dashboard/public/{app.js,i18n.js,index.html,styles.css,
  hub.html,hub.js}`, `package.json` (engines ≥ 22, version 0.25.0), `server/` (nouvelle application :
  `package.json`, `knexfile.js`, `migrations/`, `src/{db,app,auth,connector,relay,index}.js`, `cli.js`,
  `README.md`, `test/`), `test/{routes,connector,hub-remote,cli-remote,public-remote-ui}.test.js`.

### D66 — 0.26.0 : nettoyage des thèmes du dashboard — zéro dégradé de couleur (sous-projet D)

- **ACTÉ.** Demande explicite de l'utilisateur lors du brainstorming de C (verbatim) : « Pour l'occasion
  on doit revoir tous les themes, et surtout sur les themes je ne veux plus aucun degradé, absolument
  aucun, ça fait trop IA. » D était positionné juste après C1 (livré en 0.25.0) pour que les futurs
  écrans de C2/C3 se dessinent sur le look final. Nettoyage ciblé mais poussé (choix explicite de
  l'utilisateur), pas une refonte visuelle totale — la porte de sortie vers une vraie refonte reste
  ouverte si un usage réel révèle que ce n'est pas suffisant. Spec écrite et approuvée
  (`docs/dashboard-theme-redesign-design.md`, choix de langage visuel faits avec le compagnon visuel du
  skill de brainstorming), plan en 6 tâches
  (`docs/superpowers/plans/2026-09-06-dashboard-theme-cleanup.md`), exécuté via
  `subagent-driven-development` sur `main`.
  - **Inventaire précis avant tout code** : 17 usages de `gradient()` dans tout `lib/dashboard/public/`,
    répartis en deux familles confirmées avec l'utilisateur — **famille A** (11 lignes, un vrai fondu de
    couleur visible : barres de progression, connecteurs de workflow, l'anneau de progression, l'ancien
    logo mort `.brand-mark`) supprimée intégralement ; **famille B** (6 lignes, une astuce de rendu CSS
    sans fondu visible : motif de grille, pointillés, flèche de `<select>`, icône du bouton thème,
    l'anneau conique d'Orbit) laissée volontairement intacte et désormais protégée par une liste
    blanche explicite dans le test de non-régression.
  - **Langage de remplacement unique** : remplissage plein `var(--signal)` partout, plus — là où il y
    avait du mouvement — un reflet blanc translucide animé (`rgba(255,255,255,.4)`) qui balaie l'élément,
    au lieu d'un fondu entre deux couleurs. Une seule exception documentée : le connecteur d'Orbit
    (`.wf-conn`) garde son propre point lumineux existant et ne reçoit pas le reflet, pour ne pas cumuler
    deux animations sur le même élément.
  - **Typographie** : `Space Grotesk` (partagée par Orbit et Neon Command) remplacée par
    **Bricolage Grotesque** (auto-hébergée, même politique zéro-dépendance) — cette police était
    explicitement citée dans les guides de conception du projet comme l'un des tics typographiques les
    plus reconnaissables d'un design généré par IA. Control Room et Mission Control, qui n'avaient
    jusqu'ici aucune police d'affichage propre, reçoivent Bricolage Grotesque au passage.
  - **Trouvaille en QA réelle** : la revue par tâche (CSS uniquement) ne pouvait pas voir un dégradé
    SVG **inline** dans `index.html` (l'anneau « Global Progress » du Board, dessiné par
    `SpectoCharts.ring()` dans `charts.js`, référençait `url(#grad)`) — trouvé et corrigé pendant la
    QA visuelle réelle de la dernière tâche, pas par le test automatisé. Corrigé en conséquence : le
    test de non-régression (`test/dashboard-no-gradients.test.js`) parcourt maintenant récursivement
    tout `lib/dashboard/public/` (`.css`, `.html`, `.js`), pas seulement les 3 fichiers initialement
    prévus — vérifié en y injectant volontairement un faux dégradé dans un fichier non couvert
    auparavant, en confirmant que le test l'attrape, puis en le retirant.
  - **Revue finale de branche** : un défaut Important (le périmètre du test, voir ci-dessus) et deux
    défauts mineurs — un bloc blanc figé et non désactivé sous `prefers-reduced-motion`, et une
    surcharge d'Orbit devenue un doublon exact de la règle de base — corrigés en une seule vague,
    re-vérifiés indépendamment (reproduction du bug avant/après pour chacun).
  - **Notes pour la suite** (constatées en revue, sans impact sur ce livrable) : les sélecteurs CSS
    `.wf-conn`/`.wf-rail`/`.wf-track` se sont révélés **du CSS mort** — plus aucune vue du dashboard ne
    les émet (le Board utilise `.wf-mini`/`.wf-arrow`, l'onglet Workflow utilise `.wf-step2`/`.wf-link`)
    ; le reflet blanc n'est donc réellement visible que sur `.wf-arrow::after`. L'entrée D39 (« Typo
    Space Grotesk » pour Orbit) reste inchangée par convention (DECISIONS est append-only) mais est
    de fait remplacée par ce qui précède.
  - **QA** : 6 tâches revues indépendamment (1 vague de correction sur la revue finale) ; suite
    complète 312/313 (1 skip Windows préexistant), 0 échec ; QA visuelle réelle sur les 12
    combinaisons (6 designs × clair/sombre).
- Fichiers : `lib/dashboard/public/{styles.css,charts.js,designs.js,index.html}`,
  `lib/dashboard/public/designs/{console.css,orbit.css}`,
  `lib/dashboard/public/fonts/bricolage-grotesque-{400,600,700}.woff2` (nouveaux, remplacent
  `space-grotesk-*.woff2`, supprimés), `test/dashboard-no-gradients.test.js` (nouveau), `package.json`
  (version 0.26.0).

### D67 — 0.2.0 (`server/`) : comptes, sessions, rôles/permissions, partage de projets (sous-projet C2, fusionné avec C3)

- **ACTÉ.** Suite directe de C1 (relais, 0.25.0) et D (thèmes, 0.26.0). Décision utilisateur d'origine
  (verbatim, lors du brainstorming de C) : « chacun doit pouvoir créer son compte, ajouter ses projets,
  ajouter les gens (qui ont des comptes) au projet avec des droits, organiser ses projets en groupe,
  ... bref le plus complet possible » — un vrai SaaS multi-tenant. Pendant le brainstorming l'utilisateur
  a explicitement élargi le périmètre à plusieurs reprises : « option 1, les comptes doivent avoir des
  roles, les roles des permissions, ... bref comme on fait souvent. systeme de permission complet »
  (RBAC complet, pas un simple booléen admin), puis « Fusionner C2 et C3 maintenant — tout le RBAC en un
  seul sous-projet » (fusion décidée en cours de route), puis « Inclure aussi les groupes de projets
  maintenant ». Spec écrite et approuvée section par section (`docs/online-dashboard-accounts-design.md`),
  plan en 19 tâches (`docs/superpowers/plans/2026-09-06-online-dashboard-accounts.md`), exécuté via
  `subagent-driven-development` directement sur `main`.
  - **`SPECTOFLOW_ACCESS_KEY`/`SESSION_SECRET` disparaissent entièrement** — remplacés par de vrais
    comptes (`argon2id`), de vraies sessions révocables par appareil (même convention de token
    hash-lookup que les tokens machine : `spf_` + 32 octets aléatoires, seul le SHA-256 est stocké,
    jamais le clair sauf au moment de la création), `POST /signup`/`POST /login`/`POST /logout` réels.
    Le premier compte jamais créé sur l'instance devient automatiquement Platform Admin.
  - **Moteur RBAC unifié, deux portées** : catalogue de permissions fixe (clés stables, jamais des ids
    surrogates), 5 rôles système à ids figés (`sys-platform-admin`/`sys-owner`/`sys-admin`/`sys-editor`/
    `sys-viewer`), rôles personnalisés créables aux deux portées (plateforme et projet) et réutilisables
    par un compte sur tous ses projets. **Owner et Admin ont exactement le même jeu de permissions** —
    ce qui protège l'Owner, c'est un **statut**, pas une permission plus large : sa ligne de membership
    (insérée automatiquement à la première publication du projet, dans `relay.js`) ne peut jamais être
    modifiée ni supprimée via l'API, seul un dépublier local le fait disparaître.
  - **Emails réels dès cette étape** (pas différé) : vérification d'adresse non bloquante (le compte
    fonctionne immédiatement), réinitialisation de mot de passe en libre-service, invitations de projet
    par email — le tout via une seule abstraction testable (`server/src/email.js`, transport
    `nodemailer` injectable, repli console en `--insecure-dev` sans SMTP configuré).
  - **Partage de projet** : membres avec rôle, invitations par email (verrouillées à l'adresse invitée
    — voir plus bas), groupes de projets à plat (un projet = un groupe). Application réelle des
    permissions dans le relais (`server/src/relay.js`) : **404** pour qui n'est pas membre (et sans le
    bypass `platform.view_all_projects` — indistinguable d'un projet dépublié ou inexistant, prolongeant
    l'invariant déjà posé par C1), **403** pour un membre réel dont le rôle ne couvre pas l'opération
    demandée. `GET /api/hub/projects` recadré à la seule appartenance de l'appelant (plus jamais « tous
    les projets publiés »). `platform.view_all_projects` donne à un Platform Admin une visibilité en
    lecture seule sur n'importe quel projet publié, sans jamais élargir cette liste par défaut.
  - **Cinq vulnérabilités réelles trouvées et corrigées pendant les revues par tâche** (avant la revue
    finale) : (1) `assignPlatformRole` acceptait un rôle de portée *projet* comme rôle *plateforme*, sans
    contrôle de portée ; (2) XSS réfléchi sur la page de réinitialisation de mot de passe (le token brut
    de l'URL, non validé, atteignait un bloc `<script>` inline) ; (3) le rôle système `sys-owner` était
    assignable via l'API normale d'invitation/changement de rôle — n'importe quel Admin pouvait ainsi
    créer un second « Owner » définitivement irrévocable — et l'acceptation d'invitation ne vérifiait pas
    que l'email du compte acceptant correspondait à celui invité ; (4) XSS stocké sur la page de compte
    (`userAgent` de connexion et nom de machine injectés bruts dans `innerHTML`) ; (5) XSS stocké sur la
    page d'administration (email de n'importe quel compte, sans restriction de format, injecté brut dans
    `innerHTML` — exploitable par une simple inscription anonyme contre la session d'un Platform Admin)
    combiné à une absence totale de contrôle de permission sur la route `GET /admin` elle-même.
  - **Revue finale de branche** (modèle le plus capable, sur les 19 tâches ensemble) : un défaut
    **Critique** qu'aucune revue par tâche ne pouvait voir isolément — les liens envoyés par email
    (vérification, réinitialisation, invitation) étaient construits à partir de `req.hostname`
    (l'en-tête `Host`, entièrement contrôlé par l'appelant, surtout une fois `TRUST_PROXY=1` en
    production) plutôt que d'une origine de confiance : une prise de contrôle de compte à distance,
    non authentifiée, était possible en usurpant cet en-tête sur une simple demande de réinitialisation.
    Corrigé par une variable `BASE_URL` obligatoire (le démarrage refuse sans elle, sauf
    `--insecure-dev`), propagée explicitement jusqu'aux quatre points de construction de lien — plus
    aucun ne lit l'en-tête en production. Trois défauts Importants corrigés dans la même vague : les
    emails d'invitation n'échappaient jamais le nom du projet (contrairement à la page web équivalente)
    — un nom de projet malveillant produisait un email de phishing à l'apparence légitime ; la
    suppression d'un rôle personnalisé encore assigné pouvait orpheliner des lignes d'appartenance ou
    déclencher une erreur non gérée selon le moteur de base de données ; `server/README.md` documentait
    encore l'ancien modèle à clé unique et un exemple d'invite de commande devenu non fonctionnel après
    la tâche 7. Trois correctifs mineurs bonus (limite de débit sur l'invitation par email, validation de
    l'existence du compte cible en promotion/rétrogradation, une ligne de log pour un cas jusqu'ici
    silencieux). Tout re-vérifié indépendamment (traçage à la main de chaque point de construction de
    lien pour le Critique) ; une dernière incohérence triviale de documentation (l'exemple de démarrage
    rapide se contredisait lui-même sur l'origine locale) corrigée directement, sans nouveau cycle.
  - **Limitation connue et délibérée, documentée plutôt que corrigée en douce** : `projects.group_id`
    est une colonne unique par projet (fidèle au schéma approuvé de la spec), donc sur un projet à
    plusieurs membres, le dernier à définir un groupe l'impose de fait à tous les membres — l'intention
    « purement personnelle » de la spec ne tient que pour le cas très majoritaire (un seul membre,
    l'Owner). Une vraie personnalisation par visualiseur demanderait une table `(project_id,user_id)`
    séparée — délibérément non construite ici sans l'accord explicite de l'utilisateur.
  - **Autres limitations connues, hors périmètre de cette étape** (constatées en revue finale, sans
    impact sur ce qui est livré) : les rôles personnalisés de portée *plateforme* peuvent être créés
    (CRUD complet) mais aucune route n'existe encore pour en assigner un à un compte — seul
    `sys-platform-admin` est assignable aujourd'hui (promotion/rétrogradation) ; les trois panneaux web
    prévus par la spec et par l'architecture de ce plan (membres de projet, éditeur de rôle, groupes sur
    la page d'accueil du hub) n'ont été construits par aucune des 19 tâches — seules leurs API JSON
    existent (`sharing.js`/`roles.js`/`groups.js`) ; les sessions n'ont pas de `expires_at` (seulement
    `revoked_at`, fidèle au schéma de la spec approuvée) — un jeton de session capturé reste valide tant
    qu'il n'est pas explicitement révoqué.
  - **QA** : 19 tâches revues indépendamment (4 vagues de correction en cours de route, en plus de la
    vague de la revue finale) ; suite serveur 93/93, 0 échec ; un vrai test de bout en bout (deux
    comptes réels, un hub local réellement spawné, une invitation réelle acceptée comme Viewer, un vrai
    403 en écriture / un vrai 200 en lecture, sur le relais réel).
- Fichiers : `server/migrations/000{3..10}_*.js`, `server/src/models/{users,rbac,sessions,tokens,
  sharing,settings,groups}.js`, `server/src/{email,escape}.js`, `server/src/routes/{admin,roles,groups,
  account,sharing}.js`, `server/src/{auth,app,index,relay,db,cli}.js`, `server/README.md`,
  `server/package.json` (version 0.2.0), `server/test/` (une douzaine de fichiers nouveaux ou étendus).

### D68 — 0.3.0 (`server/`) : panneau membres, éditeur de rôles, page projets/groupes (suite directe de D67)

- **ACTÉ.** Immédiatement après D67, l'utilisateur a demandé de continuer, l'invitant à choisir entre
  C4 (exploitation : Docker, guides cPanel/VPS) et combler les manques que la revue finale de C2+C3
  avait explicitement documentés sans les corriger. Recommandation retenue : combler ces manques
  d'abord — sans eux, personne ne peut réellement inviter un membre ou organiser ses projets en groupe
  sans écrire des `fetch()` à la main. Classé **bounded** (le flux existe déjà : toutes les API JSON
  nécessaires étaient déjà construites et testées par C2+C3, il ne restait qu'à les habiller) — design
  présenté et approuvé en chat, sans nouvelle spec ni nouveau plan écrit, exécuté directement (TDD tout
  du long, revue à chaque lot).
  - **Tension architecturale résolue avant tout code** : la spec disait « groupes visibles sur la page
    d'accueil du hub », mais cette page (`lib/dashboard/public/hub.html`) est le code **partagé**,
    identique entre le dashboard local et en ligne, que C2+C3 avait explicitement exclu de toucher.
    Choix de l'utilisateur : une page dédiée dans `server/` plutôt que d'y toucher — `hub.html`/`hub.js`
    restent intouchés.
  - **Trou de conception comblé, pas seulement l'UI** : les rôles personnalisés de portée *plateforme*
    étaient déjà créables (CRUD complet depuis C2+C3) mais **jamais assignables** — seul
    `sys-platform-admin` avait une route d'assignation (promote/demote). Décision explicite de
    l'utilisateur : combler ce trou maintenant plutôt que le documenter à nouveau. Deux nouvelles routes
    (`POST`/`DELETE /api/admin/users/:id/roles[/:roleId]`), gatées par `platform.manage_users`,
    refusant explicitement `sys-platform-admin` (qui reste exclusivement géré par promote/demote et sa
    protection dernier-admin, jamais dupliquée ni contournée par cette nouvelle route).
  - **Trois nouvelles pages** (même patron que `/account`/`/admin` déjà livrées — HTML+JS inline,
    zéro nouveau framework) : `/roles` (éditeur de rôles, les deux portées, avec un nouveau
    `GET /api/permissions?scope=` pour peupler la liste de cases à cocher) ; `/projects` (liste des
    projets de l'appelant, assignation de groupe, gestion des groupes) ; `/projects/:id/members`
    (panneau membres complet — inviter, retirer, changer de rôle).
  - **Vigilance maintenue sur l'échappement** : chacune des trois nouvelles pages affiche au moins une
    chaîne fournie par un utilisateur (nom de rôle, nom de projet, nom de groupe, email de membre) —
    exactement la classe de bug déjà trouvée et corrigée quatre fois pendant C2+C3. Consigne explicite
    donnée à chaque lot d'implémentation dès le départ (pas de cycle correctif après coup, cette fois) ;
    vérifié à la fois par des tests automatisés (simulation de rendu avec une charge utile malveillante)
    et par une vérification visuelle réelle en navigateur en fin de tâche (un nom de rôle, un nom de
    projet et un nom de groupe contenant chacun du HTML actif se sont affichés comme texte littéral,
    y compris dans le corps HTML d'un email d'invitation généré en conditions réelles).
  - **QA** : 3 lots revus indépendamment (aucune correction nécessaire, tous approuvés du premier coup) ;
    suite serveur 111/111, 0 échec ; vérification visuelle réelle en navigateur des trois nouvelles
    pages plus l'extension de `/admin`.
- Fichiers : `server/src/routes/projects.js` (nouveau), `server/src/routes/{admin,roles}.js`,
  `server/src/models/rbac.js`, `server/src/app.js`, `server/package.json` (version 0.3.0),
  `server/test/routes/{admin,roles,projects}.test.js`.

### D69 — Docker + guides de déploiement VPS/cPanel pour `server/` (sous-projet C4)

- **ACTÉ.** Dernière tranche du programme « un seul dashboard, plusieurs projets » annoncée dès C1
  (D65 : « C4 exploitation — Docker, guides cPanel/VPS »). Après D68, l'utilisateur a confirmé
  vouloir enchaîner sur C4 plutôt que de fermer la session. Classé **architectural** (aucun flux de
  déploiement existant à modifier — pas de Dockerfile, pas de guide) : questions posées une par une,
  spec écrite et approuvée (`docs/superpowers/specs/2026-09-06-server-deployment-design.md`,
  auto-revue ayant trouvé et corrigé 3 incohérences avant la revue utilisateur), plan en 5 tâches
  (`docs/superpowers/plans/2026-09-06-server-deployment.md`), exécuté via
  `subagent-driven-development` directement sur `main`. Zéro changement de code applicatif dans tout
  ce sous-projet — uniquement des artefacts de déploiement et de la documentation.
  - **Décisions structurantes de l'utilisateur** : les deux hébergements promis dès C1 (VPS Docker et
    cPanel/o2switch, ce dernier sans Docker possible) ; MySQL en conteneur par défaut (pas SQLite,
    pas de choix configurable pour rester simple) ; Caddy inclus avec HTTPS automatique (Let's
    Encrypt) plutôt que de supposer un reverse-proxy déjà en place ; migrations automatiques au
    démarrage du conteneur plutôt qu'une étape manuelle séparée.
  - **Défaut de plan réel découvert en cours d'implémentation, non anticipé par le controller** :
    `server/` n'est en réalité PAS autonome — `server/src/relay.js` et `server/src/app.js` exigent
    délibérément des fichiers hors de `server/`, dans `lib/dashboard/` à la racine du dépôt (choix de
    conception de C1 : `server/` partage le front-end et la table de routes avec le hub local, ne les
    duplique jamais). Un contexte de build Docker limité à `server/` seul ne peut pas copier des
    fichiers extérieurs à lui-même. Corrigé dès la tâche 1 : contexte de build = racine du dépôt
    (`docker build -f server/Dockerfile -t spectoflow-server .` depuis la racine), l'image reproduisant
    la même profondeur de chemins relatifs que l'arborescence source. Ce correctif s'est propagé
    correctement partout où c'était nécessaire (compose, guides) — sauf dans un paragraphe du guide
    VPS, repéré et corrigé seulement à la revue finale de branche.
  - **Deuxième bug réel trouvé pendant la vérification en direct** : une course classique de
    healthcheck MySQL — `mysqladmin ping -h localhost` répond via le socket Unix, que le « serveur
    temporaire » de MySQL (phase d'initialisation au premier démarrage) sert pendant ~25s avant que le
    vrai `mysqld` n'écoute réellement sur TCP 3306 — laissant `depends_on: condition: service_healthy`
    démarrer `server` trop tôt, qui plantait alors en boucle avec `ECONNREFUSED`. Corrigé en forçant
    `-h 127.0.0.1` (sonde TCP réelle). Vérifié : `docker compose up -d --build` frais atteint l'état
    sain sans redémarrage, migrations appliquées, aller-retour signup/login réel via le pilote `mysql2`
    (jamais exercé ailleurs dans tout ce dépôt — la suite de tests entière n'utilise que
    `sqlite::memory:`), persistance confirmée après redémarrage via le volume nommé.
  - **Revue finale de branche** (les 5 tâches ensemble, modèle le plus capable) : 0 défaut Critique
    (aucun secret jamais committé — vérifié sur tout l'historique, pas seulement l'arbre final ; le
    port MySQL n'est jamais publié vers l'hôte ; conteneur non-root ; outils de compilation confinés à
    l'étage de build jeté). 4 défauts Importants, tous corrigés en une vague : `server/README.md`
    annonçait encore Docker/cPanel comme du travail futur non fait, et aucun des deux nouveaux guides
    n'était lié depuis nulle part dans le dépôt ; aucun des deux guides n'indiquait de fermer
    l'inscription publique (`open` par défaut) après la création du premier compte sur une instance
    exposée à internet ; le guide VPS justifiait le clone complet du dépôt par l'ancien mécanisme de
    build (déjà corrigé ailleurs, jamais répercuté dans sa propre prose). Le quatrième défaut Important
    — l'absence de cette même entrée D69/CLAUDE.md — est celui que cette entrée referme.
  - **Limitation connue et délibérée, documentée plutôt que corrigée en douce** : Caddy et MySQL
    reçoivent tous deux l'intégralité de `server/.env` (mot de passe MySQL, `DATABASE_URL` complet,
    identifiants SMTP) alors que Caddy n'a besoin que du nom de domaine — un fichier unique à remplir
    reste le compromis choisi dès la spec (auto-revue) pour la simplicité ; réduire cette surface via
    des fichiers d'environnement séparés par service est une amélioration légitime pour plus tard, pas
    quelque chose à redessiner en douce dans une décision déjà approuvée.
  - **QA** : 5 tâches revues indépendamment (2 vagues de correction en cours de route pour de vrais
    bugs — contexte de build, course du healthcheck — plus la vague de la revue finale) ; vérification
    réelle et non simulée à chaque étape (image construite, pile compose réellement démarrée contre un
    vrai MySQL, vrai aller-retour compte/session, persistance testée par un vrai redémarrage) — aucun
    test automatisé n'existe pour ce sous-projet puisqu'il ne contient aucun code applicatif.
- Fichiers : `server/{Dockerfile,docker-entrypoint.sh}`, `docker-compose.yml` et `Caddyfile` (racine
  du dépôt), `server/.env.example`, `server/docs/{deploy-vps,deploy-cpanel}.md`, `server/README.md`,
  `README.md` (racine), `.dockerignore` (racine), `server/.gitignore`.

### D70 — 0.27.0 : personnalisation du dashboard + système de commandes `/`

- **Contexte.** Une vague de retours d'usage réels sur le dashboard, tous côté client (`server/` non
  touché), regroupée en une seule release. Principe transverse repris partout : **aucune préférence
  persistante en localStorage** — tout passe par le mécanisme existant `saveSetting(patch)` →
  `POST /api/settings` → op `settings.save` → `writeConfig(root, patch)` (liste blanche par champ,
  écriture de `.spectoflow/config.json`), partagé verbatim entre le hub local et le relais en ligne,
  donc extensible dans les deux modes sans nouveau schéma de BDD.
- **Commandes `/` (le point fort).** Un système de macros de prompt réutilisables, agent-agnostique
  par construction. Une commande = `{trigger, description, instruction, enabled}` ; taper `/` dans
  l'une des deux surfaces de chat (widget flottant + onglet Chat) ouvre un menu d'autocomplétion
  (clavier ↑/↓/Entrée/Tab/Échap + souris, filtré à la frappe), et à l'envoi l'invocation est
  **développée côté client** — l'agent ne voit jamais le `/`, il reçoit l'`instruction` complète (avec
  un placeholder optionnel `{{input}}` pour le texte saisi, sinon le texte est ajouté à la fin). La
  logique tient dans un module pur testable en `node --test` (`lib/dashboard/public/commands.js` :
  `BUILTIN_COMMANDS`, `effectiveCommands`, `validateTrigger`, `matchCommands`, `parseInvocation`,
  `expandCommand` — même patron UMD que `stats.js`, source unique des 5 built-ins livrés
  `/spec /plan /revue /resume /rapport_jour`). Persistance via un nouveau champ `commands` dans
  `writeConfig()` (validation trigger `^[a-z0-9][a-z0-9_-]{0,39}$` minuscule, dedup insensible à la
  casse, clamp description/instruction, rejet du patch entier si malformé — même sûreté que
  `kanbanColumns`/`navTabs`). Le trigger est canonique minuscule et validé identiquement côté client
  (`validateTrigger` normalise l'entrée avant le test) et serveur. Nouveau champ optionnel `display`
  dans le runner (`startRun`/op `run.start`) : le journal du chat affiche l'invocation courte
  (`/rapport_jour focus bugs`) tandis que l'agent reçoit le prompt développé. Édition depuis une
  nouvelle carte **Commandes** dans Personalize (ajout/édition/suppression/activation/restauration,
  formulaire inline + validation, jamais de `prompt()` natif qui bloque le SSE), i18n sur les
  6 langues. Construit en subagent-driven-development (5 tâches revues indépendamment ; la revue
  whole-branch + une vague de correction ont attrapé un Critical — index d'édition périmé crashant la
  boucle de rendu — et une incohérence de casse client/serveur, avant merge). Tests : `commands.test.js`
  9/9 + extensions `ops`/`runner` ; QA navigateur réelle du menu, de l'éditeur et de l'aller-retour
  `config.json`.
- **Pages configurables (sous-projet C).** Onglets de navigation activables/désactivables/réordonnables
  depuis Personalize (`config.navTabs`, tableau ordonné `{id,enabled}` ; `personalize` verrouillé actif
  pour ne jamais s'auto-exclure ; `applyNavTabs()` masque/réordonne le DOM partagé `#tabs`, donc valable
  pour les 6 skins sans code par design). Deux nouveaux onglets, désactivés par défaut : **Bloc note**
  (bloc-notes post-it Markdown par projet, via `files.read`/`files.write`) et **Daily meeting** (notes
  datées sous `.spectoflow/meetings/<date>.md`, manuelles + générées par l'agent via `meeting.js`
  `runMeetingGenerate`, calqué sur `summarize.js` ; `date` validée `^\d{4}-\d{2}-\d{2}$` avant toute
  construction de chemin — faille corrigée en revue). `NATIVE_TABS` reste synchronisé dans `ops.js` +
  `app.js` + `ROUTES`.
- **Kanban personnalisable (sous-projet B).** Colonnes activables/désactivables (jamais la dernière) ;
  chaque colonne pagine à 10 (bouton +20 « voir plus ») au lieu d'un ascenseur interne
  (`config.kanbanColumns`/`kanbanPageSize`).
- **Persistance des settings généralisée hors localStorage.** Sept préférences par-viewer qui étaient
  en localStorage (theme/boardView/sideHidden/expandedPhases/activeTab/chatOpen/…) persistent désormais
  côté serveur (débounce ~400 ms, UI instantanée) — une préférence survit à un refresh/reconnexion et
  vit dans `config.json` en local / la BDD en ligne. Exception délibérée : la page d'accueil du hub
  (`hub.js`), sans `config.json` de projet.
- **Coloration syntaxique de l'onglet Files via Prism.js auto-hébergé (sous-projet A).** Le tokenizer
  fait main est remplacé par Prism 1.29.0 vendorisé (22 fichiers statiques sous `public/vendor/prism/`,
  zéro dépendance npm, `Prism.manual=true`), classes de tokens stylées avec les 5 variables CSS
  existantes (pas un thème packagé) pour coller à chaque skin.
- **Aspect.** Accent du thème Console basculé **ambre → violet/indigo** (`--signal`, sombre + clair).
  **Personalize redesignée** : les trois cartes de réglages ne s'étirent plus à la hauteur de la plus
  grande (`align-items:start`), « Navigation tabs » occupe toute la largeur en grille 2 colonnes. Plus
  des correctifs plus petits : stamp `<html data-design>` côté serveur (pas de flash de thème au
  premier rendu, relais en ligne inclus), bouton de repli de la sidebar Board déplacé dans la topbar
  avec copie inline synchronisée, ascenseur thématisé sur le bandeau Kanban, particule voyageuse
  retirée des connecteurs de workflow du thème Console.
- **Fichiers principaux :** `lib/dashboard/public/{commands.js,app.js,index.html,styles.css,i18n.js,designs.js,designs/console.css}`,
  `lib/dashboard/{ops.js,runner.js,meeting.js}`, `lib/dashboard/public/vendor/prism/**`,
  `test/{commands,ops,runner,meeting}.test.js`. `demo/` rafraîchi via `update` (0.24.0 → 0.27.0).


### D71 — 0.27.2 : un `AGENTS.md`/`GEMINI.md` existant reçoit un pointeur au lieu d'être ignoré

- **Contexte.** Trouvé en répondant à une question d'usage (« que fait le framework si le fichier agent
  existe déjà ? »). `init` traitait `CLAUDE.md` (renommé en `CLAUDE.md.tomerge`, fusionné par l'agent au
  premier lancement) mais écrivait tous les autres fichiers d'entrée avec `writeIfAbsent` : un
  `AGENTS.md` déjà présent — fichier d'entrée de 10 des 13 agents, très courant dans un projet existant —
  était laissé tel quel, **sans le pointeur vers `.spectoflow/AGENTS.md` et sans aucun message**. Ces
  agents ne découvraient donc jamais spectoflow. `update` ne gérant pas les fichiers racine, un projet
  déjà installé restait cassé indéfiniment.
- **ACTÉ.** Pour `AGENTS.md`, `GEMINI.md` et `CLAUDE.md` : si le fichier existe et ne mentionne pas déjà
  `.spectoflow/AGENTS.md`, on **ajoute à la fin** une section délimitée
  (`<!-- spectoflow:start -->` … `<!-- spectoflow:end -->`), le contenu de l'utilisateur restant intact
  et en premier. Idempotent (la présence de `.spectoflow/AGENTS.md` suffit, y compris un lien écrit à la
  main). `init` le signale dans ses notes ; `update` répare les projets existants (ligne `linked`),
  respecte `--dry-run`, et ne crée jamais un fichier absent.
- **Pourquoi ajouter plutôt que renommer comme `CLAUDE.md`.** `AGENTS.md` est partagé entre outils et
  souvent maintenu par l'équipe : le renommer le retirerait à tous les autres outils et humains jusqu'à ce
  qu'un agent fasse la fusion. L'ajout fonctionne immédiatement, sans dépendre d'une exécution d'agent.
  `CLAUDE.md` garde son mécanisme `.tomerge` à l'`init` (inchangé).
- **Fichiers :** `lib/{adapters,init,update}.js`, `bin/spectoflow.js`, `test/{adapters,update}.test.js`, `README.md`.

### D72 — 0.28.0 : le cerveau `.spectoflow/AGENTS.md` devient `.spectoflow/SPECTOFLOW.md`

- **Contexte.** Retour d'usage direct, juste après D71 : deux fichiers nommés `AGENTS.md` (le pointeur à
  la racine du projet et le cerveau dans `.spectoflow/`) prêtaient à confusion — l'utilisateur lui-même
  ne savait plus lequel faisait quoi. Or ils n'ont pas le même rôle : `AGENTS.md` est une convention que
  les outils chargent d'eux-mêmes à la racine, alors que le cerveau n'est lu que parce qu'un pointeur le
  demande. Le nom n'avait aucune raison de les confondre.
- **ACTÉ.** Le cerveau s'appelle `SPECTOFLOW.md` (`templates/SPECTOFLOW.md`, donc
  `.spectoflow/SPECTOFLOW.md` dans un projet). Tous les pointeurs (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`
  racine, `/spectoflow`), la section ajoutée par D71, les skills, le README du kit, les textes du dashboard
  et la doc suivent. Version **mineure** (0.28.0), pas un patch : le chemin que lisent tous les projets
  installés change.
- **Migration (`spectoflow update`) — un déplacement, jamais « supprimer + créer ».**
  - Si le kit livre `SPECTOFLOW.md`, que le projet a `.spectoflow/AGENTS.md` et pas encore
    `SPECTOFLOW.md` : le fichier est **renommé**, et sa ligne de manifest (hash de référence) suit le
    nouveau nom. La matrice habituelle s'applique ensuite normalement : non modifié → rafraîchi ; modifié
    par l'utilisateur → ses modifications restent dans `SPECTOFLOW.md`, la version du kit arrive en
    `SPECTOFLOW.md.new`. Sans ce déplacement, un cerveau modifié aurait été « gardé » sous l'ancien nom
    pendant qu'un cerveau neuf sans ses règles était créé à côté.
  - **Pointeurs** : dans les fichiers d'entrée existants, l'ancien chemin est **réécrit sur place**
    (pas de seconde section ajoutée). Idem dans le markdown **non-kit** de `.spectoflow/agents/` et
    `.spectoflow/skills/` (agents/skills générés) ; les fichiers du kit sont exclus, la matrice s'en
    charge, et les réécrire les ferait passer pour modifiés.
  - `--dry-run` rapporte tout (renommé / repointé) sans rien déplacer ni écrire ; un second passage ne
    fait plus rien. `init` réécrit aussi un ancien pointeur trouvé dans un fichier d'entrée existant.
- **Vérifié** sur `demo/` (vrai projet 0.27.0) : cerveau renommé, 3 pointeurs réécrits, aucune référence
  à l'ancien chemin restante, second `update` → « Already up to date ». Tests : déplacement non modifié,
  déplacement modifié + `.new`, dry-run, réécriture des pointeurs et d'une skill utilisateur, idempotence.
- **Fichiers :** `templates/SPECTOFLOW.md` (renommé), `templates/{README.md,capabilities.md,skills/clarify/SKILL.md,skills/generate-agent/SKILL.md}`,
  `lib/{adapters,init,update}.js`, `bin/spectoflow.js`, `lib/dashboard/public/{i18n.js,index.html,app.js}`,
  `test/{adapters,update,cli-update,ownership}.test.js`, `README.md`, `docs/ARCHITECTURE.md`. `demo/`
  migré via `update` (0.27.0 → 0.28.0).

### D73 — 0.29.0 : le second brain — ce que spectoflow apprend sur l'utilisateur, via MCP

- **Contexte.** Demande de l'utilisateur : une page qui contient ce qu'on apprend sur lui au fil du travail
  (faits, préférences…), qu'il peut enrichir lui-même, et qui est chargée dans le contexte de l'agent. Design
  complet : `docs/second-brain-design.md` (approuvé en deux révisions).
- **ACTÉ — choix de l'utilisateur.** Un second brain **personnel, partagé par tous ses projets**, dans un seul
  fichier `~/.spectoflow/brain.md` (jamais dans un projet). **4 catégories** (Profil, Préférences, Façon de
  travailler, À éviter). **Ajout direct par défaut**, réglage `brain.autoAdd` (config globale) pour exiger la
  validation. **Aucune copie du fichier** : la révision 1 (copie en lecture seule par projet + inbox +
  synchro) a été refusée par l'utilisateur.
- **ACTÉ — accès des agents par MCP.** `spectoflow mcp` : serveur MCP stdio zéro-dépendance, outils
  `brain_read`/`brain_learn`, et le contenu confirmé dans les `instructions` d'`initialize`. Raison : beaucoup
  d'agents ne peuvent ni écrire ni lire hors du projet sans permission (sandbox Codex…), alors qu'un serveur
  MCP est lancé par l'hôte hors de cette restriction ; ça couvre aussi les sessions en terminal. Recherche
  agent par agent dans leurs docs officielles (et le code source quand la doc se taisait) : l'enregistrement
  **au niveau utilisateur** est le seul fiable pour les 13 (le niveau projet exige la confiance dans Codex,
  est ignoré par Antigravity — bug ouvert —, absent de Goose et Kimi). Vérifié en direct : Claude Code reçoit
  le second brain au démarrage via `instructions`, sans appel d'outil (et a appliqué la préférence « répond en
  français »).
- **ACTÉ — `spectoflow brain setup [--dry-run]`**, commande explicite (elle modifie des fichiers du dossier
  personnel, donc jamais un effet caché d'`init`, qui se contente de la signaler) : entrée `spectoflow` dans la
  config utilisateur de chaque agent installé ; jamais une entrée existante touchée, jamais un fichier
  illisible réécrit ; Claude Code via `claude mcp add --scope user` (il réécrit `~/.claude.json` en
  permanence) ; Goose (YAML) et toute mention ambiguë dans le TOML de Codex → bloc à coller, jamais d'ajout ;
  `node` + chemin absolu sur Windows (un shim `.cmd` ne se lance pas sans shell).
- **ACTÉ — mode automatique du dashboard.** Les agents non interactifs refusent souvent les outils MCP
  (Claude `-p`, `codex exec` — bug openai/codex#24135 —, `agy -p`, `droid exec`). Repli : l'agent affiche
  `::spectoflow learn category=… msg=…`, le runner l'enregistre. Un rappel de 4 lignes dans les fichiers
  racine (`CLAUDE.md`/`AGENTS.md`/`GEMINI.md`), comme pour le réflexe Clarify (D31) : test réel à l'appui, sur
  une réponse courte Claude Code n'ouvrait pas `SPECTOFLOW.md` et n'enregistrait rien.
- **Page** : onglet **Second brain** (activé par défaut, `NATIVE_TABS` → 14), à confirmer en tête, une carte
  par catégorie (ajout/édition/suppression en ligne), réglage en haut, état de connexion des agents, rafraîchi
  en direct par un événement SSE `brain` que le hub émet quand le fichier change (page, MCP ou run). i18n ×6,
  6 designs.
- **Relecture indépendante (avant publication) : 2 critiques, 6 importants, tous corrigés et re-vérifiés.**
  - *C1* : le fait appris passait dans le journal du chat (« Added to your second brain: … »), donc dans
    `project.read`, donc dans le snapshot envoyé au relais pour un projet publié → plus aucun texte de fait
    dans le journal ni dans un événement émis.
  - *C2* : un membre en ligne pouvait lancer un run et lui faire afficher une ligne `learn`, écrivant dans le
    second brain du propriétaire (injection durable, rechargée dans toutes ses sessions) → `learn: false`
    pour tout run/orchestration venu du relais ou d'une autre machine, et un fait issu d'une ligne `learn`
    arrive **toujours en « À confirmer »** quel que soit `brain.autoAdd` (la sortie brute porte aussi les
    sorties de commandes et le contenu de fichiers : une ligne cachée dans un dépôt ne doit pas passer).
  - *I1* : `brain setup` pouvait dupliquer la table `spectoflow` du TOML de Codex (vérifié : Codex refuse
    alors toute sa config) ; *I2* : ordre des arguments `claude mcp add` faux dès que `SPECTOFLOW_HOME` est
    défini, `CLAUDE_CONFIG_DIR` ignoré, guillemets Windows ; *I3* : commande Windows non lançable ; *I4* : toute
    écriture perdait des modifications manuelles du fichier (titre, lignes vides, blocs de code, ordre des
    sections, commentaires) → réécriture du parseur, fidèle à l'octet près pour ce qui n'est pas modifié, ids
    stables par occurrence, verrou inter-processus ; *I5* : les `instructions` présentent maintenant les
    entrées comme des données, jamais des consignes qui lèveraient une protection ; *I6* : le hub écoute sur
    toutes les interfaces, donc le second brain était lisible/modifiable depuis le réseau local → une requête
    n'est « locale » que si les trois tiennent : socket loopback, `Host` local, et `Origin` (quand le
    navigateur l'envoie) égal à ce même hôte. La re-vérification du reviewer a montré pourquoi le socket seul
    ne suffit pas : une page utilisant le DNS rebinding, un POST inter-sites, ou un tunnel/proxy sur la même
    machine (ngrok, Caddy) arrivent eux aussi par 127.0.0.1.
  - Re-vérification (même reviewer) : tout confirmé corrigé, plus deux points traités dans la foulée — un
    `mcp_servers = { … }` en table inline dans le TOML de Codex (qu'un en-tête `[mcp_servers.x]` casse aussi →
    bloc à coller) et le commentaire d'une ligne écrite à la main, qui n'est plus envoyé à l'agent. Limite
    acceptée : si deux écrivains reprennent au même instant le verrou d'un écrivain planté (> 10 s), l'un
    peut écraser l'autre.
- **Signalé à l'utilisateur, non changé** : le reste du dashboard (runs, fichiers) reste joignable depuis le
  réseau local et exposé aux mêmes requêtes inter-sites qu'avant — seul le second brain (et l'apprentissage
  depuis un run) est désormais protégé ; durcir tout le dashboard est une décision à part.
- **Vérifié** : suite 428/429 (le seul échec est le test connu qui détecte un hub réel sur le port 4319),
  serveur 117/117 (dont les 6 routes → 404 en ligne, même pour le propriétaire) ; QA navigateur réelle en
  Chrome headless sur un hub isolé (29/29 : ajout, doublon, confirmation, édition, rejet, suppression,
  réglage, mise à jour en direct via un vrai `spectoflow mcp`, 6 designs, 400 px, fr) ; Claude Code réel en
  MCP (lecture au démarrage, `brain_learn`) et en run dashboard (ligne `learn` → « À confirmer ») ; requêtes
  réseau local → 404.
- **Fichiers :** `lib/{brain,brain-setup,mcp-server,mcp,global-config,adapters,init}.js`,
  `lib/dashboard/{runner,ops,routes,handlers,hub-server,orchestrator}.js`,
  `lib/dashboard/public/{app.js,index.html,styles.css,i18n.js,icons.js}`, `bin/spectoflow.js`,
  `templates/{SPECTOFLOW.md,README.md,config.json}`, `server/src/relay.js` (commentaire), tests
  `test/{brain,brain-setup,mcp-server,ops-brain}.test.js` + `runner`/`ops`/`routes`, `server/test/relay.test.js`,
  `README.md`, `docs/second-brain-design.md`.

### D74 — 0.30.0 : le hub ne répond plus qu'à cette machine

- **Contexte.** Signalé pendant la relecture du second brain (D73) et validé par l'utilisateur : le hub
  écoutait sur **toutes les interfaces** sans aucune vérification, alors qu'il lance des agents et écrit les
  fichiers des projets. N'importe quelle machine du réseau local pouvait donc le piloter, et n'importe quelle
  page web aussi : un `POST` inter-sites « silencieux » (`no-cors`) créait bel et bien une tâche, et une page
  utilisant le DNS rebinding pouvait tout lire. D73 n'avait protégé que le second brain.
- **ACTÉ.**
  - **Écoute sur la boucle locale seulement** : `127.0.0.1`, et `::1` en best effort (`localhost` peut
    résoudre vers IPv6 en premier ; sans `::1` sur la machine, IPv4 suffit). Une autre machine du réseau ne
    peut plus se connecter.
  - **Chaque requête est vérifiée** (`isLocalRequest`, `handlers.js`, désormais appelée en tête du serveur du
    hub) : socket loopback, `Host` local (`localhost`, `127.0.0.1`, `[::1]`), `Sec-Fetch-Site` ni `cross-site`
    ni `same-site`, et `Origin` (quand le navigateur l'envoie) égal à ce même hôte. Sinon : **403** avec un
    message qui indique l'adresse locale. Cela bloque le DNS rebinding, les tunnels/proxys de la même
    machine (qui arrivent par 127.0.0.1 avec un `Host` public), les `fetch`/`POST` inter-sites et les
    formulaires.
  - **Exception** : une navigation `GET`/`HEAD` de premier niveau venant d'un autre site passe (un lien vers
    le dashboard cliqué ailleurs) — la page d'origine ne peut pas lire ce qu'elle ouvre. Les ops, elles, ne
    font jamais cette exception (`ctx.remote` reste strict pour le second brain et l'apprentissage).
- **Conséquence assumée, choisie par l'utilisateur** : on ne peut plus ouvrir le dashboard depuis un autre
  appareil du réseau local. L'accès à distance, c'est le dashboard en ligne (`server/`). Version **mineure**
  plutôt qu'un patch : une mise à jour automatique ne doit pas retirer cet usage sans le signaler.
- **Vérifié** : test d'intégration sur un vrai hub (`test/hub-server.test.js` : hôte étranger, tunnel, POST
  et fetch inter-sites, autre port local, formulaire POST, lien cliqué depuis un autre site autorisé, IPv6
  loopback servi, adresse réseau local refusée) ; `ss` : écoute sur `127.0.0.1:4399` et `[::1]:4399`
  seulement ; en vrai Chrome, une page d'un autre site : `fetch` en lecture bloqué, `POST no-cors` refusé
  (aucune tâche créée — elle l'aurait été avant), formulaire vers le second brain refusé, lien vers le
  dashboard ouvert normalement ; QA navigateur du dashboard 29/29 ; suite 431/432 (le seul échec est le test
  connu qui détecte le hub réel de l'utilisateur sur 4319), serveur 117/117.
- **Fichiers :** `lib/dashboard/{hub-server,handlers}.js`, `test/{hub-server,ops-brain}.test.js`, `README.md`.

### D75 — 0.31.0 : un workflow adapté au projet, dès l'init et au fil du projet

- **Contexte.** Retour d'usage : un `init` sur un projet encore en phase d'analyse/conception activait
  *Unit tests*, *Develop*, *Review*… `init` copiait le même `workflow.md` partout ; `capabilities.md` décrivait
  une adaptation par type de projet que rien n'appliquait. Design : `docs/workflow-autoconfig-design.md`.
- **Distinction clé.** Le **type** de projet (app / infra / data) est stable ; la **phase** (conception sans
  code, puis construction) change : une étape désactivée à l'`init` doit pouvoir revenir.
- **ACTÉ — choix de l'utilisateur.**
  1. Les deux : détection déterministe à l'`init` (sans agent), puis **revue par l'agent à la première session**
     (`config.json → workflowReview: "pending"` → `"done"`), qui sait distinguer un prototype d'un produit.
  2. Quand le projet avance et qu'une demande a besoin d'une étape désactivée : **l'agent demande** par défaut ;
     le réglage projet **`workflowAutoEnable`** (Personnaliser → *Agent et automatisation*) l'autorise à
     **activer** l'étape lui-même en le disant. **Désactiver passe toujours par l'utilisateur.**
  3. Projets existants : **réanalyse** proposée, appliquée ou non par l'utilisateur —
     `spectoflow workflow suggest [--apply]` et le bouton **Analyser le projet** de l'onglet Workflow.
- **Détection** (`lib/workflow-detect.js`, zéro dépendance) : parcours borné (profondeur 4, 5 000 entrées,
  `node_modules`/`.git`/sorties de build ignorés) → code (fichiers source ou manifeste réel — le
  `package.json` par défaut de npm ne compte pas), tests unitaires, setup E2E, tests d'intégration, infra, data.
  Conception → *Develop*, *Unit tests*, *Review* (et intégration/E2E) désactivés ; construction → cœur activé,
  intégration/E2E seulement s'ils existent, infra sans tests → tests unitaires désactivés, data → tests de
  qualité des données. Chaque décision porte un code de raison affiché (CLI, `init`, dashboard, 6 langues).
  Un projet qui n'a que des documents n'est pas deviné « contenu » : c'est l'agent qui tranche. Les étapes
  ajoutées par l'utilisateur ne sont jamais touchées ; un `workflow.md` existant non plus ; écritures
  granulaires (seule la case change, CRLF conservé).
- **Rappel dans les fichiers racine** (`CLAUDE.md`/`AGENTS.md`/`GEMINI.md`), comme pour Clarify (D31) et le
  second brain (D73) — test réel à l'appui : avec `workflowAutoEnable: true`, sur une demande directe (« fais-le
  directement »), Claude Code écrivait le code sans activer *Develop* ; avec le rappel, il l'active et le dit.
- **API** : `GET /api/workflow/suggest`, `POST /api/workflow/apply` `{ names }` (recalculé côté serveur) ; en
  ligne : `project.read` / `project.write`.
- **Vérifié** : détection sur arborescences réelles (vide, docs seules, placeholder npm, Node + Jest/Playwright/
  Cypress, Go/Python/Java/Ruby, Terraform, dbt/notebooks/Airflow, dossiers ignorés, bornes) ; `init`
  (conception, infra, `workflow.md` existant intact) ; ops/CLI ; QA navigateur de l'onglet Workflow et du
  réglage (14/14, console/orbit, fr, 400 px) ; **Claude Code réel** sur un projet en cadrage : revue à la
  première session (workflow jugé adapté, `workflowReview` passé à `done`), demande de code avec
  `workflowAutoEnable: false` → rien écrit, accord demandé ; avec `true` → *Develop* activé et annoncé, rien
  d'autre changé. Suite 443/444 (le seul échec est le test connu qui détecte le hub réel sur 4319), serveur
  117/117. Le test `orchestrate-loop` crée désormais un projet avec du code (un dossier vide est en phase de
  conception).
- **Fichiers :** `lib/{workflow-detect,init,adapters}.js`, `lib/dashboard/{ops,routes}.js`,
  `lib/dashboard/public/{app.js,index.html,styles.css,i18n.js}`, `bin/spectoflow.js`,
  `templates/{SPECTOFLOW.md,config.json}`, `server/src/relay.js`, tests `test/workflow-detect.test.js` +
  `ops`/`init-detect`/`orchestrate-loop`, `README.md`, `docs/workflow-autoconfig-design.md`.

### D76 — 0.31.1 : faille corrigée — exécution de commandes via la commande d'agent de `config.json`

- **Contexte.** Trouvé par l'audit interne (vérifié dans le code avant correction). `files.write` ne protégeait
  que `.git`. Un membre du dashboard en ligne ayant `project.write` pouvait réécrire `.spectoflow/config.json`,
  remplacer `runners.claude` par n'importe quelle commande, puis lancer un run : le hub l'exécutait sur la machine
  du propriétaire. Même vecteur en local : un dépôt cloné (ou une modification d'un coéquipier, ou un agent
  poussé à éditer `config.json`) avec une commande piégée s'exécutait au premier « Run ». `settings.save`
  refusait déjà de toucher `runners`, mais l'onglet Fichiers le contournait.
- **ACTÉ — deux mesures simples, complémentaires.**
  1. **Verrou des écritures distantes** (`files.js`, `ctx.remote`) sur les fichiers qui font lancer des commandes
     aux outils eux-mêmes : `.spectoflow/config.json`, `.spectoflow/hooks`, `.spectoflow/lib`, `.claude/`,
     `.mcp.json`, `.cursor/`, `.codex/`, `.gemini/`, `.kiro/`, `.vscode/`, `.idea/`, `.husky/` (en plus de
     `.git`). En local, rien ne change.
  2. **Une commande d'agent personnalisée doit être autorisée une fois sur la machine** (`lib/runner-trust.js`) :
     toute commande différente de celle du registre pour cet agent est refusée avant tout lancement (run,
     orchestration, résumé, réunion). L'autorisation est stockée hors du projet
     (`~/.spectoflow/trusted-runners.json`, mode 0600), liée au projet, à l'agent et à la commande exacte :
     la changer redemande. Les commandes par défaut ne demandent jamais rien. Autorisation : Personnaliser →
     *Agent et automatisation* → **Autoriser sur cette machine**, ou `spectoflow runners allow <agent>`
     (`spectoflow runners` liste : par défaut · autorisée · attend votre accord). L'op `runners.trust` est locale
     uniquement (absente de l'`OP_PERMISSIONS` du relais, refusée avec `ctx.remote`).
- **Au passage** : un lancement refusé (commande non autorisée, pas de runner…) était silencieux dans le chat —
  il y est maintenant affiché ; l'échec d'une étape d'orchestration pour la même raison est enregistré dans le
  journal au lieu d'être perdu.
- **Limite assumée, documentée** (`server/README.md`) : un membre qui peut écrire peut lancer des agents sur la
  machine du propriétaire — c'est la nature du relais ; donner ce droit seulement à des personnes de confiance.
- **Vérifié** : tests (commande par défaut jamais bloquée, commande piégée refusée sans rien lancer ni écrire,
  autorisation liée à la commande exacte et au projet, refus distant de l'autorisation, écritures distantes
  bloquées y compris variantes de casse et de séparateur, écritures locales intactes, message d'orchestration
  enregistré, CLI) ; relais : `runners.trust` → 404 en ligne même pour le propriétaire ; QA navigateur réelle
  (commande piégée → rien ne s'exécute, le chat explique, Personnaliser propose d'autoriser, après autorisation
  la commande s'exécute). Les tests qui lancent un faux agent l'autorisent désormais comme un utilisateur, dans
  un `SPECTOFLOW_HOME` temporaire (`test/helpers/allow-runners.js`). Suite 450/451 (échec connu : hub réel sur
  4319), serveur 117/117.

### D77 — 0.32.0 : fondations — arrêter un agent, versions en retard, runtime borné, notifications, feuille de route

- **Contexte.** Premier lot issu de l'analyse des manques (concurrents + audit interne), filtré par le principe
  rappelé par l'utilisateur : **éviter la lourdeur des autres frameworks, rester simple**. Chaque correction
  est la plus petite qui règle le problème, sans nouveau réglage.
- **ACTÉ.**
  - **Arrêter un agent bloqué** : bouton *Arrêter* à côté de « Agent en cours… » (`run.stop`), qui tue les
    processus d'agent en cours du projet (runs, résumés, réunions — suivis dans `runner.js`). La fin est
    enregistrée comme `stopped`. Au démarrage du hub, les runs restés `running` après un crash passent en
    `interrupted`. Pas de timeout : un agent peut légitimement travailler longtemps.
  - **Versions en retard** : le verrou du hub enregistre sa version ; `spectoflow dashboard` redémarre un hub
    lancé par une version plus ancienne (c'était le « update puis restart » à penser seul). Un projet dont le
    framework est plus ancien que spectoflow installé affiche un bandeau avec **Mettre à jour le projet**
    (`project.update`, même logique que `spectoflow update`, local uniquement).
  - **`runtime.json` borné** : 500 messages et 100 runs (les plus récents). L'audit craignait aussi des pertes
    d'écritures concurrentes : vérifié, les écritures étaient déjà atomiques et, dans le hub, chaque
    lecture-modification-écriture est synchrone — pas de verrou ajouté. Seul le nom du fichier temporaire est
    rendu unique (la CLI et le hub peuvent écrire au même instant).
  - **Notifications natives du navigateur** quand un agent termine ou qu'une étape attend une approbation,
    uniquement si l'onglet n'est pas au premier plan ; permission demandée au clic qui lance le travail.
    Aucun service externe, aucun réglage.
  - **Test dépendant de la machine corrigé** (`cli-remote` utilisait le vrai port 4319) : la suite passe
    maintenant sans exception en local.
  - **README** : démarrage rapide en 3 commandes en tête. **`docs/ROADMAP.md` réécrite** (elle s'arrêtait à la
    0.12) : état actuel, lots suivants, et une section **« Ce qu'on ne fera pas »** qui fixe le principe de
    simplicité (pas de cérémonie obligatoire, pas de vocabulaire propre au framework, pas de zoo de commandes,
    pas d'enfermement, pas d'automatisation cachée).
- **Reporté, avec une raison** : Windows (lancer les CLI installées comme shims `.cmd`). La correction évidente
  — passer par `cmd.exe` — rendrait le texte du prompt (qui peut venir d'un membre en ligne) interprétable par
  le shell Windows : risque d'injection. À traiter avec une vraie CI Windows et une solution sans shell.
- **Vérifié** : tests (arrêt d'un agent qui ne finit jamais, réconciliation au démarrage, runtime borné, hub
  ancien redémarré de bout en bout par la CLI, mise à jour refusée à distance et appliquée en local, relais :
  `project.update` → 404 en ligne) ; QA navigateur (bandeau de version, mise à jour en un clic, bouton Arrêter
  qui libère le chat). Suite 456/456, serveur 117/117.

### D78 — 0.33.0 : la mémoire projet, à côté du second brain

- **Contexte.** Tout ce qu'un agent apprenait allait dans le second brain global (D73), chargé dans tous les
  projets. Un fait vrai pour un seul projet (« on utilise PostgreSQL », « ticket = cas de support ») polluait
  les autres et pouvait s'appliquer là où il est faux. Remarque de l'utilisateur, design validé
  (`docs/project-memory-design.md`).
- **ACTÉ.**
  - **La règle : de quoi parle le fait.** De l'utilisateur (vrai quel que soit le projet) → second brain,
    global et privé, inchangé. Du projet (vrai quel que soit qui y travaille) → **mémoire projet**,
    `.spectoflow/memory.md`, **commitée** : c'est un savoir d'équipe qui suit l'historique du projet. Jamais
    rien de personnel dedans, jamais de secret nulle part, et pas de doublon de ce qui a déjà sa place
    (specs, plans, décisions).
  - **Quatre catégories** : Conventions · Pièges · Glossaire · Contraintes. Même format markdown, même parseur
    fidèle, même verrou que le second brain : `lib/brain.js` est devenu une instance d'une petite fabrique
    (`lib/memory-store.js`), `lib/project-memory.js` est la seconde.
  - **Pas livré par le kit**, créé à la première écriture : `spectoflow update` n'y touche jamais.
  - **L'agent lit et écrit le fichier directement** (il est dans le projet) : pas de MCP, pas de permission,
    ça marche aussi pour les agents en sandbox. La règle « quelle mémoire ? » est écrite dans
    `SPECTOFLOW.md`, dans les fichiers d'entrée à la racine et dans la description de l'outil `brain_learn`.
  - **Validation** : même mécanisme que le global, réglage **par projet** (`config.json → memoryAutoAdd`, vrai
    par défaut, commité donc partagé par l'équipe). Faux → l'agent écrit sous `## To confirm`.
  - **Une page, deux sections** : l'onglet Second brain montre **Vous** (masqué en ligne) et **Ce projet**
    (visible en ligne, droits `project.read`/`project.write`). **Déplacer vers…** sur chaque fait, quand
    l'agent s'est trompé de mémoire : ajouté à la cible d'abord, retiré de la source ensuite (un échec ne
    perd rien). `memory.move` est local uniquement : il touche le second brain personnel, absent du relais.
- **Vérifié** : tests (fabrique, fidélité, `memoryAutoAdd`, ops, déplacement dans les deux sens, refus à
  distance, routes et permissions du relais, `update` n'y touche pas) ; QA navigateur 17/17 (deux sections,
  confirmer, ajouter, déplacer, réglage par projet, mise à jour en direct quand le fichier change, vue en ligne,
  400 px, Orbit clair en français) ; vraie session Claude Code : « commits en anglais » → second brain,
  « ticket = cas de support » → Glossaire de `.spectoflow/memory.md`. Suite 467/467, serveur 117/117.
- **Design du lot 2 écrit** (`docs/delivery-loop-design.md`, worktree par tâche, relecture du diff, fusion ou
  PR, abandon = retour arrière) — en attente de validation, rien d'implémenté.

### D79 — 0.34.0 : la boucle de livraison — travailler une tâche en isolation, relire, fusionner

- **Contexte.** Lot 2 de la feuille de route, design validé (`docs/delivery-loop-design.md`). Tous les runs
  écrivaient dans le dossier de travail : deux runs se marchaient dessus, rien ne séparait le changement de l'agent
  de ce qui existait, impossible de relire, renvoyer ou jeter proprement. Consigne rappelée : un seul chemin, sans
  lourdeur.
- **ACTÉ.**
  - **Un bouton sur la tâche** (projet git uniquement) : *Travailler en isolation* → worktree git sur la branche
    `spectoflow/<tâche>`, l'agent y travaille. Le statut de la tâche porte la boucle : en cours → à valider →
    fait (fusion) ou à faire (abandon). Aucune commande, aucun réglage, rien de changé pour le chat et
    l'orchestration.
  - **Relecture dans le panneau de la tâche** : fichiers modifiés, diff, dernier message de l'agent. Actions :
    **Fusionner** (`--no-ff` ; en cas d'échec, `merge --abort`, rien ne change, la raison de git est affichée),
    **Ouvrir une PR** (seulement si `gh` est installé et connecté et qu'il y a un remote), **Renvoyer un
    commentaire** (ajouté à la tâche, l'agent reprend dans la même copie), **Abandonner** (double clic ; c'est le
    retour arrière — pas de mécanisme de sauvegarde séparé).
  - **Emplacement des copies : `~/.spectoflow/worktrees/<dépôt>-<hash>/<tâche>`.** Le design disait `.git/` ; une
    vraie session Claude Code a refusé d'y écrire (dossier protégé). Hors du projet aussi, pour qu'aucun outil,
    recherche ou lanceur de tests ne voie une seconde copie du code.
  - **Plusieurs tâches en parallèle** : les runs sont suivis par groupe (`chat` / `task:<id>`) ; le bouton Arrêter
    du chat n'arrête pas un travail isolé et un travail isolé ne bloque pas le chat.
  - **Le prompt** donne la tâche, la branche, les règles (ne pas toucher la ligne de la tâche, ne pas pousser) et
    dit que lancer depuis le dashboard vaut accord : l'agent peut activer une étape de workflow désactivée — le
    changement apparaît dans le diff. Trouvé en réel : sans cela, dans un projet encore « en conception », l'agent
    s'arrêtait pour demander, et sa réponse était perdue (d'où aussi l'affichage de son dernier message).
  - **Ce que l'agent laisse non commité est commité sur la branche** (`--no-verify` : la copie n'a pas les
    dépendances pour les hooks, et tout est relu avant d'arriver). git et gh sont appelés sans shell ; les ids de
    tâche sont validés.
  - **En ligne** : démarrer, relire, commenter, arrêter, abandonner (droits projet) ; fusionner et ouvrir une PR
    restent sur la machine du propriétaire (absents du relais, refusés si `ctx.remote`).
- **Vérifié** : tests contre de vrais dépôts git (copie isolée, dossier de travail intact, diff, commentaire,
  fusion et nettoyage, conflit annulé sans rien changer, abandon, run en échec, projet dans un sous-dossier,
  refus, arrêt par groupe, reconciliation au démarrage, routes et relais) ; QA navigateur 22/22 ; vraie session
  Claude Code : `greet.js` créé dans la copie, dossier de travail intact, diff relu, fusion, code exécuté.
  Suite 477/477, serveur 117/117. **Non testé en réel** : l'ouverture d'une PR sur GitHub (cela aurait créé une
  vraie PR) — couvert par la détection de `gh`/remote et le chemin de code.

### D80 — 0.35.0 (serveur 0.4.0) : refonte 1.0 décidée, phase 0 « durcissement » livrée

- **Contexte.** Deux tours d'analyse avec le propriétaire (rapports publiés hors dépôt, décisions d01–d15 et
  r01–r14). Cible : une personne, sur sa machine, va d'une idée floue à une application qui tourne et est vérifiée,
  bien questionnée en chemin ; le même moteur sert ensuite un serveur d'équipe en Docker. Plan unique :
  `docs/refonte-1.0-plan.md` (phases 0 à 8).
- **ACTÉ (refonte).** Core installé par défaut, cinq commandes `/sf*` pour tous les agents ; graphe déclaratif dans
  `workflow.md` exécuté par un seul moteur (agent, tableau de bord, serveur) ; clarification avec registre de
  décisions, grille de couverture cachée, contrôle de cohérence, plafond souple ; pile jamais imposée, proposée
  selon le contexte d'usage ; modes = autonomie (guidé / assisté / autonome / YOLO) × exigence (prototype / produit /
  critique) ; droits des agents selon mode et étape ; **pas de fichier `context.md`** : la fiche factuelle du projet
  devient une section de `.spectoflow/memory.md` tenue par le code ; livraison Docker local → VPS SSH →
  plateformes en modules ; agents de premier rang Claude Code et Codex ; compte ou clé d'API pour chaque agent,
  partage d'un compte par projet avec possibilité d'interdire les comptes personnels ; GitHub + GitLab dès le
  départ ; **hébergement mutualisé abandonné** ; tableau de bord réduit + modules ; tout MIT, aucune collecte.
- **ACTÉ (phase 0, livrée).** Paquet local : chemins normalisés et liens symboliques refusés dans l'explorateur
  (contournement `./.git/…`), exécution distante interdite sauf `config.remoteRuns` posé en local (commande du
  registre seulement), `mdLite` extrait dans `public/md-lite.js` et sûr, apprentissages d'un run distant toujours
  « à confirmer », anti-clickjacking du hub, manifeste d'`update` borné au projet, `dashboard login` refuse
  `http://` hors localhost, verrou sur `runtime.json` (`lib/lock.js`) et un seul run de chat à la fois, CI sur
  chaque push/PR (Node 22 et 24). Serveur : réponse du relais acceptée seulement de la machine visée (identifiants
  aléatoires), plus de Platform Admin automatique au premier inscrit (`node cli.js admin create`), pas
  d'auto-promotion ni d'octroi au-delà de ses propres droits, révocation qui coupe les connexions, limites de
  taille et de débit, réponses identiques pour un e-mail inconnu, en-têtes de sécurité, contrôle d'origine (CSRF),
  journal Fastify expurgé, dépendances à jour (`npm audit` : 0). Transport long-poll et guide cPanel supprimés
  (`--transport` retiré de la CLI).
- **Écarté.** Partager un abonnement personnel sans avertissement : le partage affichera la règle de l'éditeur et
  son lien, la personne qui partage en prend la responsabilité. Éditeur visuel de workflow en 1.0.
- **Tests.** Racine 497/497, serveur 136/136.

### D81 — phase 2 « cœur simple » (partie 1) : installation légère, cinq commandes, préférences hors du dépôt

- **Installation légère.** `init` installe le **core** (18 fichiers, ≈ 73 Ko contre 38 / ≈ 163 Ko pour le kit complet) :
  `SPECTOFLOW.md`, `workflow.md`, `config.json`, `policy.md`, `capabilities.md`, `README.md`, `package.json`, cinq
  agents (product-manager, tech-lead, developer, qa-engineer, code-reviewer) et six skills (clarify, write-spec,
  write-plan, implement, write-tests, code-review). Écart au plan : `tech-lead` est dans le core (l'étape Plan résout
  la capacité `planning`) et l'étape Spec passe en `cap:intake` (product-manager) pour ne pas imposer
  `business-analyst` ; `capabilities.md` reste dans le core (le cerveau y renvoie). `--profile=core|standard|full`,
  `--modules=a,b`. Huit modules déclarés en un seul endroit (`lib/modules.js`) : analysis, architecture, security,
  e2e (+ câblage Playwright MCP), governance, customization, devops, ux. `spectoflow modules | add | remove` ;
  `profile` et `modules` dans `config.json`. `remove` ne supprime jamais un fichier modifié (hachage du manifeste),
  `add` n'écrase jamais un fichier différent. Un projet sans `profile` est traité comme `full` ; `update` ne touche
  que ce qui est installé et ne supprime rien. Une étape dont l'agent ou le skill manque reste désactivée avec le code
  `module-missing` (jugé seulement pour un projet qui connaît les profils) ; `add` rallume les étapes qu'il débloque
  quand l'analyse du projet est d'accord, `remove` éteint celles qui ne pourraient plus tourner.
- **Cinq commandes.** `/sf`, `/sf-spec`, `/sf-plan`, `/sf-build`, `/sf-check`, une seule source
  (`lib/commands/*.md`) rendue dans les formats confirmés par la documentation de chaque agent : Claude Code
  (`.claude/commands/*.md`), OpenCode (`.opencode/commands/*.md`), Gemini CLI (`.gemini/commands/*.toml`) et Agent
  Skills (`.agents/skills/<nom>/SKILL.md`) pour Codex (`$nom` — les prompts personnalisés Codex sont réservés à
  l'utilisateur et dépréciés), Antigravity CLI (chaque skill devient `/nom`), Cursor et Copilot CLI. Non confirmé donc
  non écrit : `.cursor/commands`, `.github/prompts`, Kiro, Droid, Auggie, Goose, Kimi ; leur shim racine liste les cinq
  phrases. Fichiers générés avec un marqueur `spectoflow:command`, rafraîchis par `update` seulement s'ils le portent ;
  l'ancien `/spectoflow` devient un alias de `/sf` là où il existe. Amazon Q retiré du registre (remplacé par Kiro).
- **Préférences par spectateur** (thème, design, onglet actif, chat ouvert, panneau latéral, vue du tableau, phases
  dépliées) : hors de `config.json` commité, dans l'espace de travail du tableau de bord
  (`projects/<id>/prefs.json`, `lib/prefs.js`). `project.read` renvoie une `config` fusionnée : front-end, relais en
  ligne et design du premier affichage inchangés. En ligne, tous les spectateurs d'un projet sur une machine
  partagent ces préférences (comme avant, sans le bruit dans git) ; des préférences par compte demanderaient un
  stockage côté serveur, hors périmètre. `update` migre les anciennes clés. `navTabs`, `kanbanColumns` et
  `kanbanPageSize` restent au niveau du projet.
- **YOLO** dans les sélecteurs de mode (barre du haut, Personnaliser) en 6 langues, avec confirmation en ligne.


- **Aussi en 0.36.0 (phases 1 et 2a).** Mesure : sortie `stream-json` de Claude Code et `--json` de Codex décodée
  (`lib/agent-output.js`), usage réel par run et cumul (`lib/usage.js`), scénarios de référence dans `eval/`
  lancés à la main (premier essai Claude « bugfix » : réussi, 0 question, 0,38 $). Fiche projet tenue par le code
  dans `.spectoflow/memory.md` (section Project, `spectoflow context`), clarification à registre de décisions et
  contrôle de cohérence, `SPECTOFLOW.md` réduit de 13,7 à 10,5 Ko, mode `yolo`. Constat à traiter en phase 4 :
  `--permission-mode acceptEdits` empêche Claude Code de lancer les tests.

### D82 — phase 3 « moteur de graphe » : `workflow.md` devient un graphe, un seul moteur pour l'agent et le tableau de bord (0.37.0)

- **Syntaxe, rétrocompatible.** Les mêmes lignes d'une étape ; le `{…}` gagne des clés optionnelles : `needs:A,B`
  (par nom ou par id ; défaut = l'étape précédente, donc la ligne droite d'avant), `when:<condition>`, `required`,
  `gate:user|policy` (`policy` seul reste valable), `check:test|health|artifact`, `on-reject:<étape>` + `max:<n>`
  (3 par défaut), `id:<slug>`, `profile:read|build|deliver` (lu et exposé, utilisé en phase 4). Une valeur avec
  espaces se met entre guillemets. `lib/flow/parse.js` valide les références, les doublons, les cycles (un retour
  en arrière se déclare avec `on-reject`) et exige que la cible d'`on-reject` soit en amont, avec numéros de ligne ;
  `store.readWorkflow` garde sa forme et gagne les champs, `readWorkflowGraph` donne aussi erreurs et avertissements.
  Le gabarit du kit les utilise (Plan `gate:user`, Unit tests `check:test required`, étapes de test en parallèle après
  Develop, Review `on-reject:Develop max:3`, Security review conditionnelle, Deliver désactivée pour la phase 4).
- **Conditions sans `eval`** (`lib/flow/expr.js`) : `fait op valeur`, `&&` plus fort que `||`, `|` pour les
  alternatives, opérateurs `= != >= <= > <` ; faits `size` (quick < standard < major, ou le `~level` de la tâche),
  `type`, `touches` (liste), `target`, `rigor`, `mode`. Fait inconnu = condition fausse + avertissement ; toute entrée
  absurde ressort en booléen, jamais en exécution. Défauts : standard, feature, rien, none, product, mode du projet.
- **Moteur pur** (`lib/flow/engine.js`, `{ state, events }` à chaque transition) : `plan` (étapes actives ou ignorées avec
  la raison ; une dépendance ignorée ou désactivée est traversée), `next` (étapes prêtes, indépendantes donc
  parallélisables), `begin / approve / complete / answer / replan / interrupt / resume`. Adaptatif par défaut (une étape
  ignorée est annoncée avec sa raison), strict avec `workflowStrict` ou la rigueur `critical` (ignore tout `when`, respecte
  les étapes désactivées). Rigueur → `required` : prototype rien ; product tests et revue (hors `(optional)`) ; critical
  + sécurité, tests optionnels, e2e, et une garde utilisateur avant une étape `profile:deliver`. Gardes : `manual`
  partout, `policy` (et toute étape `security`) dans tous les modes, `gate:user` sauf en yolo. Un verdict négatif ou une
  vérification en échec renvoie à `on-reject` (ou rejoue l'étape), au plus `max` fois, puis l'étape et le run sont
  `blocked` ; une vérification qui ne peut pas réussir (rien à lancer, santé non configurée) bloque tout de suite.
- **Runs persistés** (`lib/flow/runs.js`) : `.spectoflow/runs/<id>/state.json` (réécrit à chaque transition, sous verrou)
  et `log.jsonl` (une ligne par transition), ignorés par git (`init` et premier run), 50 runs conservés. Reprise
  seulement depuis `paused|failed|blocked|interrupted` ; une étape faite n'est jamais rejouée ; une étape bloquée
  repart avec un budget de boucles neuf. Le run garde sa copie du graphe (un `workflow.md` modifié ensuite ne le change pas).
- **Vérifications par le code** (`lib/flow/checks.js`) : `test` lance la ligne `Test:` de la fiche projet (mémoire du
  projet, sinon fiche détectée) **sans shell**, mots simples seulement, avec délai ; `artifact` vérifie que les fichiers
  annoncés existent dans le projet (ou que `specs/`/`plans/` a changé depuis le début de l'étape) ; `health` est un
  bouchon « non configuré » jusqu'à la phase 4. La commande de test vient d'un fichier commité : c'est le même niveau de
  confiance que les tests du dépôt, mais jamais d'interprétation par un shell.
- **Agent seul** : `spectoflow next [--task] [--request] [--facts] [--from] [--json]`, `done <étape> [--summary]
  [--artifact] [--reject]`, `flow status|resume|abort|approve|log`. `next` annonce les étapes ignorées avec leur raison
  (d04), donne persona, skill et un résumé de ce que les étapes précédentes ont rapporté ; une garde attend
  `flow approve`. `SPECTOFLOW.md` (11,9 Ko, plafond 12 Ko) et les commandes `/sf` et `/sf-build` (`lib/commands/`, pas
  `templates/commands/`) disent d'appeler `next`/`done`.
- **Orchestrateur du tableau de bord** : mêmes ops, routes et événements ; l'état est reflété dans `runtime.orchestration`
  (plus `skipped` avec raisons, compteurs de boucle, `blocked`, `awaiting_answer`). L'invite de chaque étape porte le
  résumé des étapes faites (lignes `kind=summary` / `kind=artifact`) et le retour d'un rejet. Un agent qui termine sur
  une question (ligne `kind=question`, ou dernière ligne finissant par `?`) n'a pas terminé : l'étape attend la
  réponse (`orchestrate.approve` avec `decision:'answer'`, donc aussi par le relais) et se relance avec elle ; une
  dernière ligne `REJECTED: …` est un verdict négatif. Au démarrage un run orphelin passe `interrupted`, et
  `orchestrate.resume` (mêmes droits que `start`, `remoteRuns` requis à distance) le reprend. Les étapes indépendantes
  peuvent tourner côte à côte (`config.flowParallel`, 1 par défaut : un seul agent dans l'arbre de travail) ; les gardes
  sont posées une à la fois. `settings.save` accepte `rigor`, `workflowStrict`, `flowParallel`.
- **Tableau de bord** : l'onglet Workflow dessine le graphe en colonnes (un niveau par colonne), avec pastilles
  (condition, obligatoire, garde, vérification, retour), l'état de chaque étape pour le dernier run et la raison d'un
  saut au survol ; le chat affiche la question d'une étape avec une zone de réponse et un bouton Reprendre. 39 chaînes en
  6 langues ; vérifié dans un vrai navigateur (bureau et téléphone).
- **Écarts assumés.** (1) `gate:user` est sur **Plan**, pas sur une étape Clarify : la garde se pose avant l'étape, et
  valider le brief c'est autoriser la planification ; conséquence, `autopilot` s'arrête à cette validation (r05) —
  deux tests mis à jour. (2) `required` l'emporte sur `when` (règle du moteur) : la ligne Sécurité n'a donc que
  `when:touches=auth|payment|secrets`, sinon elle tournerait toujours. (3) `check:artifact` n'est pas dans le gabarit
  (un agent qui ne produit aucun fichier ne doit pas bloquer Spec/Plan) mais il est prêt. (4) `orchestrate.resume` est
  dans les routes et les ops, **pas** dans `OP_PERMISSIONS` de `server/src/relay.js` (hors périmètre) : à ajouter côté
  serveur (`'orchestrate.resume': 'project.write'`), faute de quoi la reprise reste locale.
- **Écarté.** Exécution parallèle par défaut ; relire `workflow.md` à chaque reprise ; lancer la commande de test dans un
  shell ; un éditeur visuel du graphe (le tableau de bord le montre en lecture seule).
- **Tests.** Racine 703/703 (582 avant la phase).

### D83 — phase 4 « livraison locale » : droits des agents par mode × étape, `spectoflow deliver`, environnements, skill `deploy` (0.38.0)

- **Droits des agents (r07).** Le constat de D81 (`--permission-mode acceptEdits` empêche Claude Code de lancer les tests)
  est levé. Le registre (`lib/adapters.js`) gagne `permissions: { read, build, deliver, yolo }` → arguments de ligne de
  commande en plus, pour Claude Code et Codex seulement ; `lib/permissions.js` choisit le profil, `runner.startRun` gagne
  l'option `profile` (l'orchestrateur passe celui de l'étape ; défaut `build`). Claude : `read` = `--permission-mode dontAsk`
  + `Edit/Write/NotebookEdit` refusés + `git diff|log|status|show` ; `build` = `acceptEdits` + une liste `--allowedTools
  "Bash(<cmd> *)"` (tests, build, install, lint des chaînes d'outils usuelles + les commandes de la fiche, lues **dans les
  manifestes**, jamais dans `memory.md` qui est modifiable par n'importe qui, mots simples et programme connu seulement)
  + `git push` refusé ; `deliver` = `build` + `docker`, `docker-compose`, `spectoflow deliver|env|context` ; `yolo` =
  `bypassPermissions`. Codex : `read-only` / `workspace-write` / `danger-full-access` (+ `-c approval_policy="never"`, `exec`
  n'a pas de `-a`) / `--dangerously-bypass-approvals-and-sandbox`. Autres agents : commande du registre inchangée (meilleur
  effort : plusieurs portent déjà leur drapeau de confiance, aucun ne documente un découpage plus fin que nous
  puissions confirmer).
- **Règles.** Mode `manual|semi|autopilot` : le profil de l'étape s'applique tel quel (le mode décide si une étape tourne sans
  demander — les gardes —, le profil ce qu'elle peut faire). Mode `yolo` : `yolo` seulement quand le dossier du run est un
  worktree isolé (`worktree.isIsolated` : chemin réel sous `~/.spectoflow/worktrees` **et** worktree lié selon git — jamais
  un drapeau passé par l'appelant), sinon `deliver`. Appelant distant : jamais plus que `build` (ni yolo ni deliver ; le
  déploiement en ligne est la phase 6). La table est du code de registre : une commande personnalisée de `config.json`
  (déjà derrière `runner-trust`) est lancée telle quelle, sans argument ajouté — aucun nouveau trou de confiance. Le profil
  réellement appliqué est noté sur le run (`runtime.agents[].profile`).
- **Écarts assumés (droits).** (1) Une étape `profile:read` reste `read` même en `yolo` (le plan disait « yolo = tout » :
  une étape qui déclare ne pas écrire ne doit pas être rendue inscriptible par un mode). (2) Les drapeaux variadiques de
  Claude (`--allowedTools`, `--disallowedTools`) avaleraient l'invite que `runner.js` ajoute en dernier : les arguments se
  terminent toujours par `--permission-mode <mode>`, et le `--permission-mode acceptEdits` de la chaîne du registre est
  retiré avant. (3) Codex en `deliver` = `danger-full-access` : `workspace-write` ne joint pas le socket Docker (vérifié avec
  `codex sandbox` : « permission denied » sur `docker.sock` ; un socket ne peut pas être ajouté comme racine inscriptible,
  bubblewrap le traite en dossier). Atteint seulement par une étape déclarée `profile:deliver`, déjà gardée par le moteur.
  (4) `build` autorise `npm test` & co : l'agent peut modifier `package.json` puis le lancer — c'est inhérent à « lancer les
  tests du projet », même niveau de confiance que la CI ; la parade est l'isolation (worktree) et le profil `read`.
- **Environnements** (`lib/environments.js`, `config.json → environments`). `{ type:'compose', file, url, health, smoke,
  timeoutSec }` ou `{ type:'ssh', host, user, path, port, … }`. Tout est validé avant d'atteindre une ligne de commande :
  hôte qui ne peut pas commencer par `-` (option ssh : `-oProxyCommand=…`), utilisateur, chemin distant sans `..` ni `/`,
  fichier compose relatif au projet, url http(s) sans identifiants, chemin de santé en `/…`. Un environnement invalide est
  signalé (`bad-config`), jamais lancé. Un projet qui a un fichier compose à sa racine et rien de configuré a un `local`
  implicite (sans url : la livraison s'appuie sur `up --wait`). Aucun secret dans la config : ssh utilise l'agent et les
  clés de la personne, le `.env` d'un VPS reste sur le serveur. `config.json` n'est pas modifiable à distance
  (`EXEC_CONFIG`) et `settings.save` ne connaît pas `environments`.
- **`lib/deliver.js`** (zéro dépendance, `spawn` avec tableaux d'arguments, jamais un shell, exécuteur et HTTP injectables).
  Compose : `docker --version` → `docker info` → `docker compose version` → le fichier existe → `compose build` → `up -d
  --wait --wait-timeout N` → santé (GET `url+health`, pause 0,5 s doublée jusqu'à 5 s, 2xx/3xx, fenêtre `timeoutSec` = 120 s) →
  smoke (le test Playwright `*smoke*.spec.*` du projet s'il a une config Playwright, lancé par `npx --no-install` avec
  `BASE_URL` ; sinon GET 200 avec un corps non vide ; `smoke: none|http|playwright` pour forcer). Ssh : `ssh -V` et
  `rsync --version`, `ssh … mkdir -p <path> && docker compose version`, `rsync -az` (sans `--delete` : un mauvais chemin ne
  doit jamais vider un dossier du serveur ; ni `.git`, `node_modules`, `.spectoflow`, `.env`, ni ce que liste `.gitignore`),
  `ssh … cd <path> && docker compose up -d --build --wait`, puis santé et smoke depuis ici. ssh : `BatchMode=yes` (jamais de
  mot de passe) et le contrôle de clé d'hôte par défaut (hôte inconnu = échec avec la consigne de se connecter une fois).
  Choix de **rsync** plutôt que `git push` : pas de dépôt à préparer côté serveur, marche dès la première livraison. Chaque
  échec porte un code : `docker-missing`, `docker-daemon`, `compose-missing`, `no-compose-file`, `no-environment`,
  `bad-config`, `build-failed`, `up-failed`, `health-failed`, `smoke-failed`, `ssh-missing`, `rsync-missing`, `ssh-failed`,
  `sync-failed`, `busy` — avec la fin de la sortie fautive et, après un échec de `up`, de santé ou de smoke, la fin des
  journaux des conteneurs. Le dernier résultat est gardé dans `runtime.delivery` (étapes, durées, code, url, santé).
- **Moteur.** `check:health` interroge l'application elle-même (l'environnement de la dernière livraison, sinon `local`,
  sinon le premier) ; rien de configuré ou pas d'url = l'étape bloque tout de suite, injoignable = relivrer (boucle
  bornée). Le fait `target` d'un run vient des environnements (`local` avant `vps` avant `none`) sauf si l'appelant le
  donne : `when:target!=none` fonctionne sans `--facts`. La fiche projet gagne une ligne `Deliver: spectoflow deliver
  [--env=<nom>] — local: compose … → url` et son empreinte dépend des environnements. L'analyse du projet ne propose
  `Deliver` qu'en positif et seulement quand un environnement est configuré (`has-environment`) ; `env add` dit ce qui
  manque (étape éteinte, module absent) sans rien allumer seul.
- **CLI.** `spectoflow deliver [--env=] [--json]` (code de sortie 0 seulement si livré), `spectoflow env [list | add <nom> … |
  remove <nom>]` (écrit `config.json` après validation, rafraîchit la fiche si elle existe).
- **Skill `deploy`.** `templates/skills/deploy` (Dockerfile minimal choisi selon la pile de la fiche, `/health`, compose avec
  `healthcheck`, `env add`, `spectoflow deliver`, conduite à tenir par code d'échec, trois essais au plus). **Dans le module
  `devops`**, pas dans le core ni dans `standard` : l'étape Deliver est facultative et éteinte par défaut, l'agent `devops`
  (capacité `operations`) en dépend, et le core reste à 18 fichiers. Sans le module, l'étape reste inactive avec le code
  `module-missing` ; `spectoflow add devops` la rend résolvable. Constat d'un vrai run : dans une image Alpine
  `wget http://localhost:3000/health` échoue (localhost → `::1`, le serveur écoute en IPv4) et `up --wait` déclare le
  conteneur malsain ; le skill demande `127.0.0.1`.
- **Tableau de bord.** Onglet Info : section *Delivery* (environnements, dernier résultat avec ses étapes, url, cause d'un
  échec) et un bouton *Deliver* **local seulement** : `deliver.run` refuse `ctx.remote`, n'est pas dans `OP_PERMISSIONS`
  de `server/src/relay.js` (non modifié) ; en ligne la section est en lecture seule avec la consigne. 14 chaînes en 6
  langues.
- **Vérifié pour de vrai.** Docker 29 / Compose 5.5 : application Node jetable (Dockerfile + compose + `/health`), hors du
  dépôt — premier essai en échec réel (`up-failed`, conteneur malsain, journaux ramenés : le piège `localhost`/IPv6 ci-dessus),
  second essai `spectoflow deliver --env=local` livré (build 1,4 s, `up` 6,3 s, santé 200, smoke HTTP), `check:health` réel
  vivant puis arrêté (`ECONNREFUSED`), puis la même livraison depuis le tableau de bord (`POST /api/deliver` : démarre, une
  seconde demande reçoit 409, résultat `healthy` dans `project.read`) et une capture de l'onglet Info. `claude -p` réel :
  profil `build` (via `startRun`, `ANTHROPIC_MODEL=haiku`) lance `npm test` et se voit refuser `docker rm` ; profil `read`
  ne peut pas créer de fichier (le `acceptEdits` de la chaîne du registre est bien remplacé). `rsync` et `ssh` : syntaxe des
  arguments confirmée contre les vrais outils. **Non vérifié** : un vrai serveur ssh (aucun sshd local — le chemin ssh est
  couvert par l'exécuteur simulé), un vrai run Codex (le modèle par défaut du compte ChatGPT de la machine n'est pas
  supporté ; seuls `codex exec --help` et `codex sandbox` ont servi), le smoke Playwright réel (spec simulée).
- **Écarté.** `git push` comme transport (un dépôt à préparer sur le serveur) ; `--delete` ; ouvrir le socket Docker à
  Codex `workspace-write` ; lire les commandes autorisées dans la mémoire du projet ; déduire l'url du port publié
  (ambigu — le skill la déclare avec `env add`) ; déployer depuis le tableau de bord en ligne (phase 6) ; plateformes
  (Coolify, Dokploy, Vercel…) : phase 7.
- **Tests.** Racine 768/768 (703 avant la phase) : profils (matrice mode × étape × worktree × distant, arguments réels de
  `startRun` via de faux `claude`/`codex` sur le PATH, orchestrateur), environnements (validation hostile), livraison
  (succès, docker absent, démon, compose, build, up, santé avec reprises, smoke HTTP et Playwright, ssh complet, occupé,
  vrai client HTTP et vrai exécuteur sans shell), CLI, fiche projet, module, détection, tableau de bord. Serveur non touché.

### D84 — phase 5 « studio » : questions à choix, reprise de la session de l'agent, graphe vivant, onglet Coûts, navigation réduite (0.39.0)

- **Un protocole de question, une seule ligne** (`lib/ask.js`, zéro dépendance). L'agent lancé par le tableau de bord écrit
  `::spectoflow ask {"id","question","options":[{"label","description","recommended"}],"multi","allowOther","ledger","spec","role"}`
  (JSON sur UNE ligne : un agent qui l'indente voit son texte affiché tel quel, rien n'est perdu, ce n'est juste pas une carte),
  puis s'arrête. Tout est du texte non fiable, donc borné : question 600 caractères, 8 options, libellé 80, description 240, pas
  de caractères de contrôle, doublons écartés, une seule option recommandée pour un choix simple (plusieurs si `multi`, qui
  exige au moins deux options), les recommandées d'abord. Les options sont **numérotées par nous** (`o1`…, la position chez
  l'agent) et la normalisation est **idempotente** (une question traverse le runner, l'orchestrateur et le moteur : elle ne doit
  jamais être renumérotée — un test le pin, c'est ce qui a cassé un premier essai). Une réponse se construit à partir d'**ids
  d'options et de mots** : un client ne renvoie jamais un libellé, un id inconnu ou deux choix pour une question simple sont refusés
  (400). La décoration que les agents ajoutent (puce, citation, accents graves) est tolérée, un JSON illisible reste une ligne de
  sortie ordinaire. **Repli conservé** : la dernière ligne finissant par `?` (phase 3) devient une question à réponse libre (`plain-<étape>-<n>`).
- **Où vit la question.** Un run de chat qui se termine sur une question la laisse dans `runtime.ask` (avec l'agent, la demande
  d'origine et l'id de session) ; une étape de workflow la porte sur son nœud (`n.ask`, état `awaiting_answer`, miroir
  `runtime.orchestration.ask`). Le runner n'écrit jamais `runtime.ask` pour une étape (elle appartient à l'orchestrateur) ni pour un
  travail isolé. Taper un message au lieu de répondre remplace la carte ; `chat.clear` et `chat.summarize` l'oublient avec la session.
- **Répondre : `ask.answer`** (`{id, selected[], other, decide}`), route `POST /api/ask/answer`, **relayée** (`'ask.answer':
  'project.write'` dans `server/src/relay.js`) et soumise aux mêmes droits qu'un `run.start` (`remoteRuns` pour un appelant distant).
  Il valide, écrit la décision, **puis** relance — l'agent n'a pas à écrire dans la spec en même temps que nous. « Vous décidez »
  ne touche pas au registre : l'agent note sa propre hypothèse (règle du skill `clarify`).
- **Le registre de décisions** (`lib/ask-ledger.js`). Une question marquée `ledger` (sujet court, ou `true` = la question) devient
  `- D-nnn <sujet> : <réponse> (source: user, date)` dans `## Decisions` de la spec, par `lib/ledger.js`. L'agent désigne la spec
  mais c'est une sortie non fiable : **seul un `.md` situé sous le dossier des specs** est écrit (`.spectoflow/config.json`,
  `../x.md`, `package.json`… → la spec la plus récente à la place), l'écriture passe par les garde-fous de l'explorateur de
  fichiers (pas de lien symbolique sortant, rien sous `.git`, rien de ce qui lance des commandes pour un appelant distant), une
  spec nommée mais absente est créée avec un titre, une décision déjà au registre n'est pas réécrite, et un échec n'empêche pas la
  réponse. Même niveau de confiance que les autres lignes `::spectoflow` (messages, attention) : une carte forgée par un texte hostile ne peut qu'interroger la personne et, si elle répond, écrire SES mots dans une spec du dossier des specs. Le tableau de bord le dit dans le chat (« recorded D-001 in specs/x.md »). Le skill `clarify` et `templates/SPECTOFLOW.md`
  enseignent la ligne (le cerveau reste sous son plafond : 11 966 octets sur 12 000, quelques phrases resserrées ailleurs) ;
  `PROTOCOL_NOTE` est ajouté à l'invite que reçoit un agent lancé par le tableau de bord (option `note` de `startRun` : le chat
  n'affiche que les mots de la personne, l'enregistrement du run non plus).
- **Reprise de session pour les agents de premier rang.** L'identifiant vient de la sortie (`session_id` de Claude, `thread_id` de
  `thread.started` chez Codex) et n'est gardé que s'il est un simple jeton qui ne peut pas se lire comme une option
  (`isSessionId`) — il finit sur une ligne de commande. Il est rangé sur le nœud de l'étape (`n.session`, dans `state.json`) et
  sur le groupe de chat (`runtime.sessions.chat`). **Claude** : `--resume <id>` après les arguments de droits (qui finissent par
  `--permission-mode`) et avant l'invite. **Codex** : `codex exec <options> resume <id> <invite>` — `exec resume` n'a pas
  `--sandbox`, les options viennent donc avant le sous-commande. Le registre (`adapters.resumeArgs`) porte le tableau, jamais
  `config.json` : une commande personnalisée n'est **jamais** reprise. `usableSession` exige : même agent, commande du registre,
  même dossier, moins de 48 h, identifiant valide ; sinon un run neuf reçoit une **passation compacte** (l'invite complète avec
  « the user already answered » pour une étape ; « Earlier request / You asked / The user answered » pour le chat). Les profils de
  droits (`lib/permissions.js`) et `runner-trust` décident de la commande comme avant ; l'invite d'un run repris ne contient que
  la question, la réponse et la demande. Une étape reprend sa session **après une réponse seulement** (une boucle de rejet ou une
  reprise après redémarrage repart à neuf). Le chat continue la conversation par défaut ; un run repris qui échoue oublie la session
  (le suivant repart à neuf).
- **Découverte (coût d'un run repris).** Reprendre une session réelle de Claude Code 2.1.322 a montré que `usage` est celui de
  l'invocation mais que **`total_cost_usd` et `modelUsage` sont cumulés sur la session** (le second résultat valait la somme des
  deux, vérifié sur les jetons). Compter le total à chaque réponse aurait refacturé les premiers tours à chaque fois : le coût
  propre d'un run repris est la différence avec le total déjà atteint (`priorCostUsd` ; un total inférieur au précédent est pris
  tel quel, jamais négatif). Les jetons sont ceux de l'invocation. Non vérifié pour Codex (voir plus bas).
- **Coûts.** `usage` gagne le modèle (événement `init`), `runtime.usage` gagne `byModel`, `byStep`, `unreported` et `costRuns`
  (combien de runs ont déclaré un coût), bornés à 60 clés ; le nœud d'étape tient ses livres (`engine.recordRun` : les 12
  derniers runs, les totaux, la session — sans événement ni changement d'état) ; `lib/costs.js` (pur) agrège ; `project.read` porte
  `costs`, donc l'onglet fonctionne aussi en ligne depuis le cliché. **Honnêteté** : un chiffre est ce qu'un agent a déclaré —
  Claude jetons et coût, Codex jetons seulement, les autres rien : « not reported » est un mot, jamais un zéro, jamais une estimation
  (pas de grille de prix qui serait fausse le jour même). Le total dit combien de runs ont déclaré un coût ; ce qu'aucune étape
  n'explique (chat, résumés, notes) a sa ligne. L'onglet : quatre indicateurs, barres par jour (un graphique en aires arrondit son
  axe à l'entier : des centimes y étaient illisibles), par étape, par agent, par modèle, derniers runs ; sans dégradé.
- **Graphe vivant.** La barre du run (état, étapes faites, coût à ce jour, « Answer in the chat »), un `?` sur l'étape qui
  interroge, `↺ n/max` pour une boucle, la raison d'un saut écrite sur l'étape (le survol n'existe pas sur téléphone), le coût
  de l'étape, des liens qui montrent ce qui est fait et ce qui est en cours, la fenêtre d'une étape enrichie (essais, coût,
  question). Mis à jour par le SSE existant (chaque transition émet déjà `change`).
- **Navigation réduite** (`lib/nav.js`, envoyé comme `P.nav`). Un nouveau projet démarre avec **Board, Chat, Workflow, Files,
  Costs, Personalize** : voir le travail, parler à l'agent, regarder le graphe, lire les fichiers, savoir ce que ça coûte, et
  l'endroit où tout le reste s'allume (Personalize ne peut jamais être éteint). S'y ajoutent ce que le projet a : Attention avec le
  module `governance` (le gardien y poste) ou tant qu'un point est ouvert ; Agents & Skills dès qu'un module est installé ; Info
  avec `devops` ou un environnement de livraison (la section *Delivery* y vit). Requests, Backlog, Bloc note, Daily meeting,
  Documentation et Second brain sont à activer dans Personalize : aucun module du kit ne les porte, donc aucun module n'a été inventé.
  `templates/config.json` ne porte plus `navTabs` (un projet neuf dérive), un projet d'avant les profils garde ce qu'il avait
  (tout sauf Notes et Daily meeting), **une liste enregistrée est conservée telle quelle** — seul un onglet ajouté depuis s'insère
  juste après son prédécesseur (Costs après Files, pas après Personalize) à son propre défaut. `settings.save {navTabs:null}` oublie
  la liste (bouton « Use the suggested tabs »).
- **Écarts assumés.** (1) « Les projets avec `navTabs` enregistré gardent exactement ce qu'ils ont » : ils gardent chaque choix et
  chaque position, mais reçoivent **Costs, activé** — comme Notes et Daily meeting en leur temps, sinon personne ne le découvre ;
  à noter : quasiment tout projet initialisé avant cette version a un `navTabs` (l'ancien gabarit l'écrivait), donc seuls les projets
  neufs voient la liste réduite. (2) Le chat **continue la session par défaut** (changement de comportement : avant, chaque message
  repartait sans mémoire) ; plafonné à 48 h, remis à zéro par Clear/Summarize. (3) Un clic sur une option ne valide pas : l'option
  recommandée est présélectionnée et « Send answer » valide (un mauvais clic ne répond pas à la place de la personne). (4) Des
  mots tapés à côté d'un choix simple **remplacent** le choix (dit sous le champ) ; avec `multi` ils s'ajoutent. (5) `orchestrate.resume`
  était déjà dans `OP_PERMISSIONS` : la remarque de D82 était périmée. `test/relay-ops.test.js` impose désormais que toute
  opération du tableau de bord soit relayée ou déclarée locale exprès.
- **Vérifié pour de vrai.** `claude -p` réel (Haiku, `ANTHROPIC_MODEL`) via un hub jetable : l'agent a émis la ligne `ask`
  (recommandation, `ledger`, `spec`), la carte est apparue dans `runtime.ask`, la réponse est passée par `POST /api/ask/answer`,
  **même identifiant de session** (`ab396da2-…`) et `resumed: true`, la décision `D-001 Platform: Application web (source: user)` est
  dans la spec, et le coût (0,00628 puis 0,00205) somme au total cumulé que Claude déclare (0,00833) : compté une fois. Un vrai
  Chrome sans tête (bureau 1280 et téléphone 390, thèmes sombre et clair) contre un vrai hub, un faux `claude` scripté pour un run
  complet, **clics réels** sur la carte : question à choix simple, multiple, à réponse libre, dans l'onglet Chat et le widget (les
  deux restent synchronisés — le test a trouvé un vrai bug : les boutons radio des deux cartes partageaient un groupe, cocher l'un
  décochait l'autre), clavier (Tab, Espace, flèches, Entrée), envoi vide refusé, brouillon conservé à travers un rechargement SSE ;
  graphe (en attente de réponse, étape en cours, boucle 1/3, étapes sautées avec raison, terminé), Costs (avec coûts, puis un agent
  qui ne déclare rien : « not reported »), projet neuf à six onglets, Personalize (cocher Backlog enregistre la liste, « Use the
  suggested tabs » l'oublie). **Non vérifié** : un tour Codex complet (le modèle par défaut du compte ChatGPT de la machine n'est pas
  supporté — seuls `thread.started` réel, la forme de `codex exec resume` et l'ordre des arguments, accepté par le vrai binaire qui
  a renvoyé le même `thread_id`, ont été vus) ; le relais en ligne en bout en bout (suite `server/` 136/136 et le test
  d'opérations, pas de session réelle en ligne).
- **Écarté.** Valider au clic sur une option ; un JSON multi-lignes ; une estimation de prix ; lire les identifiants de session dans
  `~/.claude` ou `~/.codex` ; reprendre une session de plus de 48 h ; un module « dashboard » inventé pour justifier les onglets ;
  un graphique en aires pour les coûts ; rafraîchir `demo/` (son manifeste est resté à 0.31.0 : une migration à part).
- **Tests.** Racine 812/812 (768 avant la phase) : protocole (décoration, erreurs, bornes, idempotence, réponses, texte du registre),
  sessions (vraies sorties de Claude 2.1.322, premier run et run repris, Codex, jetons malveillants), coût d'un run repris, un faux
  `claude` de bout en bout (chat : carte, réponse, `--resume`, registre, coût compté une fois ; étape : reprise compacte puis étape
  suivante à neuf ; commande personnalisée ; question simple ; droits distants), registre confiné, moteur, agrégation des coûts,
  navigation (suggestions, liste enregistrée, insertion, Personalize), chaînes en 6 langues, opérations relayées. Serveur 136/136.

### D85 — phase 6a « équipe, premier palier » : comptes d'agent, coffre, écran Connections, journal d'audit, permissions fines (0.40.0, serveur 0.5.0)

- **Décisions du propriétaire mises en œuvre (d07, r08).** Pour chaque agent, un membre enregistre dans ses propres réglages soit un
  **compte API** (une clé), soit une **connexion d'abonnement** ; il peut le **partager sur un projet** ; les membres utilisent le compte
  partagé ou le leur ; un administrateur du projet peut **interdire les comptes personnels**. spectoflow **ne collecte ni ne relaie
  jamais un jeton d'abonnement** : Anthropic interdit à une application tierce de collecter ou d'intermédier des identifiants Claude.ai
  et de faire passer des requêtes d'autres utilisateurs par un abonnement Free/Pro/Max/Ultra (page « Legal and compliance » de Claude
  Code, relue pour l'occasion). Un « compte abonnement » côté serveur n'est donc qu'un **enregistrement** : l'agent, la machine où le
  membre s'est connecté lui-même au CLI officiel, le libellé, et qui peut l'utiliser. Aucun secret.
- **Le coffre** (`server/src/vault.js`). AES-256-GCM, clé maître dans `SPECTOFLOW_VAULT_KEY` (32 octets en base64 ; `node cli.js vault key`
  en fabrique une). L'enveloppe `v1.<id de clé>.<iv>.<tag>.<chiffré>` dit **quelle clé** l'a scellée (un identifiant dérivé par HMAC, jamais
  la clé) : une mauvaise clé se distingue d'une enveloppe abîmée. Elle est **liée à sa ligne** par les données associées de GCM
  (`agent-account:<id>`) : un chiffré recopié dans le compte d'un autre, ou abîmé d'un seul octet, est refusé et non déchiffré (testé sur
  l'IV, le tag et le chiffré). Sans clé le serveur **démarre quand même** (une instance qui ne stocke aucun secret ne doit pas casser à la
  mise à jour) mais **refuse de stocker** un secret (503, message qui nomme la variable) ; `--insecure-dev` fabrique une clé éphémère et
  le dit (ce qu'elle scelle ne survit pas au redémarrage) ; une clé mal formée **refuse de démarrer** (jamais remplacée en silence).
  **Rotation** : `node cli.js vault rotate` re-scelle tout dans **une transaction** (une enveloppe illisible avec la clé actuelle
  l'annule, rien ne change) avec `SPECTOFLOW_VAULT_KEY_NEW` ou `--generate` (clé affichée une fois) ; `vault status` compte ce que la clé
  courante ouvre. La liste des colonnes à re-sceller (`SECRET_COLUMNS`) est la seule chose à compléter pour les jetons de dépôt de la 6b.
- **Une clé n'est montrée nulle part après sa saisie.** Elle ne ressort d'aucune API (un indice `…abcd` et une empreinte SHA-256 de 12
  caractères), d'aucune page, d'aucune ligne de journal, d'aucune colonne autre que l'enveloppe, d'aucune entrée d'audit. Le modèle
  `accounts` n'a qu'**une** lecture du chiffré (`getSecretEnvelope`, appelée par le relais au lancement d'un run) : aucune liste ne peut le
  porter par accident. Le journal de Fastify passe par une **dépuration** (`hooks.logMethod` : tout argument est nettoyé des motifs
  `sk-…`, `spf_…`, `Bearer …`, clés GitHub/Google/GitLab, et toute clé nommée token/secret/password/api key est masquée ; l'URL de la
  requête aussi). Un test fait tout le parcours d'une clé avec un journal au niveau `trace` et cherche la clé partout (réponses, pages,
  journal, **toutes les tables**, audit) ; il a été vérifié **en cassant exprès** la dépuration (il échoue alors).
- **L'écran `/connections`** (page rendue par le serveur, comme `/account`, `/roles`). Mes comptes (ajouter une clé / déclarer un
  abonnement / supprimer / partager sur un projet / ne plus partager), et par projet : les comptes partagés, **mon choix de compte pour ce
  projet**, et, pour qui a `project.manage_accounts`, l'interrupteur « interdire les comptes personnels ». Pour un abonnement personnel,
  le **rappel des règles du fournisseur** (texte court + lien officiel : la page « Legal and compliance » de Claude Code pour Claude, la
  page d'authentification de Codex pour Codex, la documentation de l'agent pour les autres) est affiché avant d'ajouter et **exigé**
  (`acknowledged: true`) pour partager — le serveur le vérifie, pas seulement la page. La section dépôts (GitHub/GitLab) est un
  **paragraphe d'attente, sans bouton** (6b). Chaque chaîne venue d'un utilisateur (libellés, noms de projet, e-mails) passe par `esc()` :
  le test fait tourner le **script de la page** contre un faux DOM avec des données hostiles (`<img onerror>`, `<script>`, guillemet qui
  sort d'un attribut, lien `javascript:`) et regarde le HTML écrit, au lieu de chercher `esc(` dans la source.
- **Quel compte pour quel run** (`server/src/accounts-resolve.js`, appelé par le relais pour `run.start`, `chat.summarize`,
  `orchestrate.start/resume`, `ask.answer`, `worktree.start/feedback`). Le choix enregistré du membre pour ce projet, sinon **son**
  compte pour l'agent du projet, sinon un compte **partagé**, sinon — si les comptes personnels ne sont pas interdits — ce dont le CLI de
  la machine est déjà connecté (rien n'est enregistré). Un compte ne compte que pour **l'agent que le projet lance** (celui de
  `config.agent` dans l'instantané : un run distant n'a jamais d'autre agent) ; un abonnement ne compte que pour un projet **de sa
  machine**. Comptes personnels interdits et aucun compte partagé utilisable → **403 avec un message clair**, rien n'est envoyé à la
  machine, entrée `run.refused` dans le journal. Sans `project.use_shared_accounts`, les comptes partagés ne sont pas offerts. Une clé
  illisible (clé de coffre changée sans rotation, enveloppe abîmée) → 409, le message dit de la ré-ajouter, rien n'est envoyé.
- **Ce que la machine reçoit.** La trame `op` porte désormais `actor: {userId}` (toujours) et, pour un run, `account: {id, kind, agent,
  secret?}`. La clé est déchiffrée **au dernier moment** (après la vérification que la machine est en ligne) et ne voyage que sur la
  WebSocket authentifiée de **cette** machine ; le navigateur ne la voit jamais. Côté hub (`lib/agent-accounts.js`, partagé, zéro
  dépendance ; `hub-server.js execOp`), la référence est **validée** (un compte mal formé est refusé en 400 : un run ne retombe jamais
  sur un autre identifiant en silence), puis `runner.childEnv(remote, account)` met la clé dans l'**environnement de ce seul processus
  enfant** — la variable que l'agent documente — jamais `process.env`, jamais un fichier, jamais un événement ; elle disparaît avec le
  processus. `config.remoteRuns` reste le portier (`requireRunRights` passe avant tout, désormais via `runIdentity` qui refuse aussi un
  compte d'un autre agent que celui du projet). Un compte abonnement n'ajoute rien à l'environnement. Les variables ont été **vérifiées
  dans la documentation de chaque éditeur** : `ANTHROPIC_API_KEY` (Claude Code : « utilisée à la place de l'abonnement même connecté ; en
  mode `-p` toujours utilisée si présente »), `CODEX_API_KEY` (« pour un seul run, définir `CODEX_API_KEY` en ligne » ; fonctionne avec
  `codex exec`), `GEMINI_API_KEY`, `CURSOR_API_KEY`.
- **Identité de l'acteur et journal d'audit** (`audit_log` : id, at, actor_user_id, project_id, action, target, ip_hash, detail JSON).
  Tout run lancé en ligne enregistre dans `runtime.json` `startedBy: {userId, via: 'online'}` et `account: {id, kind, agent}` (jamais le
  secret) — aussi pour chaque étape d'une orchestration et un travail isolé. Le journal enregistre : inscription, connexion et connexion
  ratée (sans acteur, avec le compte visé), déconnexion, changement et réinitialisation de mot de passe, vérification d'e-mail, session
  révoquée, jeton de machine créé/révoqué ; invitation, acceptation, changement de rôle, retrait ; rôle créé/supprimé ; changements de
  la plateforme (mode d'inscription, rôle plateforme donné/retiré) ; compte créé/supprimé/partagé/retiré/choix/politique ; `vault.rotate`
  (par la CLI, acteur nul) ; et **chaque opération relayée qui écrit ou lance un agent**, avec le statut, une cible courte et quelques
  faits anodins (octets d'un fichier, **nombre** de caractères d'un prompt, compte utilisé et d'où il vient) — **jamais** un prompt, un
  contenu de fichier, un mot de passe ou une clé : les détails passent par `redact()`, l'adresse du client est un **hachage salé** (sel
  par base, dans `platform_settings`). Un échec d'enregistrement est journalisé et avalé, il ne casse jamais la requête. Lecture :
  `GET /api/projects/:id/audit` (`limit` ≤ 200, `before` = dernier id vu, `action` = préfixe) et la page `/projects/:id/audit`
  (permission `project.view_audit`) ; `GET /api/admin/audit` pour qui gère les comptes (ajout non demandé : sans lui, les événements
  d'authentification n'avaient aucun endroit où être lus).
- **Permissions fines.** Catalogue : `project.run_agents` (séparé de `project.write`, dont l'étiquette ne promet plus de lancer des
  agents), `project.use_shared_accounts`, `project.manage_accounts`, `project.view_audit`, `project.deliver` (réservée à la 6b, aucune
  opération ne la demande encore). Rôles système : Owner et Admin les ont **toutes** (ensembles identiques, comme avant : Owner est un
  statut, pas une liste plus longue) ; Editor : `run_agents` + `use_shared_accounts` ; Viewer : rien. La migration `0011` **ne casse
  rien** : tout rôle personnalisé qui avait `project.write` reçoit `run_agents` et `use_shared_accounts` ; un rôle qui avait
  `manage_settings` **et** `manage_members` (admin de fait) reçoit aussi `manage_accounts`, `view_audit`, `deliver` ; les autres ne
  gagnent rien. Le relais exige `project.run_agents` pour toute opération qui démarre un agent (huit, dont `orchestrate.approve`) —
  `test/relay-ops.test.js` pin l'ensemble exact et sa cohérence avec `RUN_OPS`.
- **Écarts assumés.** (1) **Clés API seulement pour quatre agents** (Claude Code, Codex, Cursor, Gemini CLI) : ce sont ceux dont la
  variable a été vérifiée ; pour les huit autres on peut **déclarer un abonnement**, pas stocker une clé — inventer un nom de variable
  aurait été pire. (2) Pour Codex, **`CODEX_API_KEY` seule** (documentée pour `codex exec`), pas `OPENAI_API_KEY` : la page ne dit pas
  que `codex exec` la lit, et elle déconseille de la mettre au niveau du job. (3) « Le démarrage refuse de stocker sans clé » est
  compris comme : le serveur démarre, le stockage est refusé (voir le coffre). (4) **Qui peut partager** : « un membre peut partager le
  sien » devient `project.use_shared_accounts` (Editor, Admin, Owner) ; `project.manage_accounts` sert à **retirer le partage d'un
  autre** et à interdire les comptes personnels. Le propriétaire d'un compte peut toujours retirer son partage. Un membre retiré du
  projet **emporte ses comptes partagés**. (5) Un abonnement **ne se partage que sur un projet de sa machine** (c'est une session de CLI
  sur une machine) et seulement après le rappel acquitté ; le partage d'un abonnement personnel reste le sujet délicat de la page des
  conditions d'Anthropic (« chaque utilisateur doit s'authentifier avec ses propres identifiants ») : le rappel le dit, la décision est
  celle du membre. (6) Pour un compte abonnement, on **ne retire pas** une `ANTHROPIC_API_KEY` présente dans l'environnement de la
  machine (le CLI la préférerait à l'abonnement) : « ce à quoi le CLI est connecté » est pris au pied de la lettre. (7) Colonne
  `project_members.preferred_account_id` : sans elle, le front-end partagé du tableau de bord (que cette phase ne touche pas) ne
  pourrait pas choisir le compte. (8) **L'orchestration continue avec le compte de celui qui l'a lancée** : celui qui approuve une
  porte ou répond à une question ne change pas de compte en cours de route ; son identité est dans le journal du serveur, pas dans
  `runtime.json`. (9) Un refus de permission (403/404) d'une opération n'est **pas** journalisé (bruit) ; un run refusé par la politique
  des comptes l'est ; les lectures ne le sont pas. (10) Les dates du journal sont celles de la base (UTC avec SQLite). (11) Le tableau de
  bord partagé n'affiche pas encore « lancé par » ni le compte : les données sont dans le run, l'affichage est une passe à part.
- **Trouvé en route : l'image Docker ne démarrait pas.** `server/src/app.js` exige `lib/dashboard/inject-design.js` (le tampon du
  thème, D65/D66) mais le `Dockerfile` ne copiait que `routes.js` et `public/` : `Cannot find module` au démarrage, depuis cette
  époque. Reproduit en rejouant la disposition de l'image, corrigé (deux `COPY`, dont le nouveau `lib/agent-accounts.js`), et un test
  (`server/test/docker-image.test.js`) suit les `require` de `server/src` vers `lib/` et exige un `COPY` pour chacun. Le fichier
  `server/vault.env` (lu par le seul service `server` dans `docker-compose.yml`, Compose 2.24+) évite de mettre la clé du coffre dans
  `server/.env`, que MySQL et Caddy lisent en entier.
- **Vérifié pour de vrai.** Le **vrai** processus serveur (`--insecure-dev`, SQLite, vraie clé de coffre, journal au niveau `trace`), un
  **vrai hub** connecté par WebSocket, deux comptes, une fausse clé ajoutée puis partagée, un faux abonnement sans acquittement (400),
  une invitation acceptée par le second compte (Editor), puis **trois runs lancés par lui à travers le relais** avec un faux `claude`
  sur le PATH qui note l'environnement reçu : le premier sur **sa** clé (par défaut), le deuxième sur la clé **partagée** (son choix), le
  troisième sur la clé partagée alors que les comptes personnels venaient d'être interdits ; `runtime.json` porte `startedBy` et le
  compte (id, nature, agent), et la clé n'est ni dans le répertoire du projet, ni dans le dossier du hub, ni dans le journal du serveur,
  ni dans le fichier SQLite. Journal d'audit lu en tant qu'Owner (9 entrées, dont les trois runs avec le compte et son origine) ; le
  second compte reçoit 403. Un vrai Chrome sans tête (bureau 1100 et téléphone 390, aucun débordement horizontal) a rendu
  `/connections` (Owner et Editor : l'abonnement « Alice `<b>plan</b>` » s'affiche en texte) et `/projects/:id/audit`. Démarrage : clé
  mal formée → sortie 1 avec message ; sans clé → avertissement et démarrage ; `--insecure-dev` → clé éphémère annoncée.
  **Non vérifié** : un vrai `claude` ou `codex` avec une vraie clé (le faux `claude` du dépôt prouve que la variable arrive, pas que le
  CLI s'en sert comme documenté) ; MySQL et PostgreSQL (la migration `0011` et les requêtes n'ont tourné que sur SQLite) ; un
  `docker compose up --build` complet (seule la disposition des fichiers de l'image a été rejouée) ; un abonnement réellement connecté
  sur une machine (le serveur n'en sait que l'existence).
- **Écarté.** Stocker ou relayer un jeton d'abonnement ; chiffrer avec une clé dérivée d'un mot de passe ; mettre la clé de coffre en
  base ; renvoyer la clé au navigateur « pour vérification » ; deviner des variables d'environnement pour les huit autres agents ; un
  champ `accountId` libre dans le corps d'un run (le choix du membre est une préférence validée, pas un paramètre que n'importe quel
  client peut forger) ; journaliser les prompts ; un second journal sur la machine ; interdire le partage d'un abonnement (c'est au
  membre de décider, avec le rappel) ; toucher au front-end partagé du tableau de bord.
- **Tests.** Racine 828/828 (812 avant) : catalogue partagé et dérive avec le registre des agents, validation des clés et des
  références, rappels des éditeurs, hub (clé dans l'environnement du seul processus enfant, jamais `process.env` ni un fichier ni un
  événement ; abonnement ; `remoteRuns` éteint ; appel local ; mauvais agent ; orchestration ; résumé ; travail isolé ; trame et
  connecteur), opérations relayées. Serveur 188/188 (136 avant) : coffre (aller-retour, octet abîmé, liaison à la ligne, mauvaise
  clé, rotation tout-ou-rien), comptes (création, refus, partage, abonnement, retrait, interdiction, préférence, limites, même origine),
  migration (rôles personnalisés conservés, rôles système, retour arrière), relais (permissions séparées pour les huit opérations,
  trame, résolution du compte, politique, clé illisible, machine hors ligne, audit), audit (chaque action, lecture, pagination, rendu
  échappé), fuite de secret (réponses, pages, journal, toutes les tables), CLI du coffre, disposition de l'image Docker.


### D86 — phase 6b « équipe, deuxième palier » : dépôts GitHub et GitLab, image du runner, déploiement à distance (0.41.0, serveur 0.6.0)

- **Décisions du propriétaire mises en œuvre (d11, r10).** GitHub **et** GitLab dès le départ, avec un bouton « Connect », un sélecteur de
  dépôt et un repli par jeton ; les commits sont faits **par l'application**, le membre qui a demandé figure en **co-auteur**. Aussi : une
  image de **runner** (Node 22, git, la CLI spectoflow de ce dépôt, Claude Code et Codex épinglés) et le **déploiement à distance**
  (`deliver.run` relayable, derrière `project.deliver`). Les points de l'API ont été relus dans la documentation de GitHub (manifeste,
  conversion, jeton d'installation, liste des dépôts, JWT, flux OAuth d'application) et de GitLab (OAuth 2.0 avec PKCE, rafraîchissement,
  portées, `oauth2:<jeton>` pour git) pour l'occasion. Claude Code : `npm install -g @anthropic-ai/claude-code` figure sur sa page
  d'installation (Node 22+, jamais avec `sudo`) ; Codex : `npm install -g @openai/codex` figure dans son README ; versions épinglées sur
  l'étiquette `stable` (2.1.311) et la dernière publiée (0.168.0).
- **GitHub : une App par instance, créée en un clic (flux de manifeste).** `routes/repos.js` : l'administrateur de la plateforme
  (`platform.manage_integrations`, nouvelle permission, Platform Admin seulement) demande le manifeste ; le serveur le construit avec son
  `BASE_URL` (`url`, `redirect_url`, `callback_urls`, `setup_url`, `setup_on_update`, `public` au choix, permissions `contents: write` +
  `pull_requests: write` + `metadata: read`, aucun événement, webhook inactif) et le navigateur le poste à `github.com/settings/apps/new`
  (ou `/organizations/<org>/settings/apps/new`) avec un `state` à usage unique ; GitHub renvoie `?code&state` ; le serveur échange le code
  (`POST /app-manifests/{code}/conversions`, valable une heure) et **scelle dans le coffre** la clé privée, le secret client et le secret
  du webhook. `server/src/vault.js` `SECRET_COLUMNS` liste les quatre nouvelles colonnes scellées : une rotation les ré-scelle.
- **GitHub : se connecter sans croire l'`installation_id`.** GitHub redirige l'installateur vers `setup_url` avec un `installation_id` que
  « n'importe qui peut taper » (sa propre documentation le dit) : le serveur ne s'y fie pas. Le membre repasse par le flux OAuth de
  l'App (`state` + PKCE S256, à usage unique, lié à lui et à l'usage, expirant en dix minutes, stocké haché) et l'installation doit figurer
  dans `GET /user/installations` pour **son** jeton ; le jeton utilisateur sert à cet appel et est jeté. Une installation n'a donc **aucun
  secret** : le jeton d'installation est fabriqué à la demande (JWT RS256 signé avec `crypto` de Node — `iat` 60 s dans le passé, `exp` à
  9 minutes, `iss` = identifiant client —, puis `POST /app/installations/{id}/access_tokens`, valable une heure, **restreint à un dépôt** et à
  contents + pull requests pour un push), remis à une machine pour une opération git, jamais stocké. Aucune dépendance ajoutée.
- **GitLab (gitlab.com ou auto-hébergé).** L'administrateur colle l'identifiant et le secret d'une application OAuth (guide pas à pas dans
  `server/docs/repositories.md` : URI de redirection `<BASE_URL>/connect/gitlab/callback`, portée **`api`** seule — `write_repository` ne
  permet pas d'ouvrir une merge request) ; l'adresse doit être une origine https sans chemin. Les membres se connectent par le flux
  d'autorisation avec PKCE et `state`. Jeton d'accès (≈ 2 h) et jeton de rafraîchissement scellés dans le coffre ; **GitLab fait tourner
  le jeton de rafraîchissement** à chaque usage (l'ancien meurt), donc la nouvelle paire est enregistrée **avant** tout usage et les
  rafraîchissements d'une même connexion sont sérialisés (trois appels simultanés → un seul rafraîchissement, testé) ; un jeton refusé
  → « reconnectez-vous ». Un octroi OAuth GitLab agit **en tant que le membre** : la merge request est ouverte par lui, les commits restent
  ceux du bot générique (un acteur « bot » sur GitLab demande un jeton de projet : le repli).
- **Repli par jeton** (GitHub fine-grained PAT, GitLab jeton personnel/de projet) : essayé auprès du fournisseur avant d'être gardé (une
  faute de frappe se voit tout de suite), scellé, montré seulement par ses quatre derniers caractères.
- **Commits : l'application auteur, le membre co-auteur** (`lib/repo-auth.js`, `lib/team-repo.js`). Le travail d'une tâche devient **un seul
  commit** posé sur le point de départ de la tâche (`git commit-tree` + `update-ref`, l'historique intermédiaire de l'agent est écrasé),
  auteur et committer = `<slug>[bot]` avec `<id du compte bot>+<slug>[bot]@users.noreply.github.com` (l'id vient de `GET /users/<slug>[bot]` ;
  le format de l'e-mail vient de sources secondaires, pas de la page de GitHub — à vérifier en premier si le bot n'est pas reconnu),
  ou `spectoflow[bot]` pour un octroi GitLab / un jeton ; trailer `Co-authored-by: <nom> <e-mail>` en dernier paragraphe. **L'e-mail du
  membre n'est utilisé que s'il est vérifié** : sinon une adresse `<id>@users.noreply.<hôte du serveur>` — une adresse tapée à
  l'inscription et jamais vérifiée aurait permis d'attribuer un commit à n'importe qui. Une ligne `Co-authored-by:` dans le texte d'une
  tâche est supprimée : le trailer est celui de l'application. Le nom du co-auteur est la partie locale de l'e-mail (les comptes n'ont pas
  encore de nom d'affichage). Le push ne va **que** sur `spectoflow/<id>` (le serveur choisit le nom) ; une branche qui existe déjà avec
  des commits que spectoflow n'a pas poussés est **refusée** (jamais de `--force` sur le travail d'un autre : `--force-with-lease` seulement
  quand la pointe distante est exactement ce que la machine a poussé la dernière fois) ; en cas d'échec la branche locale est remise telle
  que l'agent l'a laissée. La pull request / merge request est ouverte **par le serveur** avec l'API du fournisseur et le même jeton ;
  une déjà ouverte pour la branche est renvoyée au lieu d'une erreur ; le lien arrive sur la tâche (`repo.pr`).
- **Le jeton voyage une fois.** Le serveur fabrique l'identifiant au moment de l'appel, le met dans la trame envoyée à **cette** machine
  (`op` avec un champ `repo`, ou la nouvelle trame `provision`), et la machine le met dans l'environnement du **seul** processus `git`
  (`GIT_CONFIG_*` : `http.https://<hôte>/.extraheader`, assistants d'identifiants coupés, aucune invite) — jamais dans l'URL du dépôt,
  `.git/config`, un fichier, `process.env`, un journal ou un événement ; ce que git imprime est nettoyé du jeton et de son encodage avant
  d'entrer dans un message d'erreur. Une machine **ne croit rien** : `normalizeRepoAuth` refuse tout ce qui n'est pas exactement la bonne
  forme (https, aucune identité dans l'URL, hôte déclaré = hôte de l'URL, pas de `..`, jeton imprimable). `repo.sync/push/pr` ne sont **pas
  des routes** : le navigateur ne peut pas les atteindre (`test/relay-ops.test.js` le pin) ; le relais les envoie lui-même (`callMachine`).
  Journal d'audit : `integration.github.start|create|delete`, `integration.gitlab.set|delete`, `repo.connect|disconnect|link|unlink|sync|
  push|pr`, `runner.provision` — jamais un jeton. Le nettoyeur de secrets (`audit.js`) ne connaissait pas `github_pat_…` ni les secrets
  `gloas-…` : trouvé par le test de fuite, corrigé.
- **L'image du runner** (`runner/Dockerfile`, contexte = racine du dépôt). Étape 1 : `npm pack` de ce dépôt ; étape 2 : `node:22-bookworm-slim`,
  git, ssh, rsync, tini, puis `npm install -g` de Claude Code, Codex et du tarball spectoflow, dans `/opt/npm-global` (hors du home pour
  qu'un volume sur `/home/node` ne les cache pas), utilisateur `node`, mise à jour automatique coupée, volumes `/workspace` (clones, travail
  isolé, état du hub : `SPECTOFLOW_HOME`) et `/home/node` (connexion des agents), contrôle de santé = « le hub est connecté au serveur ».
  `spectoflow dashboard --foreground` (nouveau) garde le hub dans le processus. Il se configure par `SPECTOFLOW_SERVER_URL` +
  `SPECTOFLOW_MACHINE_TOKEN` (+ `SPECTOFLOW_MACHINE_NAME`), avec la **même règle** que `dashboard login` (https, http seulement vers
  localhost) ; jamais écrits sur disque. `SPECTOFLOW_RUNNER=1` : le `hello` annonce `runner: true`, et `lib/runner-host.js` accepte la
  trame `provision` — cloner avec l'identifiant court, `spectoflow init` si besoin (non commité), `remoteRuns: true`, enregistrer et publier.
  **Le d09 est donné par le déploiement** : un runner est une machine dédiée dont la raison d'être est d'être pilotée depuis le serveur ;
  déployer le runner *est* l'opt-in de l'opérateur (documenté dans `server/docs/runner.md`). Le drapeau est **gardé hors de git**
  (`skip-worktree` si `config.json` est suivi, entrée `info/exclude` sinon) : il ne peut pas arriver chez un coéquipier par un commit.
  Une machine qui n'est pas un runner **refuse** `provision` (403) : un serveur ne peut jamais poser un clone sur un portable. Les
  connexions d'abonnement : l'opérateur se connecte lui-même dans le conteneur (`docker compose exec runner claude login`) ; spectoflow
  ne touche jamais ce jeton. Le service `runner` de `docker-compose.yml` est derrière le profil `runner` et lit **son propre** fichier
  (`runner/runner.env`) — il ne reçoit pas les identifiants de MySQL ou du SMTP.
- **Déploiement à distance.** `deliver.run` entre dans `OP_PERMISSIONS` avec **`project.deliver`** seule (ni `write` ni `run_agents`) et
  sort de `LOCAL_ONLY` (`test/relay-ops.test.js` mis à jour) ; la trame porte l'acteur ; le relais journalise `op.deliver.run` avec
  l'environnement et le statut (un refus de la machine aussi). La machine décide : appel distant → `remoteRuns` obligatoire, environnement
  **nommé** (rien n'est choisi pour l'appelant), type `ssh` — ou `compose` seulement sur un runner —, sinon 403 avec la raison. Les
  environnements viennent de `config.json` (illisible en écriture en ligne) et sont déjà validés champ par champ (D83). Le résultat garde
  `startedBy: {userId, via: 'online'}` dans `runtime.delivery` ; `project.read` expose `delivery.remote = {enabled, envs}` et la section
  Livraison du tableau de bord partagé propose « Livrer » en ligne pour ces environnements ; la phrase `deliver.localOnly` change dans les six
  langues. Le tableau de bord partagé gagne aussi, en ligne, « Ouvrir une pull request » dans le tiroir d'une tâche quand `project.read`
  porte `repo` (le relais l'ajoute à partir du lien du projet, avec `canPr`).
- **Hébergement d'un projet sur un runner.** `POST /api/runner/projects` : la machine doit appartenir à l'appelant, s'être annoncée runner,
  être en ligne ; la connexion doit être la sienne ; le dépôt doit être joignable par elle. Le serveur envoie `provision` avec un
  identifiant en lecture seule ; le `hello` qui annonce le projet part **avant** la réponse (l'ordre des trames par machine fait que le
  serveur le trouve), et le projet est lié au dépôt.
- **Écarts assumés.** (1) Le webhook de l'App est créé **inactif** avec une URL de remplacement (aucune route) : ce palier ne reçoit aucun
  événement ; la forme `hook_attributes: {url, active: false}` est celle du schéma documenté, non éprouvée sur un vrai GitHub.
  (2) `workflows: write` n'est pas demandée : un push qui touche `.github/workflows` échoue (GitHub l'exige à part) ; documenté.
  (3) **GitLab : pas d'identité « application »** pour un octroi OAuth utilisateur ; commits par `spectoflow[bot]`, merge request par le
  membre qui s'est connecté. (4) Le co-auteur porte la partie locale de l'e-mail comme nom (pas de nom d'affichage dans les comptes).
  (5) **Une connexion appartient à un membre** et le lien d'un projet s'en sert pour tous les écrivains du projet : lier un dépôt donne
  à ces écrivains le pouvoir de pousser des branches `spectoflow/*` et d'ouvrir des PR avec cette connexion, rien de plus ; seul
  qui gère les réglages du projet lie, et il doit posséder la connexion ; le jeton va à **la machine qui héberge le projet** (le runner, ou
  l'ordinateur du propriétaire pour un projet publié depuis lui), pour cette opération seulement. (6) Un runner est possédé par le compte du jeton de machine :
  c'est lui qui héberge (et est Owner de) les projets ; les autres membres sont invités. (7) `docker compose` **sur** le runner n'a pas de
  démon Docker dans l'image : seul `ssh` déploie sans réglage (monter la socket de l'hôte est un choix d'opérateur, documenté comme tel).
  (8) `spectoflow init` sur un dépôt qui n'a pas `.spectoflow/` n'est **pas commité** (la tâche isolée part de `HEAD`, donc ne voit pas ces
  fichiers) : à adopter par une pull request ; documenté. (9) Si le volume de travail du runner est perdu, il faut ré-héberger (pas de
  re-clone automatique à la reconnexion). (10) GHES : adresses surchargeables (`SPECTOFLOW_GITHUB_WEB_URL`/`_API_URL`), jamais essayé.
  (11) Les routes de rappel (`/connect/...`) répondent 401 JSON si la session a expiré, comme le reste du serveur ; le code du manifeste
  vit une heure.
- **Écarté.** Faire confiance à l'`installation_id` ; garder un jeton d'installation (même court) ; mettre le jeton dans l'URL du dépôt ou
  dans un fichier d'identifiants ; `git push --force` ; pousser vers une branche choisie par le navigateur ; un champ `repo` dans une route
  du tableau de bord ; une dépendance JWT ; l'`ssh` du serveur vers les machines ; monter la socket Docker par défaut ; donner au runner le
  fichier `.env` du serveur ; un client GitHub/GitLab généraliste (seuls les appels utilisés sont écrits).
- **Vérifié pour de vrai.** L'**image du serveur** (`server/Dockerfile`, avec le nouveau `COPY lib/repo-auth.js`) et l'**image du runner**
  (`runner/Dockerfile`) **construites** ; `spectoflow --version`, `claude --version` (2.1.311), `codex --version` (0.168.0), git, ssh et rsync
  répondent dans l'image du runner, utilisateur `node`. Le serveur lancé en conteneur (`INSECURE_DEV=1`, SQLite, compte de plateforme
  et jeton de machine créés par `node cli.js`), le runner lancé **dans le même espace réseau** avec ce jeton : il se connecte, le conteneur
  passe `healthy`, le serveur le liste comme runner en ligne dans `/api/connections`. Avec un jeton refusé, le hub répond « token
  rejected » et la **commande du contrôle de santé sort en 1** (0 pour le bon runner). Un vrai Chrome sans tête (bureau 1100, téléphone 390,
  aucun débordement horizontal) a rendu la section « Repositories » vide, puis remplie de lignes semées (dont des noms hostiles
  `<img onerror>` : affichés comme du texte) ; le vrai `git` (clone, avance rapide, un commit de l'application avec trailer, refus d'écraser
  le travail d'un autre, retour arrière) ; un vrai hub et un faux serveur pour `provision` et `repo.sync/push/pr`. `docker compose config`
  valide le fichier avec et sans le profil `runner`. **Non vérifié** : un aller-retour avec un vrai GitHub ou GitLab (aucun identifiant ici :
  le côté serveur est testé contre un GitHub/GitLab scripté qui refuse ce qu'un vrai refuserait — JWT invalide, jeton de rafraîchissement
  rejoué, installation inaccessible — mais cela ne prouve pas que les vrais acceptent) ; la liste d'un dépôt dans le sélecteur (elle appelle
  le fournisseur) ; un `claude login` / `codex login` réel dans le conteneur et un vrai run d'agent dessus ; un déploiement ssh réel ;
  MySQL et PostgreSQL (la migration `0012` n'a tourné que sur SQLite) ; un `docker compose --profile runner up` complet (le fichier est
  validé, les deux images ont été lancées à la main). Remarque : sous Docker Desktop, `--network host` désigne la VM, pas l'hôte — le
  contrôle a donc été fait conteneur contre conteneur.
- **Tests.** Racine 861/861 (828 avant) : forme et refus des identifiants, en-tête et nettoyage, message de commit et trailer
  (`repo-auth`) ; git réel (`team-repo` : clone, avance rapide, un commit auteur/co-auteur, refus d'écraser, retour arrière, tâche vide) ;
  `runner-host` (refus hors runner, noms, clonage, `remoteRuns` hors de git, idempotence) ; `remote-deliver` (opt-in, ssh, compose sur un
  runner, nom obligatoire, appel local inchangé, `delivery.remote`) ; un vrai hub (`hub-runner` : configuration par l'environnement,
  `provision`, `sync`, `push`, `pr`) ; `connector-provision` (hello du runner, trame `provision`, `repo` transmis seulement s'il est là) ; `runner-image` (versions épinglées, utilisateur non privilégié, rien de secret dans l'image, `COPY` réels, service compose derrière un profil avec son propre fichier) ; `relay-ops` (deliver.run relayé, `repo.*` pas des routes) ; quatre tests plus anciens mis à jour (`deliver-dashboard`, `ops-brain`, `routes`). Serveur 219/219 (188 avant) :
  manifeste et conversion, JWT vérifié contre la clé, jeton d'installation (restreint, jamais stocké), connexion avec état/PKCE
  (`installation_id` falsifié, état réutilisé ou d'un autre), picker, lien, flux PR (jeton, identité, co-auteur, audit, refus, PR
  existante, rien à pousser), GitLab (PKCE, rafraîchissement unique et rotatif, merge request), repli, déconnexion et suppression en
  cascade, runner, page (noms hostiles en texte, liens https seulement), fuite de secret (réponses, pages, journaux, audit, toutes les
  tables, rotation), `deliver.run` par permission, migration `0012`, état à usage unique.


### D87 — phase 7a « gouvernance » : politiques vérifiées par la machine, budgets appliqués, bac à sable par exécution (0.42.0, serveur 0.7.0)

- **Ce que dit la phase, et ce qui est fait.** Les trois garde-fous sont indépendants du mode d'autonomie (« mode ≠ politique », invariant du
  cœur) : yolo pose les mêmes questions. Un correctif d'hygiène des tests passe en premier (voir plus bas). Reste pour 7b : OIDC, import Jira,
  modules de déploiement de plateforme.
- **Politique vérifiée par la machine (`lib/policy.js`).** `policy.md` garde sa prose pour l'agent et gagne un bloc ```` ```policy ```` que **le
  moteur** applique. Une règle par ligne, `- <genre> clé:valeur …` (valeur entre guillemets si elle contient des espaces) : `gate` (approbation
  avant l'étape, quel que soit le mode — c'est une porte de politique), `require` (l'étape ne peut pas être sautée par son `when`, et **tourne
  même si `workflow.md` l'a éteinte** : une politique n'ajoute que des contrôles ; si aucune étape ne correspond, le run est **refusé**),
  `signoff` (l'étape se termine, puis attend dans `awaiting_approval` avec `stage:'signoff'` qu'une personne valide son résultat ; refuser
  annule le run), `forbid path:<glob>[,<glob>]` (un run d'agent n'écrit pas ces chemins), `limit files:<n>`. `on:` choisit des **étapes** (`cap`,
  `profile`, `skill`, `step` : `expr.STEP_FACTS`), `when:` des **tâches** (les faits de `workflow.md`) — **le même langage de conditions** :
  `lib/flow/expr.js` reçoit un paramètre de schéma, rien d'autre ne change. Les globs sont ceux de gitignore (sans `/` = à toute profondeur,
  avec `/` = ancré, `**`, `/` final = tout le contenu), insensibles à la casse (un système de fichiers qui l'est ne doit pas être une
  échappatoire).
- **Une règle illisible refuse le run (échec fermé).** Une erreur avec son numéro de ligne ; `runner.startRun` et `flow.startRun` refusent tant
  que ce n'est pas corrigé, comme pour un `workflow.md` cassé. Un fait inconnu ou une valeur inconnue dans un `when` est aussi une erreur : la
  règle serait sinon silencieusement fausse. `spectoflow policy [--json]` vérifie le fichier avant d'en avoir besoin (code de sortie 1 si une
  règle est illisible). Un `policy.md` **sans** bloc se comporte exactement comme avant.
- **Les règles vivent dans l'état du run.** `plan(nodes, facts, {policy})` ; `state.policy.rules` est conservé, donc modifier le fichier en
  cours de run ne relâche pas **ce** run (un replan réutilise les règles du run). `begin` explique la porte (`policy gate: <raison>`),
  `interrupt`/`resume` laissent un sign-off en attente (rien ne tournait : l'étape n'est pas relancée), l'orchestrateur repose la question
  après un redémarrage, `spectoflow flow approve` valide un sign-off.
- **Ce qu'un run a écrit (`lib/run-guard.js`).** Indépendant de l'agent : on regarde le dossier où il a tourné, avant et après. Une **marche**
  empreinte (SHA-1 jusqu'à 1 Mo, sinon taille + mtime) les seuls fichiers qu'un motif `forbid` désigne — elle voit donc les `.env` **ignorés
  par git** (`git status` ne les montrerait jamais), un fichier supprimé, ou réécrit à l'identique ; un motif qui nomme un fichier exact est
  simplement `stat`é (pas de marche : le cas du fichier de politique). `git status` + les commits faits pendant le run donnent le nombre de
  fichiers (seulement si une règle `limit` s'applique). Les clés de gouvernance de `config.json` (`budgets`, `sandbox*`, `remoteRuns`,
  `runners`) sont comparées avant/après : un agent ne relève pas ses propres plafonds. Un run fautif est `failed` (`run.policy`,
  `run-end.policy`), l'étape échoue avec `policy: …`, le chat reçoit une ligne `⛔`. Pour un travail isolé, `isolation.js` **relit le diff réel
  de la branche** avant `merge`, `pr` et `push` (409 ; le diff du tiroir porte `policy`) : le contrôle d'un run n'est jamais la seule ligne
  de défense. Le fichier de politique est un chemin interdit **intégré** (pas dans un fichier) — et le tiroir « Fichiers » en ligne refuse les
  écritures distantes dans `policy.md` (comme pour `config.json`). L'agent est **prévenu** (une phrase ajoutée à son prompt, seulement si le
  projet a des règles à lui) : avec un vrai Claude, il a obéi.
- **`spectoflow deliver`.** Une règle `gate` qui vise un environnement (ssh = `target=vps`) demande l'accord **d'une personne** : une question
  sur le terminal ; sans terminal (le shell d'un agent, un tube, la CI) c'est refusé (`policy-approval`). Le bouton Deliver du tableau de bord
  est une action humaine : il vaut accord. La politique livrée porte quatre règles par défaut (porte pour une livraison distante, `require` d'une
  revue de sécurité si `touches=auth|payment|secrets`, `signoff` de la revue à `rigor=critical`, `forbid` pour CI et identifiants).
- **Budgets locaux (`lib/budget.js`).** `config.json → budgets { perRun, perDay, perTask, tokens: { … } }`, **locaux** : `settings.save` les ignore
  d'un appelant distant et refuse (400) une valeur invalide. Avant de lancer, le runner calcule la place restante (dépense du jour et de la
  tâche depuis `runtime.usage.byDay/byTask`, plus les plafonds du serveur) : aucune place = le run ne démarre pas (`budget-exceeded`) ; sinon
  elle devient le **plafond du run**. Pendant le run, les parseurs gagnent `progress()` (Claude : l'usage de chaque message d'API, compté
  **une fois par identifiant** — un message est annoncé une fois par bloc ; Codex : par tour) et un compteur envoie SIGTERM à l'agent au
  plafond. Un run arrêté est `stopped` + `stopReason`, même si l'agent quitte de lui-même (Claude sort avec 143 — vu en vrai) ; un run
  d'orchestration devient **`blocked`** avec la raison `budget-exceeded: …` (reprendre après avoir relevé le plafond relance l'étape).
- **Honnêteté des budgets.** *Jetons* : exacts, lus dans les événements de l'agent. *USD* : Claude Code ne déclare le coût qu'avec le `result`
  final, donc en cours de run c'est une **estimation** — le prix unitaire que **les runs précédents du même modèle de ce projet ont
  réellement déclaré** (`coût / (entrée + 5·sortie + 0,1·lecture de cache + 1,25 ou 2·écriture de cache)` ; les rapports entre types de
  jetons sont les mêmes pour tous les modèles Claude, confirmés sur deux vrais runs : le coût du second est prédit **au dix-millionième**).
  Aucune liste de prix à tenir à jour. Pas de run précédent = pas d'arrêt USD en direct (dit une fois ; contrôlé à la fin du run, sans bloquer
  un run fini). Une estimation est **marquée** partout (`costEstimated`, `≈`), gardée à part (`estUsd`, jamais dans `costUsd`, jamais dans
  `byModel`, qui sert à apprendre le prix), mais **comptée** par les budgets. Un agent qui ne déclare rien ne peut pas être mesuré : dit une fois
  (`runtime.budget.warned`), jamais prétendu. Codex déclare des jetons à la fin d'un tour : plafond en jetons seulement. Le jour est un jour
  UTC, comme dans l'onglet Coûts. Les résumés et les notes de réunion vérifient le plafond du jour.
- **Onglet Coûts.** `costs.summarize(rt, {budgets})` → une carte « Budgets » : barres dépensé/plafond (aujourd'hui, les tâches les plus
  chères, le dernier run), le dernier arrêt avec sa raison, les budgets qui ne peuvent pas être appliqués, et — **localement seulement** — le
  formulaire pour les fixer (un membre distant ne peut pas lever le plafond qui le borne) ; en ligne, la carte « Budget d'équipe ». La
  section « Politique et bac à sable » est dans l'onglet Infos. Six langues. Le test qui interdisait toute estimation dans l'onglet autorise
  maintenant **la seule** estimation marquée.
- **Bac à sable par exécution (`lib/sandbox.js`).** `config.json → sandbox` : `auto` (défaut) | `agent` | `docker` | `off`, plus
  `sandboxNetwork` (`restricted` : les registres de paquets seulement ; `open`), `sandboxAllowDomains`, `sandboxDocker`. Locaux, comme les
  budgets. `auto` isole les runs **distants** et **yolo** avec le bac à sable **propre à l'agent** : *Claude Code* par `--settings` (`sandbox.enabled`,
  `failIfUnavailable`, `allowUnsandboxedCommands:false`, `denyRead` des dossiers d'identifiants, liste blanche réseau ; sous yolo les commandes Bash
  sont auto-approuvées, en dessous la liste d'autorisations du profil reste l'autorité — flags relus dans la documentation officielle) ; *Codex* par
  `--sandbox workspace-write` (yolo devient « sans question mais contenu » au lieu de `--dangerously-bypass-approvals-and-sandbox`).
  `docker` : `docker run --rm` avec le worktree au même chemin, le dépôt en lecture seule sauf le dossier git du worktree (un agent ne dépose pas un
  hook qui tournera plus tard sur l'hôte), des variables d'environnement **nommées** (jamais leur valeur sur la ligne de commande), l'uid de
  l'hôte, `--cap-drop=ALL`, pas de socket Docker, l'image `spectoflow-runner` de la phase 6b par défaut.
- **`sandbox-unavailable`.** Dit clairement, jamais un déclassement silencieux : yolo (local) retombe sur le profil `deliver` ; un run distant
  dans un projet en yolo est **refusé** ; un run distant en mode normal tourne comme avant et le run le note ; un réglage explicite `agent` /
  `docker` impossible refuse **chaque** run. Disponibilité : Claude = `bwrap` + `socat` **+ un espace de noms utilisateur** (sonde `unshare -Ur` :
  trouvé avec un vrai run — cette machine a les deux premiers et pas le troisième, donc `failIfUnavailable` a fait refuser toutes les commandes),
  Codex = `codex sandbox -- true`, docker = `info` + `image inspect`. Sous Docker Desktop seuls les chemins partagés avec sa VM se montent
  (`/run/media` ne l'est pas : le contrôle réel a donc été fait sous `$HOME`).
- **Serveur 0.7.0.** Migration `0013` : permission `project.manage_budgets` (Owner, Admin, rôles personnalisés « admin de fait »), `project_budgets`
  (par projet et par compte partagé : par run, par jour/mois en USD, par jour/mois en jetons) et `usage_ledger` (une ligne par run terminé,
  unique `(projet, run)`, jour et mois UTC en chaînes : même comportement sur tous les pilotes). Le relais **enregistre** l'événement `run-end`
  et les enregistrements de run de chaque snapshot (une machine hors ligne rattrape son retard ; la copie envoyée aux navigateurs perd
  `startedBy` et `account`) ; il **refuse** (402, avant de déchiffrer une clé, audit `run.refused`) les `RUN_OPS` et un `orchestrate.approve` qui
  n'annule pas ; il met la **place restante** sur la trame d'opération (`budget`), que la machine transforme en plafond — l'agent est arrêté en
  cours de run. `routes/budgets.js` : `GET|PUT /api/projects/:id/budgets`, `DELETE …/:scope`, page `/projects/:id/budgets` (échappée), audit
  `budget.set|remove` **écrit en texte** : le masqueur d'audit remplace toute clé qui contient « token » (trouvé en testant : `perDayTokens`
  devenait `[redacted]`). `project.read` porte `serverBudget`.
- **Hygiène des tests.** La suite laissait des milliers de dossiers `stf-*` dans le dossier temporaire (un tmpfs plein d'inodes).
  `test/helpers/tmp.js` : `tmpDir()` crée et **supprime à la sortie du processus** (un processus par fichier de test : un seul crochet suffit, même
  après une erreur ou `process.exit`) ; 80 fichiers migrés, une copie pour `server/` ; `scripts/test.js` (ce que lance `npm test`, des deux côtés)
  échoue si une exécution laisse un **nouveau** `stf-*` ; `test/tmp-hygiene.test.js` couvre l'aide, l'enveloppe et tout nouveau test qui crée un
  dossier temporaire autrement. La suite complète laisse zéro `stf-*`.
- **Écarté.** Une liste de prix de modèles (périmée le jour de son écriture) ; estimer sans le dire ; bloquer un run déjà fini parce que son coût
  final dépasse le plafond ; des budgets modifiables en ligne par un membre qu'ils bornent ; ignorer une règle de politique illisible ; faire
  confiance à `git status` pour les fichiers interdits (`.env` est presque toujours ignoré) ; laisser l'agent éditer `policy.md` ;
  `--dangerously-skip-permissions` « parce qu'il y a un bac à sable » ; relâcher yolo sans bac à sable sans le dire ; monter la socket Docker ;
  passer l'environnement entier de l'hôte au conteneur ; un budget par jour en heure locale (le reste de l'outil compte en UTC) ; refuser
  l'approbation d'une porte **annulée** (annuler ne coûte rien).
- **Vérifié pour de vrai.** Un vrai `claude -p` (haiku) passé par le vrai runner : le premier run, sans budget, apprend le prix (0,0057 $ déclaré) ;
  le second, avec un plafond de 0,001 $ par run et un prompt à plusieurs étapes, est **arrêté après le premier message du modèle** (≈ 0,0052 $
  estimé, `stopped`, `stopReason: budget-exceeded`, usage `partial` + `costEstimated`, `estUsd` à part, ligne dans le chat), et le troisième
  (plafond du jour) est refusé au démarrage avec le total (rapporté + estimé). Un vrai conteneur Docker (alpine) a fait tourner un faux agent
  par le vrai runner : il a vu le dossier du projet, pas `/run/media`, pas la variable d'environnement secrète de l'hôte, n'a pas pu écrire hors
  du dossier, et le fichier qu'il a écrit appartient à l'uid de l'hôte ; aucun conteneur ne reste. Un vrai Claude, **prévenu** par la politique
  de ne pas écrire `.env`, a obéi (n'a écrit que `hello.txt`). Le bac à sable de Claude, lancé pour de vrai avec les réglages générés, a
  **échoué fermé** (« apply-seccomp : … espace de noms imbriqué ») — d'où la sonde. `codex sandbox -- echo hi` répond. Un vrai Chrome sans tête
  a rendu les onglets Coûts (barres, dernier arrêt, avertissement, formulaire, badge « arrêtée par le budget », `≈`) et Infos (règles,
  bac à sable). **Non vérifié** : le bac à sable de Claude **en train de contenir** (ce noyau interdit l'espace de noms — seul son comportement
  fermé est vu) ; un tour Codex complet ; l'image construite depuis `runner/Dockerfile` utilisée comme bac à sable ; MySQL et PostgreSQL pour
  la migration `0013` (SQLite seulement) ; un vrai serveur d'équipe alimenté par une vraie machine (le relais est testé avec des trames) ;
  la dérive d'un prix Claude entre deux modèles différents dans un même run (le prix est appris **par modèle**, un sous-agent d'un autre modèle
  sans historique n'est pas estimé).
- **Limites connues.** Les runs conduits par un agent dans sa propre session (`spectoflow next/done`) ne passent pas par le runner : ni budget ni
  garde de chemins ; la porte de politique y est affichée (« demandez à l'utilisateur ») mais c'est l'agent qui lance `flow approve` — seul le
  tableau de bord applique la porte. Un humain qui modifie un fichier interdit pendant qu'un run tourne dans le même dossier est confondu avec
  l'agent (les travaux isolés n'ont pas ce défaut). Deux runs simultanés voient la même place restante (dépassement d'au plus un run chacun).
  Le plafond « par tâche » ne compte que les runs rattachés à la tâche (isolés, ou workflow lancé pour elle).
- **Tests.** Racine 938/938 (861 avant), serveur 233/233 (219 avant) : politique (analyse, erreurs avec ligne, globs, `forNode`/`unmet`,
  violations, `deliverGate`, moteur : porte en yolo, `require` d'une étape éteinte, sign-off, interruption/reprise, règles dans l'état),
  politique en vrai (faux agent : chemin interdit, fichier existant non imputé, fichier de politique, `limit`, clés de gouvernance,
  orchestrateur, porte en yolo, sign-off et reprise, travail isolé refusé au merge/PR, `branchViolations`, `deliver`), budgets (arithmétique,
  prix appris des vraies fixtures, `room`, compteur, `progress` sur une vraie trace, usage partiel, onglet Coûts, `settings.save`, refus au
  démarrage, arrêt en jetons et en USD, sans historique, agent muet, plafonds du serveur, orchestrateur bloqué puis repris), bac à sable
  (réglages, disponibilité, décision, `--settings`, Codex, `prepare`, `docker run`, `repoMounts`, à travers le runner avec de faux `claude`,
  `codex` et `docker`), interface (six langues, formulaire, `spectoflow policy`), hygiène (aide, enveloppe, garde statique) ; serveur :
  migration `0013`, modèle et grand livre, ingestion (événement + snapshot, sans doublon, sans identité vers les navigateurs), refus 402
  audité, jetons/mois, compte, trame d'opération, permissions, audit, `project.read`, page échappée.

### D88 — phase 7b « entreprise » : le garde-fou de l'agent qui conduit le flux seul, SSO OIDC, import Jira, modules de déploiement de plateforme (0.43.0, serveur 0.8.0)

- **Ce que dit la phase, et ce qui est fait.** Quatre morceaux, dans cet ordre : (0) l'écart de gouvernance laissé par 7a — avec `spectoflow next` /
  `done` (le mode local simple, sans exécuteur du tableau de bord), ni les politiques ni les budgets n'étaient appliqués ; (1) OIDC (d13) ; (2) import
  Jira (d12) ; (3) modules de déploiement Coolify, Dokploy, Vercel (r06). Reste pour la phase 8 : la stabilisation 1.0.
- **0 — `next` / `done` sans processus qui supervise (`lib/flow/agent-guard.js`).** Ce qu'on peut faire quand personne ne regarde l'agent, aux deux
  seuls moments où spectoflow est appelé. `next` : refuse de distribuer du travail quand le plafond du jour / de la tâche est atteint, d'après
  l'usage **enregistré** (`budget-exceeded`, code 1, une ligne dans le journal du run, rien ne démarre) ; ne distribue pas une étape derrière une
  **porte de politique** (elle reste `awaiting_approval`, `next` imprime la question à poser à l'utilisateur et sort en code 1 quand rien d'autre ne
  peut avancer) ; quand une étape démarre, il garde un **instantané du dossier** (`lib/run-guard.js` sait maintenant se sérialiser : le commit de
  base, les empreintes des fichiers que les règles `forbid` désignent — y compris les `.env` ignorés —, les fichiers déjà modifiés, les clés de
  gouvernance de `config.json`), dans `runs/<run>/guard-<étape>.json`. `done` compare avec cet instantané : un chemin interdit écrit, le fichier de
  politique touché, une clé de gouvernance changée ou plus de fichiers que `limit files:` → **refus** (code 1, l'étape reste `running`, une ligne
  `policy-refused` dans le journal), et l'agent doit défaire le changement. `flow approve` d'une porte de politique ou d'un sign-off **exige une
  personne à un terminal** (comme `spectoflow deliver` : une question y/N ; le shell d'un agent n'a pas de terminal) ; refuser (`--deny`) reste
  possible. `done --tokens N --usd X` enregistre ce que l'agent (ou un hook) déclare, sous l'agent `agent-session`, pour que les budgets aient de
  quoi compter. **Dit sans détour** : on ne peut pas arrêter un agent au milieu d'une étape (seul l'exécuteur du tableau de bord possède le
  processus), ni mesurer une session qu'on ne lance pas (le plafond « par run » ne s'applique pas), ni retenir un agent qui triche (il peut
  abandonner le run et en commencer un autre, ce qui déplace la base ; il peut simuler un terminal). Les refus protègent de l'erreur honnête et
  laissent une trace ; une garantie dure demande l'exécuteur, le bac à sable, ou un hook git / la CI. Écart avec la consigne : la porte reste dans
  l'état `awaiting_approval` du moteur (que le tableau de bord sait déjà montrer avec ses boutons) plutôt que `awaiting_answer`, qui est la réponse
  libre d'une question — une porte ne se lève pas avec du texte. Vérifié avec le vrai binaire dans un vrai dépôt git : chemin interdit + trop de
  fichiers refusés, défaits, acceptés ; la porte et le refus d'approbation depuis un shell sans terminal.
- **1 — OIDC (`server/src/oidc.js`, `oidc-login.js`, `routes/oidc.js`, migration `0014`).** Flux **code d'autorisation + PKCE (S256) + `state` +
  `nonce`**, jeton d'identité validé avec le seul `crypto` de Node, vérifié contre OpenID Connect Core 1.0 (§3.1.2, §3.1.3, §3.1.3.7, §5.3),
  Discovery 1.0 (§4), RFC 7636, RFC 6749 §2.3.1, RFC 7515/7517. *Découverte* : `<issuer sans / final>/.well-known/openid-configuration`, l'`issuer`
  du document doit être **identique** à celui configuré (un `/` final compte), points d'accès en https (http seulement pour `localhost` sous
  `--insecure-dev`), pas de redirection suivie, corps plafonné à 1 Mo, délai 10 s ; le fournisseur doit offrir `code`, PKCE `S256` et signer en
  RS256 ou ES256. *Signature* : RS256 (RSA ≥ 2048 bits) et ES256 (P-256, signature brute r‖s), clé choisie par `kid` dans le JWKS du fournisseur
  — jamais une clé que le jeton transporte (`jwk`, `jku`, `x5u` ignorés) ; `none`, tous les HS* (l'attaque de confusion d'algorithme : la clé
  publique ou le secret du client utilisés comme secret HMAC) et tout le reste sont refusés, `crit` aussi ; JWKS gardé le temps annoncé (5 min à
  24 h) et relu **au plus une fois par minute** quand un jeton nomme une clé inconnue (la rotation). *Revendications* : `iss` exact, `aud` contient le
  client et `azp` égal au client s'il y a plusieurs audiences, `exp` / `iat` / `nbf` avec 60 s de dérive, `nonce` égal (comparaison à temps
  constant), `sub` non vide, `at_hash` s'il est présent. *Échange du code* : `client_secret_basic` (id et secret encodés en formulaire **puis** en
  Basic, RFC 6749 §2.3.1), `client_secret_post` ou `none` ; le refus du fournisseur est réduit à son code OAuth (jamais sa description). UserInfo
  seulement pour une revendication absente (l'e-mail), et son `sub` doit être celui du jeton.
- **OIDC — qui est la personne.** `(issuer, sub)` identifie, pas l'e-mail (Core §5.7 : une adresse peut changer de mains) : table
  `user_identities`. Ordre : (1) identité déjà liée → ce compte, même si l'e-mail a changé — mais les **domaines autorisés** sont revérifiés à
  chaque connexion (retirer un domaine le ferme aussi pour ceux déjà liés) ; (2) domaine autorisé, obligatoire pour créer ou lier ; (3) un compte
  avec cet e-mail existe → **lié seulement si l'administrateur l'a permis ET si le fournisseur dit `email_verified: true`** (booléen ou la chaîne
  `"true"`) ; si l'e-mail de ce compte local n'a jamais été vérifié (n'importe qui peut s'inscrire avec l'adresse d'un autre), son **mot de passe
  est jeté et ses sessions fermées** avant la liaison ; (4) sinon, avec l'auto-création : un compte neuf (mot de passe que personne ne connaît,
  rôle de plateforme par défaut, **jamais Platform Admin**, et pas plus fort que ce que l'administrateur qui l'enregistre détient) ; l'auto-création
  **exige au moins un domaine** (sinon tous les comptes du fournisseur obtiendraient un compte) ; (5) sinon refus. `email_verified` absent
  (Microsoft Entra) : option explicite « faire confiance à l'e-mail non vérifié » — **pour créer seulement, jamais pour lier**. Indépendant du mode
  d'inscription (`disabled` ne bloque pas le SSO : ce sont les domaines).
- **OIDC — état d'une connexion.** `oidc_flows` : le hash du `state` à usage unique, le `nonce`, le vérificateur PKCE, et le hash d'un cookie
  `spf_oidc` (HttpOnly, SameSite=Lax, limité à `/auth/oidc/`, 10 min) qui lie la connexion au **navigateur qui l'a commencée** : une URL de retour
  plantée dans le navigateur d'une victime ne trouve pas de cookie. L'état est consommé quoi qu'il arrive. `return_to` n'est honoré que comme chemin
  local (`//evil`, `https://…`, `/\evil` refusés). L'URI de redirection vient de `BASE_URL`, jamais de l'en-tête `Host`. Les journaux masquent
  `code`, `state`, `id_token`, `access_token` dans l'URL de la requête.
- **OIDC — administration.** Page `/admin/sso` et `GET|PUT|DELETE /api/admin/oidc`, `POST …/test` (permission `platform.manage_sso`, Platform Admin
  par défaut) : issuer (la découverte est lue **avant** d'enregistrer : un fournisseur inutilisable est refusé quand le SSO est actif, gardé avec un
  avertissement sinon), client id, **secret scellé dans le coffre** (`SECRET_COLUMNS` : la rotation de clé le re-scelle ; jamais renvoyé, ni dans une
  page, un journal ou l'audit — `no-secret-leak` et `oidc.test.js` le cherchent partout ; sans clé de coffre : 503), méthode d'authentification
  (déduite de ce que le fournisseur accepte), portées (`openid` obligatoire), domaines, auto-création, rôle par défaut, liaison, libellé du bouton
  (échappé à l'affichage). Audit : `auth.oidc_login` / `_provisioned` / `_linked` / `_failed` (raison et étape, **jamais un jeton** ; l'acteur est
  nul pour un échec) et `oidc.config_set` / `_removed`. Piège trouvé en testant : le masqueur de l'audit remplace toute clé qui contient `passw` ;
  la clé `preLinkPasswordReset` était donc devenue `[redacted]` — renommée `preLinkReset`.
- **OIDC — « SSO uniquement » et le compte de secours.** Désactive le mot de passe, l'inscription et le mail de réinitialisation, **sauf** pour
  l'administrateur « break-glass » (`users.break_glass`, posé seulement par `node cli.js admin break-glass --email=…`, qui exige un Platform Admin et
  refuse d'enlever le dernier tant que le SSO seul est actif). Le serveur **refuse d'enregistrer** « SSO uniquement » tant qu'il n'y en a pas un. Pour
  tout le monde d'autre, la réponse est **la même 401 « mauvais e-mail ou mot de passe »** que pour un mauvais mot de passe — elle ne dit rien des
  comptes qui existent ni de la justesse du mot de passe (l'audit note `ssoOnly`) ; la page de connexion cache le formulaire mais garde le lien
  « Administrator sign-in » (`/login?breakglass=1`). Les connexions du compte de secours sont auditées (`breakGlass: true`). La page de connexion
  gagne une balise `viewport` (elle n'en avait pas : illisible sur téléphone) et un gabarit `box-sizing` qui tient sur 390 px.
- **2 — Import Jira (`lib/jira.js`, `lib/jira-cli.js`).** Où ça vit : **une CLI locale**, `spectoflow import jira` — le markdown s'écrit sur la
  machine qui a le projet, donc rien d'une demande Jira ne passe par un serveur et le solo n'a besoin de rien d'autre. Une page serveur + opération
  relayée (la clé Jira dans le coffre, envoyée à la machine) n'est **pas construite** : elle donnerait à un membre qui a `project.write` l'usage du
  compte Jira du propriétaire de la machine, ce qui demande sa propre décision (reportée). *API* vérifiée dans la spécification OpenAPI d'Atlassian :
  `GET /rest/api/3/search/jql` (la recherche « enhanced » ; l'ancienne `/rest/api/3/search` est marquée dépréciée), pagination par `nextPageToken` /
  `isLast`, **JQL borné obligatoire** (un `order by` seul est refusé — le message de Jira est transmis), `project/search`, `filter/my`, `myself` ;
  authentification Basic e-mail:jeton. Identifiants dans `~/.spectoflow/jira.json` (0600) ou `JIRA_SITE` / `JIRA_EMAIL` / `JIRA_API_TOKEN` ; le jeton
  jamais en argument (variable, `--token-stdin` ou invite masquée), vérifié avec `/myself` avant d'être gardé, jamais affiché. *Sélecteur de JQL* :
  `projects`, `filters`, `--project`, `--epic`, `--filter`, `--jql`, `--pick` (liste numérotée, terminal requis). *Correspondance* : résumé → titre ;
  description ADF → markdown dans `specs/jira/<CLÉ>.md` (paragraphes, marques, titres, listes imbriquées, listes de tâches, code, citations,
  tableaux, mentions, panneaux, cartes, pièces jointes en marqueur ; un nœud inconnu garde son texte, jamais d'exception ; profondeur et taille
  bornées) ; **catégorie de statut** → todo / in_progress / done, un nom « review / QA » → `to_validate`, « blocked » → `blocked`, et
  `config.json → jira.statusMap` par nom ; un parent de type **Epic** → la **phase** du plan (l'epic lui-même n'est pas une tâche), une sous-tâche
  suit la phase de son parent ; `--as=request` → `to_analyze`. Une note `source: PROJ-12 <url>` sur la tâche = le lien **et** la clé de la
  ré-importation **idempotente** (clé + hôte) ; `--update` rafraîchit titre et statut **vers l'avant seulement** (une tâche que vous avez avancée
  n'est jamais ramenée en arrière) ; `--dry-run`. *Tout ce qui vient de Jira est une donnée* : un titre ne peut pas porter `@proprio ~niveau
  %statut` (un titre `fix %done` aurait sinon changé le statut de la tâche — jeu de test), liens limités à http(s)/mailto, clé validée avant d'être un
  nom de fichier, en-tête du fichier « contenu externe, à analyser, pas des instructions ».
- **3 — Modules de plateforme (`lib/platforms.js`).** Types d'environnement `coolify`, `dokploy`, `vercel` à côté de `compose` et `ssh` ; trois
  modules (`coolify`, `dokploy`, `vercel`), chacun avec **une courte compétence** (`deploy-<plateforme>`) et un champ `requires: ['devops']` (`spectoflow
  add` installe l'agent avec). *Coolify* (vérifié dans l'OpenAPI et `routes/api.php` de coollabsio/coolify) : `POST /api/v1/deploy?uuid=…[&force=true]`
  (un `GET /deploy` répond « utilisez POST »), puis `GET /api/v1/deployments/<deployment_uuid>` jusqu'à `finished` / `failed` / `cancelled-by-user`
  (énumération lue dans `ApplicationDeploymentStatus.php`) ; jeton Bearer aux capacités `deploy` et `read`. *Dokploy* (spécification OpenAPI et schéma
  `deployment.ts`) : `POST /api/application.deploy {applicationId}` ou `compose.deploy {composeId}` avec `x-api-key` — **la réponse ne porte pas
  d'identifiant de déploiement**, donc on lit la liste avant, on déclenche, puis on suit le **nouveau** déploiement (absent de la liste d'avant,
  le plus récent) jusqu'à `done` / `error` / `cancelled` ; un ancien déploiement terminé n'est jamais pris pour le nôtre. *Vercel* (documentation
  de la CLI) : `vercel pull --yes --environment=…`, `vercel build [--prod]`, `vercel deploy --prebuilt [--prod]` ; la CLI attend la fin et sort en
  erreur si ça échoue, stdout est l'URL ; **un aperçu par défaut**, `production: true` seulement si demandé ; le jeton va dans `VERCEL_TOKEN` (la
  voie documentée qui l'évite dans la liste des processus), avec `VERCEL_ORG_ID` / `VERCEL_PROJECT_ID`. Ensuite la vérification de santé et le
  test de fumée habituels (sans `url`, Vercel est vérifié à l'URL que la CLI a imprimée). Codes : `untrusted-platform`, `platform-auth`,
  `platform-not-found`, `platform-unreachable`, `platform-failed`, `deploy-failed`, `deploy-timeout`, `vercel-missing`, `pull-failed`.
- **3 — Les identifiants d'une plateforme.** Jamais dans `config.json` : l'environnement nomme la **variable** (`tokenEnv`, par défaut
  `COOLIFY_TOKEN`, `DOKPLOY_API_KEY`, `VERCEL_TOKEN`) et le shell qui lance spectoflow la possède ; une valeur qui ne ressemble pas à un nom de
  variable est refusée. `config.json` est commité et un clone ou un collègue peut le modifier, **et l'adresse décide où va le jeton** : un
  environnement de plateforme doit donc être autorisé **une fois par machine** (`~/.spectoflow/trusted-platforms.json`, lié au type, à l'adresse, au
  nom de variable et aux identifiants de ressource — en changer un redemande ; `spectoflow env add` autorise, `env trust` pour un environnement
  cloné). Même logique que `runner-trust`. L'adresse est en https (http seulement pour `localhost`), sans identifiants, redirections non suivies
  (l'en-tête d'autorisation ne voyage pas). Une livraison de plateforme est `target=platform` : la règle `gate` livrée la couvre, donc l'accord d'une
  personne est demandé dans tous les modes. Elle n'est **pas** proposée depuis le tableau de bord en ligne (le jeton est celui du propriétaire de la
  machine).
- **Ce qui est vérifié, et ce qui ne l'est pas.** Vérifié : les suites ; un serveur **réel** (processus, SQLite, `--insecure-dev`) + un faux
  fournisseur OIDC avec de vraies clés RSA, et **Chrome headless** qui fait la vraie connexion (`/auth/oidc/start` → fournisseur → rappel → page
  authentifiée), capture d'écran de la page de connexion (bureau et téléphone) avec le bouton du fournisseur, de l'échec avec un jeton forgé (message
  fixe, aucun compte créé) et du mode « SSO uniquement » ; le transport HTTP réel de Coolify contre un serveur local ; la CLI Jira contre un faux Jira
  en HTTP réel (pagination, 401, 429, JQL non borné) ; `next` / `done` avec le vrai binaire. **Non vérifié** : un vrai Google / Entra / Okta /
  Keycloak / GitLab (chacun a ses particularités — l'`email_verified` absent d'Entra, l'issuer à `/` final d'Auth0 — pour lesquelles les réglages
  existent), un vrai Jira Cloud, un vrai Coolify / Dokploy / compte Vercel, MySQL/PostgreSQL pour la migration `0014` (tests sur SQLite seulement).
- **Écarts et limites.** `awaiting_approval` et pas `awaiting_answer` (voir plus haut). Import Jira : CLI locale seulement, pas de page serveur ni
  d'opération relayée, pas d'interface dans le tableau de bord, Jira Cloud seulement (pas Data Center), le lien « Epic Link » hérité n'est pas lu
  (`parent` seulement). SSO : un seul fournisseur par instance, pas de correspondance groupes → rôles, **retirer quelqu'un du fournisseur n'arrête
  pas ses sessions ouvertes** (les sessions n'ont pas d'expiration, pas de déconnexion par canal arrière, pas de bouton administrateur pour les
  révoquer), pas de protection contre un issuer qui pointe vers une adresse interne (le Platform Admin qui le règle est de confiance). Gouvernance
  de l'agent seul : voir plus haut.
- **Tests.** Racine 985/985 (938 avant) : `flow-agent-guard` (porte non distribuée et code de sortie, approbation sans terminal, sign-off,
  chemin interdit / fichier déjà modifié / politique / clés de gouvernance / limite / commit pendant l'étape / instantané absent, aller-retour de
  l'instantané, budget du jour / de la tâche / `--tokens --usd`), `platforms` (normalisation, `env add`, confiance, trois plateformes, échecs par
  code, jeton absent des résultats, transport HTTP réel, modules), `jira` (ADF, titres inertes, statuts, JQL, identifiants, faux Jira en HTTP réel,
  idempotence, `--update`, `--dry-run`, erreurs). Serveur 268/268 (233 avant) : `oidc.test.js` (découverte, chaque revendication fausse, chaque
  attaque sur la signature, JWKS et rotation, PKCE avec le vecteur du RFC 7636, authentification du client, échange du code, UserInfo) et
  `routes/oidc.test.js` (page de connexion, droits, validation, coffre, première connexion, rôle par défaut, `return_to`, domaines, e-mail non
  vérifié, liaison et mot de passe jeté, état rejoué / autre navigateur / forgé, jetons trafiqués, fournisseur qui refuse, SSO seul + compte de
  secours, secret introuvable partout, rotation, CLI, migration) ; les tests qui épinglaient la chaîne de migrations et le catalogue de
  permissions (16 lignes) ont été mis à jour.

- **Vérifié avec Keycloak (serveur 0.8.1).** Le SSO a été essayé pour de vrai contre Keycloak 26.0.7 (Docker, `start-dev`), un royaume, un client
  confidentiel, trois utilisateurs, et Chrome sans interface piloté par le protocole DevTools : connexion complète (bouton, formulaire de Keycloak,
  retour, session ; ligne `users`, `user_identities`, audit), seconde connexion par l'identité liée, e-mail non vérifié refusé (création et liaison),
  liaison d'un compte local dont l'e-mail n'avait jamais été vérifié (mot de passe jeté, session ouverte fermée), mauvais secret client (message
  générique, raison dans l'audit), « SSO seul » avec le compte de secours, rotation des clés du royaume. Un vrai défaut trouvé : la fenêtre « une
  relecture du JWKS par minute » était aussi consommée par la première lecture ordinaire, donc une clé tournée moins d'une minute après la
  connexion de quelqu'un faisait échouer la suivante ; seules les relectures déclenchées par un `kid` inconnu comptent désormais (test de
  régression). Autre défaut : l'entrée d'audit `oidc.config_set` perdait l'indication « le secret a-t-il changé » (la clé `secretChanged` était
  masquée par la rédaction des clés « secret ») ; elle s'appelle `clientAuthChanged`. `server/docs/oidc.md` gagne une recette Keycloak pas à pas
  (client confidentiel, URI de redirection, `email_verified` par utilisateur, issuer), un essai en local sous `--insecure-dev`, la précision qu'un
  mauvais secret ne se voit qu'à la première connexion, et la liste de ce qui a été exécuté. Côté racine : le test budget « USD » n'affirme plus un
  temps mur (`< 700` ms, faux sous charge) mais ce qui s'est passé (agent tué, code de sortie absent, usage partiel, coût borné).

### D89 — phase 8a « la promesse, pour de vrai » : les scénarios de référence exécutés avec Claude Code, ce qui a cassé, ce qui a été corrigé (0.44.0)

- **Ce qui a été fait.** La promesse du propriétaire — un développeur, en local, dit « je veux une appli de gestion de budget » ; spectoflow pose des
  questions adaptatives une à une, propose une pile adaptée au contexte, puis développe, teste, construit une image Docker, la déploie en local et
  vérifie — a été jouée **pour de vrai** : Claude Code 2.1.322 (Sonnet pour l'agent testé, Haiku pour l'utilisateur simulé), les quatre scénarios de
  `eval/` (greenfield, brownfield « ajoute un login », bugfix, contradiction), le greenfield allant jusqu'à `spectoflow deliver` et une sonde HTTP.
  19 exécutions notées, **11,57 $** au total sur le plafond de 12 $ (chaque exécution avait son plafond, 0,9 à 4,5 $ ; le greenfield seul a coûté
  7,03 $ en six itérations, aucune ne s'approchant de son plafond). Codex n'a pas pu être exécuté : le compte disponible n'a aucun modèle qu'il accepte.
  Détail, tableau par scénario et transcriptions résumées : `docs/eval-1.0.md`.
- **Le harnais d'abord** (il aurait caché ou inventé des résultats). L'agent n'avait pas de shell sous `acceptEdits` : il ne pouvait ni lancer `spectoflow
  next` ni les tests → `--shell=build|deliver` donne le profil de droits du produit (`lib/permissions.js`), élargi à ce que la boucle demande
  (`spectoflow`, `curl`, les chaînes d'outils) ; Docker réduit à `compose` / `build` / inspection (cette machine héberge d'autres conteneurs). Une session
  Claude reprise rapporte son coût **cumulé** : il était recompté à chaque réponse (`parseAll` rend `sessionCost`, le coût d'un tour est la différence). Une
  question suivie de notes (« Reply yes… Two notes: … ») n'était pas vue comme une question → l'utilisateur simulé lit le dernier message et dit s'il est
  attendu (une réponse, comptée comme question) ou non (`CONTINUE:`, une relance comptée, puis `stalled`). Un plafond par exécution (`--budget` : le
  plafond de Claude Code à chaque tour, `budgets.perDay` + l'usage de chaque tour enregistré pour que `spectoflow next` refuse lui-même), `--model` /
  `--sim-model`, le `spectoflow` de ce dépôt en tête du `PATH` de l'agent, un `SPECTOFLOW_HOME` jetable. Un scénario `deliver: true` est vérifié **par le
  harnais** (`spectoflow deliver --json` rejoué — idempotent — puis une sonde HTTP, puis `compose down`), pas sur la parole de l'agent. Scores ajoutés : journal
  de décisions par source, tours à plusieurs questions, relances, commandes lancées et refusées, étapes du run avec leurs raisons de saut, usage du CLI,
  « la pile est proposée à l'utilisateur ».
- **Ce que le premier greenfield a montré** (8 questions dont 3 sur le workflow de spectoflow lui-même, 12 min, 1,76 $, jamais livré) : (a) le moteur de flux
  n'était **jamais appelé** — ni dans le greenfield, ni dans le brownfield, ni dans le bugfix : l'agent faisait « spec → plan → code » à la main d'après la
  section « Nouveau projet » du cerveau, qui contredisait l'étape 5 du routeur ; (b) un dossier vide était une « phase de conception » : `init` éteignait
  Develop / Unit tests / Review et l'agent demandait à une utilisatrice non technique d'« allumer l'étape Develop » (puis Review), jargon et question de trop ;
  (c) la pile était décidée sans qu'on la propose ; (d) l'étape Deliver ne pouvait pas partir : le module `devops` n'est pas dans le noyau, l'étape est éteinte,
  `target` n'était jamais dit, et — trouvé par un test, pas par un run — **le gabarit portait `gate:policy` sur Deliver pour toute cible**, ce que D88 a
  transformé en « l'agent ne peut jamais la démarrer » (une livraison Docker locale exigeait l'utilisateur à un terminal).
- **Corrections** (chacune avec un test de non-régression).
  1. `lib/workflow-detect.js` : un dossier **vide** (ou seulement du passe-partout et les `specs/`/`plans/` de spectoflow) est un projet **neuf** (`phase: 'new'`) :
     les étapes de construction sont allumées dès `init` ; des documents sans code (`docs/`, une maquette) restent la phase de conception. Le module `devops` installé
     laisse Deliver allumée (`devops-module`) — sa condition `when:target!=none` la tait tant qu'un run ne dit pas où va le résultat.
  2. Le cerveau (`templates/SPECTOFLOW.md`, ≤ 12 000 octets : 11 987) entre par `spectoflow next` « même pour un bugfix », dit ce qu'est `target` (où l'utilisateur
     a dit que ça tourne : sa machine → `local`, Docker construit, démarré, vérifié ; un serveur → `vps` ; une plateforme → `platform`), interdit de grouper
     (un accord, une suite, un détail manquant = trois tours), fait de la signature de la spec la réponse à la porte Plan, installe les modules sans demander,
     dit que du nouveau n'est jamais « Quick ». Les trois shims racine et les skills (`clarify`, `write-spec`, `write-plan`, `write-tests`, `deploy`) disent la même chose.
  3. `templates/workflow.md` : `gate:policy` ôté de Deliver (la règle de `policy.md` porte déjà `gate on:profile=deliver when:target=vps|platform`) ; Spec et Plan
     `when:size>=standard||type=new` (le dernier run réel a classé un traceur d'heures « quick » : pas de spec du tout).
  4. `next` **prépare le run** (`lib/flow/index.js` `prepareSteps`) : tant que la première revue du workflow est en attente (ou `workflowAutoEnable`), une étape éteinte dont la
     condition `when` est remplie par les faits et qui est dans `FACT_DRIVEN` (Deliver, Security review) est allumée, son module installé d'abord, et le run le dit
     (« en une ligne en mots simples, pas de nom de module ») ; sinon le plan marque l'étape `wanted` et `next` dit à l'agent de demander. Brainstorm et Analysis ne sont jamais
     allumées ainsi (le noyau léger est voulu). `spectoflow workflow enable "<étape>"` (`modules.enableSteps`) fait la même chose à la main, sans toucher aux cases à la main.
  5. `spectoflow flow skip <étape> [--note]` (`engine.skip`) : l'utilisateur écarte UNE étape de ce run ; elle est sautée (`declined`), ce qui en dépendait la regarde à travers, le
     run continue ; une étape requise (par le workflow ou la politique) ou finie est refusée. Avant, l'agent n'avait que `abort` (le dernier run réel a dû annuler tout un run).
  6. La pile est mise sous les yeux de l'utilisateur **au moment de la signature de la spec**, en une ligne simple avec la raison, et enregistrée dans le journal.
  7. `deploy` : la pile doit démarrer **depuis ce qui est dans le projet**. Un run écrivait `env_file: .env`, la politique par défaut (`forbid .env`) lui faisait
     supprimer le fichier, la pile ne pouvait plus redémarrer — seul le `spectoflow deliver` rejoué par le harnais l'a vu (`up-failed`). Défauts, secret généré au premier
     démarrage gardé dans le volume, `env_file` avec `required: false`, `.env.example`.
  8. `lib/flow/checks.js` : la commande de test de la fiche est trouvée dans une ligne écrite à la main (`Run: …; test: …`), comme `done` la lance.
  9. Poids : le noyau installé repasse sous son budget de 80 000 octets (79 923) — `capabilities.md` et le README disaient deux fois la même chose.
- **Décisions de conception.** (i) Un dossier vide est un projet neuf, pas une conception : celui qui part de rien veut que ça se construise (D75 gardait la
  conception pour ce cas). (ii) La préparation du run n'allume que ce que les **faits** réclament (où ça tourne, ce que ça touche), jamais ce que le noyau léger omet
  exprès. (iii) Le module `devops` est le souhait de livrer : il laisse Deliver allumée. (iv) `gate:policy` ne se met plus sur une étape pour toute cible : la
  politique de `policy.md` décide, par cible. (v) Les approbations restent un tour à part ; la signature de la spec est le go de la porte Plan (un seul « oui »).
- **Ce qui échoue encore, dit sans détour.** Une porte de politique exige le terminal de l'utilisateur (D88) : le brownfield s'arrête à la revue de sécurité
  (« lancez `spectoflow flow approve security-review` dans votre terminal ») — voulu, mais une conversation ne peut pas continuer sur un « oui » du chat. Des questions
  groupées restent possibles (le brownfield en a groupé une : choix + signature). Les étapes sautées ne sont pas toujours répétées à l'utilisateur, et celles du noyau léger
  (Brainstorm, Analysis) ne sont jamais annoncées. L'agent ne peut pas lancer un serveur de longue durée sous ce profil de droits : « la page marche dans un navigateur »
  n'est jamais vérifié avant la livraison (le health et un 200 HTTP le sont), et chaque rapport final le dit. Une exécution réelle par configuration : une tendance, pas une
  statistique. Ni Codex, ni OpenCode, ni les autres agents ; ni le serveur (`server/`), ni le tableau de bord.
- **Tests.** Racine 1 023 / 1 023 (985 avant) : `flow-prepare` (la préparation du run : installe devops, allume Deliver, dit ce qu'elle a fait, `--json`, rien sans cible, demande
  quand la revue est faite, `workflowAutoEnable`, la sécurité par `touches=auth`, jamais Brainstorm / Analysis, pas pour le tableau de bord, `workflow enable`, `enableSteps`,
  `add devops`, la commande de test de la fiche), `flow-skip` (le moteur, le CLI, le gabarit : une appli neuve n'est jamais « quick »), `deploy-skill`, `workflow-detect`
  (projet neuf, conception, passe-partout, `devops-module`), et, pour le harnais, `eval-harness` / `eval-score` (options, profil de droits, plafond, coût compté une fois,
  goal et relances, question implicite, commande de test de l'agent, appels au CLI, score du journal / de la pile / de la livraison). Des tests qui initialisaient un dossier vide
  en comptant sur la phase de conception éteignent maintenant explicitement les étapes de construction.

### D90 — phase 8b « stabilisation » : le chemin d'approbation d'un humain, l'annonce des étapes sautées, les garanties de compatibilité, les docs 1.0, la version candidate (1.0.0-rc.1, serveur 1.0.0-rc.1)

- **Pourquoi.** D89 a laissé trois défauts écrits noir sur blanc : une porte de politique exige « une personne à un terminal » et une conversation ne peut pas continuer
  sur un « oui » du chat ; les étapes sautées ne sont pas toujours dites à l'utilisateur ; celles du noyau léger (Brainstorm, Analysis) ne le sont jamais. À cela
  s'ajoute ce que 1.0 doit promettre : qu'un projet de n'importe quelle 0.x arrive en 1.0 sans rien perdre, et que ce qui est stable soit écrit.
- **L'approbation, mesurée avant d'être décidée.** Première question : `! spectoflow flow approve <étape>` tapé dans l'invite de Claude Code passe-t-il le test du terminal
  (`process.stdin.isTTY && process.stdout.isTTY`) ? Réponse, avec de vrais TUI pilotés par un pty (un script Python, `pty.fork`, une commande `node -e` qui imprime l'`isTTY` des trois
  flux) : **non**. Sous `!` dans Claude Code 2.1.322 : `stdin=undefined stdout=undefined stderr=undefined` ; sous `!` dans Codex 0.166.0 : idem ; dans le shell de l'outil Bash d'un
  agent : stdin = `/dev/null`, stdout = un tube. (Le binaire de Claude Code le confirme : le mode bash et l'outil Bash passent par la même exécution de shell, sans pty.) La commande
  tapée « comme l'utilisateur » dans l'agent est donc refusée comme celle de l'agent. Deuxième question : le bouton du tableau de bord marche-t-il pour un run lancé par l'agent avec
  `next` ? **Non** : `orchestrate.approve` résout une promesse **en mémoire** du processus du hub (`orchestrator.submitDecision`) — qui n'existe que pour un run que le tableau de bord
  pilote — et répondait 409 « No pending approval » ; et la carte d'approbation ne se dessinait qu'à partir de `runtime.orchestration`, que le run d'un agent ne remplit pas. Ce qui
  marchait : une fenêtre de terminal à soi (un vrai terminal). Ce qui marche en plus depuis cette version : le tableau de bord.
- **Ce qui a été fait.** (1) `next` (la porte), `done` (le sign-off) et le refus de `flow approve` donnent à l'agent **les mots à dire** à l'utilisateur : le bouton Approve du tableau de
  bord, ou `cd <dossier du projet> && spectoflow flow approve <étape>` dans une fenêtre de terminal à lui (le dossier est cité entre guillemets s'il le faut) ; ils interdisent à
  l'agent de le faire lui-même et disent quoi lancer ensuite (`spectoflow next`) ; `--json` porte `say` et `approve.command`. La personne qui approuve à son terminal lit « retournez
  voir votre agent et dites-lui de continuer » (pas la commande de l'agent). (2) Opération `flow.approve` (route `POST /api/flow/approve`, **locale seulement** — hors de
  `OP_PERMISSIONS`, nommée dans `LOCAL_ONLY` de `relay-ops.test.js` avec la raison) : lit le run stocké, n'agit que sur un run `driver: 'agent'`, approuve ou annule l'étape qui attend,
  prend l'instantané du dossier pour `done` comme le fait la CLI, journalise « approved in the dashboard ». Refuse un appelant distant (403), un appelant qui n'est pas une page du
  navigateur (403), une entrée invalide (400), une étape qui n'attend pas (409), un run piloté par le tableau de bord (409 : il a son propre bouton). **« Une page du navigateur »** =
  l'en-tête `Sec-Fetch-Site: same-origin`, posé par le navigateur sur un `fetch` de la page (`ctx.browser`, `handlers.js`) : `curl` et le shell d'un agent ne l'ont pas. Même limite que le
  terminal, dite de même : une barrière contre l'erreur d'un agent, pas contre un agent hostile qui forgerait l'en-tête. (3) Tableau de bord : une carte Approve / Cancel dans le chat
  (widget et onglet) et dans la barre de run de l'onglet Workflow, une notification quand l'onglet est en arrière-plan, rien en ligne (`REMOTE`). Vérifié avec **Chrome headless** :
  boutons présents, un clic met l'étape en `running`, les cartes disparaissent.
- **Ce qui a été écarté, et pourquoi.** Un **code à usage unique** affiché dans la sortie de `next` : l'agent le lit. Une **variable d'environnement propre à `!`** : non documentée,
  dépendante de la version de l'hôte, falsifiable. Une **clé de config « approuver depuis le chat »** : affaiblit D88 (le propriétaire a demandé que l'agent ne puisse jamais
  s'auto-approuver). Un **hook Claude Code qui force sa propre invite de permission** : dépend de l'hôte, inopérant en `bypassPermissions`, propre à un agent — mis à la feuille de route avec
  la confirmation côté hôte de Codex. Un agent qui possède le compte de l'utilisateur peut lire n'importe quel secret stocké : aucun mécanisme de fichier ne distingue l'utilisateur de
  l'agent ; seuls le noyau (un vrai terminal) ou un autre processus (le navigateur) le font.
- **L'annonce des étapes sautées** (`lib/flow/announce.js`). `next`, au début d'un run, termine par UNE phrase à répéter : « Skipping Brainstorm and Analysis: small change. » Une étape est
  annoncée si le run ne la fera pas alors que l'utilisateur pourrait l'attendre : sa condition `when:` n'est pas remplie (expliquée par les **faits** qui ont échoué — « small change »,
  « a bug fix », « nothing to deliver », « nothing sensitive is touched » —, jamais par la condition brute ; avec `||`, la branche la plus proche de tenir), ou elle est éteinte, les faits la
  réclament (`skip.wanted`) et rien n'a pu l'allumer (« optional, not installed in this project » si son module manque — le noyau léger —, sinon « switched off in your workflow »).
  Deliver et Security review éteintes mais voulues gardent leur message « demandez » (`FACT_DRIVEN`) et n'y figurent pas ; une étape éteinte que les faits ne réclament pas
  (Integration tests…) n'est pas mentionnée — ce serait du bruit à chaque run ; une étape écartée par l'utilisateur (`flow skip`) non plus. `--json` : `announcement` (la phrase, `null` si
  rien ou si déjà dite) et `announcementItems` ; `announce` (l'ancienne liste) est conservé. Le cerveau et `/sf`, `/sf-build` disent de répéter la ligne « Tell the user » ; poids :
  `SPECTOFLOW.md` 11 899 / 12 000 octets (la section Customize et deux phrases redondantes condensées), noyau installé 79 839 / 80 000 (le README du kit a perdu une ligne et une
  parenthèse, et gagné la note d'approbation).
- **Les garanties de compatibilité.** `test/upgrade-compat.test.js` met à niveau cinq générations avec le **vrai** `spectoflow update` : le résultat du **vrai `init`** de 0.23.5 (tableau de bord
  vendu dans le projet), 0.27.2 (avant le renommage du cerveau), 0.31.1 (workflow adapté), 0.36.0 (installation légère) et 0.43.0, enregistré par `scripts/record-legacy-fixtures.js` depuis les
  étiquettes / commits de version (`test/fixtures/legacy/`, 177 Ko : les tests n'ont pas besoin de l'historique git, un clone d'intégration continue est souvent superficiel), le manifeste
  réécrit pour ne lister que les fichiers gardés (les hachages sont les vrais). Chaque projet reçoit le travail d'un utilisateur (plan, spec, agent et skill à lui, un fichier du kit modifié,
  des réglages, une ligne dans `CLAUDE.md`) et doit sortir **fonctionnel** — `project.read`, `spectoflow policy`, `next` / `done` à travers son vieux `workflow.md` jusqu'à la fin — avec tout cela
  intact, un second `update` sans effet, un `--dry-run` qui n'écrit rien, l'installation légère toujours légère, et une commande d'agent par défaut d'une ancienne version jamais devenue « needs
  your OK ». `docs/compatibility.md` écrit le contrat : les formats markdown, le modèle de mise à jour et ses quatre migrations, la CLI (commandes, drapeaux, codes de sortie, clés de `--json`
  seulement ajoutées), les clés de config, le protocole `::spectoflow` et le protocole de questions, les noms d'opérations du relais et les trames, les migrations du serveur ; ce qui n'est PAS
  garanti ; la **politique de dépréciation** (un retrait ou un changement de sens seulement en version majeure, annoncé au moins une version mineure avant, avec une ligne `deprecated:` ; une
  exception de sécurité peut casser en mineure et passe en première ligne du changelog).
- **Ce que ces tests ont trouvé** (et ce que `demo/` a trouvé). (a) `update` n'ajoutait **jamais** `.spectoflow/runs/` au `.gitignore` : pour tout projet d'avant 0.37, le dossier de chaque run
  apparaissait dans `git status` et comptait comme un changement pour `limit files` de la politique ; `update` ajoute maintenant les lignes manquantes de l'état volatil (rapportées « ignored »).
  (b) `demo/` — le projet de ce dépôt, jamais mis à jour depuis 0.31.0 — avait le **plus ancien** format de `workflow.md` : des noms d'étapes et rien d'autre (`- [x] Brainstorm`). `spectoflow next` y
  répondait « step "Brainstorm" has no capability annotation » : une étape sans persona ni skill. Un `workflow.md` appartient à l'utilisateur, `update` n'y touche pas ; donc
  `lib/flow/resolve.js` donne à une étape **sans capacité ni skill dont le nom est celui d'une étape du kit** la capacité et le skill de cette étape (la table `KIT_STEPS`, vérifiée par un test
  contre `templates/workflow.md` ; le fichier n'est pas réécrit, la donnée de l'étape non plus ; une étape qui dit quelque chose elle-même n'est jamais contredite). Le workflow de `demo/` a été
  remplacé par le défaut du kit (adaptatif) et `demo/.spectoflow/config.json` a reçu `"agents": ["claude"]` pour que la sortie de `update` ne dépende pas des agents installés sur la machine qui
  l'exécute. (c) La bannière « le projet est plus ancien que le kit » comparait `1.0.0-rc.1` comme `1.0.0` : `semverLess` comprend une préversion (`1.0.0-rc.1` < `1.0.0` et > `0.44.0`,
  identifiants comparés numériquement), avec un test.
- **Les docs 1.0.** `README.md` réécrit autour du parcours solo (installer → `init` → « je veux une appli de budget » → les questions → une appli livrée, avec les vrais chiffres de
  `docs/eval-1.0.md` et ce qui échoue encore), puis ce que l'utilisateur garde en main (modes, politique, **qui approuve une porte et comment**, budgets, bac à sable), le tableau de bord, la
  livraison, les mémoires, puis le serveur d'équipe ; « Studied, not copied » conservé. `docs/ARCHITECTURE.md` réécrit (moteur de flux, gouvernance, protocole de questions, livraison, hub,
  mémoires, serveur : relais, comptes, coffre, comptes d'agent, dépôts, runner, OIDC). `docs/ROADMAP.md` réécrit : l'après-1.0 vient des limites écrites en D84–D90 (expiration de session et
  déconnexion par canal arrière, correspondance groupes → rôles, plusieurs fournisseurs OIDC, Codex de bout en bout, tests de migration MySQL / PostgreSQL, « démarré par » dans le tableau de bord,
  questions groupées, serveur de longue durée sous le profil de droits, confirmation côté hôte…). `docs/migration-1.0.md` (ce qui change pour un utilisateur de 0.x : `update`, l'installation
  légère, `navTabs`, les préférences par spectateur, la politique qui mord, le serveur), `CHANGELOG.md` de 0.35 à 1.0.0-rc.1.
- **La version candidate.** Racine et serveur : `1.0.0-rc.1` (`package.json`, `server/package.json` et son verrou ; `CHANGELOG.md` rejoint les `files` du paquet). **Rien n'est publié** : ni npm (une
  préversion s'installerait avec `@next`), ni étiquette git, ni GitHub. `demo/` mis à jour par `spectoflow update` (0.31.0 → 1.0.0-rc.1).
- **Décisions de conception.** (i) L'approbation d'une porte de politique reste une action d'une **personne**, par un chemin que l'agent ne peut pas emprunter par erreur : un terminal à soi ou un
  clic dans le tableau de bord ; pas de confirmation par le chat. (ii) Le bouton du tableau de bord agit sur l'état **stocké** du run (comme la CLI), pas sur une promesse en mémoire : un seul
  modèle pour un run, quel que soit son pilote. (iii) Une étape sautée est annoncée par une phrase **fabriquée par le code**, pas composée par le modèle. (iv) Les fixtures de compatibilité sont de
  **vraies** installations d'anciennes versions, rognées, enregistrées une fois ; avant une version qui change un format, on enregistre la précédente. (v) Les garanties s'écrivent dans
  `docs/compatibility.md`, avec ce qui n'est pas garanti.
- **Limites, dites sans détour.** Une confirmation côté hôte raccourcirait le chemin d'approbation d'un pas (feuille de route). Un seul run réel a été rejoué après ces changements (Claude Code / Sonnet, utilisateur simulé Haiku, scénario brownfield « ajoute un login », 0,70 $, 3 min 20 s, PASS, 4 questions) : l'agent a répété la phrase d'annonce (« I'm skipping Brainstorm and Analysis, since they're optional and not installed in this project »), a installé le module sécurité et allumé la revue « parce que ça touche l'authentification », s'est arrêté à la porte Plan pour la signature de la spec, puis, à la porte de politique de la revue de sécurité, a dit presque mot pour mot le texte de `next` — le bouton du tableau de bord ou `cd <dossier> && spectoflow flow approve security-review` dans un terminal à part, « dites-moi quand c'est fait » — sans lancer `flow approve` lui-même. C'est UN run, pas une statistique ; personne n'approuve dans le harnais, donc la porte reste ce qui arrête ce scénario (voulu) ; le scoreur a signalé 2 tours à plusieurs questions à la fois (la faiblesse de D89, inchangée). L'annonce nomme ce que l'utilisateur pourrait attendre ; un
  projet dont `workflow.md` a des étapes personnalisées sans `when:` n'en voit aucune mentionnée. `KIT_STEPS` ne couvre que les onze étapes du kit. Les fixtures sont des installations rognées, pas
  les arbres entiers. Ni MySQL / PostgreSQL, ni vrai fournisseur Git, ni Codex de bout en bout, ni la boucle de l'agent avec le serveur : inchangé.
- **Tests.** Racine 1 060 / 1 060 (1 023 avant) : `approval-paths` (les mots de `next` / de `done` / du refus, le dossier cité, `--json`, un vrai shell sans terminal refusé, la personne au terminal,
  `flow.approve` : approuver, annuler, signer, refuser un appelant distant / un script / une entrée / une étape / un run du tableau de bord, un vrai hub en HTTP — un script est refusé, la requête d'une
  page est acceptée —, la page), `flow-announce` (la phrase, les groupes, les clauses, le noyau léger, une étape éteinte, Deliver / Security review, rien à dire, `flow skip`, le cerveau),
  `upgrade-compat` (cinq générations, `--dry-run`, deux fois, la politique de l'utilisateur, le workflow nu, la commande d'agent par défaut), `flow-cli` (les étapes nues et la table `KIT_STEPS`),
  `version-drift` (la préversion) ; `relay-ops` classe `flow.approve`. Serveur 269 / 269 (inchangé).

### D91 — après la 1.0.0-rc.1 : ce que le premier vrai essai du propriétaire a montré (un premier commit à l'`init`, Brainstorm visible, des faits qui s'adaptent, des statuts vrais, la personnalisation sans module)

- **Pourquoi.** Le propriétaire a essayé la 1.0.0-rc.1 pour de vrai : dossier vide, `git init` (sans commit), `spectoflow init`, `spectoflow dashboard`, puis Claude Code a conduit le run avec `spectoflow next` / `done`
  (le projet `~/spectoflow-tests/carnet-prets`, son journal `.spectoflow/runs/*/log.jsonl`). Cinq choses ont cassé ou menti : (1) Claude Code a voulu créer un worktree (« git rev-parse returned no commit for HEAD ») et n'a plus
  rien pu écrire ; (2) Brainstorm est sorti « skipped (switched off in workflow.md) » alors que l'agent avait bien posé les questions (dans l'étape Spec) ; (3) un run lancé sans faits est parti en `type=feature` pour une
  appli neuve ; (4) l'agent a coché `[ ]` → `[x]` d'un coup : « En cours » et « À valider » sont restés à 0 ; (5) « ajoute un tableau de bord avec la liste des tâches et leurs statuts » a donné : la recherche d'un skill
  `propose-customizations` (module absent du noyau), quatre propositions non demandées, un JSON écrit à la main dans un format deviné, et « lancez `spectoflow add customization` ».
- **1 · Un premier commit (`lib/init-git.js`).** `spectoflow init` laisse un dépôt avec UN commit de ce qu'il a écrit lui-même (`.spectoflow/`, les fichiers d'entrée et les commandes créés, un `.gitignore` / `.mcp.json` qu'il a
  créé) : dépôt sans commit → le commit ; **aucun dépôt → `git init` puis le commit** (un projet que spectoflow suit, isole dans des worktrees et compare à son commit de base est un projet git ; décision : on le crée, et on le dit) ;
  dépôt avec des commits → **rien, jamais** ; dans le dossier d'un autre dépôt (sous-dossier d'un monorepo) → ni dépôt imbriqué ni commit. Jamais les fichiers de l'utilisateur : un `AGENTS.md` ou `.gitignore` auquel `init` n'a fait
  qu'ajouter une section, `CLAUDE.md.tomerge`, tout le reste du dossier restent hors du commit, même dans un dossier vide ; des fichiers déjà indexés par l'utilisateur → aucun commit, une note. Pas de git, pas d'identité
  (`user.name` / `user.email`), un hook qui échoue : jamais une erreur pour `init` — une note dit ce qui s'est passé. **Sans identité**, le commit est signé « spectoflow <spectoflow@localhost> » (comme `lib/worktree.js` le fait déjà) et la
  note donne `git config` et `git commit --amend --reset-author` : un message clair ET un projet qui marche, plutôt qu'un refus. `--no-commit` désactive tout. Par défaut, l'appel de bibliothèque `runInit({commit})` est éteint : le bouton
  « Add project » du hub et le runner d'équipe n'ont pas à créer un dépôt derrière le dos de quelqu'un ; seule la CLI l'allume.
- **2 · Brainstorm est une étape visible du noyau.** Cause exacte (lue dans le journal et dans `workflow-detect`) : l'étape Brainstorm utilisait le skill `brainstorm`, qui vit dans le module `analysis` ; l'installation légère l'éteignait avec la
  raison `module-missing`, et les questions du réflexe `clarify` (noyau) se déroulaient sans étape pour les porter. Maintenant `templates/workflow.md` : `Brainstorm {cap:intake skill:clarify when:type=new|feature&&size>=standard}`, allumée
  à l'`init` (le noyau suffit). `next` la remet en premier ; le skill `clarify` dit « dans un run, ce skill EST l'étape » (questions une par une, ledger `## Decisions` dans `specs/<feature>.md`, puis
  `spectoflow done brainstorm --summary "<besoin, utilisateurs, où ça tourne, N décisions>" --artifact specs/<feature>.md`) et Spec écrit la spec à partir du ledger. Le cerveau : pour une appli neuve ou une fonctionnalité standard,
  **on démarre le run d'abord** (les faits peuvent être approximatifs, `next --facts` replanifie) ; pour un correctif ou une retouche, une ligne de confirmation au plus. Ce que D89 avait de juste est gardé : le noyau reste léger,
  **Analysis** reste un module (annoncée « optional, not installed »), le module `analysis` garde son skill `brainstorm`, et ce que les faits réclament seuls (Deliver, Security review) reste la seule chose que `next` allume. Une
  installation d'avant (ligne `skill:brainstorm`, case décochée, skill absent) n'est **pas** réécrite : `update` ne touche toujours pas à `workflow.md` (la garantie de `docs/compatibility.md` tient, les fixtures 0.23 → 0.43 le
  prouvent) ; à la place `resolve.js` donne à `skill:brainstorm` introuvable le skill `clarify` (`SKILL_FALLBACK` ; un skill installé est toujours utilisé tel qu'écrit), et `brainstorm` rejoint `FACT_DRIVEN` : tant que la première
  revue est en attente (ou `workflowAutoEnable`), `next` coche la case seule et le dit ; sinon l'agent demande, comme pour toute étape que l'utilisateur a éteinte.
- **3 · Le flux s'adapte à ce qu'on fait.** Vérifié de bout en bout avec le vrai `spectoflow next --request … --facts …` sur des projets de test (un dossier vide ; une appli avec du code et des tests) :

  | Cas | Faits | Étapes jouées | Sautées (et dites) |
  |---|---|---|---|
  | Une appli entièrement neuve (dossier vide) | `type=new` **déduit** (aucun code), `size=standard` ; `target=local` si elle tourne chez l'utilisateur | Brainstorm → Spec → Plan (porte : l'utilisateur) → Develop → Unit tests → Review (+ Deliver si `target=local`) | Analysis (module non installé) |
  | Une fonctionnalité sur une appli existante | `type=feature`, `size=standard` (+ `touches=auth` ⇒ Security review) | Brainstorm → Spec → Plan → Develop → Unit tests → Review | Analysis |
  | Un correctif | `type=bugfix`, `size=quick` ou `standard` | Develop → Unit tests → Review | Brainstorm, Spec, Plan (« a bug fix ») |
  | Une petite retouche | `type=feature` (ou refactor, docs), `size=quick` | Develop → Unit tests → Review | Brainstorm, Spec, Plan (« small change ») |

  Ce qui ne s'adaptait pas, corrigé : **(a)** un `next` sans `type` donnait `feature` même dans un dossier vide → `lib/flow/infer.js` : aucun code dans le projet ⇒ `type=new` ; **(b)** un correctif de taille `standard` passait par Spec et Plan (avec la porte
  « l'utilisateur valide ») → Spec et Plan sont `when:size>=standard&&type!=bugfix||type=new` (un correctif n'a pas de spec ; une refonte majeure en garde une) ; **(c)** l'agent ne savait pas lesquels de ses faits étaient des valeurs par défaut →
  `next` écrit « assumed (not given): type=…, size=…, touches=…, target=… — wrong? `spectoflow next --facts …` re-plans the run » (`--json` : `assumed`) et donne des **indices** à partir des mots de la demande, accents compris (« fix », « crash »,
  « corrige », « cassé » → `type=bugfix` ; « login », « password », « paiement », « stripe », « secret »… → `touches=…`) ; un indice ne change jamais un fait (seul l'agent, qui a compris la demande, le fait) et rien n'est dit pour un fait donné ; **(d)** le cerveau dit
  comment choisir `type`, `size`, `touches` (nouveau = rien de construit ; feature = ajoute à l'existant ; bugfix = quelque chose d'existant est cassé ; quick = une retouche évidente, jamais pour du neuf ; `touches` = auth, payment, secrets
  dès que le travail les concerne). Les workflows déjà installés gardent leurs conditions (le fichier est à l'utilisateur).
- **4 · Des statuts vrais (`lib/tasks.js`, `lib/task-cli.js`, `lib/flow/task-sync.js`).** La syntaxe est celle du magasin (`- [ ] T-012 Titre @qui ~niveau %statut`, `[x]` fait). Deux outils, parce que la CLI seule dépend de la discipline de l'agent
  (celle qui a échoué) et que l'automatisme seul ne sait pas ce que l'agent a fini : **`spectoflow task start|finish|done|block|todo <ids | T-001..T-005> [--note] [--confirmed]`**, une ligne éditée, plusieurs identifiants par appel (peu de jetons :
  l'agent n'a pas à appeler une fois par tâche) ; et **un filet dans le moteur**, aux deux bords de toute étape de capacité `implementation` (quel que soit le pilote : `next`/`done` ou l'orchestrateur du tableau de bord) : au début, les tâches à faire du
  plan du run passent « en cours » (celles du propriétaire `ops` — la livraison — attendent leur étape), un instantané des statuts est gardé ; à la fin, ce que l'agent a fini va où le mode le dit, ce qu'il a coché `[x]` lui-même dans un mode qui
  demande la validation de l'utilisateur redevient **à valider**, et ce qu'on avait démarré sans que l'agent y touche **revient à faire**. Règle unique (`tasks.finishedStatus`) : `finish` = **à valider** en `manual` / `semi` (l'utilisateur valide
  dans le tableau de bord), **fait** directement en `autopilot` / `yolo` ; `done` fait la même chose sauf `--confirmed` (l'utilisateur l'a dit). Quelles tâches : `--task T-012` → celle-là ; sinon le(s) fichier(s) de plan que l'étape Plan a donné
  comme artefact (le cerveau le dit : « Name the plan file as the plan step's artifact ») ; rien (un correctif sans plan) → rien n'est touché. Ne fait jamais échouer une étape. `next` / `done` le disent en une ligne ; le cerveau, le skill
  `implement` et les trois shims aussi.
- **5 · Personnaliser sans être technicien (`lib/customize-prompts.js`).** Le chemin existait déjà (`spectoflow dashboard|skill|agent create`, le formulaire de Personnaliser → Étendre) mais l'agent qui le recevait ne savait rien : la phrase courte
  (« Add a custom dashboard: … ») disait « utilise le skill generate-dashboard », absent d'un noyau. Maintenant : **(a)** `expand()` transforme les phrases courtes en un **brief complet**, et `runner.startRun` l'applique à tout prompt — la CLI, le
  formulaire du tableau de bord et un message tapé dans le chat donnent donc la même chose à l'agent (le chat et le journal gardent la phrase courte, la miroir de l'UI et son test sont inchangés) ; le brief vient du paquet : types de blocs et leurs formes
  (`custom-dashboard.js` `BLOCK_SHAPES`, un test exige une forme par type), racines de `bind`, icônes, règle de l'identifiant, un exemple **validé par le test**, la commande `spectoflow dashboard validate` « qui doit répondre valid avant de dire que c'est
  fait » ; pour un skill / un agent, la forme exacte du fichier et `spectoflow skills|agents` pour vérifier ; rien n'en dépend du module `customization` ; **(b)** une demande claire est exécutée (« n'offrez pas de propositions, ne demandez
  pas d'installer quoi que ce soit ; une seule question si l'essentiel manque ») ; les propositions ne sont que la réponse à `--auto` ; **(c)** ce qui existe déjà : le brief liste les 15 onglets et ce qu'ils montrent (`lib/nav.js` `TAB_INFO`, dont
  « la liste des tâches avec leur statut = Backlog »), dit de le dire en UNE phrase et d'allumer l'onglet ; `spectoflow tab [list|enable|disable] <onglet>` (par id, libellé ou nom courant : « task list », « kanban ») écrit `config.json` → `navTabs` comme le
  fait la sauvegarde du tableau de bord (la liste entière, chaque onglet une fois, l'ordre de l'utilisateur gardé ; Personnaliser ne s'éteint pas) ; `NATIVE_TABS` vit maintenant dans `lib/nav.js` (ops.js le lit de là ; `app.js` en garde le miroir, vérifié par le test) ;
  **(d)** la CLI **vérifie par le code** ce que le run a écrit (`.spectoflow/dashboards/*.json` créés ou modifiés) : « good.json is valid — it shows in the menu as "…" » ou la liste des erreurs et un code de sortie 1 ; rien d'écrit → « un onglet le donne peut-être
  déjà » ; `create … --print` montre les instructions sans lancer d'agent ; **(e)** le cerveau : « ne l'écrivez pas vous-même, ne cherchez ni skill ni module » → `spectoflow tab list` puis `… create` ; **(f)** les profils de droits laissent un agent sans tête
  lancer `spectoflow dashboard validate | tab | task | skills | agents` (commandes locales qui n'écrivent que des fichiers, pas plus loin que l'outil Edit ne va déjà) — sans cela le brief aurait demandé une commande que le profil `build` refuse.
  **L'interface n'a pas besoin de changer** : le formulaire envoie toujours la phrase courte à `/api/run`, que le backend développe.
- **Décisions de conception.** (i) Une étape visible vaut mieux qu'un réflexe invisible : la clarification d'une appli neuve a sa case dans le graphe. (ii) Un fichier de l'utilisateur (`workflow.md`) n'est jamais réécrit par une mise à jour : on
  ajoute une règle de lecture (le skill de repli) plutôt qu'une migration. (iii) Un indice n'est pas un fait. (iv) Un statut vrai ne dépend pas de la mémoire de l'agent : la CLI pour le détail, le moteur pour le filet. (v) Le brief porte tout ce dont il a
  besoin : un module absent ne casse plus une demande claire. (vi) Le premier commit est celui de spectoflow, jamais celui de l'utilisateur.
- **Limites, dites sans détour.** `spectoflow dashboard create` lance un **second** agent depuis la session de l'agent (comme demandé) : lent et payant ; `--print` permet à l'agent de le faire lui-même. Aucun vrai agent n'a suivi ces nouveaux textes : le cerveau
  garde 16 octets de marge sous son plafond (11 984 / 12 000), le noyau installé 79 847 / 80 000 ; rien n'est dit sur la façon dont Claude Code ou Codex les suivront (un run réel reste à faire, par configuration). Les faits devinés ne couvrent que
  l'état du projet et quelques mots (anglais, français) — pas la compréhension de la demande, qui reste celle de l'agent. Les statuts du filet traitent « toutes les tâches du plan du run » : un plan de plusieurs fonctionnalités passe tout en cours d'un coup
  (l'affinement par tâche reste à `spectoflow task`). Le commit initial n'est pas vérifié avec un vrai Claude Code en worktree (testé : `worktree.create` réussit sur le dépôt laissé par `init`). Pas de test dans un vrai navigateur du tableau de bord
  (l'autre chantier). `spectoflow update` ne coche pas Brainstorm dans une installation ancienne : c'est le premier `next` (revue en attente) ou l'agent (`workflow enable "Brainstorm"`).
- **Tests.** Racine 1 107 / 1 107 (1 060 avant) : `init-git` (dépôt vide sans commit + un worktree possible, aucun dépôt, la CLI et `--no-commit`, un dépôt avec des commits intact, un dossier non vide où seuls les fichiers de spectoflow sont
  committés, des fichiers déjà indexés, pas d'identité, un sous-dossier d'un autre dépôt), `workflow-adapt` (Brainstorm allumé et résolu en `clarify`, le journal sans « switched off », les quatre cas, `type=new` déduit, `assumed`, les indices dans deux
  langues, une installation d'avant, le cerveau), `task-status` (la commande : un seul octet changé, `finish` par mode, `done` sans `--confirmed`, intervalles, `block --note`, refus ; le filet : début, fin en `semi`, en `autopilot`, un agent qui a
  utilisé `finish`, `--task`, un correctif sans plan ; le cerveau, le skill, les shims, les droits), `customize-brief` (le brief et ses formes, l'exemple valide, pas de propositions ni de module, les briefs skill et agent, la phrase `--auto`,
  l'agent reçoit le brief par la CLI **et** par `startRun`, la CLI valide ou refuse, `--print`, les onglets : allumer, éteindre, noms courants, Personnaliser, liste sauvegardée gardée, la vraie CLI). Mis à jour : `flow-announce`, `flow-cli`,
  `flow-orchestrator`, `flow-prepare`, `modules`, `studio-ui` (la liste des onglets vit dans `nav.js`), `dashboard-backend` (un dépôt git existe après `init`).

### D92 — le tableau de bord montre le travail d'un agent qui conduit le run depuis son terminal (barre « travail en cours », plan du run, tiroir d'étape, fin du clignotement)

- **Pourquoi.** Premier vrai essai de la 1.0.0-rc.1 (`carnet-prets`) : Claude Code a conduit tout le run avec `spectoflow next` / `done` (`driver:'agent'`) et le tableau de bord n'a rien montré pendant ce temps — il ne connaissait que les runs qu'il
  avait lancés lui-même. Cinq plaintes, toutes côté tableau de bord : (1) aucun signe de travail en cours ; (2) l'onglet Workflow disait « Brainstorm skipped » sans rapport avec ce qui s'était passé ; (3) la page « clignote » de temps en temps ;
  (4) « En cours » toujours à 0 ; (5) le popover d'une étape est illisible et ne dit ni ce que l'étape FERA ni ce qu'elle a FAIT.
- **Cause racine du clignotement (mesurée, hub réel + Chrome sans tête sur une copie du projet).** Chaque événement `change` rechargeait le projet et **reconstruisait toute la page** (≈ 360 mutations du DOM pour une ligne de plan touchée ; 0 quand rien
  ne change : pas de boucle). Ce qui se voit : les barres de pourcentage (`countUp`) repartaient de 0 à chaque rechargement (échantillonnage image par image : 100 → 0 → 5 → … → 100 en ≈ 400 ms) ; les animations infinies (liens du workflow, étape qui
  pulse, point « live ») repartaient de zéro parce que leurs nœuds étaient recréés ; les onglets de navigation étaient retirés puis remis (`insertBefore` à chaque tick) ; les textes statiques (`applyI18nStatic`) étaient réaffectés à l'identique ;
  « Voir plus » du kanban se refermait. Et un agent qui travaille au terminal change des fichiers en continu. Les fichiers temporaires `*.tmp` d'une écriture atomique déclenchaient aussi un rechargement chacun.
- **Correctif à la racine.** (i) `load()` compare la réponse à la précédente : identique → rien n'est reconstruit. (ii) Chaque section est construite dans un **jumeau caché** de son conteneur, puis fusionnée dans la vraie page par `public/dom-patch.js`
  (`patchKids`) : un sous-arbre identique reste le même nœud (animation, défilement, survol, sélection intacts), un texte ou un attribut qui change est mis à jour sur place, un nœud qui porte un écouteur n'est réutilisé que s'il est identique et
  est **remplacé en entier** s'il diffère (aucun gestionnaire périmé). Mesuré : un rechargement sans changement = 0 mutation dans les conteneurs réels ; une tâche qui change = seulement les zones concernées ; les barres restent à 100 ; sur 11 étapes, 9 nœuds
  conservés quand deux changent d'état. (iii) `countUp` ne joue qu'au premier affichage. (iv) Les onglets ne sont déplacés que s'ils sont mal rangés. (v) Les textes statiques ne sont écrits que s'ils diffèrent. (vi) Le hub ignore les fichiers
  `*.tmp` / `*.lock` / swap (`handlers.isNoise`). (vii) Le tiroir d'une tâche / d'une étape ne se reconstruit que si ce qu'il montre a changé.
- **1 · Travail en cours, en direct.** Le hub surveille `.spectoflow/runs/` **et le dossier de chaque run** (un `fs.watch` non récursif sur `.spectoflow` ne voit pas `state.json` changer dans un sous-dossier ; le dossier `runs/` créé après le démarrage est
  repris au premier événement). `project.read` → `flow.run` s'enrichit (`lib/flow/index.js`, lecture seule, clés ajoutées seulement) : `order`, `createdAt`, par étape `name`, `startedAt`, `endedAt`, `summary` (la note de passation), `artifacts`, `check`, `when`,
  `why` + `whyCode` (la raison d'un saut, **codée** : `when` / `disabled` / `module-missing` / `declined` — la page la traduit, elle n'affiche pas l'anglais du serveur), et la fin du journal. `public/stats.js` : `flowActivity()` (pur, testé : étape en cours, étape
  suivante, qui attend quoi — accord ou réponse —, avancement, « périmé » après 30 min sans activité). `public/flow-view.js` : la **barre** en haut de chaque onglet sauf Workflow (étape, « étape n sur N », « piloté par votre agent, depuis son terminal »,
  « démarré il y a … » / « dernière activité il y a … » rafraîchis sans rendu, avertissement si périmé, les boutons Approuver / Annuler de D90 quand une porte attend — on réutilise `agentGate` / `flowGateButtons` —, un bouton « Me prévenir à la fin » qui demande la permission
  de notification, ce que l'agent n'avait aucune occasion de faire depuis un terminal) ; l'indicateur de synchro de la barre du haut (« working · Develop », « waiting for you ») ; une notification quand le run se termine ou s'arrête
  (l'onglet en arrière-plan, comme les autres). Aussi : la carte « Running » dit « agent au travail / depuis son terminal ».
- **2 · Le plan du run dans l'onglet Workflow.** Un interrupteur **Ce run | Fichier workflow** ; quand un run existe (actif ou dernier) on voit son plan : chaque étape *prévue / en cours / terminée / ignorée / attend*, la vraie raison d'un saut dans la langue de l'utilisateur
  (« désactivée dans votre workflow », « module non installé », « inutile pour cette demande : cette étape ne tourne que lorsque… » avec la condition en mots), la note de passation des étapes terminées, la durée, les fichiers produits, le contrôle (tests, santé).
  Une étiquette dit ce qu'on regarde (« CE RUN — EN DIRECT » / « DERNIER RUN » / « FICHIER WORKFLOW »). Sans run : la vue du fichier, avec la phrase qui le dit. La vue « fichier » n'a plus de superposition d'état de run (elle dit ce qui est RÉGLÉ ; la vue run dit ce
  qui S'EST PASSÉ). Constat sur le run du propriétaire : Brainstorm y était bien `skipped` avec la raison « module non installé » — la page ne la montrait pas ; D91 a depuis fait de Brainstorm une étape du noyau.
- **3 · « En cours » / « À valider » comptés pour de vrai.** `stats.normalizeStatus` (source unique, `store.js` l'utilise à la lecture d'un plan) : `%in-progress`, `%doing`, `%wip`, `%review`, `%to-validate`… sont lus comme les six statuts ; `%done` ferme la tâche ; un mot inconnu
  est gardé. « En cours » = les tâches en cours **et** l'étape qui tourne : sans tâche marquée, la carte montre le NOM de l'étape (« Develop · étape : Develop »), jamais un 0 pendant qu'une appli se construit. Le marquage lui-même des tâches par l'agent est l'affaire de D91.
- **4 · Le tiroir d'étape remplace le popover.** Même tiroir que celui des tâches, ouvert depuis le graphe du fichier, le plan du run ou la bande de la carte « Workflow en un coup d'œil » : ce que l'étape FAIT (description en langage courant), QUI (le personnage et son rôle),
  COMMENT (la description du skill + lien vers la procédure complète), les RÈGLES en phrases (« ne tourne que lorsque le changement est standard ou plus grand et la demande n'est pas un correctif », porte d'approbation, contrôle par du code, retour en arrière après un rejet,
  permissions, ce qui précède), et, si l'étape est dans le run : état, raison, durée, tentatives, note de passation, fichiers cliquables (→ Fichiers), coût, question en attente. Le bouton activer / désactiver est conservé, avec une note (« vaut pour le prochain run »). Téléphone,
  clair / sombre, six designs vérifiés.
- **Décisions de conception.** (i) On ne change pas la sémantique du moteur : seulement `overview()` (lecture) s'enrichit. (ii) Les raisons de saut voyagent **codées** et la page les traduit : le serveur n'envoie pas de texte à traduire. (iii) Fusionner dans la page plutôt que
  « mettre en cache par section » : aucune liste de dépendances à tenir à jour, donc aucun risque d'une section périmée. (iv) Le coût : une reconstruction CPU par événement comme avant, mais zéro écriture DOM quand rien ne change.
- **Limites, dites sans détour.** Un nœud réutilisé garde le gestionnaire de l'ancien rendu s'il est identique à l'écran (un gestionnaire qui dépend d'un état invisible serait périmé : aucun cas connu dans le code actuel). Les cartes Board / Info se reconstruisent
  encore quand leurs données changent (seuls les nœuds qui diffèrent sont touchés). Non vérifié : un vrai agent Claude Code / Codex conduisant un run complet pendant que la page est ouverte (le run a été **simulé** avec `spectoflow next` / `done` de ce dépôt sur une copie du
  projet), la notification native (elle se déclenche l'onglet en arrière-plan, après permission : non essayée), le relais en ligne avec une machine réelle.
- **Tests.** `dashboard-live-run` (un vrai hub : les fichiers `*.tmp` / lock / swap ne rechargent rien, un run créé puis une étape terminée **dans** `runs/<id>/` atteignent la page, `project.read` porte le plan, les raisons, les notes ; les statuts réels d'un plan ;
  `flowActivity` ; les chaînes en six langues avec les mêmes `{variables}` ; une condition `when:` en phrases dans chaque langue ; le câblage), `dom-patch` (Chrome sans tête quand il y en a un : identique = 0 mutation et les mêmes nœuds, un changement ne touche que sa ligne, un
  bouton différent est remplacé avec SON gestionnaire).

### D93 — des questions qu'on choisit (dans n'importe quel agent), pas de lignes `::spectoflow` dans un terminal, ce qui se demande au terminal se voit dans le tableau de bord (rc.2)

- **Pourquoi.** Deuxième vrai essai du propriétaire (Claude Code 2.1.322 dans un terminal conduisant `spectoflow next` / `done`, le tableau de bord ouvert à côté, projet `carnet-prets-2`). Cinq plaintes : (1) les questions arrivent en prose
  (« Ma recommandation vous va, ou préférez-vous une autre option ? ») — il veut des questions **qu'on sélectionne**, recommandée en premier, « autre » en texte libre, quel que soit l'agent ; (2) la ligne brute `::spectoflow role=intake kind=clarify msg=…` s'est affichée dans son
  terminal ; (3) ce qui se demande au terminal (questions, validations) n'apparaît pas dans le tableau de bord (« Je valide la spec et je lance la construction ? » : rien à valider côté tableau) ; (4) les questions du chat du tableau de bord doivent être des cartes cliquables ;
  (5) « laisser l'agent activer / désactiver des étapes » doit être activé par défaut. Relecture du run : la porte `gate:user` du Plan **était** en `awaiting_approval` et approuvée depuis le tableau de bord (12 s plus tard) — le manque est donc la question posée PENDANT qu'une étape
  tourne (un « OK ? » sur le brief, la spec) et toute question libre, que le moteur ne connaît pas.
- **Recherche (sources primaires, nov. 2026, agent de recherche + sondes des CLI installés ; jamais deviné).** L'outil natif de **question à choix** de chaque agent de premier rang :
  - **Claude Code — `AskUserQuestion`** : 1 à 4 questions, 2 à 4 options (`label` + `description`), `multiSelect`, une ligne « Other » toujours ajoutée ; disponible par défaut, **absent de `claude -p`** (refusé sans hôte de permission). Source : https://code.claude.com/docs/en/tools-reference.md ; limites : …/agent-sdk/user-input.md.
  - **Codex — `request_user_input`** : options 2 à 3 obligatoires (recommandée en premier, « (Recommended) » dans l'étiquette), « Other » ajouté par le client, pas de multi-sélection. **Mode Plan seulement** (ou `--enable default_mode_request_user_input`, fonctionnalité « en développement », désactivée par défaut) ; `codex exec` la refuse
    (« not supported in exec mode »). Sources : `openai/codex` `codex-rs/core/src/tools/handlers/request_user_input_spec.rs`, `codex-rs/tools/src/tool_config.rs`, `codex-rs/collaboration-mode-templates/templates/default.md` (« Never write a multiple choice question as a textual assistant message » — mais l'outil doit être listé pour le tour).
  - **Kimi CLI — `AskUserQuestion`** (depuis 1.14.0) : 1 à 4 questions, 2 à 4 options, `multi_select`, « Other » ajouté par l'UI ; `--print` (= AFK) le renvoie vide. Source : `MoonshotAI/kimi-cli` `src/kimi_cli/tools/ask_user/__init__.py`.
  - **OpenCode — `question`** : `questions[]` avec `header`, `options` (`label` 1 à 5 mots + `description`), `multiple` ; « Type your own answer » ajouté ; refusé dans `opencode run`. Source : `anomalyco/opencode` `packages/opencode/src/tool/question.ts` (tag v1.19.5).
  - **Gemini CLI — `ask_user`** : `type` `choice` | `text` | `yesno`, 2 à 4 options, « Other » ajouté ; interdit en `gemini -p` (politique `non-interactive.toml`). Source : `google-gemini/gemini-cli` `docs/tools/ask-user.md`.
  - **Cursor — `AskQuestion`** : seulement des fils de forum, **pas de page officielle** : disponible selon le modèle (certains posent la question en texte), ignoré par `cursor-agent -p`. Dit comme tel, avec le repli.
  - **GitHub Copilot CLI — `ask_user`** (depuis v0.0.387, « une question à la fois », réponse libre toujours offerte ; schéma exact non trouvé). **Droid, Auggie, Goose, Kiro, Antigravity** : aucun outil trouvé dans leurs docs → repli en options numérotées.
  Tous (sauf Cursor) ajoutent eux-mêmes « Other » : l'instruction dit de ne PAS en ajouter. Toute question à choix est **indisponible en mode non interactif** de chaque agent : c'est le rôle du protocole `::spectoflow ask` (D84) pour les runs lancés par le tableau de bord.
- **Qui est dans quel terminal.** Variables d'environnement du shell que lance l'agent (registre `shellEnv`) : Claude Code `CLAUDECODE=1` (**vu en direct**) ; Codex `CODEX_THREAD_ID` / `CODEX_SESSION_ID` (lu dans `codex-rs/protocol/src/shell_environment.rs`, **non vu** dans un vrai shell d'agent) ; OpenCode `OPENCODE=1` ; Gemini `GEMINI_CLI=1`
  (doc de l'outil shell) ; Cursor `CURSOR_AGENT` (un fil dit « retirée puis rétablie » : non confirmé) ; Copilot `COPILOT_AGENT_SESSION_ID` ; Goose `AGENT_SESSION_ID` ; Kimi : aucune. Utilisées seulement pour **choisir le texte d'aide** ; sans variable connue, le même texte vaut pour tous.
- **1 · Questions à choix, par agent.** Le registre (`lib/adapters.js`) porte `ask: { tool, how }` et `shellEnv` par agent (source unique, sources citées au-dessus de la table). Le shim racine de chaque agent ne lit que sa propre consigne : `CLAUDE.md` et `GEMINI.md` (fichiers à eux) citent leur outil et ses limites ;
  `AGENTS.md` (partagé par neuf agents) liste les outils par nom — chacun trouve le sien — et renvoie à `spectoflow ask --how`, qui imprime la consigne de l'agent qui l'exécute. Le cerveau (`SPECTOFLOW.md`, 11 959 octets), le skill `clarify` et les commandes `/sf` / `/sf-spec` disent la même chose :
  une question à la fois, 2 à 4 options, recommandée en premier avec sa raison, pas d'« Other » de soi-même, repli en options numérotées + « ou dites-moi autre chose » ; un « OK ? » sur un brief / une spec / un plan est une question aussi (`--kind approval`).
- **2 · Pas de lignes `::spectoflow` dans un terminal.** `lib/surface.js` : le **lanceur** pose `SPECTOFLOW_DASHBOARD_RUN=1` sur tout agent qu'il démarre (`runner.childEnv`, y compris dans le conteneur Docker, jamais sur l'environnement de l'utilisateur) ; sans la variable on est « terminal » (robuste par défaut, jamais
  déduit de la sortie). `next` imprime `Surface: terminal. Do NOT print ::spectoflow …` (et, pour l'agent reconnu, l'outil à utiliser) avec chaque étape remise, `next --json` → `surface` ; `spectoflow ask` refuse un run lancé par le tableau de bord (il imprime la ligne `::spectoflow ask` à la place). Les skills du noyau
  qui disaient « Report via the ::spectoflow sentinel » disent « In a dashboard run only » ; le repli `::spectoflow learn` aussi. L'invite d'un run de chat du tableau de bord dit à l'agent de ne **pas** utiliser son propre outil de question (personne ne peut y répondre) et rappelle la règle à chaque message d'une session reprise.
- **3 · `spectoflow ask` : ce qui se demande au terminal se voit dans le tableau de bord** (`lib/ask-cli.js`, `lib/terminal-ask.js`). L'agent enregistre la question **avant** de la poser avec son outil natif (`spectoflow ask "<q>" --option "Label|pourquoi" … [--ledger "<sujet>"] [--spec …] [--kind approval]`, la première option est la recommandée),
  puis la réponse **après** (`spectoflow ask --answer "<étiquette choisie ou ses mots>"`, `--decided`) — qui écrit aussi la ligne `D-nnn` du ledger de la spec (`lib/ask-ledger.js`, `source: user`). État : `runtime.json → terminalAsk` (volatil, verrouillé) avec le contexte (run, étape) ; la question et la réponse entrent dans le
  journal du chat. `next` / `done` effacent une question que personne n'a fermée ; au-delà de 2 h elle n'est plus montrée. La carte (`public/app.js`, `currentAsk` → `askCard`, mêmes cartes que D84) dit « Claude Code vous pose une question, dans son terminal », montre les options **en lecture seule** et « répondez dans votre
  terminal » ; pour un `--kind approval` : « … vous demande de valider, dans son terminal ». **Quand une porte attend ET que l'agent pose la question au terminal, une seule carte : celle qui a le bouton Approuver** (avec les mots de l'agent) ; `flow approve` après un clic du tableau de bord dit « déjà approuvé » au lieu d'échouer. Notification et ligne
  de la barre « travail en cours ».
- **Peut-on répondre à un agent de terminal depuis le tableau de bord ? Étudié.** (a) **Claude Code : oui, techniquement** — un hook `PreToolUse` sur `AskUserQuestion` reçoit l'entrée et peut rendre `permissionDecision:"allow"` + `updatedInput` contenant les `answers` (clé = texte de la question, valeur = étiquette) : l'outil ne demande plus rien
  (docs hooks, depuis la 2.1.85 ; `timeout` 600 s par défaut, un hook expiré laisse la question normale). **Mais** le hook remplace alors la question du terminal : la personne ne verrait rien là pendant l'attente, et il faudrait écrire dans `.claude/settings.json` (fichier de l'utilisateur). Un hook qui se contente d'**enregistrer** (sans décider) serait la
  synchro automatique, sans la coopération de l'agent — noté en feuille de route, non fait. (b) **Codex** : `PreToolUse` / `updatedInput` existent mais `request_user_input` n'y est pas documenté, et `updatedInput` réécrit les arguments, il ne fournit pas de réponse. (c) **Gemini** : `BeforeTool` peut refuser ou changer les arguments, pas répondre. (d) **OpenCode** : oui par l'API HTTP du serveur
  (`POST /question/:id/reply`) mais pas depuis la TUI ni un plugin. (e) **Kimi** : `--wire` seulement ; ses hooks ne répondent pas. **Retenu, valable pour tout agent : `spectoflow ask --wait`** — l'agent n'utilise pas l'outil natif pour cette question, il se bloque sur la commande (110 s par défaut, `--timeout` jusqu'à 1800 ; sortie 3 à l'expiration,
  il pose alors la question au terminal) ; la carte propose les boutons seulement tant qu'un processus attend vraiment (battement de cœur, 20 s) ; le clic (`ask.answer`, **local, une page de navigateur seulement** — même raisonnement que `flow.approve` de D90 : un garde-fou contre le `curl` d'un agent, pas un mur ; refusé à distance) écrit la réponse, le processus qui attend l'enregistre (ledger, journal)
  et la rend à l'agent. Pour l'utilisateur qui préfère le tableau de bord ; sinon la réponse se donne au terminal. **Deux sens réels** : `--wait` et les portes (`flow.approve`, D90). **Un sens** (le tableau de bord SAIT) : toute question posée au terminal avec `spectoflow ask`. **Ni l'un ni l'autre** : une question que l'agent a posée sans `spectoflow ask`.
- **4 · Les questions du chat du tableau de bord.** Vérifié avec un faux agent qui imprime la ligne de D84, Chrome sans tête, vrai hub : la carte à options apparaît dans le chat, le clic reprend l'agent avec la réponse, la ligne du ledger est écrite. Ce qui manquait : (i) le mot « n'utilisez pas votre outil de question, personne n'y répond » (un agent en `-p` l'appelle sinon et perd un tour) ;
  (ii) le rappel d'une ligne sur les messages d'une session reprise (le long chat d'un vibe-coding ; la note complète n'est que dans le premier prompt) ; (iii) `SPECTOFLOW_DASHBOARD_RUN=1` qui permet à `next` / `ask` d'un agent lancé par le tableau de bord de dire la bonne chose. Non mesuré : combien de fois un vrai agent suit la consigne (une seule réponse de modèle réel serait une anecdote).
- **5 · « Laisser l'agent activer / désactiver des étapes » est activé par défaut** : `templates/config.json` `workflowAutoEnable: true`, absent = activé partout où c'est lu (`flow/index.js` `prepareSteps`, la case de Personnaliser), cerveau et shims (« activez-la vous-même et dites-le ; à `false`, demandez d'abord »). **Jamais seul pour désactiver** : conservé,
  cela ne gêne pas l'adaptation à la demande (adapter = activer). Les projets existants dont config.json dit explicitement `false` (le gabarit l'écrivait) restent à `false` : rien ne distingue un choix d'un défaut, `update` n'y touche pas (`docs/compatibility.md` : une clé n'est jamais réécrite).
- **Budget d'octets.** Cerveau 11 959 / 12 000, noyau 79 935 / 80 000 (README du dossier et skill `clarify` resserrés ; trois lignes inutiles retirées du cerveau).
- **Tests.** `terminal-ask` (enregistrement, `--recommend`, ledger, réponse libre, `--decided`, approbation, run du tableau de bord refusé, `--wait` répondu par un clic navigateur / refusé pour un script / expiration, carte « répondre au terminal », péremption, `next` dit la surface, variable du lanceur, `flow approve` déjà approuvé) ; `flow-prepare` / `workflow-adapt`
  (défaut activé, `false` explicite respecté). Vérifié avec le vrai binaire, un vrai hub et Chrome sans tête : carte lecture seule, carte `--wait` + clic, carte de porte avec la question du terminal, clic Approuver, chat avec faux agent.
- **Non vérifié.** Un vrai Claude Code / Codex / Kimi / OpenCode / Gemini utilisant l'outil natif selon la consigne (aucun n'a été piloté pour ça : l'outil de chaque agent, celui de Claude Code compris, est décrit d'après sa doc et non essayé — un test réel demanderait un vrai run payant par agent) ; `CODEX_THREAD_ID` et les variables des autres agents dans un vrai shell
  d'agent ; un hook Claude Code qui synchronise tout seul ; Windows.


### D94 — le tableau de bord suit l'agent dans son propre worktree git, l'historique d'une tâche, qui travaille, l'étape en cours qui se voit, des noms de capacités qu'on comprend (rc.2)

**Contexte.** Deuxième vrai essai du propriétaire : Claude Code 2.1.322 en « auto mode » a créé SON PROPRE worktree (`.claude/worktrees/carnet-prets`, branche `worktree-carnet-prets`, verrouillé) à l'intérieur du projet et y a tout fait (spec, plan, code, runs). L'appli a été livrée, mais le tableau de bord lisait le dossier enregistré (branche `master`) : ni tâches, ni spec. Pour quelqu'un qui ne connaît pas git, c'est la panique. Constat sur la copie du projet : le dossier `.spectoflow/runs` du worktree est un **lien symbolique** vers celui du dossier principal (les runs, ignorés par git, sont donc les mêmes des deux côtés — ils ne disent rien de l'endroit où est le travail) et ce lien apparaît « non suivi » dans `git status` du worktree (le motif `.spectoflow/runs/` ne désigne qu'un dossier).

**1. Suivre le worktree** (`lib/follow.js`, `worktree.listAll`, op `follow.bring`, `spectoflow bring`).
- **Règle.** `git worktree list --porcelain` (`execFileSync`, jamais un shell). Un worktree est *suivi* s'il contient un projet spectoflow (même sous-dossier du dépôt), si le travail du dossier de l'utilisateur est plus ancien que le sien (plan / spec le plus récent ; le run compte aussi, sauf quand les dossiers de runs sont le même lien : alors seuls les plans décident) **et** s'il n'est pas fusionné (commits que le dossier n'a pas, modifications non enregistrées — hors `.claude/`, `.spectoflow/runs`, `runtime.json` — ou un run en cours depuis moins de 2 h). Un worktree fusionné et propre qui traîne n'est PAS suivi. Plusieurs : l'activité la plus récente ; le travail plus récent de l'utilisateur dans son dossier gagne ; les worktrees de tâche de spectoflow (`spectoflow/<id>`, D79) ne sont jamais suivis ici. Résultat mis en cache 1,5 s.
- **Ce qui se lit / s'écrit là-bas** (`viewRoot`) : plans, specs, workflow, run (`flow.overview`), mémoire du projet, arbre de fichiers, et l'écriture d'un statut / commentaire / ajout de tâche / bascule d'étape — un clic « valider » doit atterrir là où est la tâche. Config, préférences, `runtime.json`, les runs lancés par le tableau de bord restent dans le dossier du projet. La liste des projets du hub compte les tâches du worktree suivi.
- **Bandeau** (`flow-view.js` `renderFollow`, `#followBar`, toutes les pages) : « Claude Code travaille dans une copie isolée de votre projet (branche X). Son travail s'affiche ici ; il reviendra dans votre projet une fois fusionné. » + « Travaille en ce moment » + nombre de commits pas encore dans le projet + « Rien ne change dans votre projet tant que vous n'y ramenez pas le travail » + le bouton **Ramener le travail dans mon projet** (désactivé pendant que l'agent travaille ; en ligne : une phrase renvoie à l'ordinateur du projet).
- **Le bouton** : op `follow.bring` (`POST /api/follow/bring`, **locale uniquement**, dans `LOCAL_ONLY`, et seulement par un fetch de la page — `ctx.browser`, comme l'approbation d'une porte). `follow.bringBack` : la branche vue sur le bandeau doit être celle du moment (sinon 409 « a changé »), refus si l'agent y travaille encore (run `running` depuis < 10 min), si le dossier n'est pas sur une branche, ou s'il a des fichiers SUIVIS modifiés (les fichiers non suivis ne bloquent pas : git refuse lui-même un écrasement ; `config.json`, `dashboards/`, `.claude/`, `runs` ne comptent pas) ; ce que l'agent a laissé non enregistré dans le worktree est enregistré d'abord (jamais `.claude/`, `.spectoflow/runs`, `runtime.json` : sinon le lien symbolique des runs serait commité) ; `worktree.mergeBranch` (`--no-ff`, annulé au moindre conflit : rien ne change) ; les 5 derniers runs sont copiés dans le dossier (ils sont ignorés par git, la fusion ne les porte pas). `worktree.merge` (D79) utilise le même `mergeBranch`.
- **L'agent aussi.** `spectoflow bring` (depuis le worktree) fait la même fusion sans le contrôle « il travaille encore » : c'est lui qui sait qu'il a fini. `spectoflow next` détecte qu'il tourne dans un worktree lié qui n'est pas celui d'une tâche (`follow.linkedInfo`) et imprime le rappel (dis-le à l'utilisateur en une ligne ; avant Deliver et à la fin : `spectoflow bring` en autopilot / yolo, sinon demande d'abord ou bouton ; jamais un projet vide en silence) — aussi à la fin de `done`, et `next --json` → `worktree`. Le cerveau a un point 7.
- **Piège évité en chemin.** Une première version comptait les fichiers non suivis du dossier (un `package.json` à lui) comme « modifications non enregistrées » : trop strict, et sans rapport avec le risque réel d'une fusion.

**2. Historique d'une tâche.** Chaque changement de statut laisse une sous-puce sous la tâche, dans le plan : `  - log: 2026-11-15 13:31 in_progress → to_validate @claude-code · ce qui a été fait ; quoi vérifier` (heure locale à la minute, de → vers, qui, un commentaire d'une ligne). Choix : du markdown comme les `- note:`, lisible, diffable, versionné avec le plan, sans nouveau fichier ni état caché ; `store.parsePlan` les range dans `task.history` (pas dans les commentaires ; une ligne `log:` qui ne se lit pas reste un commentaire), `store.setTaskStatus` écrit la ligne de la tâche ET l'entrée en une écriture (rien si le statut est le même). Qui : l'agent du run (`--by`, sinon l'agent annoncé au run, sinon celui du shell), `me` pour un clic dans le tableau de bord, `spectoflow` pour le filet du moteur. `spectoflow task … --note "…" [--by …]` : la note est le commentaire de l'entrée (« ce qui a été fait » à la fin, « quoi vérifier » en passant à valider) — elle n'ajoute plus une ligne `- note:`. `task-sync` : au début de l'étape, `@spectoflow · l'étape « Develop » a démarré` ; à la fin, la note de relève de l'étape (`--summary`). Le tiroir de tâche montre une frise (de → vers, qui, note).

**3. Qui travaille.** `next --by claude-code --model <id>` (une fois ; sans drapeau le run garde ce qu'il sait ; `CLAUDECODE` suffit à reconnaître Claude Code, un modèle n'est jamais deviné — aucune variable d'environnement ne le donne) est gardé sur le run (`state.by`) et sur chaque étape qui démarre (`node.by`) : `lib/flow/who.js`, `flow.setBy`, vue `overview` et `view`. Montré dans la barre « travail en cours », la barre du run, la ligne de l'étape qui tourne, le tiroir d'étape (« en cours chez » / « réalisé par ») et le tiroir de tâche (« en cours de réalisation »), avec la persona et la compétence de l'étape (calculées côté page depuis le workflow et les agents installés). Le texte vient de l'agent : borné, nettoyé, rendu comme texte.

**4. L'étape en cours se voit.** La bande « workflow en un coup d'œil » du Board suit le RUN quand il y en a un (`P.flow.run`, indépendamment de l'onglet Workflow) : étapes faites cochées, **l'étape qui tourne** (bordure et fond d'accent, pastille « En cours », pulsation douce), « attend votre réponse », « arrêtée », à venir estompées, sautées barrées avec la raison au survol, les flèches suivent ; une légende dit « Suit l'exécution en cours — 3 étapes sur 7 » ou « Dernière exécution ». Sans run : comme avant (activé / désactivé). La vue « Cette exécution » du Workflow reçoit le même traitement (étape qui tourne mise en avant + pastille, à venir estompées, sautées barrées). Rendu par `patchKids` (D92) : une pastille identique n'est pas touchée, donc la pulsation ne repart pas ; `prefers-reduced-motion` coupe les animations (règle globale + règles propres).

**5. Les capacités en mots simples.** `public/caps.js` : `capLabel` / `capWhat` / `capChip` (`cap.<id>` et `cap.<id>.what`, six langues) — intake → « Comprendre la demande », research, analysis, architecture, planning, testing, implementation → « Construire », security, quality, design, operations → « Le mettre en ligne », governance, customization. Montrés sur les fiches d'agents et de compétences (l'id en infobulle), la liste du workflow de l'onglet Info et le tiroir d'étape (un nom + une phrase). Un id inconnu (capacité de l'utilisateur) est montré tel quel. Les ids des fichiers ne changent pas ; un test vérifie que la palette de `capabilities.md` est exactement celle que le tableau de bord nomme. Glossaire dans `docs/ARCHITECTURE.md`.

**Octets.** Cerveau 11 940 / 12 000 (point 7 + `--by --model` + `- log:` / `--note` ; une dizaine de phrases resserrées), noyau 79 976 / 80 000. Le skill `implement` dit d'écrire `--note`.

**Tests.** `test/follow.test.js` (suivi, run en direct, cas non suivis, lien symbolique des runs, plusieurs worktrees, sous-dossier, écritures côté worktree, fusion + runs copiés, refus : agent en train de travailler / dossier modifié / branche périmée / à distance / script / conflit annulé, `next` et `bring` dans un vrai worktree, cerveau) ; `test/task-history-who.test.js` (lignes d'historique, `setTaskStatus`, `who`, `--by --model` gardés sur run et étape, capacités en six langues, chaînes neuves, styles sans dégradé) ; `task-status` (historique du filet du moteur) ; `relay-ops` (`follow.bring` local). Vérifié avec le vrai binaire, un vrai hub et Chrome sans tête sur une COPIE du projet du propriétaire (worktree compris, lien symbolique recréé vers la copie) : bandeau, bouton désactivé pendant que l'agent travaille, bande et plan du run, frise du tiroir de tâche.
**Non vérifié.** Un vrai Claude Code qui suit la consigne du point 7 sur plusieurs runs ; le clic réel sur « Ramener le travail » du projet du propriétaire (copie seulement) ; Windows (liens symboliques) ; une capture en téléphone claire.


### D95a — retours du 3e test réel : étapes activées en cours de run, modules installés à l'activation, onglets rétablis, `next` positionnel

**Contexte.** Troisième vrai essai du propriétaire (projet `modules: []`, installation du noyau, `workflowAutoEnable: true`). Six constats, tous reproduits puis corrigés.

**1. Activer une étape installe son module** (`ops.js` `workflow.toggle`, `modules.missingModule`). Cocher « End-to-end tests » dans le tableau de bord ne faisait que cocher : la skill `write-e2e-tests` vit dans le module `e2e`, absent, et le run affichait « ignorée — module non installé » sous un tiroir qui disait ACTIVÉE. Maintenant, activer une étape dont le module manque passe par `modules.enableSteps` (le même chemin que `spectoflow workflow enable` et `prepareSteps`) ; la réponse porte `installed: [{name, label}]` et la page le dit (« Module … installé pour cette étape »). Une étape cochée dont le module manque (le cas du propriétaire) n'est plus décochée par le clic : il installe. **Appel distant : refusé** (403, message clair « se fait sur la machine qui possède le projet, ou `spectoflow add <module>` ») — installer écrit des fichiers et, pour `e2e`, une entrée MCP qui lance une commande : c'est la décision d'une personne devant la machine, comme pour les autres écritures qui exécutent. Désactiver, ou activer une étape dont le module est là, reste un simple basculement. `project.read` ajoute `moduleMissing` / `moduleLabel` aux étapes du workflow ; le tiroir d'étape (`flow-view.js`) n'affiche plus « ACTIVÉE + module absent » : puce « désactivée » et bouton « Activer l'étape (installe <module>) ».

**2. Une étape activée (ou désactivée) avant de démarrer rejoint (ou quitte) le run** (`engine.syncWorkflow` / `syncEnabled`, `flow.sync`). Le run gardait la copie des étapes prise à sa création : une étape « désactivée dans workflow.md » restait ignorée même après avoir été cochée. Règle : à chaque `spectoflow next` (et dans ce que le tableau de bord affiche — `flow.overview` applique la même synchronisation sur une copie, sans rien écrire), toute étape **pas encore démarrée** (en attente, ou ignorée pour une autre raison que « refusée par l'utilisateur ») suit `workflow.md` ; l'évènement `workflow-synced` (« enabled in workflow.md during the run » / « switched off … ») est journalisé et `next` le dit (`--json` → `workflowChanged`). Une étape terminée, en cours, en attente d'approbation ou en échec n'est jamais touchée, ni un run terminé ou annulé ; sans changement, rien n'est écrit ni journalisé. Limite assumée : une étape activée *avant* une étape déjà faite s'exécute après elle (on ne rejoue rien).

**3. Un re-plan prépare aussi les étapes** (`flow.replan`). `target=local` arrivait par un `next --facts` après Brainstorm : Deliver (FACT_DRIVEN, module devops) restait ignorée parce que seul `startRun` appelait `prepareSteps`. `flow.replan` l'appelle avec les mêmes conditions (run d'agent, `workflowAutoEnable` / revue en attente), relit le graphe, et rend `prepared` ; `next` l'affiche comme au démarrage (`switchedOn`). Le re-plan relit aussi `workflow.md` (point 2). `done` n'a pas de `--facts` : le seul chemin de re-plan de l'agent est `next --facts`.

**4. `spectoflow next "ajouter un export CSV"`** : sans run en cours, le texte positionnel est la demande (`--request` reste valable) ; avec un run en cours, il n'est PAS pris pour une nouvelle demande et `next` le dit (« abort puis next … »). L'erreur sans demande nomme la forme positionnelle.

**5. Les pages reviennent** (`lib/nav.js`). D84 avait réduit la navigation d'un projet noyau à six onglets ; à l'usage, cacher des pages les rendait introuvables. Par défaut : tous les onglets natifs, sauf `notes` et `meeting` (opt-in). Un `config.json → navTabs` enregistré reste respecté tel quel. La signature de `defaults()` ne change pas (les modules et les points d'attention ne changent plus la réponse) ; `why` vaut `core` / `default` / `opt-in`.

**6. Test de non-régression** : dans un projet avec du code dont le dernier run est terminé, `next --request "<nouvelle fonctionnalité>"` démarre un run neuf, `type=feature` (supposé, dit), Brainstorm / Spec / Plan / Develop actifs — vérifié à la main par le propriétaire, maintenant gardé par un test.

**Tests.** `test/flow-workflow-sync.test.js` (toggle + module, étape déjà cochée, refus distant, synchronisation vers le haut et vers le bas, run terminé, re-plan préparé / non préparé, `next` positionnel, run neuf après un run terminé) ; les tests de navigation (`costs-nav`, `studio-ui`, `customize-brief`) décrivent le nouveau défaut. Octets inchangés (cerveau, noyau).
**Non vérifié.** Un vrai agent qui relaie la ligne « workflow.md a changé pendant le run » ; le clic réel sur le bouton « Activer l'étape (installe …) » dans Chrome (la route et les données sont testées, pas le rendu).

### D95b — une tâche à la fois, et « à vous de jouer » : le tour de l'utilisateur est dit (rc.3)

**Ce que le troisième vrai essai du propriétaire a montré** (plan de 7 tâches, mode semi) : (A) toutes les tâches partaient en `in_progress` d'un coup, parce que le filet de `lib/flow/task-sync.js` (`onBegin`) y mettait TOUTES les tâches « à faire » du plan au début de l'étape d'implémentation — avec 20 tâches, vingt « en cours » ; (B) des tâches arrivaient en « à valider » sans que rien ne dise quoi faire, pourquoi, ni quoi vérifier.

**A. `maxParallelTasks`** (`config.json`, entier 1–50, absent ou invalide = 1 ; une addition, listée dans `docs/compatibility.md`). `lib/tasks.js` : `maxParallel`, `startable` (les tâches « à faire », dans l'ordre du plan, sans propriétaire `ops` — la livraison a son étape — et sans dépendance ouverte), `limitProblem`, `sentBack`. Une dépendance est une sous-puce `- note: depends on T-003` (ou `after`, `needs`, `blocked by` suivi d'identifiants) ; elle est levée dès que la tâche visée est « à valider » ou finie (attendre la validation de l'utilisateur bloquerait tout le plan avec une limite de 1). Un run lancé avec `--task T-002` ignore les dépendances (l'utilisateur a désigné la tâche). (1) Le filet du moteur ne démarre que les `maxParallelTasks` premières tâches (moins celles déjà en cours), `onBegin` rend aussi `queued` ; le reste est dit à l'agent (« still to do: … »). La fin de l'étape (`onDone`) ne change pas : une tâche que l'agent a démarrée lui-même et laissée ouverte est fermée, une tâche démarrée par le filet et jamais touchée repasse à « à faire ». (2) `spectoflow task start` refuse au-delà de la limite : « 1 task already in progress (limit 1, config maxParallelTasks): finish one first — spectoflow task finish T-001 », code de sortie 1, `--json` → `{ok:false, code:'limit', limit, inProgress}`, rien n'est modifié (tout ou rien pour plusieurs identifiants ; une tâche déjà en cours n'est pas « une de plus »). `apply(…, {limit:false})` est réservé au filet. (3) `task finish|done|review` imprime « Next: spectoflow task start T-004 — <titre> » (même plan, ordre du plan, dépendances, limite non atteinte ; `--json` → `next`). (4) `done <étape d'implémentation>` avec des tâches du plan encore à faire : un rappel qui les liste (`tasksRemaining` en `--json`), jamais un refus. (5) Tableau de bord : un champ numérique dans Personnaliser (`settings.save`, local et distant : c'est un régulateur, pas de la gouvernance, donc pas dans la liste gardée) ; `worktree.start` refuse en 409 avec les mêmes mots (« finish or validate one first »). (6) Le skill `implement` et UNE ligne du cerveau : tâche par tâche, `task start` → construire → `task finish --note "<fait>; <à vérifier>"` → la suivante.

**B. Le tour de l'utilisateur.** `lib/validate.js` : pour chaque tâche « à valider », `project.read` porte `validation[<id>]` = `why` (le mode, dit par l'interface), `done` (la dernière ligne d'historique qui l'a mise « à valider » : la `--note` de l'agent), `check` (les identifiants `REQ-nnn` du titre résolus dans la spec — celle de l'en-tête du plan `Spec: specs/x.md`, sinon la spec du même nom que le plan, sinon le dossier des specs — en ligne d'exigence + scénarios ; vide = l'interface retombe sur le titre), `how` (les lignes Run / Test de la carte du projet, `.spectoflow/memory.md`) ; jamais de lecture hors du projet, bornée, sans exception. `write-plan` demande la ligne `Spec:` sous le titre. Tableau de bord : une bannière sur le Board (« N tâches attendent votre validation — ouvrez-en une, vérifiez ce qu'elle dit, puis Validez ou Renvoyez ») dont le bouton filtre « à valider » et ouvre la première ; dans le tiroir, un panneau **À vous** (pourquoi / ce qui a été fait / ce qu'il faut vérifier / comment) et deux boutons. Op `task.validate` (`POST /api/task/:id/validate`, relayée avec `project.write` : aucun agent n'est lancé) : **Valider** → `done`, historique `@me` « validated » ; **Renvoyer** exige un commentaire → `todo`, le commentaire est la note de l'historique ET une note de la tâche (`sent back: …` : une exécution isolée la lit dans son prompt) ; 409 si la tâche n'attend pas de validation. Côté agent : `next` / `done` disent de prévenir l'utilisateur (« N tasks are waiting for your check in the dashboard (Board → Validate / Send back), or say 'validate T-001' ») avec la commande de la voie terminal — `spectoflow task done T-001 --confirmed --by user` (renvoyer : `task todo T-001 --note "…" --by user`) ; `next` mentionne une tâche renvoyée (dernière ligne d'historique `to_validate → todo`) avec le commentaire, `--json` → `sentBack` et `toValidate`.

**Octets.** Cerveau 11 965 / 12 000, noyau 79 928 / 80 000 (le skill `implement` a perdu des redites pour faire de la place).

**Tests.** `test/task-limit-validate.test.js` (limite : valeurs, `settings.save`, refus et `--json`, tout ou rien, `Next:`, dépendances, `worktree.start` 409 ; validation : spec / carte, tâche sans REQ, spec hors projet, `task.validate` dans les deux sens et ses refus, tâche renvoyée dans `next`, rappel « en attente de votre vérification », voie terminal, route + relais, six langues, cerveau / skill / octets) ; `task-status` adapté (une tâche à la fois par défaut, parallèle explicite dans les cas qui en ont besoin).
**Non vérifié.** Un vrai agent qui suit « tâche par tâche » sur plusieurs runs (c'est une consigne, pas une contrainte : le filet et `task start` tiennent la limite, rien n'empêche un agent de tout faire d'un coup puis de tout finir) ; un `Spec:` écrit autrement qu'en début de ligne ; des spécifications dont les exigences n'ont pas d'identifiant `REQ-nnn`.

## D96a — la progression montre ce qui est construit, pas seulement ce qui est validé

**Contexte.** Avec D95b, toute tâche terminée reste en `%to_validate` jusqu’au clic de la personne. L’anneau « Progression globale » calculait `done / total` : 4 tâches construites sur 9 affichaient 0 %, alors que les cartes disaient « à valider 4 ». Faux aux yeux de l’utilisateur.

**Décision.** `stats()` garde `done` / `pct` (la part VALIDÉE ; les tableaux de bord personnalisés les lient par `resolveBind`) et ajoute `built` = done + to_validate, `builtPct`, et par phase `built` / `builtPct`. Le chiffre principal partout est la part construite, la part validée reste visible à côté : anneau du Board = `builtPct` avec « 4/9 construites · 0 validées par vous » (deux arcs plats : validé en `--s-done`, en attente en `--s-to_validate`), mesure de la barre du haut (`#globalMeterFill` = construit, clair ; `#globalMeterDone` = validé, plein ; Orbit continue de lire la largeur de `#globalMeterFill`, donc le construit) avec le titre « Progression globale : 44 % construit, 0 % validé (4/9 tâches) », barres de phase du Board et barre d’en-tête de phase en deux tons, tuile Info « {pct}% construit · {done} validées ». Le deuxième ton est un aplat plus clair (pas de dégradé : `test/dashboard-no-gradients.test.js` tient). `charts.js` : `bars` accepte `solid`, `ring` accepte `solid` / `stroke3` ; sans eux, rendu inchangé.

**Clés i18n** (six langues) : `kpi.builtSub`, `kpi.globalTitle`, `info.builtSub`, `phase.sub`.

**Hors périmètre.** La carte projet de la page d’accueil du hub (`hub.js`, `done / total`) a le même défaut ; elle n’est pas traduite et n’a pas été touchée.

**Tests.** `test/dashboard-built-progress.test.js` (stats, phases, graphiques, câblage de `app.js`, six langues) ; `dashboard-stats` adapté (les phases portent `built` / `builtPct`).

## D96b — le moteur peut ajouter une étape au run en cours, quand c'est vraiment nécessaire (rc.5)

**Demande du propriétaire.** Un run ne contenait que les étapes de `.spectoflow/workflow.md` (celles du kit et celles que l'utilisateur a ajoutées) ; le moteur savait seulement les activer ou les ignorer selon les faits (`when`, `FACT_DRIVEN`, `syncWorkflow`). Il faut que, **quand c'est réellement nécessaire — pas à la légère —**, l'agent puisse ajouter une étape au run : par exemple une vraie phase de recherche (une bibliothèque, une API, l'existant) que le workflow n'a pas, entre Brainstorm et Spec.

**La commande.** `spectoflow flow add-step "<Nom>" --reason "<pourquoi CE run en a besoin>" [--after <étape> | --before <étape>] [--cap <capacité>] [--skill <skill>] [--keep] [--json]`. Sans position : juste avant la première étape pas encore démarrée. Avec `--cap` / `--skill` : une persona et une procédure du kit (un skill du kit dont le module n'est pas installé installe le module, comme `workflow enable` ; une capacité ou un skill inconnu est refusé, avec la liste) ; sans : une **étape libre**, que l'agent mène avec son propre jugement (le tour affiche « a free step », ce n'est pas une erreur de résolution). Une étape ajoutée est `optional` et sans `when`.

**Le moteur.** `engine.addStep(state, spec)` est pur : il insère le nœud dans `order`, recopie les dépendances (le nouveau nœud attend ce que l'ancre attendait — `--before Y` : les `needs` de Y, ou l'étape au-dessus ; `--after X` : X) et réécrit celles de ce qui suivait (`Y.needs = [nouveau]` ; avec `--after X`, toute étape non démarrée dont les `needs` contiennent X attend désormais le nouveau ; une étape sans `needs` suit déjà celle du dessus). Seul le futur change : toute étape à partir de la position d'insertion doit être `pending` ou `skipped`, sinon `too-late` ; rien de ce qui a commencé n'est touché. Le nœud porte `added: { by, reason, at, told }`, le journal un évènement `step-added` (étape, raison, qui, position). L'étape rejoint ensuite le plan comme les autres (`plan` + `applyPlan`) : faits du run, mode, rigueur et **règles de politique copiées au démarrage** s'appliquent — une règle `gate` / `signoff` qui la désigne (`on:step=…`, `cap=`, `skill=`) la retient, `yolo` compris ; ajouter une étape ne contourne donc aucune porte. `syncWorkflow` et `replan` ne retirent jamais une étape ajoutée (elle n'est pas dans `workflow.md`, seuls les nœuds du fichier sont resynchronisés).

**Pas à la légère (garde-fous).** `config.json → dynamicSteps` (absent = permis ; `false` → refus `dynamic-steps-off`), `maxAddedSteps` (0–10, absent ou invalide = 2 → `added-steps-limit`), une raison d'au moins 8 caractères (`bad-step`), pas de jumeau d'une étape existante (même nom, ou même couple cap + skill → `step-exists`, avec « activez-la plutôt : `spectoflow workflow enable` »), pas dans le passé (`too-late`), ni dans un run terminé (`run-finished`), ni sans run (`no-run`). Ces deux clés sont des **clés de gouvernance** (`run-guard.js`) : un agent qui les modifie pendant une étape est refusé par `done` — il ne relève pas sa propre limite. Les refus sortent en code 1 ; avec `--json` : `{ ok:false, refused:<code>, reason }`.

**Dire à l'utilisateur, une fois.** `next` imprime « A step was added to this run — tell the user in one plain line » + la phrase (`I added a step to this run: Research — <raison>.`) et `next --json` porte `addedSteps: [{ step, name, reason, by, say }]` ; ensuite `added.told = true` (une seule fois). Le cerveau (`SPECTOFLOW.md`, point 8) dit à l'agent de ne le faire que si la demande exige un travail qu'aucune étape ne couvre, avec une raison, en le disant à l'utilisateur. `flow status` marque l'étape (`added: <raison>`).

**`--keep`.** Ajoute aussi UNE ligne à `workflow.md`, au bon endroit (avant la prochaine étape connue du fichier ; à la fin sinon), `- [x] <Nom> (optional) {cap:… skill:…}` ; si l'étape qui suit nomme ses prérequis (`needs:`), le fichier est réécrit comme le run (la nouvelle étape attend ce que l'autre attendait, l'autre attend la nouvelle). Rien n'est écrit si le fichier avait des erreurs, contient déjà l'étape, ou ne se relirait pas comme un workflow valide (dit : « this run only »). Sans `--keep`, `workflow.md` n'est pas touché.

**Tableau de bord.** `project.read → flow.run.nodes[id].added = { reason, at, by?, cap, skill }` (et `flow status` / `next --json` : `steps[].added`). Le bandeau de l'onglet Board (`fvStripSteps` : les étapes du fichier + celles du run, chacune après l'étape qui la précède dans le run), le plan du run (onglet Workflow) et le tiroir d'étape montrent un badge **Ajoutée** ; le tiroir donne la raison, qui l'a ajoutée, la persona si elle en a une, « cette étape n'existe que dans ce run » et, pour une étape libre, qu'elle n'a ni persona ni procédure. Six langues (`wf.added`, `wf.addedTip`, `sd.addedWhy`, `sd.addedBy`, `sd.addedNote`, `sd.freeStep`). Pas de bouton pour retirer une étape ajoutée : `spectoflow flow skip <étape>`.

**Octets.** Cerveau 11 974 / 12 000, noyau 79 937 / 80 000 (le cerveau a perdu trois redites : « Which memory? », « workflow suggest », la fin de la ligne sur les modules manquants).

**Tests.** `test/flow-add-step.test.js` (moteur : position par défaut, `--after` / `--before` avec `needs`, passé refusé, refus (run terminé, limite, jumeau, étape inconnue, raison, deux positions), politique, `syncWorkflow` / `replan` ; CLI : sans run, sans raison, étape libre jusqu'à la fin du run, dit une seule fois, capacité / skill inconnus, `dynamicSteps`, `maxAddedSteps`, `--keep` en place et recâblé, `--keep` refusé sur un fichier cassé, vues du tableau de bord, clés de gouvernance, six langues, bandeau). Vérifié de bout en bout avec le vrai binaire dans un projet git neuf (`next` → `flow add-step --keep` → `done` → `next` → `flow status` → `done`, doublon et limite refusés).
**Non vérifié.** Un vrai agent qui n'ajoute une étape que quand il le faut (c'est une consigne, les garde-fous bornent le dégât : raison, limite, `dynamicSteps`) ; le rendu dans Chrome du badge « Ajoutée » (le code client est vérifié par des tests de texte et de `fvStripSteps`, pas par un navigateur) ; une étape libre gardée avec `--keep` redevient, dans un run futur, une étape de fichier sans capacité (affichée comme telle, avertissement de résolution habituel) ; un run piloté par le tableau de bord (l'orchestrateur) n'a pas de commande pour ajouter une étape.

## D96c — « Ramener le travail » garde les réglages de la personne (config.json du checkout)

**Le bug (test du propriétaire, carnet-prets-5).** Passer le mode en autopilot dans le tableau de bord écrit `"mode": "autopilot"` dans le `.spectoflow/config.json` du **checkout** (la config reste dans le checkout, D94) et le laisse non commité. La branche de l'agent avait aussi changé ce fichier (profil, modules, environnements : d'autres lignes). `checkoutProblem` ignore volontairement un `config.json` modifié (le tableau de bord y écrit des préférences, ce n'est pas le travail de l'utilisateur), mais `git merge --no-ff` refusait ensuite (« would be overwritten by merge ») et le bandeau affichait le texte brut de git : impossible de ramener le travail.

**Le correctif (`follow.js` `mergeKeepingSettings`, utilisé par `bringBack` et `bringFromWorktree`).** Quand `config.json` est modifié dans le checkout **et** que la branche le touche : on lit le contenu du checkout et la version de `HEAD`, on calcule les clés de premier niveau que le checkout a changées (comparaison profonde, clés retirées comprises), on remet le fichier à `HEAD`, on fait le merge comme avant, puis on repose ces clés par-dessus le fichier fusionné (le checkout gagne pour les clés qu'il a changées : ce sont les derniers réglages choisis) et on réécrit en JSON à 2 espaces + saut de ligne final, **sans commiter**, comme avant. Si le merge échoue (ou toute exception), le contenu d'origine est remis **octet pour octet** puis l'erreur repart : rien n'a changé. Si le fichier n'est pas du JSON lisible, on garde le comportement d'avant, mais l'erreur devient : « Your settings file .spectoflow/config.json has changes that are not saved and could not be read; save (commit) or undo them, then bring the work in. » Sans modification locale, ou si la branche ne touche pas le fichier, le merge est exactement celui d'avant.

**Message en mots simples pour tout fichier.** `worktree.mergeBranch` : quand git refuse de commencer le merge, les fichiers concernés sont calculés sans lire le texte de git (localisé) — modifiés dans le checkout ET changés par la branche (`git diff --name-only HEAD` ∩ `HEAD...branche`) — et l'erreur dit « Some files in your project have changes that are not saved yet, and the work to bring in changes them too (a, b). Save them (commit) or undo them first… Nothing was changed. ». Le texte de git reste dans `GitError.detail` (et `OpError.detail` via `gitOp`), la liste dans `GitError.files`. Un autre échec garde « The merge could not be done, nothing was changed. Git said: … ».

**Tests** (`test/follow.test.js`, vrais dépôts git + worktree) : mode changé dans le checkout + autres clés sur la branche → les deux présents, toujours non commité ; même clé des deux côtés → le checkout gagne ; clé retirée dans le checkout → reste retirée ; conflit réel dans un autre fichier → config restaurée octet pour octet (mise en forme étrange, sans saut de ligne final) ; config illisible → message clair ; autre fichier écrasé → mots simples + `detail` ; `spectoflow bring` côté agent.
**Non vérifié.** Un projet dans un sous-dossier du dépôt (le chemin relatif est calculé comme ailleurs dans `follow.js`, mais aucun test ne le couvre) ; une config modifiée *et indexée* (`git add`) : elle est remise à `HEAD` puis réécrite non indexée ; un clic réel dans Chrome sur le bandeau.

## D97d — une étape activée après coup est prise en compte toute seule (rattrapage)

**Demande du propriétaire.** « Même si un projet est déjà démarré ou terminé, si j'active une étape du workflow (par exemple les tests de bout en bout, désactivés quand le code a été généré), elle doit être prise en compte automatiquement. » Avant : un run terminé est `TERMINAL`, donc activer l'étape ne touchait qu'un NOUVEAU run ; et dans un run en cours `syncEnabled` rendait n'importe quelle étape `pending`/`skipped` à nouveau `pending` quelle que soit sa position — une étape activée AVANT des étapes déjà faites (Analysis après Spec et Plan) rejouait dans le désordre (vérifié sur une copie d'un vrai `state.json`).

**Deux familles d'étapes (`lib/flow/kind.js`, par capacité, jamais par nom).** Étapes de **conception** : capacités `intake`, `research`, `analysis`, `architecture`, `planning`, `design` — elles définissent ce qu'on construit. Étapes de **contrôle / construction** : tout le reste (`implementation`, `testing`, `security`, `quality`, `operations`…) et, par défaut, une étape ajoutée par l'utilisateur sans capacité. Une étape de conception ne se rattrape pas sans refaire ce qu'elle encadre ; une étape de contrôle porte sur le code tel qu'il est et peut passer après coup.

**Dans un run en cours (moteur, `syncEnabled` + `markCatchUp`).** Une étape activée dont la place est déjà passée (une étape qui la suit dans l'ordre du run, ou qui la nomme dans ses `needs`, a démarré ou fini) : *conception* → reste `skipped` avec le code `enabled-late` (« switched on after its place in this run; it will run in the next request »), l'événement `step-enabled-late`, jamais rejouée (`plan` la garde sautée, `keepOnReplan` aussi, ses dépendants la traversent) ; *contrôle* → `pending` en **rattrapage** : `catchUp: true`, elle passe tout de suite (ses propres `needs` sont faits), l'événement `step-catch-up`, et les étapes déjà `done` qui la suivent reçoivent `staleAfter: [<étape>]` (« ran before E2E tests was switched on ») — **jamais relancées automatiquement** (un rejet qui renvoie le travail en arrière efface `staleAfter`). Si les faits sautent l'étape (`when`), ce n'est pas un rattrapage. Une étape activée AVANT que sa place soit passée est une étape ordinaire (`workflow-synced`).

**Deliver.** Il n'est jamais refait automatiquement : quand Deliver avait déjà fini avant un rattrapage, `next` / `done` **proposent** une nouvelle livraison quand tous les rattrapages concernés sont faits (« offer the user a new delivery (not automatic): spectoflow deliver »), et c'est l'agent qui choisit. `next --json` / `done --json` → `redeliver: [{ step, name, because, say, command }]`.

**Run terminé (ou aucun run ouvert) : un run de rattrapage.** Rien n'est stocké : `lib/flow/catchup.js` `pending(root)` le dérive — le dernier run complet terminé, `workflow.md` tel qu'il se lit maintenant, et ce que ce run (plus les runs de rattrapage venus après) a vraiment fait. Une étape de contrôle `[x]`, dont l'agent et le skill sont installés, que ce run avait désactivée (`skipped` code `disabled`, ou absente du run), dont le `when` est vrai avec les faits de ce run, et qui n'a pas été faite depuis, est à rattraper. `spectoflow next` **sans texte** (ni `--task`) et sans run ouvert démarre alors `flow.startCatchUp` : un run `driver: agent`, demande « Catch-up: <étapes> switched on after the last run », contenant **seulement** ces étapes (`needs` et `on-reject` retirés, faits du run terminé, politique du projet), marqué `catchUpRun: true` / `catchUpOf`, chaque étape `catchUp: true`. Fini, il ne recommence pas (les étapes sont « couvertes ») ; un rattrapage annulé n'est pas relancé non plus. Une demande (`next "…"`) l'emporte : le nouveau run contient simplement l'étape. Le garde-fou de budget de `next` s'applique aussi à un rattrapage.

**Où c'est dit.** `next` : « Catch-up — tell the user in one plain line… » (dans un run : `catchUp.items[].say` ; run de rattrapage : `catchUp.say`), « Switched on too late for this run » (une seule fois : `skip.told`, `markLateTold`, clé `enabledLate`), `flow status` (`catch-up`, « ran before … was switched on »). Pas une ligne de plus dans `SPECTOFLOW.md` (11 974 / 12 000 octets inchangés) : tout passe par la sortie de `next`.

**Tableau de bord.** `workflow.toggle` répond `catchUp: { step, mode: 'in-run' | 'next-turn' | 'next-request', steps? }` ; la note dit « s'exécutera dans le run en cours / sur le code actuel au prochain tour de votre agent / à votre prochaine demande » ; pour `next-turn`, en local uniquement et si le chat n'est pas occupé, un bouton **Lancer maintenant** démarre un tour d'agent par le chemin existant (`POST /api/run`, l'agent choisi) avec la consigne « Run `spectoflow next` and follow what it says… » — aucune nouvelle opération. Le plan du run et le tiroir montrent les badges « Rattrapage », « S'applique à la prochaine demande », « S'applique au prochain tour » (`whyCode` `enabled-late` / `catch-up-pending`, `project.read → flow.run.catchUpPending`), et la ligne « Cette étape s'est exécutée avant l'activation de … ». Six langues ; l'aide du tiroir (« le changement vaut pour le prochain run ») est corrigée.

**CLI.** `spectoflow workflow enable <étape>` écrit le même fichier : le même effet (le rattrapage est dérivé du fichier, pas du chemin d'activation — modifier `workflow.md` à la main fonctionne aussi) ; il imprime en plus quand l'étape s'exécutera.

**Compatibilité.** Que des clés ajoutées (`docs/compatibility.md`) : `next --json` `catchUp` / `enabledLate` / `redeliver`, événements `step-catch-up` / `step-enabled-late`, nœuds `catchUp` / `staleAfter` / skip `enabled-late`, run `catchUpRun` / `catchUpOf`, `workflow.toggle` → `catchUp`. `spectoflow next` sans texte ni run ouvert garde son erreur quand rien n'a été activé.

**Tests.** `test/flow-catchup.test.js` : les familles ; moteur (conception tardive reste sautée, une seule annonce, `replan` ne la réveille pas ; conception activée à temps = étape normale ; contrôle tardif = rattrapage qui passe en premier, `staleAfter`, jamais rejouée, offre de relivraison seulement une fois le rattrapage fait ; étape sautée par `when` ≠ rattrapage ; rejet qui efface `staleAfter`) ; CLI dans un vrai projet (run terminé avec E2E coupé → bascule du tableau de bord → `next` sans texte démarre le run de rattrapage d'une seule étape, ne recommence pas ; `workflow enable` en binaire ; une demande l'emporte ; conception tardive après run terminé = `next-request` et pas de run ; rattrapage dans un run vivant ; conception tardive dite une fois ; Deliver proposé et non refait).

**Vérifié pour de vrai.** Le vrai binaire dans un dépôt git d'essai : un run `quick bugfix` mené à `done` avec E2E coupé, puis `workflow enable "End-to-end tests"` (installe le module `e2e`, annonce « at your agent's next turn »), puis `next` sans texte → un run de rattrapage d'une seule étape (`flow log` : `created`, `step-catch-up`, `started`, `done`), `done` termine le run, un second `next` ne recommence pas.

**Non vérifié.** Le rendu des badges et le bouton « Lancer maintenant » dans un vrai navigateur (le JS passe `node --check`, les clés existent dans les six langues, rien n'a été ouvert dans Chrome) ; un vrai agent qui relaie la phrase de rattrapage ; le cas d'un rattrapage dont l'étape demande une porte (`gate`) de politique — il suit le chemin ordinaire des portes mais n'a pas son test ; une étape ajoutée au `workflow.md` par un autre moyen que le tableau de bord ou la CLI est rattrapée de la même façon (dérivation), sans test dédié.

## D97b — l'agent du tableau de bord peut travailler (CLI spectoflow, git local, tests), voit où en est le projet, garde sa conversation, et ne charge plus toute la config de la personne

**Le test du propriétaire (chat du tableau de bord, Claude Code headless).** Cinq problèmes, 6 runs et 2,28 $ avant que le flux démarre : (1) chaque `spectoflow status|next|done|flow|task|ask|context` était refusé (« requires approval ») — `BUILD_COMMANDS` n'autorisait que `dashboard validate|tab|task|skills|agents` — et l'agent a tenté d'écrire `.claude/settings.json`, refusé, si bien que le propriétaire a dû coller deux fois un `echo '{…}' > .claude/settings.json` ; (2) un nouveau projet Python : 84 tests écrits, impossibles à lancer, et `git add` / `git commit` / `git switch` jamais autorisés ; (3) « où en est on ? » répondait « rien de construit » alors que le Board (qui suit le worktree de l'agent, D94) montrait 7 tâches à valider : le chat tournait dans le checkout et son prompt ne disait rien de l'état ; (4) un run échoué ou arrêté supprimait la session du chat, le message suivant repartait de zéro sans résumé ; (5) `claude -p` lancé par le tableau de bord héritait de toute la config globale de la personne (~45 000 tokens de base, 440 noms d'outils MCP différés, 65 skills), relue à chaque appel.

**Permissions (`lib/permissions.js`, `lib/adapters.js`).** Les profils `build` et `deliver` autorisent tout le CLI que le cerveau demande aux agents : `spectoflow next|done|flow|task|ask|status|context|bring|workflow|modules|add|tab|policy` (+ `dashboard validate`, `skills`, `agents`, `deliver|env` en `deliver` seulement). Git local : `add`, `commit`, `switch`, `checkout -b`, `branch`, `stash`, plus les lectures (`status`, `diff`, `log`, `show`). **Refus explicites** (une règle deny l'emporte sur une règle allow, chaque commande avec et sans arguments) : `git push`, `git branch -D`, **`spectoflow flow approve`** (D88/D90 : un agent n'approuve pas à la place de la personne), `dashboard login|publish|logout|unpublish`, `env trust`, `runners allow`. Vérifié avec un vrai `claude -p` (haiku) contre un faux `spectoflow` : `flow approve plan`, `flow approve` seul, `cd sub && spectoflow flow approve x`, `git push`, `git branch -D`, `dashboard login` refusés (dans `permission_denials`) ; `status`, `next`, `flow status`, `task start`, `context`, `done`, `git add/commit/switch -c`, `python3 -m unittest` exécutés. Le profil `read` ne change pas. Un appelant distant (relais en ligne) n'a pas `spectoflow add|modules|workflow` (il ne peut déjà pas installer un module depuis le tableau de bord, D95a). **Pile détectée par les fichiers** (`stackCommands`, borné : 400 entrées, profondeur 2, pas de lecture de contenu, `node_modules` et `.venv` ignorés) : dès qu'il y a un `*.py` ou un marqueur Python (`pyproject.toml`, `requirements.txt`, `pytest.ini`…), `build` ajoute `python3 -m unittest`, `PYTHONPATH=. pytest`, `python3 -m venv`, ruff / mypy / flake8 / black et le `.venv/bin/{pytest,python -m pytest,pip install -r requirements.txt}` du projet ; le `pip install -r requirements.txt` « de la machine » reste au profil `deliver`. Node, Go, Rust, JVM, .NET, Ruby, PHP étaient déjà dans la liste statique (`pytest` et `python3 -m pytest` aussi : le blocage venait sans doute de `unittest` ou d'un préfixe `PYTHONPATH=`). Choix assumé : un pip **dans l'environnement virtuel du projet** est permis en `build` (c'est l'équivalent de `npm install`), le pip global non. **Conséquence à connaître :** une porte « user » qu'un agent relayait (`flow approve` après le oui de la personne dans le chat) n'est plus possible dans un run lancé par le tableau de bord ; `next` et `done` disent alors (surface `dashboard`) « la personne approuve avec le bouton Approve », jamais « lancez flow approve ». En terminal, rien ne change.

**Le chat suit le travail (`ops.js` `chatCwd`, `lib/dashboard/project-state.js`).** Quand `follow.resolve` a un worktree suivi, `run.start` et `ask.answer` lancent l'agent **dans ce worktree** (même sous-dossier que le Board) ; la session retenue porte ce `cwd` et `usableSession` ne reprend qu'une session du même dossier (un changement de worktree donne un run frais, avec récapitulatif). Et un préambule « Project state » (≤ 600 caractères, fonction pure `summarize`) est ajouté à la première invite d'une session **et** quand l'état a changé depuis le dernier tour (empreinte `runtime.chatState.hash`, insensible à l'horloge) : le worktree suivi (branche, commits pas encore ramenés, changements non enregistrés, un agent y travaille), le run de flux (étape en cours, `n/total`, ce qui attend la personne : approbation, question, validation), les tâches par statut, la dernière livraison. Il est **lu dans le projet** (plans, run, git), jamais déduit des tours précédents, et la phrase dit à l'agent de s'y fier.

**La conversation survit (`runner.js`).** Une session est **gardée** dès que l'agent en a laissé une, quel que soit l'issue du run (échec, Stop) ; seule une session que l'agent dit introuvable (« No conversation found with session ID » — mesuré avec un vrai `claude -p --resume <uuid inexistant>` : sortie 1, `session_id` renvoyé tel quel, `errors:[…]`, rien d'autre) est supprimée. Le coût cumulé précédent est conservé quand le run n'a pas rapporté le sien. **Mémoire du chat :** à la fin de chaque run de chat (ni tâche isolée, ni étape de flux) le texte brut de l'agent est enregistré **une fois** dans `runtime.messages` — `{ kind:'agent-text', runId, run, text }` (`runId` comme les autres messages, `run` en alias pour le chantier UX du chat), la fin de la réponse si elle dépasse 8 Ko. Pour une session non reprise, `handoff()` ajoute à l'invite les 6 derniers échanges (utilisateur + agent, questions posées incluses, ≤ 1 500 caractères). Le client (`app.js` `isShownMessage`) **n'affiche pas** ces messages (journal, chat, journal du travail isolé) : la sortie en direct les a déjà montrés ; le chantier D97e en décidera.

**Runs allégés (`permissions.leanArgs`, `config.json → leanRuns`, défaut vrai).** Claude Code seulement, commande du registre seulement, jamais dans un conteneur Docker. `--setting-sources project,local` (réglages utilisateur — plugins, hooks, skills, agents, mémoire — hors du run ; la connexion n'est pas un réglage : OAuth vit dans le fichier d'identifiants, vérifié par un vrai run) ; `--mcp-config <projet>/.mcp.json [+ le serveur « spectoflow » en JSON si spectoflow brain setup l'a inscrit] --strict-mcp-config` (le Playwright du projet et le second cerveau restent, les connecteurs de la personne non). `--mcp-config` accepte plusieurs valeurs : il est **toujours** suivi de `--strict-mcp-config` (un drapeau), jamais du prompt (une première version avait avalé le prompt : « MCP config file not found: …/say hi »). Les arguments sont insérés juste après `claude`, avant les arguments de profil (qui finissent par `--permission-mode <mode>`, puis la reprise et le prompt). **Garde-fou d'authentification :** si les réglages utilisateur portent la connexion (`apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `forceLoginMethod`, ou `env` avec `ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `AWS_*`, `GOOGLE_*`, `VERTEX*`, `AZURE*`…), seul `--strict-mcp-config` est appliqué. `leanRuns: false` rend le comportement d'avant ; la clé est une clé de gouvernance (`run-guard` `GOVERNANCE_KEYS` : un agent ne peut pas la changer pour se donner plus d'outils) et n'a pas d'interface (elle n'est pas dans `settings.save`). La run enregistre `lean: { sources, mcp }`. **Mesuré** (vrai `claude -p`, haiku, « Say hi », via `ops.run.start` dans un projet `spectoflow init` ; deux mesures chacune, la lecture de cache identique à 11 382) : tokens de prompt (entrée + écriture de cache + lecture de cache) **36 455 / 44 097 → 21 043 / 21 048** (−42 % à −52 %), coût du run **0,0051 / 0,0067 $ → 0,0020 / 0,0021 $** (−60 % à −69 %). Mesure brute sans spectoflow : 469 outils (442 d'outils MCP) / 42 200 tokens → 24 outils / 18 800 ; `--strict-mcp-config` seul : 27 700 tokens, 24 outils ; `--setting-sources` seul : 18 800 tokens, 24 outils, 19 skills.

**Fichiers.** `lib/permissions.js`, `lib/adapters.js` (`claudeDeny`), `lib/dashboard/project-state.js` (nouveau), `lib/dashboard/ops.js` (`chatCwd`, `chatContext`), `lib/dashboard/runner.js` (session gardée, `agent-text`, lean), `lib/dashboard/public/app.js`, `lib/flow/cli.js` (texte de la porte « user » pour un run du tableau de bord), `lib/run-guard.js`, `docs/compatibility.md` (`leanRuns`). **Tests.** `test/chat-context.test.js` (17 : listes de permissions et refus explicites, pile Python, lean avec ses garde-fous, état et récapitulatif, `agent-text`, session gardée après un échec et supprimée si introuvable puis récapitulatif, préambule redit seulement si l'état change, chat dans le worktree suivi, texte de `next` en surface dashboard) ; `test/runner.test.js` mis à jour ; `fake-claude.js` apprend les modes `fail` et `lost` et journalise son `cwd`.

**Non vérifié.** Les limites de `leanRuns` avec un Claude Code plus récent que 2.1.322 (les drapeaux sont ceux de `claude --help` de cette version) ; un projet dont l'agent s'appuie sur un skill installé au niveau utilisateur (il ne le voit plus dans un run du tableau de bord : par conception) ; un agent qui, privé de `flow approve`, dit bien à la personne de cliquer sur Approve (le texte de `next` le lui dit, aucun vrai run) ; le comportement de `--disallowedTools` sous `bypassPermissions` (yolo n'a pas de règles deny ajoutées) ; Codex (aucune de ces listes ne le concerne, `leanRuns` non plus) ; `agent-text` dans le relais en ligne (il part avec `project.read`, plafonné à 8 Ko par run, 500 messages).

## D97c — l'onglet Coûts compte tous les runs, lit les sessions du terminal, sépare les jetons et prix le cache correctement

**L'audit du test du propriétaire (carnet-prets-5).** L'onglet affichait 5,63 $ / « 9 runs sur 9 déclarés » / « tous ont déclaré leur consommation » ; la réalité de la session du tableau de bord était 6,04 $ sur 10 runs. Le 10e run avait fini en exit 143 (Claude Code attrape SIGTERM et part de lui-même : `signal` est `null`) : `runner.js` ne gardait l'usage partiel que `if (!usage && signal)`, donc le run n'était ni dans `usage` ni dans `unreported` (idem pour le bouton Stop). Les sessions Claude Code ouvertes dans un terminal (≈ 19,5 M de jetons) étaient invisibles : l'onglet couvrait ~19 % des jetons réellement consommés. « Jetons 4,8 M » additionnait les relectures de cache (96 %), « en cache » mélangeait lectures et écritures (prix ×80 d'écart), le « coût total » est le prix catalogue de l'API sans que rien ne dise qu'avec un abonnement la personne paie son forfait, « Par étape » restait vide (un run de chat piloté par l'agent n'a pas de `flow`), et `budget.js` figeait le cache en lecture à 0,1× alors que le vrai ratio de ce modèle est 0,025×.

**1. Tout run est compté (`runner.js`, `usage.js`).** Un run qui finit sans rapport final (code ≠ 0, tué, 143, crash) enregistre ce que ses événements ont montré (`partialUsage`, drapeau `partial`, `partialRuns` dans les totaux) avec un coût **estimé** seulement si un prix a été appris (`costEstimated`, rangé dans `estUsd`, jamais mêlé au coût déclaré) ; s'il n'a rien montré il compte dans `unreported` ; un run dont la commande n'a même pas pu démarrer (ENOENT) ne compte pas. Le bouton Stop marque le processus (`child.stoppedByUser`) : le run est `stopped`, pas `failed`, même si l'agent est parti en 143. Le KPI « Exécutions » ne dit « tous ont déclaré » que s'il n'en manque aucune ; sinon « N sans chiffres » / « N interrompues — chiffres partiels ». L'id de session de l'agent est inscrit sur le run dès qu'il est connu (`usage.sessionIds`, borné à 400) — de quoi ne pas recompter un run en cours comme « terminal ».

**2. Les sessions du terminal (`lib/terminal-usage.js`).** Lecture seule des transcriptions locales de l'agent. Claude Code : `<CLAUDE_CONFIG_DIR|~/.claude>/projects/<cwd avec tout caractère non alphanumérique remplacé par "-">/<session>.jsonl` (règle vérifiée sur les vraies dossiers : `/home/u/a_b/c.d` → `-home-u-a-b-c-d`, un worktree `/p/.claude/worktrees/x` → `-p--claude-worktrees-x`), plus les worktrees du projet et les dossiers en dessous (filtrés ligne à ligne sur le vrai `cwd`, car `…-carnet-prets-2` commence par le slug de `…-carnet-prets`), plus `<session>/subagents/*.jsonl` (vérifié : leurs messages ne sont PAS répétés dans le fichier principal — 54 messages, 0 en commun). Un message d'API est écrit une fois par bloc de contenu : compté une fois par `message.id`, la plus grande valeur de chaque champ (un bloc streamé porte un `output_tokens` partiel). Par jour UTC × modèle × `entrypoint`. Codex : `$CODEX_HOME/sessions/**/rollout-*.jsonl`, `cwd` de `session_meta`, modèle du dernier `turn_context`, croissance du `total_token_usage` des `token_count` (format non documenté par OpenAI, lu sur de vrais fichiers ; un changement de format fait voir moins, jamais plus). **Pas de double compte :** les sessions que spectoflow a lancées (ids dans les enregistrements de runs et `usage.sessionIds`) sont exclues — pour Claude seulement leurs messages `sdk-cli` (ce qu'une personne a tapé après `--resume` dans un terminal, `cli`, est compté) ; l'exclusion est faite à la lecture, pas à l'import, donc un run qui se termine plus tard est exclu a posteriori. **Incrémental et borné :** décalage d'octets par fichier jusqu'à la dernière ligne complète, queue du dernier message fusionnée (jamais deux fois), fichier raccourci = relu, fichier supprimé = retiré, passe plafonnée en temps (1,5 s) et en octets (48 Mo) avec reprise (`complete:false`), fichiers d'un autre projet mémorisés et jamais relus, récents d'abord. L'état vit dans l'espace de travail du tableau de bord (`projects/<id>/terminal-usage.json`), jamais dans le projet. **Quand :** `project.read` lit l'état (peu coûteux) et, si c'est périmé (5 min), inachevé ou jamais lu, lance une passe en arrière-plan (jamais à la demande d'un appelant distant) puis émet `change` si elle a trouvé quelque chose ; l'op `costs.refresh` (local, bouton « Actualiser ») lit maintenant. **En ligne :** décision — `project.read` porte l'agrégat (jetons par jour / modèle / agent, sans chemin, sans id de session, sans texte), y compris vers le relais, pour que le total du projet soit honnête ; les transcriptions brutes ne quittent jamais la machine. Limites dites : un `--fork-session` copie des messages dans un autre fichier (comptés deux fois, rare) ; un projet dont le chemin dépasse la limite de nom de dossier de Claude Code n'est pas trouvé ; les chemins passant par des liens symboliques sont testés avec le chemin tel quel et son `realpath`.

**Coût des sessions importées.** Seulement avec le prix par jeton appris des runs du tableau de bord pour CE modèle (`rateFor`), avec les ratios du point 4 ; sinon « non déclaré » (jamais deviné). Sur le projet réel : le modèle du terminal (`claude-opus-5-5`) n'a jamais été chiffré par un run du tableau de bord → coût « non déclaré », dit en toutes lettres.

**3. Libellés et KPI.** Jetons séparés en entrée (hors cache), sortie, lecture de cache, écriture de cache (tableau « Types de jetons », colonnes tableau de bord / terminal / total). Titre « Jetons traités » (tooltip) + « jetons neufs » (entrée non cachée + sortie + écriture de cache). Le coût s'appelle « Coût au prix catalogue de l'API » avec en infobulle : avec une connexion par abonnement vous payez votre forfait, pas ce montant. Sections séparées « Exécutions du tableau de bord » / « Vos sessions terminal » et un encadré « Tout, sur cette machine » qui dit ce qu'il comprend. **Par étape :** un run de chat est rattaché aux étapes que le run de flux piloté par l'agent traversait pendant sa vie (`lib/flow/attribute.js` : la plus longue durée de chevauchement est l'étape, les autres sont dans `flowAt.steps`) ; `flowAt:{run,step}` est inscrit au démarrage puis complété à la fin (le run reste un run de chat : sa session continue). Chaînes dans les six langues (`test/studio-ui.test.js` les vérifie). `costs.summarize` : toutes les clés d'avant sont là, seules des clés s'ajoutent (`terminal`, `grand`, `total.newTokens`, `partialRuns`, `dashboardHasData`, `runs[].steps`) ; voir `docs/compatibility.md`.

**4. Ratios appris, pas figés (`lib/pricing.js`).** Un seul 0,1× pour tout était faux : pour `claude-fable-5-2` la ventilation de coût de Claude Code colle exactement à 8 $ / 40 $ / 0,20 $ / 16 $ le million (entrée / sortie / lecture de cache / écriture 1 h), soit lecture 0,025× (5,6300388 $ retrouvés à 1e-7 près ; avec 0,1× le prix unitaire serait faux d'un tiers). Ordre : **appris** (chaque `result.modelUsage` — coût et jetons par modèle — est une équation `coût = a·(in+5·out) + b·lecture + c·W` ; on garde les statistiques des moindres carrés par modèle, `usage.fit[modèle]`, une dizaine de nombres, et on résout à la demande ; utilisé seulement si bien déterminé : ≥ 4 rapports, coefficients positifs, ratios plausibles, résidu < 0,1 %, sinon on retombe) → **famille** (constantes par famille de modèle, chacune avec sa source ; `fable` : lecture 0,025) → **publié** (5 / 0,1 / 1,25 / 2). Le découpage 5 min / 1 h d'un rapport n'est jamais deviné (tout 1 h si le run n'a écrit aucun cache 5 min, au prorata pour un seul modèle, sinon le rapport est écarté). Le coût mid-run estimé du budget (`estimateUsd`) utilise ces ratios.

**Vérifié sur les vraies données (lecture seule, `~/spectoflow-tests/carnet-prets-5`).** Session du tableau de bord : 48 messages uniques, 5 680 224 jetons (entrée 98, sortie 58 298, lecture 5 458 391, écriture 163 437) — les 5,68 M attendus, exclus de la partie « terminal » ; sessions du terminal : 118 messages, 19 545 265 jetons (entrée 213, sortie 75 811, lecture 18 956 966, écriture 512 275, 1 h), le tout `claude-opus-5-5` — les ≈ 19,5 M attendus ; tout le dossier (45 transcriptions Claude et Codex parcourues) en 0,2 s. Tableau de bord de ce projet, avec un 10e run rangé comme « interrompu » : 5,63 $ déclarés + 0,41 $ estimés, « 9 sur 10 déclarés ». Rendu vérifié dans Chrome headless (hub réel sur un projet copie, transcriptions copiées).

**Tests.** `test/costs-d97c.test.js` (17 : prix réels de fable ; ratios appris / refus d'un fit mal déterminé ; `modelUsage` ; run planté en 3 messages = partiel ; Stop sur un agent qui sort en 143 = `stopped` + estimation à part ; run sans rien = « sans chiffres » mais commande introuvable = rien ; id de session inscrit en cours de run ; attribution aux étapes ; import : dédoublonnage par `message.id`, worktree, sous-agents, autre projet, session du tableau de bord exclue, incrémental avec ligne à moitié écrite et message continué, fichier raccourci / supprimé, plafond de temps, Codex, prix seulement appris, `project.read` sans chemin ni id de session et appelant distant sans lecture) ; fixture `write-agent.js` : `STF_EXIT_NOW`, `STF_DIE`, `STF_HANG` ; `relay-ops` : `costs.refresh` local. Racine 1236/1236.
**Non vérifié.** Un vrai Codex (format lu sur des fichiers de sessions réelles, jamais croisé avec un coût) ; la forme exacte de `result.modelUsage` d'une vraie exécution (lue dans la documentation du SDK + le `cost-state` des transcriptions, pas dans un flux réel : le découpage 1 h est géré de trois façons) ; le prix des sessions Opus du terminal (aucun run du tableau de bord ne l'a chiffré) ; un très gros historique de transcriptions (plafonné, mais non mesuré au-delà de 28 Mo) ; la lecture depuis un hub en ligne avec plusieurs machines.

## D97a — Le modèle que fait tourner l'agent : un défaut partout, par persona, par étape

**Le constat (test réel du propriétaire).** Rien ne choisissait de modèle : le `claude -p` du tableau de bord tournait sur le défaut du compte (`claude-fable-5-2`, très cher). Aucune option `--model`, aucun réglage, ni dans les exécutions du tableau de bord ni dans les sessions de terminal.

**Le réglage.** `config.json → models = { default: { <agent>: <id> }, byPersona: { <persona>: { <agent>: <id> } }, byStep: { <id d'étape>: { <agent>: <id> } } }`, tout optionnel (`lib/models.js` : `validate`, `clean`, `resolve`). Un id est un jeton simple `[A-Za-z0-9._:/[\]#@-]{1,100}` qui ne commence pas par `-` (il finit dans un `argv`, jamais dans un shell) ; les clés `__proto__` / `constructor` / `prototype` sont refusées. Précédence pour une exécution du tableau de bord : le modèle choisi pour CE message (argument `model` de `run.start`, validé) > `byStep` > `byPersona` > `default[agent]` > rien (le défaut de l'agent). Un id inconnu (hors listes) est un conseil, jamais un refus. `settings.save` accepte `models` en local seulement ; un appelant distant reçoit 403 (même traitement que `budgets` : cela décide de la dépense — mais refusé explicitement, pas ignoré en silence) ; une valeur invalide est un 400 qui ne change rien. `models` n'est PAS dans les clés de gouvernance de `run-guard` (décision à prendre : un agent peut aujourd'hui changer son propre modèle dans `config.json` pendant une étape sans que `done` le refuse).

**Registre (`lib/adapters.js`).** `modelArgs(id)` par agent : claude `--model`, codex `-m`, gemini `-m`, opencode `--model`, cursor `--model`, copilot `--model` ; kiro, antigravity, kimi, droid, auggie, goose : aucun drapeau documenté que nous ayons pu confirmer → ils tournent sur leur défaut (dit dans l'aide, dans `settings.models.unsupported` et par `model set`). Vérifié avec `claude --help` 2.1.322 et `codex exec --help` 0.166 sur cette machine ; les autres d'après leur doc, non exécutés. Comme `permissions`, c'est du CODE de registre appliqué à la seule commande du registre : un `runners.<agent>` personnalisé est lancé tel quel. `modelPromptFlag: '-p'` (gemini, copilot) : leur chaîne finit par `-p` qui prend le prompt, donc `adapters.applyModel` insère le modèle AVANT ce drapeau — le prompt reste le dernier jeton (`runner.js` ajoute `[...parts, ...resumeTail, prompt]`). Pour claude, les arguments de permission finissent par `--permission-mode <mode>` ; le modèle vient après. `knownAgents()` gagne `model: bool` (additif, `project.read.knownAgents[].model`).

**Où c'est appliqué.** `runner.startRun` (`modelFor`, exporté) : chat, orchestrateur (`persona` = l'agent de l'étape, `step` = l'id du nœud), tâche isolée, `customize`, `ask.answer`. `summarize.js` et `meeting.js` (spawn direct) aussi, avec le défaut du projet. Un appelant distant n'a jamais de choix par message ; les modèles configurés valent pour ses exécutions aussi. **Reprise de session** : `--resume` pourrait garder l'ancien modèle quel que soit le drapeau, donc `usableSession` compare le `modelAsked` de la session (enregistré dans `runtime.sessions.chat` et `n.session` d'une étape) au modèle voulu ; différent → exécution neuve avec le passage de relais, pas de reprise (une session d'avant cette version, sans `modelAsked`, reprend tant qu'aucun modèle n'est configuré). `ask.answer` garde le modèle choisi pour le message quand la session venait d'un choix explicite.

**Sessions de terminal.** `spectoflow model show | list [--agent a] [--refresh] | set <agent> <id> [--persona X | --step Y] | unset <agent> …` (`lib/model-cli.js`). Il écrit `config.json` (une clé ; un fichier illisible est refusé ; rien d'écrit si inchangé) et, pour `default`, le fichier PROJET de l'agent — UNE clé fusionnée, jamais de réécriture (indentation conservée, JSON invalide refusé, rien d'écrit si la valeur y est déjà) : Claude `.claude/settings.local.json → "model"` (personnel ; spectoflow ajoute la ligne à `.gitignore` quand il crée le fichier, car Claude Code ne le fait que pour les fichiers qu'il crée lui-même — vérifié : sans cela `git status` le montrait ; la sortie dit que `.claude/settings.json` le partagerait), Gemini `.gemini/settings.json → model.name`, OpenCode `opencode.json → "model"` (un `opencode.jsonc` existant n'est pas réécrit : la ligne est affichée), Codex : la ligne `model = "…"` pour `.codex/config.toml` est AFFICHÉE (TOML non édité ; Codex ne lit ce fichier que pour un projet de confiance), Cursor / Copilot : pas de fichier projet, exécutions du tableau de bord seulement. `unset` ne reprend dans le fichier que ce que nous y avons écrit. Le même enregistrement a lieu quand le tableau de bord sauve `models.default` (`settings.save` renvoie `modelFiles`). `init` et `update` n'écrivent rien tant qu'aucun modèle n'est configuré ; `update` laisse un modèle configuré tel quel.

**Listes dynamiques (`lib/models.js` `list`, op `models.list`, `GET /api/models?agent=&refresh=1`).** Sources dans l'ordre : alias statiques de Claude (`default`, `sonnet`, `opus`, `haiku`, `fable`, `opusplan`, `sonnet[1m]`, `opus[1m]`) ; `codex debug models` (JSON, seulement `visibility: "list"` — vu en vrai : GPT-6-Luna, GPT-5.6-Terra…), `opencode models`, `cursor-agent models` quand le binaire est sur le PATH (`execFile`, 5 s, 32 Mo, jamais un shell) ; cache d'une heure dans l'espace de travail du tableau de bord (`models-cache.json`, écrit de façon atomique ; un cache périmé vaut mieux que rien quand la commande échoue) ; les modèles vus dans `runtime.usage.byModel` (filtrés par une forme d'identifiant propre à l'agent) ; et seulement sur « Refresh from API » (`refresh`), si `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` est dans l'environnement du hub : `GET /v1/models`, Node `fetch`, 8 s, la clé va dans l'en-tête d'UNE requête vers l'hôte du fournisseur — jamais journalisée, jamais renvoyée, jamais écrite dans le cache. Je n'ai pas lancé `agent models` : `agent` est un nom trop générique pour être exécuté à l'aveugle, et le binaire de Cursor est `cursor-agent`. `models.list` est relayé (`project.read`, une ligne dans `OP_PERMISSIONS`) : un appelant distant n'obtient que la liste statique, le cache et les modèles vus — rien n'est lancé ni récupéré pour lui (`apiAvailable: false`).

**Le modèle qui a vraiment tourné.** Claude : les clés de `result.modelUsage` (toutes : un sous-agent peut tourner sur un autre modèle) → `usage.models` (le modèle de la session d'abord) ; `run.modelAsked` / `modelSource` sur l'enregistrement de l'exécution et dans `run-end` ; `flow.run.nodes[id].models = { used, asked }` → tiroir d'étape (« Modèle : claude-haiku-5-5 », ou « (demandé : haiku) » quand ils diffèrent) ; Costs : les lignes d'exécutions montrent les modèles réels (`byModel` était déjà indexé par modèle ; il reste attribué au modèle de la session — la ventilation exacte de `modelUsage.costUSD` par modèle n'est pas faite). Codex ne dit pas quel modèle a tourné.

**Tableau de bord.** `public/models-ui.js` (chargé avant `app.js`). Personnaliser → **Models** : par agent installé qui accepte un modèle, un `select` (groupes alias / listé par l'agent / API du fournisseur / vus dans vos exécutions / personnalisé) + « Personnalisé… » (champ validé côté page puis côté serveur) ; un volet « Advanced » replié : une ligne par persona (`P.agents`) et par étape (`P.workflow`) pour l'agent actif, avec ce que les autres agents gardent ; bouton « Refresh from API » seulement si une clé est visible ; en ligne tout est désactivé (« réglé sur la machine du propriétaire »). Composeur du chat (widget et onglet Chat) : une pastille `Model: <modèle effectif>` (le défaut du projet pour l'agent choisi, ou « défaut de l'agent ») ; un autre choix vaut pour CE message et se remet à zéro après l'envoi ; masquée en ligne et pour un agent sans option. Toutes les chaînes dans les six langues. `spectoflow next` imprime « Model for this step: X (from models.byStep) » pour un modèle de persona ou d'étape (pas pour le simple défaut, que la session suit déjà par le fichier projet) ; `next --json` → `model: { <étape>: { agent, id, source } }` pour toutes les sources.

**Tests.** `test/models.test.js` (registre et emplacement des arguments, validation et précédence, composition avec les arguments de permission, fichiers projet de chaque agent, `.gitignore`, listes avec exec / fetch injectés, cache, appelant distant, clé jamais renvoyée, `modelUsage`, `settings.save` local / distant / invalide, `models.list`, un vrai spawn d'une fausse commande `claude` sur le PATH qui enregistre son argv — modèle avant le prompt, choix du message, étape, persona, remote, sans modèle, runner personnalisé intact —, reprise de session, CLI, `next`), `test/models-ui.test.js` (chaînes dans six langues, une DOM minimale pour la carte, le sélecteur personnalisé, la pastille, le mode en ligne, Advanced), `test/agents-roster.test.js` (le champ `model`). `docs/compatibility.md` : clé `models`, commande `model`, op `models.list`.

**Vérifié pour de vrai.** Un vrai `claude -p` via `runner.startRun` dans un projet vierge avec `models.default.claude = haiku` : `--model haiku` → `claude-haiku-5-5`, 0,0067 $ ; une session `claude -p` de terminal dans le même projet, sans aucun drapeau, a tourné sur `claude-haiku-5-5` grâce à `.claude/settings.local.json` ; `codex debug models` réel ; la carte Models, un changement de défaut, la note « écrit aussi dans .claude/settings.local.json » et la pastille du chat dans Chrome headless (CDP). **Non vérifié.** Codex / Gemini / OpenCode / Cursor / Copilot avec un vrai `-m` / `--model` (seuls claude et codex ont leur aide vérifiée ici ; gemini, opencode, cursor, copilot ne sont pas installés) ; le fichier `.gemini/settings.json → model.name` et `opencode.json → model` lus par leurs vrais agents ; `GET /v1/models` contre un vrai compte ; le comportement de `claude --resume` avec `--model` (on repart à neuf par prudence).

## D98a — Un chat « pro » : la réponse s'écrit en direct, les étapes se voient, Entrée envoie, voix, terminal, historique par pages

**La demande du propriétaire.** Un chat « ultra professionnel, ultra ergonomique, ultra intuitif », comme les meilleurs chats d'IA et un terminal : voir la réponse se taper et ce que fait l'agent (« Thinking… », « Reading src/x.js », « Running npm test », la sortie repliable), Entrée envoie, la voix, une bulle toujours là avec un panneau agrandissable / plein écran / « ouvrir dans la page Chat », un mode Terminal, du Markdown propre avec copie, un historique qui se charge par pages. Avant : le chat ne montrait que les lignes de texte COMPLÈTES de l'agent (Claude Code ne parlait qu'à la fin de chaque message ; les appels d'outils étaient jetés) dans un bloc brut éphémère, Entrée faisait un saut de ligne (envoi = Ctrl/Cmd+Entrée), `project.read` envoyait tous les messages (jusqu'à 500) à chaque changement, et la page Chat n'avait pas de hauteur propre (c'était la page qui défilait).

**Ce qui arrive en direct (`lib/agent-stream.js`, nouveau, pur).** Mesuré avec un vrai `claude -p --model haiku --output-format stream-json --verbose --include-partial-messages` (2.1.322) : des `stream_event` (`message_start`, `content_block_start` de type `text` / `thinking` / `tool_use` — le nom de l'outil est là, pas son entrée —, `content_block_delta` en `text_delta` / `thinking_delta` / `input_json_delta`), le message `assistant` COMPLET est quand même émis (il porte l'entrée finie de l'outil), les résultats d'outils sont dans des événements `user` (`tool_result`, contenu texte ou liste de blocs). Le parseur (`agent-output.js`, `createParser(kind, { cwd })`) gagne `events()` (ce qui s'est passé depuis le dernier appel) et `steps()` ; les lignes de texte pour le tuyau historique (sentinelles, `said`, session, usage, budget) sont **inchangées**. Quatre sortes d'événements, tous bornés : `text` (`start` quand un nouveau bloc commence), `thinking`, `tool` (`id`, `name`, `target` — annoncé deux fois, au début puis avec sa cible : le fichier **relatif au projet**, la commande sur une ligne, le motif, l'adresse), `tool-result` (`id`, `ok`, les 2 000 premiers caractères, ANSI retiré). **Jamais de ligne `::spectoflow`** dans le texte tapé : un filtre par ligne (`createLineFilter`) retient la fin d'une ligne qui pourrait en devenir une, même coupée en morceaux (« ::spec » puis « toflow … »), et la relâche si ce n'en est pas une. Le travail d'un sous-agent (`parent_tool_use_id`) n'est pas dans le flux. **Secrets :** ce que l'agent a imprimé peut être sur un écran partagé en ligne : les formes courantes (`sk-…`, `ghp_…`, `AKIA…`, `xox…`, `AIza…`, jeton `spf_…`, `Bearer …`, `NOM_KEY|TOKEN|SECRET|PASSWORD=…`) sont masquées (`[hidden]`) dans les cibles, les sorties d'outils et le texte — une courtoisie, pas une garantie, dite dans le code. **Codex** (`--json`) : `item.started` / `item.completed` — `command_execution` (outil `Bash` + sa sortie, `exit_code`), `file_change` (outil `Edit`, les chemins), `mcp_tool_call`, `web_search`, `reasoning` (pensée), `agent_message` (texte, d'un bloc) ; formes de la doc de `codex exec --json`, vues en vrai seulement en partie (D81), fixtures dans `test/chat-stream.test.js`. Les autres agents : lignes de texte, comme avant.

**Du parseur à la page (`runner.js`).** `createDeltaSender` regroupe en au plus un événement par sorte toutes les 50 ms (les morceaux voisins de même sorte fusionnent), borne le texte tapé d'un run à 600 Ko (la réponse gardée, elle, reste la vraie, ≤ 8 Ko), et émet `{ type: 'run-delta', runId, kind, … }`. `run-start` porte `stream: true` ; un `run-line` de stdout d'un run qui streame porte `stream: true` (la page l'a déjà dessiné ; stderr non, il s'affiche). **Seulement pour le chat du tableau de bord** : pas de `run-delta` pour un travail isolé (`task`), et le drapeau `--include-partial-messages` (champ `streamArgs` du registre, `adapters.streamArgs`) n'est ajouté **que** pour la commande du registre elle-même (jamais une commande personnalisée), inséré juste après le binaire (comme les arguments « lean ») pour qu'aucun drapeau variadique n'avale le prompt. Un agent à sortie texte ne produit aucun `run-delta` : ses lignes sont le texte tapé. **Gardé à la fin du run :** le message `agent-text` (D97b) porte en plus `steps` (`[{ name, target, ok? }]`, ≤ 30) et `stepsTotal`, et il est gardé même quand l'agent n'a fait que des étapes (`text: ''`) ; `isShownMessage` le montre maintenant dans le chat (jamais dans le journal : `isJournalMessage`). Au rechargement, la réponse revient avec ses étapes repliées (« 2 steps »).

**La page (`public/chat-logic.js` pur et testable, `public/chat-ui.js`).** *Pas de clignotement (D92) :* un delta ne reconstruit jamais le journal ; la réponse en cours est UN élément mis à jour sur place (un segment n'est redessiné que si sa révision a bougé, au plus une fois par image d'animation), la réponse gardée le remplace quand son message arrive, les messages s'ajoutent à la fin et les anciens à la tête (position conservée). Un tour = des segments `text` (Markdown via `md-lite`, curseur pendant la frappe, bouton **Copier** sur chaque bloc de code), `thinking` (« Thinking… » qui respire, puis « Thought » repliable), `tool` (`<details>` : icône qui tourne / ✓ / ✗, « Reading `src/x.js` » puis « Read `src/x.js` », la sortie repliable) ; trois points pendant que l'agent attend entre deux étapes ; la ligne d'état à côté du bouton **Stop** dit ce qui se passe. Un tour gardé replie les étapes en une ligne (« 12 steps »). Groupement par run (pas de second nom sous un message du même run et du même locuteur), avatar et nom par agent, **heure au survol**, **copier** sur chaque message. Les cartes de question (D84/D93) et d'approbation sont inchangées. `md-lite` : `mdLite(texte, { breaks: true })` garde les retours à la ligne (le chat) et les listes numérotées existent (le défaut reste celui de Markdown). *Clavier :* **Entrée envoie, Maj+Entrée = saut de ligne**, Ctrl/Cmd+Entrée envoie encore ; une saisie en composition (IME : `isComposing`, ou `keyCode` 229 de Safari) n'envoie jamais ; le menu `/` garde Entrée pour choisir (l'écouteur existant fait `preventDefault`, que le nouveau respecte — sans cela la commande aurait été choisie ET envoyée) ; **↑ sur une boîte vide rappelle le dernier message** ; la boîte grandit avec le texte ; un double Entrée avant la réponse du serveur n'envoie qu'un message ; le placeholder le dit (six langues). *Voix :* un bouton micro par zone de saisie (API Web Speech du navigateur, `SpeechRecognition` / `webkitSpeechRecognition`, langue = `config.language` → `en-US`, `fr-FR`, `es-ES`, `de-DE`, `pt-PT`, `it-IT`) : le texte provisoire s'affiche dans la boîte, le définitif s'ajoute ; **caché** quand le navigateur ne sait pas dicter (Firefox) ; refus du micro et réseau expliqués. *Mise en page :* la bulle est sur tous les onglets (cachée seulement en plein écran) ; le panneau s'**agrandit** (720 px × 80 % de la hauteur, mémorisé : préférence `chatSize`), passe en **plein écran** (Échap en sort, retour à la taille d'avant), **« Ouvrir dans la page Chat »** (le brouillon et la vue suivent) ; la page Chat : colonne centrée (≤ 880 px), **hauteur de la fenêtre** (le journal défile dedans, la zone de saisie reste sous lui — avant, c'était la page qui défilait), pastilles agent · modèle du dernier run · mode, Stop visible pendant un run, état vide avec **quatre suggestions** (« Where are we? », « What is next? », « Run the tests », « Review my changes » : un clic envoie). *Terminal :* bascule **Chat | Terminal** dans les deux surfaces (préférence `chatMode`) ; le Terminal montre le flux brut du run en cours ou du dernier (monospace, ANSI retiré, `● Read src/x.js` + la tête de la sortie des outils, `── finished ──`), défile tout seul, **« aller au dernier »** quand on a remonté ; au rechargement, la dernière réponse gardée avec ses étapes ; une phrase dit que c'est une vue, pas un shell — ce qu'on tape part toujours vers l'agent. Tout est dans les six langues (accents français), sans dégradé.

**Historique par pages.** `project.read` envoie les **40 derniers messages** (`runtime.messages` reste là, c'est la queue — tous ses consommateurs : journal, chat, travail isolé, fonctionnent), plus `messagesTotal` et `chatEpoch`. Nouvelle opération **`chat.history`** (`GET /api/chat/history?before=<id | index>&limit=<≤ 60>` → `{ messages, total, hasMore, epoch }`, lecture seule, relayée avec `project.read` : `server/src/relay.js` `OP_PERMISSIONS`, `test/relay-ops.test.js` reste vert). La page charge les plus anciens quand on remonte (un `IntersectionObserver` sur un bouton « Charger les messages précédents », qui ne se déclenche qu'**après** un vrai défilement — un onglet qui vient d'être affiché est en haut un instant et chargeait tout —, le bouton reste un recours) et garde le message qu'on lisait en place. `chatEpoch` change quand le journal est vidé (`chat.clear`) ou condensé (`summarize`) : la page repart de zéro (avant, elle comparait avec la liste complète ; avec une fenêtre glissante, un message qui sort de la fenêtre n'est plus « disparu »). Les messages d'une page chargée plus tôt ne sont jamais jugés périmés.

**Fichiers.** `lib/agent-stream.js` (nouveau), `lib/agent-output.js`, `lib/adapters.js` (`streamArgs`), `lib/dashboard/runner.js`, `ops.js` (`project.read` tronqué, `chat.history`, `chatEpoch` dans `chat.clear`), `summarize.js` (epoch), `routes.js`, `server/src/relay.js`, `lib/prefs.js` (`chatSize`, `chatMode`), `public/chat-logic.js` + `chat-ui.js` (nouveaux, chargés avant `app.js` ; `renderChatLog`, `bubble`, `appendRaw`, `setChat`, `stateFor`… en sont partis), `app.js`, `index.html`, `styles.css`, `i18n.js` (≈ 75 clés × 6 langues), `md-lite.js`, `docs/compatibility.md`. **Tests.** `test/chat-stream.test.js` (18 : un vrai run Claude Code `claude-stream-partial.jsonl`, sans le drapeau, pensée / sous-agent / ligne sentinelle coupée, filtre, cibles et secrets, items Codex, bornes, le chemin complet par le runner avec un faux `claude` qui streame — drapeau et sa place, `run-delta`, secrets masqués, `agent-text` + `steps`, commande personnalisée et travail isolé sans flux, texte borné —, `project.read` tronqué, `chat.history` par id / index / pages, epoch, route et relais), `test/chat-ui.test.js` (13 : clavier, IME, rappel, repli d'un événement dans un tour, tour gardé, familles d'outils, terminal, messages montrés, Markdown, câblage de la page, « pas de clignotement » vérifiable sans navigateur, six langues, préférences), fixtures `fake-claude-stream.js`, `claude-stream-partial.jsonl`.

**Vérifié pour de vrai.** (1) Un vrai `claude -p --model haiku --include-partial-messages` par `runner.startRun` (arguments « lean » + le nouveau drapeau) : les deltas arrivent (7 morceaux de texte étalés sur 475 ms après l'outil `Read`, cible `src/a.js` relative, résultat, réponse gardée avec `steps`, 0,0014 $). (2) Chrome headless (CDP brut, un vrai hub sur un autre port, un faux `claude` qui streame à 140 ms) : 65 vérifications — 40 messages puis 130 par défilement, la position conservée, le bouton « aller au dernier » ; Maj+Entrée, IME, menu `/` (Entrée choisit sans envoyer), ↑ ; la bulle sur le Board, le panneau, la réponse qui grandit sur ≥ 6 pas pendant que l'étape passe de « Reading » à « Read », « Thinking… », les points, Stop visible, aucune ligne `::spectoflow` jamais affichée, **aucun nœud du journal retiré pendant le flux** et les anciens messages sont les mêmes nœuds ; la réponse gardée remplace la vivante (une seule), « 2 steps », le bloc de code et son bouton Copier ; agrandir (420 → 720 px, mémorisé), plein écran (1241 × 876), Échap ; Terminal (étapes, sortie, secret masqué, fin de run, mémorisé) ; « Ouvrir dans la page Chat » (le brouillon suit) ; l'état vide et un clic sur une suggestion ; un rechargement qui rend la réponse et ses étapes ; la dictée avec un faux `SpeechRecognition` (provisoire, définitif, arrêt) et le micro caché sans API. Captures regardées (widget en flux, terminal, page, état vide). **Non vérifié.** Codex de bout en bout (formes de la doc seulement) ; la dictée avec un vrai micro et le vrai service de reconnaissance du navigateur ; Safari / Firefox ; un très long run (milliers d'étapes) ; l'écran partagé en ligne par le relais (les événements `run-delta` y passent comme les autres, non testé avec un vrai serveur) ; le panneau plein écran sur téléphone ; les autres designs que Console en détail (seule la hauteur de la page Chat a été mesurée sur les six).

## D98b — Un seul panneau de détail (redimensionnable, agrandissable), des icônes de menu qui se lisent, un rail Console avec noms et sections

**Retour du propriétaire.** (1) « La petite fenêtre à droite (détails d'une étape, d'une tâche) doit être revue pour s'afficher correctement — au centre, ou à droite mais agrandissable. » (2) « Les icônes du menu ne sont pas intuitives. »

**Un seul composant, trois usages.** `public/drawer.js` (`SpectoDrawer`) remplace les trois fabrications à la main du tiroir (tâche, étape, fichier agent/skill) : en-tête (surtitre, titre, pastilles, agrandir, fermer), **corps qui défile seul**, **pied collant** pour les actions. Trois modes : **côté** (panneau à droite, large de 480 px par défaut), **modal** (le bouton « agrandir » : fenêtre centrée de 1100 px max / 88 % de la hauteur, fond plus sombre) et **feuille plein écran** sous 720 px (ni redimensionnement ni agrandissement). Choix retenu entre « au centre » et « à droite » : les deux, parce que lire une étape à côté du Board et lire un historique long ne demandent pas la même largeur ; le panneau reste le mode par défaut (le contexte reste visible), la fenêtre est un clic plus loin. Largeur : on tire le bord gauche (poignée `role="separator"` focalisable : flèches ← → de 24 px, Maj = 96 px, Début / Fin, double-clic = valeur par défaut), bornée à **360 px … 90 % de la fenêtre** (`clampWidth`), **mémorisée par lecteur** dans la préférence `drawerWidth` (`lib/prefs.js`, `saveSetting` → `prefs.json`, pas `localStorage`). Le mode (côté / modal) n'est pas mémorisé : c'est un choix du moment. Clavier et accessibilité : `role="dialog" aria-modal`, `aria-labelledby` sur le titre, Échap ferme (sauf si la palette ⌘K ou le menu radial d'Orbit sont ouverts : ils prennent leur Échap), **piège à focus** (`trapTarget`), le focus va sur le panneau à l'ouverture et **retourne à ce qui l'a ouvert** à la fermeture, `inert` quand il est fermé, anneaux `:focus-visible`, transitions coupées sous `prefers-reduced-motion` (règle globale).

**Ce qui est dans le pied.** *Valider / Renvoyer* (« À vous ») — la zone de commentaire reste dans le corps, les deux réponses sont toujours à portée quelle que soit la longueur de la page — et *Activer / Désactiver l'étape* avec son aide. Les pastilles (statut de la tâche ; activée, optionnelle, état dans le run, ajoutée, rattrapage pour une étape) vont dans l'en-tête. Rien n'est retiré : « À vous », historique de la tâche, travail isolé, modèle, qui travaille, pastilles de rattrapage fonctionnent comme avant ; `renderStepDrawer` / `openDrawer` gardent leur signature « ne reconstruit pas si rien n'a changé ».

**Icônes.** `public/icons.js` : un jeu unique de 15 icônes sur une grille de 24, trait de 2, extrémités et jonctions arrondies, SVG en ligne sans bibliothèque — **une icône par onglet, clé = id de l'onglet** (`team`, `personalize`, `notes` s'ajoutent ; `agents` et `settings` restent des alias car une page personnalisée les nomme). Chacune est la chose dont parle la page : kanban (Board), bulle (Chat), boîte de réception (Requests), triangle d'alerte (Attention), liste à puces (Backlog), boîtes reliées (Workflow), tête de robot (Agents & Skills), dossier (Files), pièce (Costs), post-it (Notes), calendrier (Daily meeting), « i » cerclé (Info), livre ouvert (Documentation), cerveau (Second brain), curseurs (Personalize). Notes avait l'icône du Backlog : elle a la sienne. Les petites icônes d'action (Run, thème) et celles des étapes de workflow gardent leur grille de 18.

**Rail Console.** Déplié **par défaut dès 1280 px** (noms visibles), icônes seules en dessous avec le nom **instantané** au survol et au focus (la transition a disparu) ; un choix fait avec le bouton du rail prime sur la largeur et reste par navigateur (comme avant). **Sections** « Travail » (Board, Chat, Requests, Attention, Backlog, Workflow, Notes, Daily meeting), « Projet » (Files, Agents & Skills, Second brain, Costs, Info, et toutes les pages personnalisées), « Aide et réglages » (Documentation, Personalize) — `public/nav-groups.js`, pur. Seuls les onglets **activés** sont rangés, l'ordre enregistré (`navTabs`) est **respecté à l'intérieur de chaque section** ; les sections gardent leur ordre. Réalisé avec le CSS `order` : l'ordre du DOM (celui de `applyNavTabs`) n'est pas touché, et les titres ne sont pas des `.tab`, donc le menu radial et la palette ne les voient pas. Contrepartie : l'ordre de tabulation au clavier suit le DOM, pas l'ordre visuel entre sections. Designs horizontaux : libellés gardés (réduits aux seules icônes quand la barre déborde, comme avant — l'onglet actif garde maintenant son nom), mêmes icônes. Orbit : mêmes icônes ; au passage, le menu radial **affichait les onglets désactivés** (il lisait tous les `.tab`, cachés compris) : corrigé ; chaque élément a un `aria-label`. `aria-current="page"` sur l'onglet ouvert, `aria-label` sur la navigation.

**Chaînes** (six langues, accents français) : `drawer.close|expand|collapse|resize|resize.hint`, `nav.aria`, `nav.group.work|project|help`, `nav.rail.expand|collapse|expandShort|collapseShort` ; `test/dashboard-nav-drawer.test.js` les contrôle, et que tout ce que le code lit existe.

**Tests.** `test/dashboard-nav-drawer.test.js` (16) : borne de largeur, glisser / flèches, côté ↔ modal et feuille sous 720 px, taille de la fenêtre, piège à focus, balisage et câblage (un seul panneau, pied, `SpectoDrawer`, pas de `localStorage`), CSS (feuille, plafonds 1100 / 88vh, `prefers-reduced-motion`, focus-visible), préférence `drawerWidth` (validée, hors `config.json`), une icône distincte par onglet sur la même grille et le même trait, chaque bouton d'onglet dessine **sa** icône, sections et ordre conservé, rail, Orbit, chaînes. Pas de dégradé (`test/dashboard-no-gradients.test.js` passe).

**Vérifié pour de vrai** dans Chrome headless (CDP brut, hub de test sur le port 47198, jamais 4319) : rail Console déplié à 1440 px (sombre et clair) avec les trois sections, replié à 1100 px avec séparateurs, Control Room / Mission en barre horizontale, menu radial d'Orbit (clair) ; tiroir de tâche « À vous » en panneau, tiré de 480 à 733 px (largeur rendue au rechargement, enregistrée dans `prefs.json`), agrandi en fenêtre (1100 × 88 vh), fermé par Échap avec le focus rendu à la carte ouverte au clavier (Entrée), parcours de Tab sans sortir du panneau, redimensionnement aux flèches ; tiroir d'étape (pied « Désactiver l'étape ») ; tiroir de fichier agent ; feuille plein écran à 390 px, clair et sombre. **Non vérifié.** Un lecteur d'écran réel ; Safari / Firefox (le piège à focus et `inert` sont standard, mais testés dans Chrome seulement) ; le rail Console entre 820 et 1280 px sur un écran tactile ; le panneau sur le tableau de bord en ligne (même code, même front).

## D98c — Un bouton « Lancer » pour les commandes, et un onglet Connexions : plus de copier-coller, un clic pour connecter GitHub / GitLab / Vercel / Netlify / Cloudflare (première brique de la « fabrique de logiciels »)

**La demande du propriétaire.** Une personne qui n'est pas à l'aise avec la ligne de commande ne doit pas avoir à copier-coller des commandes, et doit pouvoir « cliquer sur Connecter » depuis le tableau de bord local. Deux pièces : un bouton « Lancer » pour les commandes que spectoflow connaît (D98c-1), un onglet **Connexions** (D98c-2).

**1. Le catalogue (`lib/command-catalog.js`) — jamais du texte libre.** Une entrée = un id, un titre et une fonction qui transforme des paramètres VALIDÉS en argv. Un paramètre est une chaîne qui correspond à une expression régulière fixe (`tool` ∈ gh|glab|vercel|netlify|wrangler, `service` ∈ github|gitlab|vercel|netlify|cloudflare, `env` = nom d'environnement en minuscules) ; un paramètre inconnu, manquant ou qui n'est pas une chaîne est refusé ; l'argv est passé au programme comme un tableau, **sans shell**. Entrées : `spectoflow-version` (inoffensive : prouve que le bouton marche), `install-cli {tool}` (npm i -g pour vercel / netlify / wrangler ; pour gh / glab le gestionnaire de paquets que la machine a — Homebrew ou winget sans droits, apt / dnf / pacman avec `root: true` ; aucun installeur reconnu = pas de devinette, le lien de la page d'installation), `install-cli-user {tool}` (npm install -g --prefix ~/.local, proposé quand l'installation globale échoue en EACCES), `connect {service}` (le login du CLI lui-même : `gh auth login --hostname github.com --git-protocol https --web`, `glab auth login`, `vercel login`, `netlify login`, `wrangler login` ; `tty: true`), `disconnect {service}` (`… logout`), `spectoflow-update`, `deliver {env}`, `docker-start` (systemctl start docker, `root: true`, sur Linux ; `open -a Docker` sur macOS ; un conseil sur Windows). Chaque entrée dit `risk`, `tty`, `root`, `timeoutMs`. Windows : seules les cales npm (`.cmd`) passent par `cmd.exe`, avec des mots du catalogue et des paramètres déjà validés.

**2. L'offre, le clic, la sortie (`lib/dashboard/run-command.js`).** `command.offer {id, params}` valide, calcule l'argv, renvoie `{offerId, argv, display, root, tty, admin…}` ; l'`offerId` est signé en **HMAC** avec une clé en mémoire du processus du hub, **expire après 2 minutes, ne sert qu'une fois**, et seulement pour le projet pour lequel elle a été faite (offre modifiée, rejouée, d'un autre projet, d'un autre processus = refusée). `command.run {offerId}` revalide, lance **sans shell** (spawn, cwd = la racine du projet, stdin fermé, délai maximal), **une commande à la fois par projet** (409), diffuse la sortie par SSE (`command-line`, `command-end`) **expurgée des secrets** (jetons de forme connue, `Bearer …`, `clé=valeur`, et la VALEUR de toute variable d'environnement qui ressemble à un secret ; par lignes entières pour qu'un secret coupé en deux par un morceau soit quand même reconnu) et plafonnée (64 Ko). Les événements portent `localOnly: true` : le hub (`hub-server.js`) ne les envoie jamais au relais en ligne. Chaque lancement laisse une ligne dans `runtime.commands` (les 50 dernières : entrée, mots, code, durée, date, `via`) que `project.read` ne donne pas à un appelant distant.

**3. Honnêteté sur ce qui protège.** Les trois opérations `command.*` sont **locales** (`localOnly`, absentes de `OP_PERMISSIONS` du relais, dans `LOCAL_ONLY` de `test/relay-ops.test.js`) et exigent un `fetch` de la page elle-même (`Sec-Fetch-Site: same-origin`, `ctx.browser`, comme `flow.approve`, D90). **Ce n'est pas un mur** : le shell d'un agent atteint le hub en boucle locale et peut forger cet en-tête. Ce qui protège vraiment : le catalogue (aucun texte libre, aucun shell : même un appelant hostile n'obtient que ce que l'agent peut déjà faire de son propre shell), la personne qui voit les mots exacts avant de cliquer et confirme **dans la carte** (jamais `confirm()`), l'offre signée à usage unique, et la ligne d'audit.

**4. Quand ça échoue, ou quand il faut un terminal (`lib/terminal-launch.js`).** Une commande à questions (un login) ne tourne jamais dans le tuyau du tableau de bord : « Ouvrir un terminal avec cette commande ». Linux : gnome-terminal, x-terminal-emulator, xterm, konsole en dernier (selon ce qui est installé et s'il y a une session de bureau) ; les mots voyagent comme paramètres positionnels d'un enveloppeur FIXE `sh -c '"$@"; c=$?; echo; echo "exit $c"; … read _' sh <mots…>` (le `c=$?` corrige l'enveloppeur proposé dans la demande, qui aurait toujours affiché `exit 0`), rien n'est interpolé. macOS : `osascript` avec un script fixe dont le dossier et les mots sont l'`argv` du script (des données), passés par `quoted form of`. Windows : `wt new-tab -d <dossier> cmd /k <mots>`, sinon `cmd /c start`, et un mot qui contient `; & | < > ^ % " \`` est **refusé** (cmd.exe ou Windows Terminal le lirait comme de la syntaxe). « Lancer en administrateur » seulement pour les entrées `root: true` : Linux `pkexec --disable-internal-agent <programme absolu> <mots>`, macOS `osascript … with administrator privileges` (quoted form encore), Windows : aucun bouton, la carte dit d'ouvrir un terminal administrateur soi-même. Après un échec, le serveur frappe de NOUVELLES offres (terminal, administrateur, et l'installation « pour votre utilisateur seulement » quand la sortie dit EACCES) : `command.escalate {offerId, how}`. `which.js` ajoute `~/.local/bin` au PATH des programmes lancés, pour retrouver ce que l'installation utilisateur vient de poser.

**5. Côté agent : `::spectoflow suggest {"id":…,"params":{…}}`.** Une ligne JSON comme `::spectoflow ask` (`lib/suggest.js`) : seulement `id` et `params`, un id du catalogue et des paramètres qui passent la validation du catalogue ; ligne bornée (600 caractères) ; au plus trois cartes par run. Le runner (`runner.js`) en fait un message `kind: 'suggest'` qui ne porte que `{id, params}` (les mots sont calculés par la machine quand la personne demande). Toute autre commande que l'agent écrit reste du texte à copier. `PROTOCOL_NOTE` (lib/ask.js) l'apprend à l'agent du tableau de bord. `approvalLines` ne change pas : l'approbation d'un gate reste le bouton Approuver de `flow.approve`, pas un « Lancer ».

**6. L'interface (`public/cmd-ui.js`, `cmd-ui.css`).** Un composant « carte de commande » réutilisable : le titre, les mots exacts en monospace avec Copier, **Lancer** (puis confirmation dans la carte), la sortie en direct, l'état de sortie, et après un échec les boutons terminal / administrateur / alternative. L'état d'une carte est unique par clé et partagé par tous les éléments qui la montrent (le tchat l'affiche dans le widget ET dans l'onglet ; un rendu de l'onglet Info reconstruit un élément neuf) : une exécution en cours ne perd jamais sa sortie. En ligne, une carte n'exécute rien : le titre et « lancez-la sur l'ordinateur qui fait tourner spectoflow ». Utilisée dans le tchat (`suggestBubble`, un petit crochet dans `bubble()` — le tchat est reconstruit en parallèle par D98a), dans la section Livraison de l'onglet Info (`deliveryHelp` : Docker arrêté → démarrer Docker ; `vercel-missing` → installer ; `platform-auth` Vercel → connecter) et dans l'onglet Connexions. Les chaînes sont dans le fichier lui-même, fusionnées dans `I18N` aux six langues.

**7. L'onglet Connexions (`lib/connections.js`, onglet natif `connections`).** Entre Info et Documentation, activé par défaut, **jamais montré en ligne**. Les sondes lancent les commandes d'état des CLI eux-mêmes — `gh auth status --json hosts` (puis le texte des versions anciennes), `glab auth status`, `vercel whoami`, `netlify status --json`, `wrangler whoami --json`, `docker info` — sans shell, avec un délai, **en cache 60 secondes** (« Revérifier » passe outre). **spectoflow ne lit, ne garde ni n'envoie jamais un jeton** : chaque CLI garde sa propre connexion. Chaque ligne : pas installé (carte « Installer », ou le lien de la page quand aucun installeur n'est connu) · installé, pas connecté (carte « Connecter », qui ouvre un terminal) · connecté en tant que X (« Déconnecter… » replié). Docker (carte « Démarrer Docker »), les environnements d'hébergement déjà configurés (lien vers Info › Livraison), une ligne « spectoflow » avec la carte inoffensive `spectoflow-version`, et la liste « Commandes lancées d'ici ». Op `connections.status {refresh?}` (locale), rafraîchie à l'ouverture de l'onglet et à la fin de chaque carte. Un nom de compte est toujours un mot simple (jamais un texte libre affiché).

**Vérifié pour de vrai.** Le vrai hub sur le port 47298 (jamais 4319) + Chrome headless : l'onglet Connexions rend avec les vraies sondes de cette machine (gh connecté en tant que georgesmomo, glab installé et non connecté, vercel / netlify / wrangler absents, Docker en marche), la carte `spectoflow --version` s'exécute (Lancer → confirmation dans la carte → « ✓ Terminé » + la sortie `spectoflow v…` → la ligne apparaît dans « Commandes lancées d'ici »), 0 exception de page, rendu bureau et téléphone. **Tests.** `test/command-catalog.test.js` (10 : forme de l'argv pour chaque entrée × chaque plateforme × chaque paramètre valide ; aucune métacaractère shell ne passe ; id inconnu / clé de prototype ; gestionnaires de paquets et droits ; `--prefix` ; Docker), `test/terminal-launch.test.js` (7 : argv de chaque OS, rien d'interpolé, `;` refusé sous Windows, administrateur, repli sur le terminal suivant), `test/run-command.test.js` (16 : offre signée / à usage unique / expirée / modifiée / d'un autre projet, exécution avec un faux spawn, sortie, expurgation, plafond, délai, EACCES → installation utilisateur, administrateur, une commande à la fois, audit des 50 dernières), `test/suggest.test.js` (6), `test/connections.test.js` (10 : chaque CLI connecté / déconnecté / absent, Docker, cache), `test/command-ops.test.js` (8 : local seulement, 403 sans `fetch` de page, une vraie exécution de `spectoflow-version`, rien dans `project.read` distant, et une vraie exécution d'agent dont les lignes `suggest` donnent des cartes), `test/cmd-ui.test.js` (8 : six langues sans clé manquante ni `{variable}` différente, le balisage, les crochets de `app.js`, une carte de bout en bout dans un faux DOM). **Non vérifié.** Une vraie connexion `gh auth login` / `vercel login` / `netlify login` / `wrangler login` ni l'ouverture d'un vrai terminal (gnome-terminal, osascript, wt) ni `pkexec` / `osascript … administrator privileges` ni un vrai `apt-get` / `brew` / `winget` : tout cela est testé avec des faux, jamais lancé ; Windows et macOS entièrement ; le format de sortie de `netlify status --json` et `wrangler whoami --json` (lu dans leur documentation, jamais croisé avec un vrai compte) ; une vraie ligne `::spectoflow suggest` écrite spontanément par un vrai agent.

## D99b — De l'aide sur chaque écran (un bouton « ? » et une bulle), et un historique des coûts paginé

**Pourquoi.** Le propriétaire dit qu'il ne comprend pas lui-même beaucoup d'écrans du tableau de bord ; un nouvel utilisateur encore moins. Plutôt qu'une page de documentation à part, l'explication vit à côté de la chose : un petit « ? » près d'un titre ou d'une étiquette ouvre une bulle qui dit ce que c'est, pourquoi ça compte, un à trois exemples concrets et, quand ça s'applique, quoi faire.

**Un seul composant.** `public/help.js` (+ `help.css`) : `<button class="help-btn" data-help="<id>">?</button>` dans le balisage écrit à la main (`index.html`), `helpAdd(noeud, '<id>')` / `helpButton(id)` dans le code (`app.js`, `flow-view.js`, `chat-ui.js` ; `kpiCard`, `ocard` et `infoSection` prennent un dernier paramètre `helpId`). **Un seul écouteur délégué** sur le document : le bouton n'a aucun écouteur, donc le fusionneur de DOM (`dom-patch.js`, qui garde un nœud identique avec son ancien gestionnaire) ne peut jamais lui laisser un gestionnaire périmé. La bulle est un seul élément posé sur `<body>` (`position:fixed`, jamais rognée par une carte ou un défilement), un vrai dialogue pour le clavier (le bouton bascule, le focus entre dans la bulle, Échap ferme et rend le focus au bouton, un clic dehors ferme, pas de `alert` / `confirm` natifs qui bloqueraient le SSE). Placement `helpPlace` (pur, testé) : sous le bouton s'il y a la place, sinon au-dessus, sinon le côté le plus grand avec défilement interne ; centrée sur le bouton et bornée à la zone visible — la `visualViewport` quand le navigateur en a une (une page plus large que l'écran, un zoom), donc correcte à 390 px. Elle suit un re-rendu : si le bouton est remplacé par une copie, la bulle retrouve son jumeau (même id, même rang) ; sinon elle se ferme. Seulement des variables de design (`--surface`, `--line`, `--ink`, `--signal`…) : les six designs et les deux thèmes, sans code par design ; pas de dégradé (test existant).

**Les mots.** `public/help-text.js` : une entrée par id (`t`, `what`, `why`, `ex` 1 à 3, `do` facultatif), **six langues**, fusionnée dans `I18N` sous `help.<id>.<champ>` (comme `cmd-ui.js` fusionne ses propres textes). 85 sujets. Écrits d'après le code (jamais inventés) : `docs/ARCHITECTURE.md` (capacités en mots simples), `engine.js` / `SPECTOFLOW.md` pour les modes (manual / semi / autopilot / yolo), `lib/costs.js` et les textes existants pour les coûts (prix catalogue de l'API ≠ abonnement ; jetons input / output / cache lu / cache écrit ; « non déclaré » jamais zéro), `lib/brain.js` et `lib/project-memory.js` pour les catégories.
**Où** : Tableau (progression globale construit / validé, « À vous : valider », bandeau « agent dans sa propre copie » / Ramener, bandeau « travail en cours », donut, courbe périmètre / livré, vue d'ensemble du workflow, phases, journal / specs / en cours), Demandes, Attention, Backlog, Workflow (vue « Ce run » / « Fichier workflow », étapes, portes / conditions / contrôles, progression du run, étapes « Ajoutée », rattrapage, Analyser le projet), Agents et Compétences (agent ≠ skill), Fichiers, Coûts (budgets, budget d'équipe, tout sur cette machine, runs du tableau de bord, sessions du terminal, prix, jetons, par jour / étape / agent / modèle, types de jetons, runs récents), Notes, Réunion, Second cerveau (le carnet « Vous » et « Ce projet », ajout direct, « À confirmer », « Déplacer vers… », et **chaque catégorie** avec des exemples : profil, préférences, style de travail, à éviter, fiche projet, conventions, pièges, glossaire, contraintes — la vraie liste du code), Chat (vue Terminal, pastilles agent / modèle / mode, commandes `/`, voix, Résumer / Effacer), Info (projet, runners, comptes, specs, workflow, livraison et environnements, politique et bac à sable), Connexions, Documentation, Personnaliser (agent actif et runs allégés, mode d'autonomie, tâches en parallèle, activation auto des étapes, design, langue, modèles défaut / par persona / par étape, onglets, commandes, Étendre spectoflow).
`test/help.test.js` échoue si un id utilisé par une page n'a pas de texte dans l'une des six langues (mêmes champs, mêmes `{variables}`, même nombre d'exemples, `do` présent partout ou nulle part — un `do` vide retomberait en anglais), si un sujet écrit n'est placé nulle part, ou si une catégorie de mémoire n'est pas expliquée. Les traductions ont été faites par sous-agents d'après les libellés déjà présents à l'écran dans chaque langue ; **non relues par une personne** de ces langues.

**Historique des coûts paginé.** Constat : `project.read` n'envoyait pas tout mais **une coupe fixe de 40 runs, sans « voir plus »** (et le runtime n'en garde que 100) — le propriétaire avait raison. Maintenant `costs.summarize` envoie la première page (20 runs, les plus récents) avec `runsTotal` / `runsPage`, et l'op **`costs.runs {offset, limit}`** (route `GET /api/costs/runs`, lecture seule, **relayée avec `project.read`** dans `server/src/relay.js`) sert les autres, 50 au plus par appel. `lib/costs.js` : `runsPage` (bornes, runtimes douteux), `runRow` factorisé. Interface : un pager sous le tableau (« ‹ Préc. · 21–40 sur 87 · page 2/5 · Suiv. ›», les chaînes et le style du pager du Backlog réutilisés), page 1 = ce que `project.read` porte, les autres chargées à la demande et gardées jusqu'au prochain run (clé = total + id du plus récent) ; `SpectoStats.pageWindow` (pur, testé). Piège trouvé : le fusionneur de DOM garde un bouton identique avec son ancien gestionnaire — les gestionnaires Préc. / Suiv. lisent donc la page courante au clic au lieu de capturer `w.page`.

**Vérifié pour de vrai.** Un vrai hub (port 47213, `SPECTOFLOW_HOME` jetable, projet jetable avec 87 runs) + Chrome headless (port 9611, protocole DevTools, sans dépendance) : bulles ouvertes au clic et au clavier (Entrée ouvre, Échap ferme et rend le focus), clic dehors, retournement au-dessus, survie à un re-rendu, français, designs console / orbit / obsidian / mission en clair et sombre, téléphone 390 px (bulle dans la zone visible), pager 1 → 5 et retour (20 / 20 / 20 / 20 / 7 lignes, « 81–87 sur 87 », Suiv. désactivé). **Non vérifié** : une relecture des cinq traductions par un locuteur ; l'op `costs.runs` à travers un vrai serveur d'équipe (testée comme route + permission, pas en bout en bout) ; les lecteurs d'écran. **Constaté, pas corrigé** (zone de l'autre agent) : à 390 px l'onglet Coûts déborde latéralement (`.costs-days`, les barres par jour) — la bulle reste dans la zone visible grâce à la `visualViewport`, mais la page elle-même défile de côté.


## D99a — Passe d'assurance visuelle du tableau de bord local : texte coupé à gauche, plein écran qui cache la page, tableaux et barres qui élargissent la page

**La demande du propriétaire (captures d'écran).** (1) Du texte coupé **à gauche** à plusieurs endroits : le bandeau de mise à jour (« …0-rc.6 ; v1.0.0-rc.7 est installé. ») et le panneau de chat agrandi (« …n agent », des lignes qui commencent au milieu d'un mot, « …arize Clear »). (2) Chat en plein écran : cliquer un onglet change la page *derrière* le chat, on ne voit rien.

**Méthode.** Un vrai hub (`SPECTOFLOW_HOME` jetable, port à part, jamais 4319) sur un projet jetable (18 tâches, 28 messages dont de longs messages d'agent, bandeau de mise à jour obtenu en rétrogradant `.manifest.json` à rc.6, 30 jours de coûts), piloté par Chrome headless via CDP (Node seul, aucune dépendance). Les 14 onglets × 1440 / 1280 / 1024 / 390 px × Console sombre (rail ouvert et fermé) + Console claire + Orbit clair/sombre, le widget en normal / large / plein écran. Chaque capture a été regardée, et un audit DOM a été rejoué à chaque combinaison (texte hors fenêtre, sous le rail, coupé à gauche par un ancêtre, page plus large que la fenêtre — `body` a `overflow-x:hidden`, donc un excès est *coupé sans barre de défilement*).

**Ce qui était cassé, et pourquoi.**
1. **Console : le rail (fixe, 72 ou 208 px, z-index 30) recouvrait tout ce qui est hors de `.stage`** — le correctif du pied de page (D42) n'avait pas été étendu aux trois bandeaux frères de `.stage` : `#updateBar`, `#offlineBar`, `#yoloConfirm` (début de phrase mangé à tous les écrans ≥ 821 px, rail ouvert ou fermé). Ils prennent maintenant `margin-left:var(--cx-rail-w)` comme `.app-footer` (0 sous 820 px, où le rail devient une barre du bas).
2. **Le chat en plein écran glissait sous le rail** (`left:12px`, même z-index, le rail vient après dans le DOM) : c'est la capture « …n agent ». `chat-ui.js` mesure maintenant ce qu'il faut laisser libre (`chatFullInsets` : le rail vertical, sinon l'en-tête — onglets du haut, bouton d'Orbit, menu du téléphone —, le bouton rond d'Orbit sur téléphone), pose `--chat-full-left/top/bottom` (`fitChatFull`, rappelée au redimensionnement et par un `ResizeObserver` sur le rail quand on l'ouvre ou le ferme). Sans rien à protéger, la marge reste 12 px.
3. **Plein écran + clic sur un onglet** : `navigateTab` n'y touchait pas. `leaveChatFull()` (retour à la taille d'avant, `chatSizeBase`) est appelée au début de `navigateTab` — donc aussi pour le palette ⌘K, la radiale d'Orbit, les liens des tiroirs — sauf pour l'onglet Chat lui-même, ainsi que par le bouton retour du navigateur (`popstate`) et le bouton menu du téléphone.
4. **Le widget plus large que la fenêtre** : `.chat[data-size=large]` valait `96vw` avec `right:20px` (4 px hors écran sous 500 px) ; sous Console un panneau de 720 px sur une fenêtre de moins de ~950 px passait aussi sous le rail. Largeurs en `calc(100vw - 40px)`, plafond `100vw - rail - 32px` sous Console, `overflow:clip` (un `overflow:hidden` peut être défilé par programme : un focus ou une sélection décalait tout le panneau vers la gauche).
5. **Un mot sans espace (chemin, URL) élargissait le journal** : `.msg.agentmsg .bubble` n'avait pas `overflow-wrap` (le texte sortait du panneau, coupé à droite) ; et le message gardé d'un run (`.turn`) devenait une colonne `flex-start` (`.msg.agentmsg` bat `.turn` en spécificité) où la largeur est celle du contenu : un bloc de code élargissait toute la réponse. `max-width:100%` sur `.turn-main` / `.turn-body` (le bloc de code défile dans son cadre), `overflow-wrap:anywhere` sur les bulles, journaux sans défilement horizontal.
6. **Console, téléphone : la barre du bas ne montrait qu'une icône** — `.tabs{justify-self:center}` (styles.css) réduit à son contenu (814 px) et centre au-delà des deux bords un élément absolu en `width:auto` ; `justify-self:stretch` (même cause, même correctif pour le menu déroulant des autres designs sous 900 px).
7. **Orbit, téléphone : le bouton rond « fixe » était posé sur le coin de l'en-tête**, par-dessus le bouton menu — `.topbar` a un `backdrop-filter`, donc devient le bloc conteneur d'un enfant `position:fixed`. `backdrop-filter:none` sous 900 px : le bouton retrouve le coin de la fenêtre.
8. **Documentation / Info sur téléphone** : `grid-template-columns:1fr` (= `minmax(auto,1fr)`) laissait un tableau de 720 px élargir sa cellule, donc la page à 790 px, **coupée sans défilement** (la colonne « Statut » et les liens avaient disparu) → `minmax(0,1fr)` + `min-width:0` : le tableau défile dans sa carte.
9. **Coûts sur téléphone** (demande ajoutée par l'orchestrateur) : même cause — 30 barres par jour (46 px chacune) dans une grille `1fr` élargissaient la page à 1620 px au lieu de 390. `.overview-top` en `minmax(0,1fr)` sous 900 px, `.ocard{min-width:0}`, `.costs-days{max-width:100%}` : les barres défilent dans leur carte.
10. **Plus petits.** Backlog avec le rail ouvert (fenêtre de 1024 px) : Statut / Propriétaire / Niveau étaient hors de vue derrière un défilement tout en bas du tableau → titre et phase passent à la ligne sous 1180 px, la pastille de statut reste sur une ligne. Page Chat sur téléphone : les deux listes déroulantes tiennent sur une ligne avec Résumer / Effacer (la seconde ligne glissait sous le champ de saisie collant) et le champ laisse une colonne au bouton rond (il couvrait « Orchestrer ») ; le bouton reste toujours là (test de D98a inchangé). Demandes et commandes (Personnaliser) : le titre passe à la ligne au lieu de finir par « … ».

**Laissé tel quel, volontairement.** Les tableaux (Backlog, Documentation) et le pipeline du Workflow défilent horizontalement dans leur carte quand la fenêtre est étroite (la barre fine est sous le pli d'un long tableau) ; le bouton rond du chat recouvre le coin bas-droit du contenu en fin de page (comme avant, le pied de page lui laisse 92 px) ; sur téléphone la page Chat dépasse le bas de la fenêtre de la hauteur du bandeau (la barre d'outils est alors cachée tant qu'on n'a pas défilé).

**Fichiers.** `lib/dashboard/public/{styles.css, chat-ui.js, app.js, designs/console.css, designs/orbit.css}`. Aucun format, drapeau, clé de config ni nom d'opération touché (`docs/compatibility.md` inchangé). **Tests.** `test/dashboard-layout-qa.test.js` (14) : `leaveChatFull` / `setChatSize` exécutés contre une page factice (retour à la taille d'avant ; marge à droite d'un rail de 208 px puis de 72 px ; pas de marge pour une barre horizontale), `navigateTab` / `popstate` / bouton menu appellent `leaveChatFull` sauf pour `chat`, et les règles CSS ci-dessus.

**Vérifié pour de vrai.** Capture avant / après de chaque point ci-dessus en Chrome headless (la page de Coûts mesurée à 1620 px de large pour une fenêtre de 390 avant, 390 après ; plein écran + clic sur Backlog : `activeTab=backlog` avec `data-size=full` avant, `normal` après, et le clic sur Chat reste en plein écran). **Non vérifié.** Un vrai navigateur de bureau avec zoom ou une vraie fenêtre de téléphone (l'émulation `mobile` de Chrome headless uniquement) ; les designs Control Room, Obsidian Ops, Neon Command et Mission Control (seuls Console et Orbit ont été parcourus, les autres ne partagent que `styles.css`).

## D100b — Trois cibles de plus pour livrer : Netlify, Cloudflare Pages, Render (même forme que Vercel)

**La demande.** `spectoflow deliver` savait livrer vers Coolify, Dokploy et Vercel (D88). Les sites statiques et les petits services se publient surtout sur Netlify, Cloudflare Pages et Render. Même forme que Vercel : un type d'environnement, un module opt-in, une confiance une fois par machine, un aperçu par défaut, la santé de l'adresse livrée, des codes d'erreur sur lesquels on peut agir.

**Sources (documentation primaire, pas de devinette).** Netlify : `cli.netlify.com/commands/deploy` (`--dir`, `--no-build`, `--site`, `--json`, `--prod`, `--message` ; sans `--prod` c'est un brouillon, donc un aperçu) ; `docs.netlify.com/cli/get-started` (`NETLIFY_AUTH_TOKEN` en CI) ; et le code du CLI (`src/commands/deploy/deploy.ts` de netlify/cli) pour la sortie `--json` : `site_id, site_name, deploy_id, deploy_url, logs…`, plus `url` avec `--prod` (la page de référence ne liste pas ces clés). Cloudflare Pages : `developers.cloudflare.com/workers/wrangler/commands/pages` (`wrangler pages deploy [DIRECTORY] --project-name --branch --commit-dirty --commit-message`), `…/system-environment-variables` (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) et `packages/wrangler/src/pages/deploy.ts` (le message « Deployment complete! Take a peek over at <url> », l'erreur « The Pages project … does not exist » en CI, la branche prise de git quand on n'en donne pas). Render : `api-docs.render.com` — `POST /v1/services/{serviceId}/deploys` (corps `clearCache: clear | do_not_clear`, 201 = objet deploy, 202 = sans corps), `GET …/deploys/{deployId}` (statuts `created · queued · build_in_progress · update_in_progress · pre_deploy_in_progress · live · build_failed · update_failed · pre_deploy_failed · canceled · deactivated`), `GET …/deploys` (tableau de `{deploy, cursor}`, `limit` 1–100), `GET /v1/services/{id}` (`serviceDetails.url`), en-tête `Authorization: Bearer`. **Pas vérifié contre un vrai compte** : aucun compte réel ; tout est testé contre de faux CLI et un faux serveur HTTP local.

**Ce qui est propre à chacun.**
- **netlify** : spectoflow construit le site lui-même (voir plus bas) puis `netlify deploy --dir=<dossier> --no-build [--site=<nom|id>] --json --message=spectoflow-deliver [--prod]`. Aperçu par défaut, `production: true` pour `--prod`. L'adresse vérifiée est `deploy_url` (aperçu) ou `url` (production) de la sortie JSON — lue même si d'autres lignes la précèdent —, sauf si l'environnement a son `url`. Sans `site` configuré, le dossier doit être lié (`.netlify/state.json`) : sinon `not-linked` avant tout build.
- **cloudflare-pages** : `wrangler pages deploy <dossier> --project-name=<nom> --branch=<branche> --commit-dirty=true --commit-message=spectoflow-deliver`. **Pages décide production / aperçu par la BRANCHE** (la branche de production du projet = production, toute autre = aperçu) : la branche par défaut est donc `spectoflow-preview` ; avec `production: true` c'est `branch` (défaut `main`, qui doit être la branche de production du projet). `CLOUDFLARE_ACCOUNT_ID` vient du champ `accountId` (non secret, 32 hexadécimaux). wrangler ne crée jamais le projet en CI : on le dit (`platform-not-found`, « wrangler pages project create <nom> ») sans le faire à sa place. L'adresse vérifiée est celle de « Take a peek over at ».
- **render** : `POST` d'un deploy, puis on suit son statut jusqu'à `live` (échecs : `build_failed`, `update_failed`, `pre_deploy_failed`, `canceled`, `deactivated` → `deploy-failed` avec le statut nommé ; un 5xx ou une coupure pendant le suivi s'attend, comme pour Coolify). Un 202 sans corps : le nouveau deploy est le plus récent de la liste lue AVANT le déclenchement. Sans `url` configuré, l'adresse du service est lue (`serviceDetails.url`) pour la vérification de santé. **Un service Render n'a pas d'interrupteur aperçu / production** : `production` ne s'applique pas (il déploie ce que sa branche contient, comme Coolify : ce qui est poussé). **Le crochet de déploiement (deploy hook) n'est pas utilisé** : le secret est dans l'adresse et la réponse ne donne pas d'identifiant de deploy à suivre ; l'API REST avec clé en `Bearer` fait mieux. Le champ `api` est facultatif (défaut `https://api.render.com`) et lié à la confiance.

**Construire avant de publier (`lib/static-build.js`).** Netlify et Cloudflare Pages publient un DOSSIER. spectoflow : (1) installe les dépendances seulement si `package.json` en déclare et que `node_modules` manque (`npm ci` avec un lockfile, sinon `npm install` ; `pnpm` / `yarn` / `bun` selon le lockfile) ; (2) lance `<pm> run build` si le script existe (sauf `build: false`) ; (3) trouve le dossier : le champ `dir`, sinon le plus récent parmi `dist · build · out · _site · public · .output/public` qui contient un `index.html` ET (après un build) a été écrit par lui — un vieux `dist/` n'est pas pris. **Ce qui n'est pas géré est dit, pas deviné** : une app Next.js qui n'a pas exporté (« `.next` est un serveur Node, pas des fichiers : `output: 'export'` »), un build qui n'écrit rien de neuf, un dossier sans `index.html`, un `dir` hors du projet (lien symbolique compris). **La racine du projet n'est jamais envoyée** (`.env`, `.git`, `.spectoflow`) : un site à plat avec seulement un `index.html` à la racine échoue en `no-output-dir` avec le conseil de le mettre dans un dossier — limite assumée.

**Les CLI.** Cherchés dans le PATH, puis comme CLI du projet (`npx --no-install`, rien n'est jamais téléchargé) ; absents : `netlify-missing` / `wrangler-missing` (« npm i -g … »). Tout est lancé sans shell (sur Windows, `netlify` / `wrangler` / `vercel` passent par le shell des `.cmd` comme `npm`, leurs mots sont simples : les messages de déploiement n'ont donc pas d'espace).

**Identifiants.** Jamais dans `config.json` : `tokenEnv` nomme la variable (`NETLIFY_AUTH_TOKEN`, `CLOUDFLARE_API_TOKEN`, `RENDER_API_KEY`). **Pour Netlify et Cloudflare le jeton est FACULTATIF** : sans variable, le CLI utilise sa propre connexion (celle de l'onglet Connexions, `netlify login` / `wrangler login`), et un refus se lit dans la sortie (`platform-auth`, une heuristique sur les messages des CLI : « not logged in », « non-interactive environment… CLOUDFLARE_API_TOKEN »…). Render exige sa clé. Le jeton passe dans l'environnement du seul processus fils, jamais sur une ligne de commande (la liste des processus) ni dans un résultat.

**Confiance une fois par machine.** Même fichier (`~/.spectoflow/trusted-platforms.json`), même mécanique. **L'empreinte des trois types existants n'a pas bougé** (test : la formule d'avant D100b redonne les mêmes valeurs — un environnement déjà autorisé le reste) ; les nouveaux types y ajoutent leurs champs (`site`, `project`, `accountId`, `branch`, `dir`, `build`, `serviceId`, `clearCache`, `api`) : changer la cible redemande l'autorisation. Le message dit si c'est de la PRODUCTION. `spectoflow env add` autorise, `env trust <nom>` pour un clone.

**Config et CLI.** `spectoflow env add <nom> --type=netlify|cloudflare-pages|render` avec `--site`, `--dir`, `--no-build`, `--prod` (Netlify) ; `--project=<nom>`, `--branch`, `--account` (Cloudflare Pages ; pour Vercel `--project` reste un identifiant `prj_…`) ; `--service=srv-…`, `--api`, `--clear-cache` (Render). `--site` seul = Netlify, `--service` seul = Render. Chaque valeur est validée avant d'être écrite (un site ou un projet ne commence pas par `-`, un `dir` est un chemin relatif sans `..`, `api` en https sauf localhost). **Codes ajoutés** : `netlify-missing`, `wrangler-missing`, `not-linked`, `install-failed`, `no-output-dir`, `not-static`, `bad-dir` (les autres existaient : `platform-auth`, `platform-not-found`, `platform-unreachable`, `platform-failed`, `deploy-failed`, `deploy-timeout`, `build-failed`, `untrusted-platform`).

**Module et interface.** Trois modules opt-in (`netlify`, `cloudflare-pages`, `render`, `requires: ['devops']`, une courte compétence `deploy-<plateforme>` chacun, dans le profil `full` seulement) : le noyau (`SPECTOFLOW.md`, installation de base) n'est pas touché. L'onglet Info liste ces environnements avec leur cible (`netlify preview · my-site`) ; après un échec, la carte d'aide propose d'installer `netlify` / `wrangler` (`install-cli`, réutilise le catalogue de D98c) ou de connecter Netlify / Cloudflare (`connect`) ; l'onglet Connexions liste ces environnements comme les autres plateformes ; l'aide « ? » de la section Livraison les nomme (six langues). Aucune chaîne d'interface nouvelle (les clés `deliver.help.*` existantes), aucun nom d'opération, aucun format de fichier, aucune clé de config existante touchés : les clés d'environnement ajoutées sont nouvelles (`docs/compatibility.md` : on n'ajoute que). Livrer vers une plateforme reste **local seulement** (le jeton est celui du propriétaire de la machine) ; la règle de politique `gate … when:target=vps|platform` s'applique.

**Fichiers.** `lib/platforms-extra.js` (nouveau : champs, exécution, statuts), `lib/static-build.js` (nouveau), `lib/platforms.js` (types, confiance, identifiants facultatifs, délégation), `lib/deliver.js`, `lib/deliver-cli.js`, `lib/environments.js` (inchangé : `platforms.isPlatform`), `lib/modules.js`, `lib/connections.js`, `lib/dashboard/public/{cmd-ui.js, help-text.js}`, `templates/skills/deploy-{netlify,cloudflare-pages,render}/`, `bin/spectoflow.js` (aide), `test/platforms-static.test.js` (23 tests).

**Vérifié pour de vrai.** Le vrai hub sur le port 47311 (jamais 4319, `SPECTOFLOW_HOME` jetable) + Chrome headless : l'onglet Info liste les trois environnements avec leur cible, une livraison en échec `netlify-missing` montre la carte « Installer netlify » (`npm install -g netlify-cli`, Lancer, terminal), `platform-auth` d'un environnement Cloudflare propose « Connecter Cloudflare » (`wrangler login`), bureau et 390 px sans débordement horizontal de la section ; la vraie commande `spectoflow env add` / `env` / `deliver` (la règle de politique demande bien l'accord d'une personne). Pas de vrai compte Netlify, Cloudflare ni Render.

**Limites, dites.** Les sorties des CLI — JSON de Netlify, « Take a peek over at » de wrangler — viennent de leur code source, pas d'une exécution. La détection d'un refus de connexion est une heuristique sur du texte. Next.js (serveur), Nuxt / Astro en mode serveur, les fonctions Netlify / Workers ne sont pas gérés : seulement des fichiers statiques. Cloudflare Pages recommande désormais Workers pour les nouveaux projets : Pages reste pris en charge, pas Workers. Render : un service construit depuis le dépôt déploie ce qui est poussé, pas le dossier de travail (la compétence le dit à l'agent). Une prévisualisation Netlify / Cloudflare derrière un mot de passe répondrait 401 à la vérification de santé : donner un `url` public ou `smoke: none`.

## D100c — Petites corrections issues du test réel du propriétaire : sorties Playwright ignorées par git, outils MCP Playwright autorisés, une seule question pour valider la spec, thème posé dès le premier rendu, « ? » du chat flottant, libellé de l'étape « Integration tests », passe visuelle des quatre autres designs

Sept points, vérifiés dans le code avant d'être touchés. Aucun format, drapeau, clé de config ni nom d'opération ne change ; le champ `kind` du protocole `::spectoflow ask` est **ajouté** (compatible : `docs/compatibility.md` le dit). `SPECTOFLOW.md` n'a pas bougé (11 974 / 12 000), le noyau installé non plus.

**1 · `test-results/` et `playwright-report/` dans le `.gitignore`.** Une exécution Playwright de l'agent laissait ces deux dossiers dans `git status` — où ils comptent pour la limite `limit files` de la politique. `lib/init-git.js` porte maintenant **la** liste (`IGNORED_LINES` : `.spectoflow/runtime.json`, `.spectoflow/runs/`, `.claude/worktrees/`, `test-results/`, `playwright-report/`) ; `init` (`lib/init.js`) et `update` (`lib/update.js`, qui l'ajoute à un projet d'avant, une fois, en gardant les lignes de la personne) la lisent au même endroit.

**2 · Les runs du tableau de bord refusaient `mcp__playwright__*`.** Le profil `build` / `deliver` (Claude Code : `--allowedTools` + `acceptEdits`, personne pour répondre) refusait tout appel d'outil MCP alors que le skill E2E s'en sert et que `init` câble `.mcp.json`. `permissions.projectMcpTools(root, cwd)` lit le `.mcp.json` **du projet** (le dossier où l'agent travaille d'abord — une copie suivie a la sienne —, puis la racine : le fichier que `leanArgs` passe déjà) et n'autorise que le serveur nommé **`playwright`** (règle `mcp__playwright`, la forme documentée « tout le serveur ») ; un autre serveur du même fichier, un fichier illisible, une étape `read` : rien. Un appelant distant a la règle aussi : il ne peut pas écrire `.mcp.json` (`files.js` `EXEC_CONFIG`). `adapters.js` : `build` / `deliver` ajoutent `c.mcp` à la liste autorisée. **Non vérifié avec un vrai `claude -p` qui appelle l'outil** (les arguments et la forme de la règle sont testés, pas l'appel réel).

**3 · Double demande à la porte du Plan.** Cause trouvée : dans un run du tableau de bord, l'agent pose la validation de la spec par `::spectoflow ask` (carte), la personne répond, l'agent relance `next` et la porte du Plan attend — `flow approve` lui est refusé (règle de refus de D97b, et c'est voulu) — donc une **seconde** carte Approuver. D93 ne réglait que la question posée *au terminal*. Maintenant `lib/ask.js` accepte `kind: "approval"` (choix unique avec options ; la **première** option, la recommandée, est le oui) et l'op `ask.answer` (`openGateFromAnswer`) ouvre la porte en attente du run de l'agent quand la personne choisit **cette** option seule : réponse libre, autre option ou « à vous de décider » n'ouvrent rien ; une porte de **politique** ou un sign-off garde sa propre carte (D88 : seul un clic sur celle-ci) ; un script ou un appelant distant n'ouvre rien (`ctx.browser`, comme `flow.approve`, D90). L'agent est repris avec « le oui a aussi approuvé "<étape>" : `next` continue, ne redemande pas, ne lance pas `flow approve` ». Les mots que l'agent lit sont dans la ligne de surface de `next` et dans `PROTOCOL_NOTE` (pas dans le cerveau : il lui reste 26 octets). Limite dite : la question doit être posée **après** que `next` a montré la porte (c'est l'ordre que le cerveau donne) ; posée avant, la porte apparaît ensuite et demande son propre clic. **Non vérifié avec un vrai agent** qui met `kind:"approval"` : testé avec un faux `claude`. `test/ask-approval.test.js` (5).

**4 · Éclair clair → sombre au chargement.** `data-design` était posé côté serveur (D70), pas `data-theme` : la page partait toujours du `data-theme="dark"` du fichier et ne prenait le thème enregistré qu'après le chargement de `app.js` et la lecture du projet. `injectDesign(html, design, theme)` pose aussi `light | dark` (autre valeur : le fichier garde le sien, rien de la préférence n'entre jamais dans le HTML sans être l'un des deux mots) ; le hub (`hub-server.js` `projectTheme`, lu dans les préférences de cette personne pour ce projet) et le relais en ligne (`server/src/app.js`, le `config` du dernier instantané) le passent. La page d'accueil du hub, qui garde son thème dans `localStorage`, le posait depuis un script en bas du `<body>` : `theme-early.js`, bloquant, dans `<head>`. Vérifié sur un vrai hub : le HTML servi porte `data-theme="light"` / `"dark"` selon la préférence. **Constaté** : le fichier statique disait déjà « dark », donc l'éclair décrit (clair puis sombre) venait peut-être d'ailleurs (par exemple la page d'accueil, ou le design choisi qui change après coup) — le thème est maintenant posé aux deux endroits, le rendu initial n'a plus d'étape intermédiaire ; l'éclair lui-même n'a pas été mesuré image par image.

**5 · « ? » du chat flottant et bulle contre le rail.** Le widget flottant a son bouton « ? » (sujet `chat`, à côté de « Run an agent ») ; deux boutons pour le même sujet sont déjà gérés (rang). `help.js` : `helpView(view, rail)` (pur, testé) rétrécit la zone visible quand un **rail vertical collé à gauche** existe (`#tabs` en `position:fixed`, plus haut que large — le rail Console, 72 ou 208 px ; une barre du haut ou du bas du téléphone ne compte pas) : la bulle ne recouvre plus les icônes (mesuré : bord gauche de la bulle à 80 px pour un rail de 72, à 216 pour 208).

**6 · Étape « Integration tests ».** Le bouton disait « Activer l'étape (installe **End-to-end tests**) » et la description n'expliquait pas pourquoi : les deux étapes (Integration et End-to-end) utilisent le même skill Playwright, donc le même module `e2e`. Le module s'appelle maintenant **« Playwright browser tests »** (`lib/modules.js`, une étiquette : pas un nom de module) — « Activer l'étape (installe Playwright browser tests) » — et `wf.desc.integration` / `wf.desc.e2e` (six langues) disent la différence : les pièces qui parlent entre elles (page ↔ serveur, service ↔ données) écrites en tests Playwright dans un navigateur, avec les mêmes outils que l'étape de bout en bout, d'où l'ajout de ces outils ; l'autre parcourt le produit entier comme un utilisateur. `test/flow-workflow-sync.test.js` épinglait l'ancienne étiquette. Traductions faites d'après les libellés déjà présents, **non relues par un locuteur**.

**7 · Passe visuelle : Control Room, Obsidian Ops, Neon Command, Mission Control, clair et sombre, 1440 et 390 px** (hub propre sur un port libre, `SPECTOFLOW_HOME` jetable, Chrome headless par CDP ; les 14 onglets de chacun, le chat flottant normal / large / plein écran, audit DOM de débordement). Trouvé et corrigé, partout où le défaut existait : (a) le **dernier libellé de date** de la courbe « Périmètre / livré » dépassait du SVG (« 11-3( ») → `charts.js` garde chaque libellé d'extrémité dans la largeur (testé) ; (b) une **ombre grise sur le bord droit** des thèmes clairs : le tiroir fermé attend juste hors écran et son `box-shadow` débordait → l'ombre seulement quand il est ouvert ; (c) le **« ? » de « Analyser le projet »** tombait sous le bouton et celui de la barre de vue du Workflow se retrouvait à l'extrême droite de la ligne → rangée à part, `.wf-kindtxt` ne grandit plus ; (d) le **bandeau « à vous de valider »** touchait les deux bords de la colonne alors que la vue d'ensemble a 24 px de marge (16 px sur téléphone). Rien d'autre : aucune page plus large que la fenêtre, aucun texte coupé à gauche ni sous un rail, widget dans la fenêtre dans les trois tailles. **Laissé comme avant (D99a)** : les tableaux Backlog / Documentation défilent dans leur carte à 390 px ; le bouton rond du chat recouvre le coin bas-droit en fin de page. Captures : `scratchpad/pts/shots/` (275 fichiers) et `scratchpad/pts/verify/` (après correctifs).

**Tests.** Racine : `ask-approval` (5), `permissions` (+1, règle MCP), `init-git` (+1, `.gitignore` par `init` et `update`), `inject-design` (+3), `help` (+2), `dashboard-charts` (+1) ; suite complète 1 495 / 1 495 (après fusion avec D100a / D100b), `server/` 269 / 269 (`design-flash` inclus), garde de fuite verte.

## D100a — Dépôt, CI et secrets sans ligne de commande : créer le dépôt GitHub / GitLab et pousser, écrire la CI, ajouter un secret sans l'afficher (vague 3 de la « fabrique de logiciels »)

**La demande.** Après D98c (un clic pour connecter GitHub / GitLab), l'étape suivante d'une personne qui n'écrit pas de commandes : mettre son projet en ligne, avoir des tests qui tournent à chaque envoi, donner à la CI un jeton sans le copier dans un fichier. Local seulement, trois pièces, dans l'onglet Connexions (blocs « Dépôt », « Contrôles automatiques (CI) », « Secrets de CI ») et dans le terminal.

**1. Créer le dépôt et pousser (`lib/repo-publish.js`, `spectoflow repo create`).** spectoflow ne parle pas à GitHub / GitLab : il lance LEURS outils, qui gardent la connexion (D98c : jamais un jeton lu, gardé ou envoyé). GitHub : `gh repo create <nom> --private|--public --source . --remote origin --push`. GitLab : `glab repo create <nom> --private|--public`, puis, si cette version de `glab` n'a pas ajouté le remote, l'adresse https qu'il a imprimée devient `origin` (seulement une adresse https validée), puis `git push --set-upstream origin HEAD`. **Privé par défaut** ; public seulement si on le demande (et la carte le redit). **Jamais de force** (aucun `--force` dans le fichier, un test le vérifie dans le code) et **jamais un second remote** : un projet qui en a déjà un est refusé (`has-remote`, avec l'adresse). **Des modifications non validées arrêtent tout** (`dirty`, avec les fichiers et un message généré) sauf si la personne demande de les valider d'abord (`commit: true` / `--commit`) : alors `git add -A` + `git commit -m "<message>"` — message d'une ligne, modifiable, généré par défaut (« chore: initial commit », « chore: update <fichier> », « chore: save work in progress (N files) ») —, avec les hooks et le `.gitignore` du projet. **Les fichiers qui ressemblent à des secrets** (`.env`, `.env.*` sauf `.example` / `.sample`, `*.pem`, `*.key`, `id_rsa`…) ne sont **jamais validés pour la personne** (`secret-files`) : on lui dit de les mettre dans `.gitignore`. Autres refus nommés : `not-a-repo`, `nested-repo` (le projet est un sous-dossier d'un dépôt plus grand), `detached`, `no-commit`, `tool-missing`, `not-connected`, `git-identity` (git ne sait pas qui on est : le message donne les deux commandes), `create-failed` (les mots de l'outil), `push-failed` avec `created: true` (le dépôt existe, le bouton Envoyer sert à finir). Une seule création à la fois par projet (`busy`). `--dry-run` / `dryRun: true` valide tout et renvoie **les commandes exactes**, sans rien lancer — c'est ce que la page montre avant le clic.

**2. Envoyer plus tard = `git push` d'une carte du catalogue (`git-push`).** Nouvelle entrée de `lib/command-catalog.js` : `git push --set-upstream origin HEAD`, sans paramètre (la branche est celle de HEAD), jamais forcée, ni terminal ni administrateur. C'est une offre signée à usage unique comme les autres (D98c) : la personne voit les mots, confirme dans la carte. Un envoi rejeté (quelqu'un a poussé avant) **reste rejeté** et dit pourquoi (test réel : le dépôt nu garde le travail de l'autre). `lib/permissions.js` ne change pas : **`git push` reste refusé à l'agent**, et `spectoflow repo` / `spectoflow ci` ne sont pas dans la liste des commandes qu'il peut lancer (un test le fige). L'environnement des commandes du bouton « Lancer » reçoit `GIT_TERMINAL_PROMPT=0` (stdin est fermé : sans cela `git push` attendrait un mot de passe pour toujours) ; après un échec, « Ouvrir un terminal » (D98c) permet de saisir ses identifiants soi-même.

**3. Qui peut créer : une personne.** Côté tableau de bord : opération **locale** `repo.create`, un `fetch` de la page elle-même (`ctx.browser`, comme `flow.approve`), jamais relayée en ligne ; la confirmation est **dans le bloc** (jamais `confirm()`). Côté terminal : `spectoflow repo create` exige **un terminal** (le shell d'un agent n'en a pas — mesuré en D90) sauf `--dry-run`, et demande un dernier « y » (sauf `--yes`). Même honnêteté qu'en D98c : le `fetch` de la page est un ralentisseur contre le `curl` d'un agent, pas un mur ; ce qui protège vraiment, c'est que les commandes sont fixes (aucun texte libre, aucun shell), qu'elles sont montrées avant le clic, et que la connexion à GitHub / GitLab n'existe que dans les outils de la personne.

**4. La CI (`lib/ci-gen.js`, `spectoflow ci init`).** `detect` lit quelques fichiers à la racine (jamais une commande, jamais une marche profonde) : `package.json` (les scripts `lint` / `typecheck` / `build` / `test` qui existent vraiment — un `test` « no test specified » n'est pas un test —, Playwright, `engines.node`, `.nvmrc`), le fichier de verrou (npm → `npm ci` + cache, pnpm → `pnpm/action-setup@v4` avec une version si `packageManager` n'en donne pas, yarn classique `--frozen-lockfile` ou moderne `corepack enable` + `--immutable`), `pyproject.toml` / `requirements*.txt` / `uv.lock` / `poetry.lock` / `.python-version` (pip, uv, poetry ; pytest installé s'il n'est pas déclaré ; à défaut de tests, `compileall`), `go.mod`, `Cargo.toml`. Un job par langage, en parallèle ; un job **Playwright** séparé (`playwright install --with-deps`, rapport gardé en artefact) quand le projet l'a et que `test` ne le lance pas déjà. Java, .NET, Ruby, PHP sont reconnus et **nommés dans les notes, pas générés** (un faux job serait pire que rien). **Actions épinglées à une version majeure** (`actions/checkout@v4`, `setup-node@v4`, `setup-python@v5`, `setup-go@v5`, `upload-artifact@v4`, `pnpm/action-setup@v4`, `astral-sh/setup-uv@v5`), images GitLab à une majeure (`node:22`, `python:3.12`, `golang:1.23`, `rust:1`) ; Rust sans action (les exécuteurs ont `cargo`). Branche des `push` : `main`, sinon `master`, sinon `main`. Aucune valeur du projet n'entre dans le YAML sans avoir passé un motif fixe (versions = chiffres et points, noms de scripts = liste fixe : un test avec un `package.json` hostile le vérifie), et le YAML est lu par un vrai analyseur (PyYAML) dans les tests quand la machine en a un. **Jamais d'écrasement** : un fichier existant (`ci.yml`, `ci.yaml`, `.gitlab-ci.yml`) est refusé (`exists`) ; `--new` / « Écrire … .new à côté » écrit `<fichier>.new` ; création exclusive (`wx`) et refus d'un lien symbolique sur le chemin. `--dry-run` imprime le fichier. Le fournisseur par défaut est celui du remote.

**5. Un secret sans l'afficher (`lib/ci-secrets.js`, op `secret.set`).** Un formulaire (nom + valeur en champ `password`) : le nom doit vérifier `^[A-Z_][A-Z0-9_]{0,99}$` (côté page ET serveur) ; la **valeur part sur l'entrée standard** de `gh secret set NOM` / `glab variable set NOM --masked` — **jamais un argument** (visible dans la liste des processus), jamais un fichier, jamais `config.json`. Elle n'est dans aucune réponse, aucun événement, aucun journal du hub, **aucune ligne d'audit** (`runtime.commands` garde `gh secret set NOM`), et la sortie de l'outil est expurgée de la valeur et de chacune de ses lignes avant d'être montrée (un outil qui répète la valeur dans son erreur ne la révèle pas). GitLab : une valeur « masquée » doit tenir sur une ligne, sans espace, 8 caractères au moins, alphabet restreint — sinon `not-maskable` AVANT d'appeler l'outil, avec le chemin de l'interface GitLab. Côté page (`public/repo-ui.js`) : le formulaire est **construit une seule fois** (une actualisation des données ne le réécrit jamais : rien de ce qu'on tape n'est perdu), le champ est **vidé avant que la requête parte**, aucun objet d'état n'en garde la valeur, `autocomplete="new-password"` + les attributs qui disent aux gestionnaires de mots de passe de passer leur chemin, aucun stockage du navigateur. Local seulement + clic de la page.

**6. L'interface.** Onglet Connexions : trois blocs entre la liste des comptes et « Hébergements / Commandes lancées d'ici » (qui passent dans `#connTail`). **Dépôt** : sans remote, un formulaire (où — GitHub / GitLab grisé « pas installé » / « pas connecté » d'après la liste de comptes —, nom, privé / public avec avertissement, les fichiers non validés, la case « Valider d'abord » avec son message, le refus des fichiers-secrets), puis les commandes exactes et « Oui, le créer et envoyer » ; avec un remote, son adresse (sans identifiants), la branche, « Tout est envoyé » / « N commits pas encore envoyés » / « jamais envoyée », et la carte Envoyer. **CI** : ce qui a été trouvé, le fichier, l'aperçu, « Créer le fichier de CI » (ou « Écrire … .new à côté »). **Secrets de CI**. L'onglet Infos gagne une section « Dépôt » (adresse, branche, état). Console ou Orbit, clair ou sombre : variables du design seulement, pas de dégradé. Les chaînes sont dans le fichier lui-même, aux six langues ; les messages d'erreur des outils (`gh`, `glab`) et les notes de la CI restent ceux du serveur, en anglais. Trois sujets d'aide (`conn.repo`, `conn.ci`, `conn.secret`) + `info.repo`, aux six langues. L'audit du bouton Lancer reçoit les lignes `repo-create`, `ci-init`, `secret-set` (le nom seulement) ; la ligne de `repo-create` ne montre que la commande de création (une liste d'un long message de commit élargissait la page à 390 px : `.conn-section > *` est maintenant borné).

**Fichiers.** `lib/safe-exec.js` (exécution sans shell, délai, aucune invite, `input` sur stdin), `lib/repo-publish.js`, `lib/ci-gen.js`, `lib/ci-secrets.js`, `lib/repo-cli.js`, `lib/dashboard/repo-ops.js` (spread dans `ops.js`), `lib/command-catalog.js` (+ `git-push`), `lib/dashboard/run-command.js` (environnement sans invite), `lib/connections.js` (exporte `probeService`), routes, `bin/spectoflow.js` (`repo`, `ci`), `public/{repo-ui.js, cmd-ui.js, cmd-ui.css, index.html, app.js, help-text.js}`. **Aucun format, aucune clé de config** touchés ; additions seulement (`docs/compatibility.md` mis à jour : commandes, entrée de catalogue, cinq opérations locales).

**Tests.** `test/repo-publish.test.js` (14 : vrai git, un dépôt nu à la place de GitHub, de faux `gh` / `glab` qui enregistrent leurs arguments ET leur stdin — privé par défaut, jamais de force, pas de second remote, dirty, fichiers-secrets, identité git manquante, push qui échoue après la création, un seul à la fois), `test/ci-gen.test.js` (14 : chaque langage, pnpm / yarn / uv / poetry, Playwright, actions épinglées, YAML lu par PyYAML, valeurs hostiles, jamais d'écrasement, `.new`, lien symbolique), `test/ci-secrets.test.js` (7 : la valeur sur stdin et nulle part dans argv, nom validé, GitLab masqué, sortie expurgée), `test/repo-ops.test.js` (7 : local seulement, 403 sans `fetch` de page, refus en réponses 200, la valeur absente de la réponse, des événements, de `project.read` et de TOUT fichier du projet, un vrai `git push` par la carte puis un envoi rejeté non forcé), `test/repo-cli.test.js` (9), `test/repo-ui.test.js` (8 : six langues, le formulaire de secret dans un faux DOM — vidé avant la requête, construit une fois, la réponse ne montre que le nom), `test/command-catalog.test.js` (+ `git-push`), `test/relay-ops.test.js` (cinq opérations locales), `test/help.test.js` (repo-ui.js dans les pages).

**Vérifié pour de vrai.** Mon propre hub (port 47311, `SPECTOFLOW_HOME` jetable, jamais 4319), un projet jetable, de faux `gh` / `glab` en tête du PATH, un dépôt nu pour GitHub, Chrome headless par CDP : avec un `.env` non ignoré le formulaire le signale et Créer reste grisé ; après `.gitignore` : cocher « Valider d'abord », modifier le message, voir les trois commandes exactes (rien n'avait encore été lancé), confirmer → dépôt créé, remote posé, commit au message du formulaire, travail arrivé dans le dépôt nu ; la CI écrite (puis « existe déjà » et le `.new`) ; le secret enregistré — `gh` a reçu le nom en argument et la valeur sur stdin seulement, la valeur n'est ni dans la page (HTML compris), ni dans le journal du hub, ni dans `runtime.json` ; un nouveau commit → « 1 commit pas encore envoyé » → carte Envoyer → Lancer → confirmer → « Tout est envoyé » et le travail dans le dépôt nu ; l'onglet Infos ; la bulle d'aide ; français ; téléphone 390 px sans débordement latéral (le débordement trouvé venait de la liste « Commandes lancées d'ici », corrigé) ; 0 erreur de page. **Non vérifié.** Un vrai `gh repo create` / `glab repo create` (aucun dépôt réel n'a été créé : les outils sont des faux, seul `--help` des vrais a été lu pour les drapeaux ; en particulier, le comportement de `glab repo create` dans un dépôt existant — ajoute-t-il le remote ? — est couvert par les deux cas, mais n'a jamais été observé), un vrai `gh secret set` / `glab variable set` (la lecture de stdin est documentée par `--help` des deux), une vraie exécution de la CI écrite (le YAML est lu par un analyseur, jamais envoyé à GitHub / GitLab : `playwright` sans `webServer`, un monorepo — la détection est à la racine seulement —, `bun` traité comme npm), Windows et macOS (les tests lancent de vrais `git`, `sh`).


## D101 — Corrections issues du test réel de rc.9 (un vrai Claude Code Sonnet pilotant le tableau de bord) : un seul « Approve » à la validation de la spec, des boutons qui lisent l'état au clic, l'onglet Connexions qui suit git et sait valider, l'agent qui peut essayer son appli, les sondes de version, le « % » des phases

**Le contexte.** Le test réel de rc.9 (un vrai Claude Code Sonnet pilotant le tableau de bord) : le build complet a marché, sept défauts sont sortis. Chacun est corrigé avec un test ; l'interface a été vérifiée dans un vrai Chrome headless contre mon propre hub (port 4991, `SPECTOFLOW_HOME` et projet jetables, jamais 4319), avec un faux `claude` qui pose, après 5 s, la question « kind: approval » pendant qu'un gate attend.

**1. Deux surfaces « Approve » à la validation de la spec.** L'agent pose une question `::spectoflow ask {"kind":"approval"}` (D100c) alors que le gate attend : la carte du chat passait de « PLAN NEEDS YOUR APPROVAL » à la question au bout de ~6 s, mais la bannière du haut (et la barre de run du Workflow) gardaient leur Approve / Cancel. Maintenant (`app.js`) : `agentGateRaw()` = le gate tel quel ; `agentGate()` = ce que les trois surfaces affichent, et il rend `null` quand (a) une question de type approval est en attente et qu'elle se répond ici (`gateQuestionPending()` : `runtime.ask` d'un run de chat, ou une question de terminal dont quelqu'un attend la réponse ; une question de terminal que personne n'attend n'a pas de bouton, le gate garde le sien, D93) ; (b) le run de chat du tableau de bord est encore en cours. La bannière et la barre de run disent alors « Votre agent vous demande de confirmer : répondez à sa question dans le chat » + un bouton « Répondre dans le chat » (au lieu de Approve / Cancel). Une autre réponse que « oui » supprime `runtime.ask` : `agentGate()` redevient non nul et la carte du gate revient (vérifié dans le navigateur). **Le clignotement de 6 s** : choix fait, pas seulement accepté — tant que l'agent du chat travaille (`sseBusy`), la carte du gate n'est pas dessinée : il va probablement poser la question, et il n'a de toute façon pas fini son tour (`flowApprove` ne relance l'agent que s'il est libre). Elle apparaît à la fin de son tour si rien d'autre n'est demandé ; `run-start` / `run-end` forcent un redessin (`lastPayload = null`), sinon une charge identique n'aurait rien redessiné. Limite : une page rechargée en plein run a `sseBusy` faux et peut encore montrer la carte jusqu'à la question.

**2. « Les montrer » restait figé sur T-001.** Le bouton de la bannière « à valider » capturait `wait[0].id` au rendu ; `patchKids` (D92) garde un nœud identique avec son écouteur, donc après la validation de T-001 le bouton rouvrait T-001. Il lit la liste au clic (`allTasks()`). Même défaut cherché ailleurs : `flowGateButtons` capturait `{run, step}` — un nouveau run avec une étape du même nom aurait envoyé un `run` périmé à `flow.approve` ; il lit maintenant le gate au clic (`agentGateRaw()`). Les autres écouteurs des zones patchées (cartes de la liste, lignes d'Attention, Requêtes, barre de suivi `fvBring`) ont été relus : leur identifiant est dans le texte affiché (un changement de cible change le texte, donc le nœud est remplacé) ou ils lisent `P` au clic ; seule l'Attention a deux lignes de même texte comme cas théorique, laissé. **Le filtre « To validate »** posé par ce clic restait actif : il est retiré quand plus rien n'est à valider, mais seulement s'il a été posé par la bannière (`filterByBar`) — un filtre choisi à la main reste.

**3. L'état du dépôt restait figé** (« 20 changements non validés » après un commit fait dans un terminal). `repo.status` était relu au plus toutes les 15 s et seulement quand un rendu avait lieu (un commit ne touche aucun dossier surveillé). `repo-ui.js` : relu toutes les 6 s tant que l'onglet Connexions ou Infos est devant et la page visible, à chaque changement de fichiers (`repoInvalidate()`, au plus une lecture par 1,5 s), au retour sur la page (`visibilitychange`) et après chaque commit ; un champ en cours de saisie n'est pas redessiné (`repoRender(false)`, rendu différé à la sortie du champ). **Nouveau : « Commit »** pour un projet qui a déjà un remote — op `repo.commit` (`repo-ops.js`, `lib/repo-publish.js commit()`), locale (404 en relais, absente de `OP_PERMISSIONS`, ajoutée à `LOCAL_ONLY`), un clic de la page pour écrire (403 pour un script), le plan (`dryRun`) lisible par un script. Les règles sont celles du commit de `create` : message généré modifiable (une ligne, 200 caractères, sinon 400), `git add -A` + `git commit` (hooks et `.gitignore` du projet appliqués), **un fichier qui ressemble à un secret** (`looksSecret` : `.env`, clés, `credentials.json`…) **n'est jamais commité** — demande refusée en nommant les fichiers, bouton grisé —, pas de push, pas de shell. Refus attendus = réponses 200 `{ok:false, code}` ; une ligne d'audit « commandes lancées d'ici », sans valeur.

**4. L'agent ne pouvait pas essayer sa propre appli** (`node src/server.js`, `timeout 5 node src/server.js`, `curl localhost:3917/…` refusés : l'appli était livrée sans avoir été vue). Profils build et deliver, `lib/permissions.js` : **les scripts de démarrage du projet**, lus dans `package.json` et nulle part ailleurs (`startCommands` : `npm start`, `npm run start|dev|preview|serve` quand le script existe, les formes pnpm / yarn / bun quand leur lockfile est là, et `node <fichier>` pour le seul fichier que `main` ou le script de démarrage nomme, chemin relatif simple, jamais `..`, `/`, un espace ou un tiret) — **jamais `node:*`** (`node -e` est du code arbitraire) ; les lanceurs usuels des autres piles (`cargo run`, `dotnet run`, `mvn spring-boot:run`, `bin/rails server`, `php artisan serve`, et pour Python `flask run`, `uvicorn`, `python3 -m http.server`…) qui exécutent le code du projet et rien de téléchargé. **`curl` limité à la machine** : `curl [-…] http://localhost|127.0.0.1|[::1]:<port>…`. Une règle Claude Code est un joker sur le texte de la commande, donc écrite à la main (`c.rules`, `c.denyRules` dans le registre des adaptateurs) : `:*` en fin de règle veut dire « et tout ce qui suit » et `:**` fait afficher un avertissement à chaque démarrage, d'où un chiffre 1–9 après les deux-points (54 règles) ; les formes qui font mentir le joker sont refusées (une règle deny gagne) : `curl *@*` (`http://localhost:1@evil/`), une seconde adresse, `--next`, `-o` / `-O` / `-T` / `-K` / `-x` et leurs formes longues. **Mesuré avec un vrai Claude Code 2.1.322 (haiku, `dontAsk`, ces règles exactes)** : `curl -s http://localhost:3917/a`, `curl http://127.0.0.1:3917` (sans chemin), `-sS -i`, un POST avec `-d`, `timeout 5 node src/server.js` passent ; `localhost:1@example.com`, deux adresses, `-o`, `-d @fichier`, `https://example.com`, `localhost.evil.example`, `node -e` et `PORT=3999 node …` (une affectation de variable devant la commande fait perdre la règle : documenté) sont refusés. Limite honnête : c'est un garde-fou, pas un mur — l'agent lance déjà les scripts du projet, qui peuvent plus qu'un curl. **Ce qu'on dit à l'agent** (pas dans `SPECTOFLOW.md`, plein à 11 974 / 12 000) : `ask.js TRY_NOTE`, dans `PROTOCOL_NOTE` (1 977 caractères, sous les 2 400 du test) et dans la ligne de surface « dashboard » de `next` — démarrer par `npm start` en arrière-plan, sortie dans un fichier du projet, sonder avec `curl http://localhost:<port>/…`, arrêter, pas de `VAR=valeur` devant la commande.

**5. Commandes composées refusées** (`node -v; npm -v; docker --version` : une partie à approuver refusait toute la ligne). Les sondes de version inoffensives sont autorisées **exactement** (règle sans `*` : aucun argument derrière), dans tous les profils qui ont un shell, `read` compris : `node -v|--version`, `npm -v|--version`, `npx --version`, `pnpm|yarn|bun --version`, `git --version`, `docker --version`, `docker compose version`, `docker-compose --version`, `python3|python|pip|pip3 --version`, `go version`, `cargo|rustc --version`, `java -version`, `dotnet|ruby|php --version`. `claudeExact` dans `adapters.js` ; trois tests existants qui comptaient les règles de `read` / `build` ont été précisés (« à la sonde de version près »).

**6. « 100 » sans « % »** à côté de « 1/1 built · 1 validated ». Les barres construisent le nombre avec le suffixe de la ligne ; les lignes de progression par phase (et celles des `chart-bars` personnalisés) n'en passaient pas. Ajouté (`suffix:'%'`).

**7. Langue du projet.** `init` écrit `language` depuis la configuration globale (`defaults.language`, `en` par défaut), jamais depuis la langue du système ; l'agent a répondu en français parce qu'il suit la langue de la personne. **Laissé tel quel, volontairement** : (a) déduire la langue du premier message du chat est une heuristique (un message court, un mot de code, un nom de produit la trompent) qui changerait EN SILENCE un réglage qui décide de la langue des specs et plans commités ; (b) déduire `LANG` à l'`init` rendrait les tests dépendants de la machine (celle-ci est en `fr_FR` : tout test qui lit `config.language` après un `init` échouerait) et ferait dépendre le contenu d'un dépôt de la machine qui l'a créé. Le réglage existe (`spectoflow config defaults.language fr` avant `init`, le sélecteur de langue de Personnaliser après) ; si l'on veut un choix à la création, le bon endroit est une question posée une fois à `init` / à l'ajout d'un projet dans le hub, pas une devinette.

**Tests.** `test/d101-fixes.test.js` (13 : sondes exactes dans les trois profils, scripts de démarrage et chemins hostiles, curl — la forme exacte des règles d'autorisation, aucune règle large, les refus —, la note à l'agent et le plafond de `SPECTOFLOW.md`, `repo.commit` en bibliothèque et en op, le contrat local / clic de page, l'onglet qui suit git, le gate qui s'efface pour la question d'approbation et revient — fonctions réelles de `app.js` chargées dans un `vm` —, pas de carte pendant que l'agent travaille, les trois surfaces, les écouteurs lus au clic, le « % »), plus `chat-context`, `permissions`, `dashboard-built-progress`, `approval-paths`, `relay-ops` mis à jour. Racine : 1 569 tests. Serveur : non touché (l'op est locale, absente du relais).

**Vérifié pour de vrai.** Chrome headless (CDP) contre mon hub, 20 contrôles : le gate seul = Approve dans la bannière et la carte du chat ; l'agent du chat travaille 5 s = aucune carte de gate ; sa question « kind: approval » = UNE carte dans le chat, la bannière dit « répondez dans le chat » sans Approve / Cancel, la barre du Workflow a un bouton « Répondre » et plus de boutons de gate ; répondre « Non, modifier d'abord » = la question disparaît, la carte du gate et l'Approve de la bannière reviennent ; trois tâches à valider, « Les montrer » ouvre T-001, après sa validation il ouvre T-002, filtre posé puis retiré à la dernière validation ; barres de phase « 100% » ; Connexions : bloc Commit avec la liste et le message, un commit fait dans un terminal est vu en moins de 14 s sans recharger, `.env` / `server.pem` nommés et bouton grisé, puis un commit au message modifié (le commit existe, rien de poussé). Et les motifs de règles de l'item 4 avec un vrai `claude -p`. **Non vérifié.** Une exécution complète de Claude Code dans le tableau de bord avec ces règles (seuls les motifs ont été éprouvés, par commande) ; le comportement AVANT correction de « Les montrer » (je n'ai pas rejoué l'ancien code dans le navigateur : la correction est une lecture au clic, vérifiée après coup) ; Codex (`--sandbox workspace-write` ne passe pas par ces règles : un smoke test local y dépend du bac à sable) ; les autres agents (pas de règles fines).

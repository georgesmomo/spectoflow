'use strict';
/*
 * The Connections tab's "Repository", "Automated checks (CI)" and "CI secrets" blocks, and the Info tab's "Repository" line (D100a).
 * Local only (the Connections tab is never shown online; every operation here is local and the writes are a browser click, see
 * lib/dashboard/repo-ops.js). The server owns every rule — this file only shows the state (`/api/repo`, `/api/ci`), the exact commands before a
 * click, and the result.
 *
 *  - Repository: no remote → a form (where, name, private / public, commit the uncommitted work first) → "Create the repository" shows the exact
 *    commands (a dry run on the server) and asks for a yes INSIDE the block → creates and pushes. A remote → its address, the branch, what is
 *    not pushed, and the Push button (the catalog's `git-push` card of cmd-ui.js: a signed offer, no shell, never forced).
 *  - CI: what was found in the project, the file that would be written, a preview, "Create the CI file" (never over an existing one).
 *  - CI secrets: name + value (a password field) → the value goes to the tool's stdin on this computer. It is never kept in this script's state,
 *    the DOM is cleared before the request leaves, and the form is built ONCE so a refresh of the page's data never wipes what is being typed.
 *
 * A classic script loaded after cmd-ui.js and before app.js: it only defines things, and uses their globals (el, t, $, withProject, REMOTE, CONN,
 * cmdCard, cmdBtn, cmdPost, helpAdd, linkEl, navigateTab, infoSection) when called. Its strings (all six languages) are merged into I18N here.
 */

const REPO_I18N = {
  en: {
    'repo.title': 'Repository', 'repo.loading': 'Checking the project…',
    'repo.noGit': 'git is not installed on this computer.',
    'repo.notRepo': 'This folder is not a git repository yet. Ask your agent to run "git init", then check again.',
    'repo.nested': 'This project is a sub-folder of a bigger git repository: publish that one instead.',
    'repo.branch': 'Branch {branch}', 'repo.open': 'Open the repository',
    'repo.sync.up': 'Everything is pushed.', 'repo.sync.ahead1': '1 commit is not pushed yet.', 'repo.sync.ahead': '{n} commits are not pushed yet.',
    'repo.sync.never': 'This branch was never pushed.', 'repo.sync.unknown': 'Could not tell what is pushed.',
    'repo.dirty1': '1 change is not committed: a push does not include it.', 'repo.dirty': '{n} changes are not committed: a push does not include them.',
    'repo.pushHelp': 'Push sends your commits to the repository. It never forces: if someone else pushed first, it stops and says so.',
    'repo.none': 'This project is not online yet. Create its repository on GitHub or GitLab (private unless you choose otherwise) and push the work.',
    'repo.where': 'Where', 'repo.notInstalled': 'not installed', 'repo.notConnected': 'not connected',
    'repo.needConnect': 'Connect GitHub or GitLab in the list above first.',
    'repo.name': 'Name', 'repo.name.hint': 'Letters, digits, - _ and . (or owner/name).',
    'repo.visibility': 'Who can see it', 'repo.private': 'Private: only you and the people you invite', 'repo.public': 'Public: anyone on the internet',
    'repo.publicWarn': 'Public means everyone can read your code. Make sure it holds no secret.',
    'repo.dirtyTitle': 'Changes not committed yet', 'repo.more': '… and {n} more', 'repo.commitFirst': 'Commit these changes first', 'repo.message': 'Commit message',
    'repo.commit.title': 'Commit your changes', 'repo.commit.help': 'Commit saves your changes in the project\'s history on this computer. Nothing is sent anywhere: pushing is a separate step.', 'repo.commit.go': 'Commit', 'repo.commit.done': 'Committed. Push it to send it to the repository.', 'repo.commit.failed': 'The commit did not happen',
    'repo.dirtyStop': 'Uncommitted changes would be left out of the push. Tick the box to commit them first, or commit them yourself.',
    'repo.secretFiles': 'These files look like secrets and will not be committed for you: {files}. Add them to .gitignore first.',
    'repo.noCommit': 'Nothing is committed yet, so there is nothing to publish.',
    'repo.create': 'Create the repository', 'repo.review': 'This will run on your computer:', 'repo.confirmYes': 'Yes, create it and push', 'repo.close': 'Close',
    'repo.planning': 'Preparing…', 'repo.creating': 'Creating and pushing… this can take a minute.',
    'repo.created': 'The repository was created and the work was pushed.', 'repo.failed': 'The repository was not created.',
    'repo.createdNoPush': 'It was created, but the push did not work: use the Push button below.',
    'ci.title': 'Automated checks (CI)', 'ci.what': 'A CI runs your tests every time you push. spectoflow writes its file from what your project has.',
    'ci.for': 'For', 'ci.found': 'Found: {stacks}', 'ci.file': 'File to write: {path}', 'ci.exists': '{path} already exists. spectoflow never overwrites it.',
    'ci.write': 'Create the CI file', 'ci.writeNew': 'Write {path}.new beside it', 'ci.written': 'Written: {path}. Read it, commit it and push: it starts running then.',
    'ci.preview': 'Show the file', 'ci.notes': 'Good to know', 'ci.failed': 'Not written: {why}',
    'ci.nothing': 'Nothing to build a CI from yet: there is no package.json, pyproject.toml, requirements.txt, go.mod or Cargo.toml at the root of the project.',
    'sec.title': 'CI secrets', 'sec.what': 'A secret is a value your CI needs (a token, a key) that must stay hidden. It goes straight to {tool} on this computer.',
    'sec.name': 'Name', 'sec.name.ph': 'API_TOKEN', 'sec.name.hint': 'Capital letters, digits and _', 'sec.value': 'Value', 'sec.value.ph': 'Paste the value',
    'sec.save': 'Save the secret', 'sec.saving': 'Saving…', 'sec.savedGithub': 'Saved: GitHub Actions secret {name}.', 'sec.savedGitlab': 'Saved: GitLab CI/CD variable {name} (masked).',
    'sec.never': 'The value is never shown again, logged or kept by spectoflow.', 'sec.needRepo': 'Create the repository first: a secret belongs to a GitHub or GitLab repository.',
    'sec.failed': 'Not saved: {why}', 'sec.badName': 'Use capital letters, digits and "_" (for example API_TOKEN).', 'sec.noValue': 'Type the value first.',
    'info.repo.title': 'Repository', 'info.repo.none': 'No repository online yet.', 'info.repo.go': 'Open Connections',
    'docs.cmd.repo': 'Create the GitHub / GitLab repository (private by default) and push, from a terminal.',
    'docs.cmd.ci': 'Write the CI file (GitHub Actions or GitLab CI) from what the project has.',
  },
  fr: {
    'repo.title': 'Dépôt', 'repo.loading': 'Vérification du projet…',
    'repo.noGit': 'git n’est pas installé sur cet ordinateur.',
    'repo.notRepo': 'Ce dossier n’est pas encore un dépôt git. Demandez à votre agent d’exécuter « git init », puis revérifiez.',
    'repo.nested': 'Ce projet est un sous-dossier d’un dépôt git plus grand : publiez plutôt celui-là.',
    'repo.branch': 'Branche {branch}', 'repo.open': 'Ouvrir le dépôt',
    'repo.sync.up': 'Tout est envoyé.', 'repo.sync.ahead1': '1 commit n’est pas encore envoyé.', 'repo.sync.ahead': '{n} commits ne sont pas encore envoyés.',
    'repo.sync.never': 'Cette branche n’a jamais été envoyée.', 'repo.sync.unknown': 'Impossible de savoir ce qui est envoyé.',
    'repo.dirty1': '1 modification n’est pas validée : un envoi ne l’inclut pas.', 'repo.dirty': '{n} modifications ne sont pas validées : un envoi ne les inclut pas.',
    'repo.pushHelp': 'Envoyer transmet vos commits au dépôt. Jamais de force : si quelqu’un a envoyé avant vous, l’envoi s’arrête et le dit.',
    'repo.none': 'Ce projet n’est pas encore en ligne. Créez son dépôt sur GitHub ou GitLab (privé sauf si vous choisissez autrement) et envoyez le travail.',
    'repo.where': 'Où', 'repo.notInstalled': 'pas installé', 'repo.notConnected': 'pas connecté',
    'repo.needConnect': 'Connectez d’abord GitHub ou GitLab dans la liste ci-dessus.',
    'repo.name': 'Nom', 'repo.name.hint': 'Lettres, chiffres, - _ et . (ou propriétaire/nom).',
    'repo.visibility': 'Qui peut le voir', 'repo.private': 'Privé : vous et les personnes que vous invitez', 'repo.public': 'Public : n’importe qui sur internet',
    'repo.publicWarn': 'Public veut dire que tout le monde peut lire votre code. Vérifiez qu’il ne contient aucun secret.',
    'repo.dirtyTitle': 'Modifications pas encore validées', 'repo.more': '… et {n} de plus', 'repo.commitFirst': 'Valider d’abord ces modifications', 'repo.message': 'Message du commit',
    'repo.commit.title': 'Valider vos modifications', 'repo.commit.help': 'Valider enregistre vos modifications dans l’historique du projet, sur cet ordinateur. Rien n’est envoyé : l’envoi est une autre étape.', 'repo.commit.go': 'Valider', 'repo.commit.done': 'Validé. Envoyez-le pour le publier dans le dépôt.', 'repo.commit.failed': 'La validation n’a pas eu lieu',
    'repo.dirtyStop': 'Les modifications non validées resteraient en dehors de l’envoi. Cochez la case pour les valider d’abord, ou validez-les vous-même.',
    'repo.secretFiles': 'Ces fichiers ressemblent à des secrets et ne seront pas validés pour vous : {files}. Ajoutez-les d’abord à .gitignore.',
    'repo.noCommit': 'Rien n’est encore validé, il n’y a donc rien à publier.',
    'repo.create': 'Créer le dépôt', 'repo.review': 'Ceci sera exécuté sur votre ordinateur :', 'repo.confirmYes': 'Oui, le créer et envoyer', 'repo.close': 'Fermer',
    'repo.planning': 'Préparation…', 'repo.creating': 'Création et envoi… cela peut prendre une minute.',
    'repo.created': 'Le dépôt a été créé et le travail envoyé.', 'repo.failed': 'Le dépôt n’a pas été créé.',
    'repo.createdNoPush': 'Il a été créé, mais l’envoi n’a pas fonctionné : utilisez le bouton d’envoi ci-dessous.',
    'ci.title': 'Contrôles automatiques (CI)', 'ci.what': 'Une CI lance vos tests à chaque envoi. spectoflow écrit son fichier d’après ce que contient votre projet.',
    'ci.for': 'Pour', 'ci.found': 'Trouvé : {stacks}', 'ci.file': 'Fichier à écrire : {path}', 'ci.exists': '{path} existe déjà. spectoflow ne l’écrase jamais.',
    'ci.write': 'Créer le fichier de CI', 'ci.writeNew': 'Écrire {path}.new à côté', 'ci.written': 'Écrit : {path}. Relisez-le, validez-le et envoyez : il se lance alors.',
    'ci.preview': 'Voir le fichier', 'ci.notes': 'Bon à savoir', 'ci.failed': 'Pas écrit : {why}',
    'ci.nothing': 'Rien pour construire une CI pour l’instant : il n’y a ni package.json, ni pyproject.toml, ni requirements.txt, ni go.mod, ni Cargo.toml à la racine du projet.',
    'sec.title': 'Secrets de CI', 'sec.what': 'Un secret est une valeur dont votre CI a besoin (un jeton, une clé) et qui doit rester cachée. Elle part directement vers {tool} sur cet ordinateur.',
    'sec.name': 'Nom', 'sec.name.ph': 'API_TOKEN', 'sec.name.hint': 'Majuscules, chiffres et _', 'sec.value': 'Valeur', 'sec.value.ph': 'Collez la valeur',
    'sec.save': 'Enregistrer le secret', 'sec.saving': 'Enregistrement…', 'sec.savedGithub': 'Enregistré : secret GitHub Actions {name}.', 'sec.savedGitlab': 'Enregistré : variable GitLab CI/CD {name} (masquée).',
    'sec.never': 'La valeur n’est plus jamais affichée, journalisée ni conservée par spectoflow.', 'sec.needRepo': 'Créez d’abord le dépôt : un secret appartient à un dépôt GitHub ou GitLab.',
    'sec.failed': 'Pas enregistré : {why}', 'sec.badName': 'Utilisez des majuscules, des chiffres et « _ » (par exemple API_TOKEN).', 'sec.noValue': 'Saisissez d’abord la valeur.',
    'info.repo.title': 'Dépôt', 'info.repo.none': 'Pas encore de dépôt en ligne.', 'info.repo.go': 'Ouvrir Connexions',
    'docs.cmd.repo': 'Crée le dépôt GitHub / GitLab (privé par défaut) et envoie le travail, depuis un terminal.',
    'docs.cmd.ci': 'Écrit le fichier de CI (GitHub Actions ou GitLab CI) d’après ce que contient le projet.',
  },
  es: {
    'repo.title': 'Repositorio', 'repo.loading': 'Comprobando el proyecto…',
    'repo.noGit': 'git no está instalado en este ordenador.',
    'repo.notRepo': 'Esta carpeta todavía no es un repositorio git. Pide a tu agente que ejecute «git init» y vuelve a comprobar.',
    'repo.nested': 'Este proyecto es una subcarpeta de un repositorio git más grande: publica ese en su lugar.',
    'repo.branch': 'Rama {branch}', 'repo.open': 'Abrir el repositorio',
    'repo.sync.up': 'Todo está enviado.', 'repo.sync.ahead1': 'Hay 1 commit sin enviar.', 'repo.sync.ahead': 'Hay {n} commits sin enviar.',
    'repo.sync.never': 'Esta rama nunca se ha enviado.', 'repo.sync.unknown': 'No se pudo saber qué está enviado.',
    'repo.dirty1': 'Hay 1 cambio sin confirmar: un envío no lo incluye.', 'repo.dirty': 'Hay {n} cambios sin confirmar: un envío no los incluye.',
    'repo.pushHelp': 'Enviar manda tus commits al repositorio. Nunca fuerza: si otra persona envió antes, se detiene y lo dice.',
    'repo.none': 'Este proyecto todavía no está en línea. Crea su repositorio en GitHub o GitLab (privado salvo que elijas otra cosa) y envía el trabajo.',
    'repo.where': 'Dónde', 'repo.notInstalled': 'no instalado', 'repo.notConnected': 'sin conectar',
    'repo.needConnect': 'Conecta primero GitHub o GitLab en la lista de arriba.',
    'repo.name': 'Nombre', 'repo.name.hint': 'Letras, dígitos, - _ y . (o propietario/nombre).',
    'repo.visibility': 'Quién puede verlo', 'repo.private': 'Privado: solo tú y las personas que invites', 'repo.public': 'Público: cualquiera en internet',
    'repo.publicWarn': 'Público significa que todo el mundo puede leer tu código. Asegúrate de que no contiene ningún secreto.',
    'repo.dirtyTitle': 'Cambios sin confirmar todavía', 'repo.more': '… y {n} más', 'repo.commitFirst': 'Confirmar antes estos cambios', 'repo.message': 'Mensaje del commit',
    'repo.commit.title': 'Confirmar tus cambios', 'repo.commit.help': 'Confirmar guarda tus cambios en el historial del proyecto, en este equipo. No se envía nada: el envío es otro paso.', 'repo.commit.go': 'Confirmar', 'repo.commit.done': 'Confirmado. Envíalo para subirlo al repositorio.', 'repo.commit.failed': 'La confirmación no se hizo',
    'repo.dirtyStop': 'Los cambios sin confirmar se quedarían fuera del envío. Marca la casilla para confirmarlos antes, o confírmalos tú.',
    'repo.secretFiles': 'Estos archivos parecen secretos y no se confirmarán por ti: {files}. Añádelos antes a .gitignore.',
    'repo.noCommit': 'Todavía no hay nada confirmado, así que no hay nada que publicar.',
    'repo.create': 'Crear el repositorio', 'repo.review': 'Esto se ejecutará en tu ordenador:', 'repo.confirmYes': 'Sí, crearlo y enviar', 'repo.close': 'Cerrar',
    'repo.planning': 'Preparando…', 'repo.creating': 'Creando y enviando… puede tardar un minuto.',
    'repo.created': 'El repositorio se ha creado y el trabajo se ha enviado.', 'repo.failed': 'El repositorio no se ha creado.',
    'repo.createdNoPush': 'Se creó, pero el envío no funcionó: usa el botón de enviar de abajo.',
    'ci.title': 'Comprobaciones automáticas (CI)', 'ci.what': 'Una CI ejecuta tus pruebas cada vez que envías. spectoflow escribe su archivo a partir de lo que tiene tu proyecto.',
    'ci.for': 'Para', 'ci.found': 'Encontrado: {stacks}', 'ci.file': 'Archivo que se escribirá: {path}', 'ci.exists': '{path} ya existe. spectoflow nunca lo sobrescribe.',
    'ci.write': 'Crear el archivo de CI', 'ci.writeNew': 'Escribir {path}.new al lado', 'ci.written': 'Escrito: {path}. Léelo, confírmalo y envía: entonces empieza a ejecutarse.',
    'ci.preview': 'Ver el archivo', 'ci.notes': 'Conviene saber', 'ci.failed': 'No escrito: {why}',
    'ci.nothing': 'Todavía no hay nada con lo que construir una CI: no hay package.json, pyproject.toml, requirements.txt, go.mod ni Cargo.toml en la raíz del proyecto.',
    'sec.title': 'Secretos de CI', 'sec.what': 'Un secreto es un valor que tu CI necesita (un token, una clave) y que debe permanecer oculto. Va directamente a {tool} en este ordenador.',
    'sec.name': 'Nombre', 'sec.name.ph': 'API_TOKEN', 'sec.name.hint': 'Mayúsculas, dígitos y _', 'sec.value': 'Valor', 'sec.value.ph': 'Pega el valor',
    'sec.save': 'Guardar el secreto', 'sec.saving': 'Guardando…', 'sec.savedGithub': 'Guardado: secreto de GitHub Actions {name}.', 'sec.savedGitlab': 'Guardado: variable de GitLab CI/CD {name} (enmascarada).',
    'sec.never': 'El valor no se vuelve a mostrar, registrar ni conservar en spectoflow.', 'sec.needRepo': 'Crea primero el repositorio: un secreto pertenece a un repositorio de GitHub o GitLab.',
    'sec.failed': 'No guardado: {why}', 'sec.badName': 'Usa mayúsculas, dígitos y «_» (por ejemplo API_TOKEN).', 'sec.noValue': 'Escribe primero el valor.',
    'info.repo.title': 'Repositorio', 'info.repo.none': 'Todavía no hay repositorio en línea.', 'info.repo.go': 'Abrir Conexiones',
    'docs.cmd.repo': 'Crea el repositorio de GitHub / GitLab (privado por defecto) y envía el trabajo, desde un terminal.',
    'docs.cmd.ci': 'Escribe el archivo de CI (GitHub Actions o GitLab CI) a partir de lo que tiene el proyecto.',
  },
  de: {
    'repo.title': 'Repository', 'repo.loading': 'Das Projekt wird geprüft …',
    'repo.noGit': 'git ist auf diesem Computer nicht installiert.',
    'repo.notRepo': 'Dieser Ordner ist noch kein Git-Repository. Bitte deinen Agenten, „git init“ auszuführen, und prüfe dann erneut.',
    'repo.nested': 'Dieses Projekt ist ein Unterordner eines größeren Git-Repositorys: Veröffentliche stattdessen jenes.',
    'repo.branch': 'Branch {branch}', 'repo.open': 'Repository öffnen',
    'repo.sync.up': 'Alles ist hochgeladen.', 'repo.sync.ahead1': '1 Commit ist noch nicht hochgeladen.', 'repo.sync.ahead': '{n} Commits sind noch nicht hochgeladen.',
    'repo.sync.never': 'Dieser Branch wurde noch nie hochgeladen.', 'repo.sync.unknown': 'Es ließ sich nicht feststellen, was hochgeladen ist.',
    'repo.dirty1': '1 Änderung ist nicht committet: Ein Push enthält sie nicht.', 'repo.dirty': '{n} Änderungen sind nicht committet: Ein Push enthält sie nicht.',
    'repo.pushHelp': 'Push sendet deine Commits ins Repository. Nie erzwungen: Hat jemand anderes zuerst gepusht, bricht er ab und sagt es.',
    'repo.none': 'Dieses Projekt ist noch nicht online. Lege sein Repository bei GitHub oder GitLab an (privat, sofern du nichts anderes wählst) und lade die Arbeit hoch.',
    'repo.where': 'Wo', 'repo.notInstalled': 'nicht installiert', 'repo.notConnected': 'nicht verbunden',
    'repo.needConnect': 'Verbinde zuerst GitHub oder GitLab in der Liste oben.',
    'repo.name': 'Name', 'repo.name.hint': 'Buchstaben, Ziffern, - _ und . (oder Besitzer/Name).',
    'repo.visibility': 'Wer es sehen kann', 'repo.private': 'Privat: nur du und die Personen, die du einlädst', 'repo.public': 'Öffentlich: jeder im Internet',
    'repo.publicWarn': 'Öffentlich heißt: Alle können deinen Code lesen. Stelle sicher, dass er kein Geheimnis enthält.',
    'repo.dirtyTitle': 'Noch nicht committete Änderungen', 'repo.more': '… und {n} weitere', 'repo.commitFirst': 'Diese Änderungen zuerst committen', 'repo.message': 'Commit-Nachricht',
    'repo.commit.title': 'Änderungen committen', 'repo.commit.help': 'Committen speichert deine Änderungen im Verlauf des Projekts auf diesem Computer. Es wird nichts gesendet: Das Pushen ist ein eigener Schritt.', 'repo.commit.go': 'Committen', 'repo.commit.done': 'Committet. Pushe es, um es ins Repository zu senden.', 'repo.commit.failed': 'Der Commit ist nicht zustande gekommen',
    'repo.dirtyStop': 'Nicht committete Änderungen blieben beim Push außen vor. Setze das Häkchen, um sie zuerst zu committen, oder committe sie selbst.',
    'repo.secretFiles': 'Diese Dateien sehen nach Geheimnissen aus und werden nicht für dich committet: {files}. Trage sie zuerst in .gitignore ein.',
    'repo.noCommit': 'Es ist noch nichts committet, also gibt es nichts zu veröffentlichen.',
    'repo.create': 'Repository anlegen', 'repo.review': 'Das wird auf deinem Computer ausgeführt:', 'repo.confirmYes': 'Ja, anlegen und hochladen', 'repo.close': 'Schließen',
    'repo.planning': 'Wird vorbereitet …', 'repo.creating': 'Wird angelegt und hochgeladen … das kann eine Minute dauern.',
    'repo.created': 'Das Repository wurde angelegt und die Arbeit hochgeladen.', 'repo.failed': 'Das Repository wurde nicht angelegt.',
    'repo.createdNoPush': 'Es wurde angelegt, aber der Push hat nicht geklappt: Nutze unten die Push-Schaltfläche.',
    'ci.title': 'Automatische Prüfungen (CI)', 'ci.what': 'Eine CI führt deine Tests bei jedem Push aus. spectoflow schreibt ihre Datei aus dem, was dein Projekt enthält.',
    'ci.for': 'Für', 'ci.found': 'Gefunden: {stacks}', 'ci.file': 'Zu schreibende Datei: {path}', 'ci.exists': '{path} gibt es schon. spectoflow überschreibt sie nie.',
    'ci.write': 'CI-Datei erstellen', 'ci.writeNew': '{path}.new daneben schreiben', 'ci.written': 'Geschrieben: {path}. Lies sie, committe sie und pushe: Dann startet sie.',
    'ci.preview': 'Datei anzeigen', 'ci.notes': 'Gut zu wissen', 'ci.failed': 'Nicht geschrieben: {why}',
    'ci.nothing': 'Noch nichts, woraus sich eine CI bauen ließe: Im Hauptordner des Projekts gibt es weder package.json noch pyproject.toml, requirements.txt, go.mod oder Cargo.toml.',
    'sec.title': 'CI-Geheimnisse', 'sec.what': 'Ein Geheimnis ist ein Wert, den deine CI braucht (ein Token, ein Schlüssel) und der verborgen bleiben muss. Er geht direkt an {tool} auf diesem Computer.',
    'sec.name': 'Name', 'sec.name.ph': 'API_TOKEN', 'sec.name.hint': 'Großbuchstaben, Ziffern und _', 'sec.value': 'Wert', 'sec.value.ph': 'Wert einfügen',
    'sec.save': 'Geheimnis speichern', 'sec.saving': 'Wird gespeichert …', 'sec.savedGithub': 'Gespeichert: GitHub-Actions-Secret {name}.', 'sec.savedGitlab': 'Gespeichert: GitLab-CI/CD-Variable {name} (maskiert).',
    'sec.never': 'Der Wert wird nie wieder angezeigt, protokolliert oder von spectoflow aufbewahrt.', 'sec.needRepo': 'Lege zuerst das Repository an: Ein Geheimnis gehört zu einem GitHub- oder GitLab-Repository.',
    'sec.failed': 'Nicht gespeichert: {why}', 'sec.badName': 'Nutze Großbuchstaben, Ziffern und „_“ (zum Beispiel API_TOKEN).', 'sec.noValue': 'Gib zuerst den Wert ein.',
    'info.repo.title': 'Repository', 'info.repo.none': 'Noch kein Repository online.', 'info.repo.go': 'Verbindungen öffnen',
    'docs.cmd.repo': 'Legt das GitHub-/GitLab-Repository an (standardmäßig privat) und lädt die Arbeit hoch, vom Terminal aus.',
    'docs.cmd.ci': 'Schreibt die CI-Datei (GitHub Actions oder GitLab CI) aus dem, was das Projekt enthält.',
  },
  pt: {
    'repo.title': 'Repositório', 'repo.loading': 'A verificar o projeto…',
    'repo.noGit': 'O git não está instalado neste computador.',
    'repo.notRepo': 'Esta pasta ainda não é um repositório git. Peça ao seu agente para executar «git init» e verifique de novo.',
    'repo.nested': 'Este projeto é uma subpasta de um repositório git maior: publique esse em vez deste.',
    'repo.branch': 'Ramo {branch}', 'repo.open': 'Abrir o repositório',
    'repo.sync.up': 'Está tudo enviado.', 'repo.sync.ahead1': '1 commit ainda não foi enviado.', 'repo.sync.ahead': '{n} commits ainda não foram enviados.',
    'repo.sync.never': 'Este ramo nunca foi enviado.', 'repo.sync.unknown': 'Não foi possível saber o que está enviado.',
    'repo.dirty1': '1 alteração não está confirmada: um envio não a inclui.', 'repo.dirty': '{n} alterações não estão confirmadas: um envio não as inclui.',
    'repo.pushHelp': 'Enviar manda os seus commits para o repositório. Nunca força: se outra pessoa enviou antes, pára e diz.',
    'repo.none': 'Este projeto ainda não está online. Crie o repositório no GitHub ou no GitLab (privado, a menos que escolha outra coisa) e envie o trabalho.',
    'repo.where': 'Onde', 'repo.notInstalled': 'não instalado', 'repo.notConnected': 'não ligado',
    'repo.needConnect': 'Ligue primeiro o GitHub ou o GitLab na lista acima.',
    'repo.name': 'Nome', 'repo.name.hint': 'Letras, algarismos, - _ e . (ou dono/nome).',
    'repo.visibility': 'Quem o pode ver', 'repo.private': 'Privado: só você e as pessoas que convidar', 'repo.public': 'Público: qualquer pessoa na internet',
    'repo.publicWarn': 'Público significa que todos podem ler o seu código. Confirme que não contém nenhum segredo.',
    'repo.dirtyTitle': 'Alterações ainda não confirmadas', 'repo.more': '… e mais {n}', 'repo.commitFirst': 'Confirmar primeiro estas alterações', 'repo.message': 'Mensagem do commit',
    'repo.commit.title': 'Confirmar as suas alterações', 'repo.commit.help': 'Confirmar guarda as suas alterações no histórico do projeto, neste computador. Nada é enviado: o envio é outro passo.', 'repo.commit.go': 'Confirmar', 'repo.commit.done': 'Confirmado. Envie-o para o repositório.', 'repo.commit.failed': 'A confirmação não foi feita',
    'repo.dirtyStop': 'As alterações não confirmadas ficariam de fora do envio. Marque a caixa para as confirmar primeiro, ou confirme-as você.',
    'repo.secretFiles': 'Estes ficheiros parecem segredos e não serão confirmados por si: {files}. Adicione-os primeiro ao .gitignore.',
    'repo.noCommit': 'Ainda não há nada confirmado, por isso não há nada para publicar.',
    'repo.create': 'Criar o repositório', 'repo.review': 'Isto vai ser executado no seu computador:', 'repo.confirmYes': 'Sim, criar e enviar', 'repo.close': 'Fechar',
    'repo.planning': 'A preparar…', 'repo.creating': 'A criar e a enviar… pode demorar um minuto.',
    'repo.created': 'O repositório foi criado e o trabalho foi enviado.', 'repo.failed': 'O repositório não foi criado.',
    'repo.createdNoPush': 'Foi criado, mas o envio não funcionou: use o botão de enviar abaixo.',
    'ci.title': 'Verificações automáticas (CI)', 'ci.what': 'Uma CI executa os seus testes sempre que envia. O spectoflow escreve o seu ficheiro a partir do que o projeto tem.',
    'ci.for': 'Para', 'ci.found': 'Encontrado: {stacks}', 'ci.file': 'Ficheiro a escrever: {path}', 'ci.exists': '{path} já existe. O spectoflow nunca o substitui.',
    'ci.write': 'Criar o ficheiro de CI', 'ci.writeNew': 'Escrever {path}.new ao lado', 'ci.written': 'Escrito: {path}. Leia-o, confirme-o e envie: começa a correr nessa altura.',
    'ci.preview': 'Ver o ficheiro', 'ci.notes': 'Bom saber', 'ci.failed': 'Não escrito: {why}',
    'ci.nothing': 'Ainda não há nada para construir uma CI: não existe package.json, pyproject.toml, requirements.txt, go.mod nem Cargo.toml na raiz do projeto.',
    'sec.title': 'Segredos de CI', 'sec.what': 'Um segredo é um valor de que a sua CI precisa (um token, uma chave) e que tem de ficar escondido. Vai diretamente para {tool} neste computador.',
    'sec.name': 'Nome', 'sec.name.ph': 'API_TOKEN', 'sec.name.hint': 'Maiúsculas, algarismos e _', 'sec.value': 'Valor', 'sec.value.ph': 'Cole o valor',
    'sec.save': 'Guardar o segredo', 'sec.saving': 'A guardar…', 'sec.savedGithub': 'Guardado: segredo do GitHub Actions {name}.', 'sec.savedGitlab': 'Guardado: variável do GitLab CI/CD {name} (mascarada).',
    'sec.never': 'O valor nunca mais é mostrado, registado nem guardado pelo spectoflow.', 'sec.needRepo': 'Crie primeiro o repositório: um segredo pertence a um repositório do GitHub ou do GitLab.',
    'sec.failed': 'Não guardado: {why}', 'sec.badName': 'Use maiúsculas, algarismos e «_» (por exemplo API_TOKEN).', 'sec.noValue': 'Escreva primeiro o valor.',
    'info.repo.title': 'Repositório', 'info.repo.none': 'Ainda não há repositório online.', 'info.repo.go': 'Abrir Ligações',
    'docs.cmd.repo': 'Cria o repositório do GitHub / GitLab (privado por omissão) e envia o trabalho, a partir de um terminal.',
    'docs.cmd.ci': 'Escreve o ficheiro de CI (GitHub Actions ou GitLab CI) a partir do que o projeto tem.',
  },
  it: {
    'repo.title': 'Repository', 'repo.loading': 'Controllo del progetto…',
    'repo.noGit': 'git non è installato su questo computer.',
    'repo.notRepo': 'Questa cartella non è ancora un repository git. Chiedi al tuo agente di eseguire «git init», poi ricontrolla.',
    'repo.nested': 'Questo progetto è una sottocartella di un repository git più grande: pubblica quello.',
    'repo.branch': 'Branch {branch}', 'repo.open': 'Apri il repository',
    'repo.sync.up': 'Tutto è stato inviato.', 'repo.sync.ahead1': '1 commit non è ancora stato inviato.', 'repo.sync.ahead': '{n} commit non sono ancora stati inviati.',
    'repo.sync.never': 'Questo branch non è mai stato inviato.', 'repo.sync.unknown': 'Impossibile sapere cosa è stato inviato.',
    'repo.dirty1': '1 modifica non è stata salvata in un commit: un invio non la include.', 'repo.dirty': '{n} modifiche non sono state salvate in un commit: un invio non le include.',
    'repo.pushHelp': 'Inviare manda i tuoi commit al repository. Mai forzato: se qualcun altro ha inviato prima, si ferma e lo dice.',
    'repo.none': 'Questo progetto non è ancora online. Crea il suo repository su GitHub o GitLab (privato, salvo diversa scelta) e invia il lavoro.',
    'repo.where': 'Dove', 'repo.notInstalled': 'non installato', 'repo.notConnected': 'non collegato',
    'repo.needConnect': 'Collega prima GitHub o GitLab nell’elenco qui sopra.',
    'repo.name': 'Nome', 'repo.name.hint': 'Lettere, cifre, - _ e . (oppure proprietario/nome).',
    'repo.visibility': 'Chi può vederlo', 'repo.private': 'Privato: solo tu e le persone che inviti', 'repo.public': 'Pubblico: chiunque su internet',
    'repo.publicWarn': 'Pubblico significa che tutti possono leggere il tuo codice. Assicurati che non contenga segreti.',
    'repo.dirtyTitle': 'Modifiche non ancora salvate in un commit', 'repo.more': '… e altri {n}', 'repo.commitFirst': 'Salva prima queste modifiche in un commit', 'repo.message': 'Messaggio del commit',
    'repo.commit.title': 'Salva le modifiche in un commit', 'repo.commit.help': 'Il commit salva le tue modifiche nella cronologia del progetto, su questo computer. Non viene inviato nulla: l’invio è un altro passo.', 'repo.commit.go': 'Salva in un commit', 'repo.commit.done': 'Salvato. Invialo per portarlo nel repository.', 'repo.commit.failed': 'Il commit non è stato fatto',
    'repo.dirtyStop': 'Le modifiche non salvate resterebbero fuori dall’invio. Spunta la casella per salvarle prima in un commit, oppure fallo tu.',
    'repo.secretFiles': 'Questi file sembrano segreti e non verranno salvati in un commit per te: {files}. Aggiungili prima a .gitignore.',
    'repo.noCommit': 'Non c’è ancora nessun commit, quindi non c’è nulla da pubblicare.',
    'repo.create': 'Crea il repository', 'repo.review': 'Questo verrà eseguito sul tuo computer:', 'repo.confirmYes': 'Sì, crealo e invia', 'repo.close': 'Chiudi',
    'repo.planning': 'Preparazione…', 'repo.creating': 'Creazione e invio in corso… può volerci un minuto.',
    'repo.created': 'Il repository è stato creato e il lavoro è stato inviato.', 'repo.failed': 'Il repository non è stato creato.',
    'repo.createdNoPush': 'È stato creato, ma l’invio non ha funzionato: usa il pulsante di invio qui sotto.',
    'ci.title': 'Controlli automatici (CI)', 'ci.what': 'Una CI esegue i tuoi test a ogni invio. spectoflow scrive il suo file in base a ciò che contiene il tuo progetto.',
    'ci.for': 'Per', 'ci.found': 'Trovato: {stacks}', 'ci.file': 'File da scrivere: {path}', 'ci.exists': '{path} esiste già. spectoflow non lo sovrascrive mai.',
    'ci.write': 'Crea il file di CI', 'ci.writeNew': 'Scrivi {path}.new accanto', 'ci.written': 'Scritto: {path}. Leggilo, salvalo in un commit e invia: da quel momento parte.',
    'ci.preview': 'Mostra il file', 'ci.notes': 'Da sapere', 'ci.failed': 'Non scritto: {why}',
    'ci.nothing': 'Non c’è ancora nulla da cui costruire una CI: nella radice del progetto non ci sono package.json, pyproject.toml, requirements.txt, go.mod né Cargo.toml.',
    'sec.title': 'Segreti della CI', 'sec.what': 'Un segreto è un valore di cui la tua CI ha bisogno (un token, una chiave) e che deve restare nascosto. Va direttamente a {tool} su questo computer.',
    'sec.name': 'Nome', 'sec.name.ph': 'API_TOKEN', 'sec.name.hint': 'Lettere maiuscole, cifre e _', 'sec.value': 'Valore', 'sec.value.ph': 'Incolla il valore',
    'sec.save': 'Salva il segreto', 'sec.saving': 'Salvataggio…', 'sec.savedGithub': 'Salvato: segreto di GitHub Actions {name}.', 'sec.savedGitlab': 'Salvato: variabile di GitLab CI/CD {name} (mascherata).',
    'sec.never': 'Il valore non viene più mostrato, registrato né conservato da spectoflow.', 'sec.needRepo': 'Crea prima il repository: un segreto appartiene a un repository GitHub o GitLab.',
    'sec.failed': 'Non salvato: {why}', 'sec.badName': 'Usa lettere maiuscole, cifre e «_» (per esempio API_TOKEN).', 'sec.noValue': 'Scrivi prima il valore.',
    'info.repo.title': 'Repository', 'info.repo.none': 'Ancora nessun repository online.', 'info.repo.go': 'Apri Connessioni',
    'docs.cmd.repo': 'Crea il repository GitHub / GitLab (privato per impostazione predefinita) e invia il lavoro, da un terminale.',
    'docs.cmd.ci': 'Scrive il file di CI (GitHub Actions o GitLab CI) in base a ciò che contiene il progetto.',
  },
};
if (typeof I18N !== 'undefined') for (const lang of Object.keys(REPO_I18N)) if (I18N[lang]) Object.assign(I18N[lang], REPO_I18N[lang]);

// Brand names and languages are not translated.
const REPO_PROVIDERS = { github: { name: 'GitHub', ci: 'GitHub Actions', tool: 'gh' }, gitlab: { name: 'GitLab', ci: 'GitLab CI', tool: 'glab' } };
const REPO_STACKS = { node: 'Node.js', python: 'Python', go: 'Go', rust: 'Rust' };
const REPO_STALE_MS = 6 * 1000; // a commit made outside the dashboard is seen within seconds while the tab is open (D101)
const REPO_NAME = /^(?:[A-Za-z0-9][A-Za-z0-9-]{0,38}\/)?[A-Za-z0-9._-]{1,100}$/;
const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,99}$/;

const REPO = {
  data: null, ci: null, loading: false, error: null, at: 0,
  form: { provider: '', name: null, visibility: 'private', commit: false, message: null },
  ciProvider: null, ciResult: null, ciBusy: false, ciOpen: false,
  commit: { message: null, busy: false, result: null }, // the Commit block (D101): null message = the generated one
  stage: null, plan: null, result: null, // stage: null | 'planning' | 'plan' | 'creating'
  sig: '', pendingRender: false,
};

const repoEnabled = () => !(typeof REMOTE !== 'undefined' && REMOTE);
// What this computer can do for each provider, from the Connections list (cmd-ui.js CONN). Unknown yet = assume it can: the server checks.
function repoProviderState(id) {
  const s = (typeof CONN !== 'undefined' && CONN.data && CONN.data.services || []).find((x) => x.id === id);
  if (!s) return { known: false, installed: true, connected: true };
  return { known: true, installed: !!s.installed, connected: !!s.connected };
}
const repoUsable = (id) => { const s = repoProviderState(id); return s.installed && s.connected; };

// ---- loading ------------------------------------------------------------------------------------------------------------------
async function repoGet(path) {
  const r = await fetch(withProject(path));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || String(r.status));
  return d;
}
async function repoLoad(force) {
  if (!repoEnabled() || REPO.loading) return;
  REPO.loading = true; REPO.error = null;
  try {
    REPO.data = await repoGet('/api/repo');
    await ciLoad();
  } catch (e) { REPO.error = String((e && e.message) || e); }
  REPO.at = Date.now(); REPO.stale = false;
  REPO.loading = false;
  repoRender(!!force); repoInfoRefresh(); secretSync();
}
async function ciLoad(provider) {
  const p = provider || REPO.ciProvider || '';
  REPO.ci = await repoGet('/api/ci' + (p ? '?provider=' + encodeURIComponent(p) : ''));
  if (!REPO.ciProvider) REPO.ciProvider = REPO.ci.provider;
}
// Called on every render tick (app.js): load when one of the tabs that show the repository is visible and the data is old.
function repoTick(tab) {
  if (!repoEnabled() || (tab !== 'connections' && tab !== 'info')) return;
  if (!REPO.loading && (!REPO.data && !REPO.error || REPO.stale || Date.now() - REPO.at > REPO_STALE_MS)) repoLoad(false);
  if (tab === 'connections') { repoBuildOnce(); secretSync(); }
}
// Something may have changed in git (a file event, a run that ended, a commit made in a terminal): read it again the next time it shows.
function repoInvalidate() { REPO.stale = true; if (Date.now() - REPO.at < 1500) return; if (typeof activeTab !== 'undefined') repoTick(activeTab); }
// A commit made in a terminal raises no file event the dashboard watches: while a tab that shows the repository is in front, look again every few seconds.
if (typeof setInterval === 'function') setInterval(() => { if (typeof activeTab !== 'undefined' && !document.hidden) repoTick(activeTab); }, REPO_STALE_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) repoInvalidate(); });

// ---- small pieces -------------------------------------------------------------------------------------------------------------
const rEl = (tag, cls, text) => el(tag, cls, text);
function rBtn(text, cls, fn) { const b = cmdBtn(text, cls, fn); return b; }
function rField(labelText, control, hint) {
  const f = rEl('label', 'pub-field'); f.append(rEl('span', 'pub-label', labelText), control);
  if (hint) f.append(rEl('span', 'pub-hint', hint));
  return f;
}
function rHead(title, helpId) { const h = rEl('h3', 'conn-h', title); return helpAdd(h, helpId); }
function rLink(text, url) { return /^https:\/\//.test(url || '') ? linkEl(text, url) : rEl('span', '', text); }
function rFiles(files, count) {
  const ul = rEl('ul', 'flatlist pub-files');
  files.slice(0, 8).forEach((f) => ul.append(rEl('li', '', typeof f === 'string' ? f : `${f.status} ${f.path}`)));
  if ((count || files.length) > 8) ul.append(rEl('li', 'pub-hint', t('repo.more', { n: (count || files.length) - 8 })));
  return ul;
}
function syncText(s) {
  if (s.state === 'up-to-date') return t('repo.sync.up');
  if (s.state === 'ahead') return s.ahead === 1 ? t('repo.sync.ahead1') : t('repo.sync.ahead', { n: s.ahead });
  if (s.state === 'never') return t('repo.sync.never');
  return t('repo.sync.unknown');
}
// What the server said when it refused: its message (the tool's own words when one failed) and the files when there are some.
function rProblem(r, headline) {
  const box = rEl('div', 'pub-problem');
  box.append(rEl('div', 'cmd-status is-bad', headline));
  if (r.message) box.append(rEl('div', 'cmd-status', r.message));
  if (Array.isArray(r.files) && r.files.length) box.append(rFiles(r.files, r.count));
  return box;
}

// ---- the Repository block -----------------------------------------------------------------------------------------------------
function repoFormState(d) {
  const f = REPO.form;
  if (!f.provider || !REPO_PROVIDERS[f.provider]) f.provider = Object.keys(REPO_PROVIDERS).find(repoUsable) || 'github';
  if (f.name == null) f.name = d.defaultName || '';
  if (f.message == null) f.message = d.suggestedMessage || '';
  return f;
}

function repoFormNode(d) {
  const f = repoFormState(d);
  const form = rEl('div', 'pub-form');
  form.append(rEl('p', 'iso-hint', t('repo.none')));

  const sel = rEl('select', 'bl-add-input');
  Object.keys(REPO_PROVIDERS).forEach((id) => {
    const st = repoProviderState(id);
    const why = !st.installed ? t('repo.notInstalled') : !st.connected ? t('repo.notConnected') : '';
    const o = rEl('option', '', REPO_PROVIDERS[id].name + (why ? ` — ${why}` : '')); o.value = id; if (why) o.disabled = true; if (id === f.provider) o.selected = true;
    sel.append(o);
  });
  sel.addEventListener('change', () => { f.provider = sel.value; });
  form.append(rField(t('repo.where'), sel));
  if (!Object.keys(REPO_PROVIDERS).some(repoUsable)) form.append(rEl('div', 'cmd-status is-note', t('repo.needConnect')));

  const name = rEl('input', 'bl-add-input'); name.type = 'text'; name.value = f.name; name.autocomplete = 'off'; name.spellcheck = false; name.maxLength = 140;
  name.addEventListener('input', () => { f.name = name.value.trim(); });
  form.append(rField(t('repo.name'), name, t('repo.name.hint')));

  const vis = rEl('select', 'bl-add-input');
  [['private', t('repo.private')], ['public', t('repo.public')]].forEach(([v, text]) => { const o = rEl('option', '', text); o.value = v; if (v === f.visibility) o.selected = true; vis.append(o); });
  vis.addEventListener('change', () => { f.visibility = vis.value; repoRender(true); });
  form.append(rField(t('repo.visibility'), vis));
  if (f.visibility === 'public') form.append(rEl('div', 'cmd-status is-note', t('repo.publicWarn')));

  const dirty = d.dirty || { count: 0, files: [] };
  if (dirty.count > 0) {
    const box = rEl('div', 'pub-dirty');
    box.append(rEl('div', 'pub-label', t('repo.dirtyTitle')), rFiles(dirty.files, dirty.count));
    if (d.secretFiles && d.secretFiles.length) box.append(rEl('div', 'cmd-status is-bad', t('repo.secretFiles', { files: d.secretFiles.join(', ') })));
    const lab = rEl('label', 'pub-check'); const cb = rEl('input'); cb.type = 'checkbox'; cb.checked = !!f.commit;
    cb.addEventListener('change', () => { f.commit = cb.checked; repoRender(true); });
    lab.append(cb, rEl('span', '', t('repo.commitFirst'))); box.append(lab);
    if (f.commit) {
      const msg = rEl('input', 'bl-add-input'); msg.type = 'text'; msg.value = f.message; msg.maxLength = 200; msg.autocomplete = 'off';
      msg.addEventListener('input', () => { f.message = msg.value; });
      box.append(rField(t('repo.message'), msg));
    } else box.append(rEl('div', 'cmd-status is-note', t('repo.dirtyStop')));
    form.append(box);
  } else if (!d.hasCommit) form.append(rEl('div', 'cmd-status is-note', t('repo.noCommit')));

  const actions = rEl('div', 'cmd-actions');
  const go = rBtn(t('repo.create'), 'primary', repoPlan);
  go.disabled = !repoUsable(f.provider) || REPO.stage === 'planning' || (dirty.count > 0 && !f.commit) || (!d.hasCommit && !(dirty.count > 0 && f.commit)) || !!(d.secretFiles && d.secretFiles.length && f.commit);
  actions.append(go);
  form.append(actions);
  return form;
}

const repoBody = (f) => ({ provider: f.provider, name: f.name || undefined, visibility: f.visibility, commit: !!f.commit, message: f.commit ? f.message : undefined });

async function repoPlan() {
  const f = REPO.form;
  if (!REPO_NAME.test(f.name || '')) { REPO.result = { ok: false, message: t('repo.name.hint') }; return repoRender(true); }
  REPO.stage = 'planning'; REPO.result = null; repoRender(true);
  const r = await cmdPost('/api/repo/create', { ...repoBody(f), dryRun: true });
  if (!r.ok) { REPO.stage = null; REPO.result = { ok: false, message: (r.data && r.data.error) || String(r.status) }; return repoRender(true); }
  if (r.data.ok === false) { REPO.stage = null; REPO.result = r.data; return repoRender(true); }
  REPO.plan = r.data; REPO.stage = 'plan'; repoRender(true);
}
async function repoCreate() {
  const f = REPO.form;
  REPO.stage = 'creating'; repoRender(true);
  const r = await cmdPost('/api/repo/create', repoBody(f));
  REPO.stage = null; REPO.plan = null;
  REPO.result = r.ok ? r.data : { ok: false, message: (r.data && r.data.error) || String(r.status) };
  if (REPO.result.ok) { REPO.form = { provider: '', name: null, visibility: 'private', commit: false, message: null }; if (typeof showNote === 'function') showNote(t('repo.created')); }
  await repoLoad(true);
}

async function repoCommit() {
  const c = REPO.commit, d = REPO.data;
  const message = (c.message == null ? (d && d.suggestedMessage) : c.message) || '';
  c.busy = true; c.result = null; repoRender(true);
  const r = await cmdPost('/api/repo/commit', { message });
  c.busy = false;
  c.result = r.ok ? r.data : { ok: false, message: (r.data && r.data.error) || String(r.status) };
  if (c.result.ok) { c.message = null; if (typeof showNote === 'function') showNote(t('repo.commit.done')); }
  await repoLoad(true);
}
// A project with a remote and work not committed yet: what it is, a message the person can edit, and the button. Never a secret-looking file.
function repoCommitNode(d) {
  const c = REPO.commit;
  const box = rEl('div', 'pub-dirty pub-commit');
  box.append(rEl('div', 'pub-label', t('repo.commit.title')), rFiles(d.dirty.files, d.dirty.count));
  box.append(rEl('p', 'iso-hint', t('repo.commit.help')));
  const secrets = d.secretFiles || [];
  if (secrets.length) box.append(rEl('div', 'cmd-status is-bad', t('repo.secretFiles', { files: secrets.join(', ') })));
  const msg = rEl('input', 'bl-add-input'); msg.type = 'text'; msg.maxLength = 200; msg.autocomplete = 'off';
  msg.value = c.message == null ? (d.suggestedMessage || '') : c.message; msg.setAttribute('aria-label', t('repo.message'));
  msg.addEventListener('input', () => { c.message = msg.value; });
  box.append(rField(t('repo.message'), msg));
  if (c.result && !c.result.ok) box.append(rProblem(c.result, t('repo.commit.failed')));
  const row = rEl('div', 'cmd-actions');
  const go = rBtn(t('repo.commit.go'), 'primary', repoCommit);
  go.disabled = c.busy || secrets.length > 0 || !String(msg.value).trim();
  row.append(go); box.append(row);
  return box;
}

function repoPlanNode() {
  const box = rEl('div', 'cmd-confirm'); box.setAttribute('role', 'group');
  const f = REPO.form;
  box.append(rEl('div', 'cmd-confirm-q', t('repo.review')));
  ((REPO.plan && REPO.plan.plan) || []).forEach((line) => { const c = rEl('code', 'cmd-code'); c.textContent = line; c.title = line; box.append(c); });
  if (f.visibility === 'public') box.append(rEl('div', 'cmd-status is-note', t('repo.publicWarn')));
  const row = rEl('div', 'cmd-actions');
  row.append(rBtn(t('repo.confirmYes'), 'primary', repoCreate), rBtn(t('cmd.cancel'), '', () => { REPO.stage = null; REPO.plan = null; repoRender(true); }));
  box.append(row);
  return box;
}

function repoRemoteNode(d) {
  const o = d.origin;
  const box = rEl('div', 'pub-remote');
  const top = rEl('div', 'conn-top');
  const nm = rEl('div', 'conn-name'); nm.append(rEl('span', 'conn-title', o.web ? o.web.replace(/^https:\/\//, '') : o.url), rEl('span', 'conn-sub', t('repo.branch', { branch: d.branch || '—' })));
  top.append(nm);
  if (o.provider === 'github' || o.provider === 'gitlab') top.append(rEl('span', 'chip conn-chip s-done', REPO_PROVIDERS[o.provider].name));
  box.append(top);
  const line = rEl('div', 'cmd-line'); const code = rEl('code', 'cmd-code', o.url); code.title = o.url; line.append(code);
  box.append(line);
  if (o.web) { const p = rEl('p', 'pub-line'); p.append(rLink(t('repo.open'), o.web)); box.append(p); }
  box.append(rEl('div', 'cmd-status ' + (d.sync.state === 'up-to-date' ? 'is-good' : 'is-note'), (d.sync.state === 'up-to-date' ? '✓ ' : '') + syncText(d.sync)));
  if (d.dirty && d.dirty.count > 0) box.append(rEl('div', 'cmd-status is-note', d.dirty.count === 1 ? t('repo.dirty1') : t('repo.dirty', { n: d.dirty.count })));
  if (d.dirty && d.dirty.count > 0) box.append(repoCommitNode(d));
  if (d.sync.state !== 'up-to-date') {
    box.append(rEl('p', 'iso-hint', t('repo.pushHelp')));
    const pushed = CARDS.get('repo:push'); if (pushed && pushed.phase === 'done') CARDS.delete('repo:push'); // a finished push must not greet the next one
    box.append(cmdCard('repo:push', { id: 'git-push' }, { onDone: () => repoLoad(true) }));
  }
  return box;
}

function repoResultNode() {
  const r = REPO.result; if (!r) return null;
  const box = rEl('div', 'pub-result');
  if (r.ok) { box.append(rEl('div', 'cmd-status is-good', '✓ ' + t('repo.created'))); if (r.web) { const p = rEl('p', 'pub-line'); p.append(rLink(r.web, r.web)); box.append(p); } }
  else box.append(rProblem(r, r.created ? t('repo.createdNoPush') : t('repo.failed')));
  box.append(rBtn(t('repo.close'), '', () => { REPO.result = null; repoRender(true); }));
  return box;
}

function repoBlockNode() {
  const frag = rEl('div', 'pub-body');
  const d = REPO.data;
  if (!d) { frag.append(rEl('p', 'iso-hint', REPO.error ? REPO.error : t('repo.loading'))); return frag; }
  if (d.gitMissing) frag.append(rEl('p', 'cmd-status is-bad', t('repo.noGit')));
  else if (!d.isRepo) frag.append(rEl('p', 'cmd-status is-note', t('repo.notRepo')));
  else if (d.nested) frag.append(rEl('p', 'cmd-status is-note', t('repo.nested')));
  else {
    const res = repoResultNode(); if (res) frag.append(res);
    if (d.origin) frag.append(repoRemoteNode(d));
    else if (REPO.stage === 'plan') frag.append(repoPlanNode());
    else if (REPO.stage === 'creating') frag.append(rEl('div', 'cmd-status is-running', t('repo.creating')));
    else frag.append(repoFormNode(d));
  }
  return frag;
}

// ---- the CI block -------------------------------------------------------------------------------------------------------------
async function ciChoose(provider) { REPO.ciProvider = provider; REPO.ciResult = null; try { await ciLoad(provider); } catch (e) { REPO.ci = null; REPO.error = String((e && e.message) || e); } repoRender(true); }
async function ciWrite(asNew) {
  REPO.ciBusy = true; REPO.ciResult = null; repoRender(true);
  const r = await cmdPost('/api/ci/write', { provider: REPO.ciProvider, asNew: !!asNew });
  REPO.ciBusy = false;
  REPO.ciResult = r.ok ? r.data : { ok: false, message: (r.data && r.data.error) || String(r.status) };
  try { await ciLoad(REPO.ciProvider); } catch { /* the result stays */ }
  repoRender(true);
}

function ciBlockNode() {
  const box = rEl('div', 'pub-body');
  box.append(rEl('p', 'iso-hint', t('ci.what')));
  const c = REPO.ci;
  if (!c) { if (!REPO.error) box.append(rEl('p', 'iso-hint', t('repo.loading'))); return box; }
  const sel = rEl('select', 'bl-add-input');
  Object.keys(REPO_PROVIDERS).forEach((id) => { const o = rEl('option', '', REPO_PROVIDERS[id].ci); o.value = id; if (id === REPO.ciProvider) o.selected = true; sel.append(o); });
  sel.addEventListener('change', () => ciChoose(sel.value));
  box.append(rField(t('ci.for'), sel));
  const res = REPO.ciResult;
  if (res) {
    if (res.ok === false) box.append(rProblem(res, t('ci.failed', { why: res.code === 'nothing-detected' ? t('ci.nothing') : res.message || '' })));
    else box.append(rEl('div', 'cmd-status is-good', '✓ ' + t('ci.written', { path: res.file })));
  }
  if (c.error) { box.append(rEl('div', 'cmd-status is-note', c.error.code === 'nothing-detected' ? t('ci.nothing') : c.error.message)); return box; }
  const pv = c.preview;
  box.append(rEl('div', 'cmd-status', t('ci.found', { stacks: pv.stacks.map((s) => REPO_STACKS[s] || s).join(', ') })));
  const exists = c.files[c.provider] && c.files[c.provider].exists;
  box.append(rEl('div', 'cmd-status', exists ? t('ci.exists', { path: pv.path }) : t('ci.file', { path: pv.path })));
  const actions = rEl('div', 'cmd-actions');
  const btn = exists ? rBtn(t('ci.writeNew', { path: pv.path }), '', () => ciWrite(true)) : rBtn(t('ci.write'), 'primary', () => ciWrite(false));
  btn.disabled = REPO.ciBusy; actions.append(btn);
  box.append(actions);
  if (pv.notes && pv.notes.length) { const n = rEl('div', 'pub-notes'); n.append(rEl('div', 'pub-label', t('ci.notes'))); const ul = rEl('ul', 'flatlist'); pv.notes.forEach((x) => ul.append(rEl('li', 'pub-hint', x))); n.append(ul); box.append(n); }
  const det = rEl('details', 'conn-more'); det.open = REPO.ciOpen; det.addEventListener('toggle', () => { REPO.ciOpen = det.open; });
  det.append(rEl('summary', '', t('ci.preview')), rEl('pre', 'cmd-out pub-preview', pv.content));
  box.append(det);
  return box;
}

// ---- the secrets block: built ONCE, so a refresh never wipes what is being typed ----------------------------------------------------
const SECRET = { built: false, name: null, value: null, btn: null, msg: null, hint: null, needRepo: null, busy: false, tool: null };
function repoBuildOnce() {
  if (SECRET.built) return;
  const holder = $('#connSecret'); if (!holder) return;
  SECRET.built = true;
  // The title is a span of its own: i18n rewrites a data-i18n element's whole text, which would remove the "?" button of a heading.
  const titleSpan = rEl('span'); titleSpan.setAttribute('data-i18n', 'sec.title'); titleSpan.textContent = t('sec.title');
  const head = rEl('h3', 'conn-h'); head.append(titleSpan);
  helpAdd(head, 'conn.secret');
  const what = rEl('p', 'iso-hint'); SECRET.hint = what;
  const need = rEl('p', 'cmd-status is-note'); need.setAttribute('data-i18n', 'sec.needRepo'); need.textContent = t('sec.needRepo'); SECRET.needRepo = need;
  const form = rEl('form', 'pub-form'); form.setAttribute('autocomplete', 'off'); form.noValidate = true;
  const name = rEl('input', 'bl-add-input'); name.type = 'text'; name.name = 'secret-name'; name.autocomplete = 'off'; name.spellcheck = false; name.maxLength = 100; name.setAttribute('data-i18n-ph', 'sec.name.ph'); name.placeholder = t('sec.name.ph');
  const value = rEl('input', 'bl-add-input'); value.type = 'password'; value.name = 'secret-value'; value.autocomplete = 'new-password'; value.spellcheck = false;
  value.setAttribute('data-i18n-ph', 'sec.value.ph'); value.placeholder = t('sec.value.ph');
  value.setAttribute('data-lpignore', 'true'); value.setAttribute('data-1p-ignore', 'true'); value.setAttribute('data-form-type', 'other');
  const lName = rEl('span', 'pub-label'); lName.setAttribute('data-i18n', 'sec.name'); lName.textContent = t('sec.name');
  const hName = rEl('span', 'pub-hint'); hName.setAttribute('data-i18n', 'sec.name.hint'); hName.textContent = t('sec.name.hint');
  const lValue = rEl('span', 'pub-label'); lValue.setAttribute('data-i18n', 'sec.value'); lValue.textContent = t('sec.value');
  const fName = rEl('label', 'pub-field'); fName.append(lName, name, hName);
  const fValue = rEl('label', 'pub-field'); fValue.append(lValue, value);
  const btn = rEl('button', 'btn btn-xs primary'); btn.type = 'submit'; btn.setAttribute('data-i18n', 'sec.save'); btn.textContent = t('sec.save');
  const never = rEl('p', 'pub-hint'); never.setAttribute('data-i18n', 'sec.never'); never.textContent = t('sec.never');
  const msg = rEl('div', 'cmd-status'); msg.setAttribute('role', 'status'); msg.setAttribute('aria-live', 'polite');
  form.append(fName, fValue, btn, never, msg);
  form.addEventListener('submit', (e) => { e.preventDefault(); return secretSubmit(); });
  Object.assign(SECRET, { name, value, btn, msg });
  holder.append(head, what, need, form);
  SECRET.form = form;
  secretSync();
}
function secretMsg(text, kind) { if (!SECRET.msg) return; SECRET.msg.textContent = text || ''; SECRET.msg.className = 'cmd-status' + (kind ? ' is-' + kind : ''); }
// Enables / disables the form and names the tool — without touching what is typed.
function secretSync() {
  if (!SECRET.built) return;
  const d = REPO.data;
  const prov = d && d.origin && (d.origin.provider === 'github' || d.origin.provider === 'gitlab') ? d.origin.provider : null;
  SECRET.tool = prov ? REPO_PROVIDERS[prov].tool : null;
  const toolName = prov ? REPO_PROVIDERS[prov].tool : 'gh / glab';
  const text = t('sec.what', { tool: toolName });
  if (SECRET.hint.textContent !== text) SECRET.hint.textContent = text;
  SECRET.needRepo.hidden = !!prov;
  SECRET.form.hidden = !prov;
  SECRET.btn.disabled = SECRET.busy;
  SECRET.name.disabled = SECRET.value.disabled = SECRET.busy;
}
async function secretSubmit() {
  if (SECRET.busy) return;
  const name = SECRET.name.value.trim();
  if (!SECRET_NAME.test(name)) { secretMsg(t('sec.badName'), 'bad'); return; }
  const value = SECRET.value.value;
  if (!value) { secretMsg(t('sec.noValue'), 'bad'); return; }
  // The value leaves the page's memory and its field at once: only the request body carries it from here.
  SECRET.value.value = '';
  SECRET.busy = true; secretSync(); secretMsg(t('sec.saving'), 'running');
  let r;
  try { r = await cmdPost('/api/secret/set', { name, value }); } finally { SECRET.busy = false; }
  const d = r.data || {};
  if (r.ok && d.ok) { SECRET.name.value = ''; secretMsg('✓ ' + t(d.provider === 'gitlab' ? 'sec.savedGitlab' : 'sec.savedGithub', { name: d.name }), 'good'); }
  else secretMsg(t('sec.failed', { why: d.message || d.error || String(r.status) }), 'bad');
  secretSync();
}

// ---- the page --------------------------------------------------------------------------------------------------------------------
function repoSignature() {
  const svc = (typeof CONN !== 'undefined' && CONN.data && CONN.data.services || []).map((s) => `${s.id}:${s.installed ? 1 : 0}${s.connected ? 1 : 0}`).join(',');
  return JSON.stringify([REPO.data, REPO.ci, REPO.error, REPO.stage, REPO.plan, REPO.result, REPO.commit.busy, REPO.commit.result, REPO.ciResult, REPO.ciBusy, REPO.ciProvider, REPO.form.visibility, REPO.form.commit, svc]);
}
function repoRender(force) {
  if (!repoEnabled()) return;
  const repoBox = $('#connRepo'), ciBox = $('#connCi');
  if (!repoBox || !ciBox) return;
  const sig = repoSignature();
  if (!force && sig === REPO.sig && repoBox.firstChild) return;
  // Someone is typing in a field of these blocks: redraw when they leave it, so the caret and the focus are not lost.
  const a = document.activeElement;
  if (!force && a && (repoBox.contains(a) || ciBox.contains(a)) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { REPO.pendingRender = true; return; }
  REPO.sig = sig; REPO.pendingRender = false;
  const title = t('repo.title');
  repoBox.textContent = ''; repoBox.append(rHead(title, 'conn.repo'), repoBlockNode());
  const ciTitle = t('ci.title');
  ciBox.textContent = ''; ciBox.append(rHead(ciTitle, 'conn.ci'), ciBlockNode());
}
document.addEventListener('focusout', (e) => { if (REPO.pendingRender && e.target && e.target.closest && e.target.closest('#connRepo, #connCi')) setTimeout(() => repoRender(false), 0); });

// ---- Info tab: a read-only Repository section (called by app.js renderInfo) --------------------------------------------------------------
function repoInfoRefresh() { if (typeof activeTab !== 'undefined' && activeTab === 'info' && typeof renderInfo === 'function') renderInfo(); }
function repoInfoSection() {
  if (!repoEnabled()) return null;
  const body = rEl('div', 'info-rows');
  const d = REPO.data;
  if (!d) body.append(rEl('div', 'empty', REPO.error ? REPO.error : t('repo.loading')));
  else if (!d.isRepo || !d.origin) {
    body.append(rEl('div', 'empty', t('info.repo.none')));
    const go = rEl('button', 'btn btn-xs', t('info.repo.go')); go.type = 'button'; go.addEventListener('click', () => navigateTab('connections')); body.append(go);
  } else {
    const o = d.origin;
    const row = rEl('div', 'info-row'); row.append(rEl('span', 'info-row-label', t('repo.title')));
    const val = rEl('span', 'info-row-value'); val.append(rLink(o.web ? o.web.replace(/^https:\/\//, '') : o.url, o.web)); row.append(val); body.append(row);
    body.append(rEl('div', 'info-row')); body.lastChild.append(rEl('span', 'info-row-label', t('repo.branch', { branch: d.branch || '—' })), rEl('span', 'info-row-value', syncText(d.sync)));
  }
  const title = t('info.repo.title');
  return infoSection(title, 'run', body, 'info.repo');
}

if (typeof module !== 'undefined' && module.exports) module.exports = { REPO_I18N, REPO_NAME, SECRET_NAME, REPO };

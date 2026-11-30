'use strict';
/*
 * The command card and the Connections tab (D98c). A person who is not at ease with a command line never has to copy and paste: the card
 * shows the exact command (monospace, with Copy), a Run button that asks for confirmation INSIDE the card, then the live output, the exit
 * status and, when it failed or needs a terminal, "Open a terminal with this command" / "Run as administrator".
 *
 * The server owns every rule (lib/command-catalog.js, lib/dashboard/run-command.js): this file only asks for an offer (`command.offer`), runs
 * it (`command.run` / `command.escalate`), follows the output (SSE `command-line` / `command-end`) and reads the connections from
 * `connections.status`. All of that is local only: online the card shows the title and the command to copy, nothing to click.
 *
 * Used by: the chat (`::spectoflow suggest` messages → suggestBubble), the Info tab's Delivery section (deliveryHelp), the Connections tab.
 *
 * A classic script loaded BEFORE app.js: it only defines things, and uses app.js's globals (P, el, t, $, withProject, showNote, REMOTE,
 * navigateTab) when they are called, never while this file is evaluated. Its own strings (all six languages) are merged into I18N here.
 */

// ---- strings ------------------------------------------------------------------------------------------------------------
const CMD_I18N = {
  en: {
    'nav.connections': 'Connections',
    'conn.self': 'spectoflow', 'conn.self.hint': 'Check that the Run button works on this computer.',
    'conn.title': 'Connections',
    'conn.sub': 'The accounts this computer is signed in to. spectoflow never keeps a password or a token: each tool keeps its own login.',
    'conn.loading': 'Checking this computer…', 'conn.error': 'Could not check: {why}', 'conn.recheck': 'Check again', 'conn.checked': 'Checked at {time}',
    'conn.notInstalled': 'Not installed', 'conn.notConnected': 'Installed, not connected', 'conn.connectedAs': 'Connected as {account}',
    'conn.tool': 'through {tool}', 'conn.disconnect': 'Disconnect…', 'conn.installPage': 'Open the install page',
    'conn.docker': 'Docker', 'conn.docker.hint': 'Needed to run and deliver an app on this computer.',
    'conn.docker.missing': 'Not installed', 'conn.docker.stopped': 'Installed, not running', 'conn.docker.noAccess': 'Installed, but your user cannot use it',
    'conn.docker.running': 'Running (version {version})', 'conn.docker.get': 'Get Docker',
    'conn.envs': 'Hosting set up in this project', 'conn.envs.none': 'None yet. Add one with your agent, or in the Info tab.', 'conn.envs.open': 'Open Delivery (Info tab)',
    'conn.recent': 'Commands run from here', 'conn.recent.none': 'Nothing run from here yet.',
    'conn.localOnly': 'Connections belong to the computer that runs spectoflow: open this tab there.',
    'cmd.title.spectoflow-version': 'Show the spectoflow version', 'cmd.title.spectoflow-update': 'Update spectoflow in this project',
    'cmd.title.install-cli': 'Install {tool}', 'cmd.title.install-cli-user': 'Install {tool} for your user only', 'cmd.title.connect': 'Connect {service}',
    'cmd.title.disconnect': 'Disconnect {service}', 'cmd.title.deliver': 'Deliver {env}', 'cmd.title.docker-start': 'Start Docker', 'cmd.title.git-push': 'Push the current branch',
    'cmd.suggested': 'The agent suggests this command', 'cmd.localOnly': 'Run it on the computer that runs spectoflow, or copy it.',
    'cmd.copy': 'Copy', 'cmd.copied': 'Copied', 'cmd.run': 'Run', 'cmd.offering': 'Preparing…',
    'cmd.confirm': 'Run this command on your computer?', 'cmd.confirmYes': 'Yes, run it', 'cmd.cancel': 'Cancel',
    'cmd.running': 'Running…', 'cmd.done': 'Done', 'cmd.failed': 'It did not work (exit code {code})', 'cmd.timedOut': 'It took too long and was stopped.',
    'cmd.notFound': 'That program was not found on this computer.', 'cmd.output': 'Output',
    'cmd.terminal': 'Open a terminal with this command', 'cmd.terminalConfirm': 'Open a terminal window on your computer with this command?', 'cmd.terminalYes': 'Yes, open it',
    'cmd.tty': 'This one asks you questions, so it opens in a terminal window.',
    'cmd.admin': 'Run as administrator', 'cmd.adminConfirm': 'Run this as administrator? Your system will ask for your password.', 'cmd.adminYes': 'Yes, run as administrator',
    'cmd.adminAs': 'It will run as: {command}',
    'cmd.launched': 'A terminal window is open. Finish there, then check again.', 'cmd.check': 'Check again', 'cmd.retry': 'Try again',
    'cmd.refreshed': 'The command was refreshed: click again.', 'cmd.installPage': 'Open the install page', 'cmd.eacces': 'Not allowed to install for everyone.',
    'cmd.via.run': 'run here', 'cmd.via.terminal': 'terminal', 'cmd.via.admin': 'administrator',
    'deliver.help.docker': 'Docker is not running. Start it, then deliver again.', 'deliver.help.dockerMissing': 'Docker is not installed on this computer.',
    'deliver.help.cli': 'The {tool} tool is missing.', 'deliver.help.login': 'Not signed in to {service}.', 'deliver.help.accounts': 'Accounts and tools',
  },
  fr: {
    'nav.connections': 'Connexions',
    'conn.self': 'spectoflow', 'conn.self.hint': 'Vérifiez que le bouton Lancer fonctionne sur cet ordinateur.',
    'conn.title': 'Connexions',
    'conn.sub': 'Les comptes auxquels cet ordinateur est connecté. spectoflow ne garde ni mot de passe ni jeton : chaque outil garde sa propre connexion.',
    'conn.loading': 'Vérification de cet ordinateur…', 'conn.error': 'Vérification impossible : {why}', 'conn.recheck': 'Revérifier', 'conn.checked': 'Vérifié à {time}',
    'conn.notInstalled': 'Pas installé', 'conn.notConnected': 'Installé, pas connecté', 'conn.connectedAs': 'Connecté en tant que {account}',
    'conn.tool': 'via {tool}', 'conn.disconnect': 'Déconnecter…', 'conn.installPage': 'Ouvrir la page d’installation',
    'conn.docker': 'Docker', 'conn.docker.hint': 'Nécessaire pour lancer et livrer une application sur cet ordinateur.',
    'conn.docker.missing': 'Pas installé', 'conn.docker.stopped': 'Installé, pas démarré', 'conn.docker.noAccess': 'Installé, mais votre utilisateur ne peut pas l’utiliser',
    'conn.docker.running': 'Démarré (version {version})', 'conn.docker.get': 'Obtenir Docker',
    'conn.envs': 'Hébergements configurés dans ce projet', 'conn.envs.none': 'Aucun pour l’instant. Ajoutez-en un avec votre agent, ou dans l’onglet Info.', 'conn.envs.open': 'Ouvrir la livraison (onglet Info)',
    'conn.recent': 'Commandes lancées d’ici', 'conn.recent.none': 'Rien n’a encore été lancé d’ici.',
    'conn.localOnly': 'Les connexions appartiennent à l’ordinateur qui fait tourner spectoflow : ouvrez cet onglet là-bas.',
    'cmd.title.spectoflow-version': 'Afficher la version de spectoflow', 'cmd.title.spectoflow-update': 'Mettre à jour spectoflow dans ce projet',
    'cmd.title.install-cli': 'Installer {tool}', 'cmd.title.install-cli-user': 'Installer {tool} pour votre utilisateur seulement', 'cmd.title.connect': 'Connecter {service}',
    'cmd.title.disconnect': 'Déconnecter {service}', 'cmd.title.deliver': 'Livrer {env}', 'cmd.title.docker-start': 'Démarrer Docker', 'cmd.title.git-push': 'Envoyer la branche actuelle',
    'cmd.suggested': 'L’agent propose cette commande', 'cmd.localOnly': 'Lancez-la sur l’ordinateur qui fait tourner spectoflow, ou copiez-la.',
    'cmd.copy': 'Copier', 'cmd.copied': 'Copié', 'cmd.run': 'Lancer', 'cmd.offering': 'Préparation…',
    'cmd.confirm': 'Lancer cette commande sur votre ordinateur ?', 'cmd.confirmYes': 'Oui, la lancer', 'cmd.cancel': 'Annuler',
    'cmd.running': 'En cours…', 'cmd.done': 'Terminé', 'cmd.failed': 'Ça n’a pas marché (code de sortie {code})', 'cmd.timedOut': 'Ça a pris trop de temps et a été arrêté.',
    'cmd.notFound': 'Ce programme est introuvable sur cet ordinateur.', 'cmd.output': 'Sortie',
    'cmd.terminal': 'Ouvrir un terminal avec cette commande', 'cmd.terminalConfirm': 'Ouvrir une fenêtre de terminal sur votre ordinateur avec cette commande ?', 'cmd.terminalYes': 'Oui, l’ouvrir',
    'cmd.tty': 'Celle-ci vous pose des questions : elle s’ouvre donc dans une fenêtre de terminal.',
    'cmd.admin': 'Lancer en administrateur', 'cmd.adminConfirm': 'Lancer ceci en administrateur ? Votre système vous demandera votre mot de passe.', 'cmd.adminYes': 'Oui, lancer en administrateur',
    'cmd.adminAs': 'Elle sera lancée ainsi : {command}',
    'cmd.launched': 'Une fenêtre de terminal est ouverte. Terminez-y, puis revérifiez.', 'cmd.check': 'Revérifier', 'cmd.retry': 'Réessayer',
    'cmd.refreshed': 'La commande a été renouvelée : cliquez de nouveau.', 'cmd.installPage': 'Ouvrir la page d’installation', 'cmd.eacces': 'Pas le droit d’installer pour tout le monde.',
    'cmd.via.run': 'lancée ici', 'cmd.via.terminal': 'terminal', 'cmd.via.admin': 'administrateur',
    'deliver.help.docker': 'Docker n’est pas démarré. Démarrez-le, puis livrez de nouveau.', 'deliver.help.dockerMissing': 'Docker n’est pas installé sur cet ordinateur.',
    'deliver.help.cli': 'L’outil {tool} est absent.', 'deliver.help.login': 'Pas connecté à {service}.', 'deliver.help.accounts': 'Comptes et outils',
  },
  es: {
    'nav.connections': 'Conexiones',
    'conn.self': 'spectoflow', 'conn.self.hint': 'Comprueba que el botón Ejecutar funciona en este ordenador.',
    'conn.title': 'Conexiones',
    'conn.sub': 'Las cuentas en las que este ordenador tiene la sesión iniciada. spectoflow no guarda contraseñas ni tokens: cada herramienta guarda su propio inicio de sesión.',
    'conn.loading': 'Comprobando este ordenador…', 'conn.error': 'No se pudo comprobar: {why}', 'conn.recheck': 'Comprobar de nuevo', 'conn.checked': 'Comprobado a las {time}',
    'conn.notInstalled': 'No instalado', 'conn.notConnected': 'Instalado, sin conectar', 'conn.connectedAs': 'Conectado como {account}',
    'conn.tool': 'mediante {tool}', 'conn.disconnect': 'Desconectar…', 'conn.installPage': 'Abrir la página de instalación',
    'conn.docker': 'Docker', 'conn.docker.hint': 'Necesario para ejecutar y entregar una aplicación en este ordenador.',
    'conn.docker.missing': 'No instalado', 'conn.docker.stopped': 'Instalado, sin arrancar', 'conn.docker.noAccess': 'Instalado, pero tu usuario no puede usarlo',
    'conn.docker.running': 'En marcha (versión {version})', 'conn.docker.get': 'Obtener Docker',
    'conn.envs': 'Alojamiento configurado en este proyecto', 'conn.envs.none': 'Ninguno todavía. Añade uno con tu agente o en la pestaña Info.', 'conn.envs.open': 'Abrir la entrega (pestaña Info)',
    'conn.recent': 'Comandos lanzados desde aquí', 'conn.recent.none': 'Todavía no se ha lanzado nada desde aquí.',
    'conn.localOnly': 'Las conexiones pertenecen al ordenador que ejecuta spectoflow: abre esta pestaña allí.',
    'cmd.title.spectoflow-version': 'Mostrar la versión de spectoflow', 'cmd.title.spectoflow-update': 'Actualizar spectoflow en este proyecto',
    'cmd.title.install-cli': 'Instalar {tool}', 'cmd.title.install-cli-user': 'Instalar {tool} solo para tu usuario', 'cmd.title.connect': 'Conectar {service}',
    'cmd.title.disconnect': 'Desconectar {service}', 'cmd.title.deliver': 'Entregar {env}', 'cmd.title.docker-start': 'Arrancar Docker', 'cmd.title.git-push': 'Enviar la rama actual',
    'cmd.suggested': 'El agente propone este comando', 'cmd.localOnly': 'Ejecútalo en el ordenador que ejecuta spectoflow, o cópialo.',
    'cmd.copy': 'Copiar', 'cmd.copied': 'Copiado', 'cmd.run': 'Ejecutar', 'cmd.offering': 'Preparando…',
    'cmd.confirm': '¿Ejecutar este comando en tu ordenador?', 'cmd.confirmYes': 'Sí, ejecutarlo', 'cmd.cancel': 'Cancelar',
    'cmd.running': 'En curso…', 'cmd.done': 'Terminado', 'cmd.failed': 'No ha funcionado (código de salida {code})', 'cmd.timedOut': 'Tardó demasiado y se detuvo.',
    'cmd.notFound': 'Ese programa no se encuentra en este ordenador.', 'cmd.output': 'Salida',
    'cmd.terminal': 'Abrir un terminal con este comando', 'cmd.terminalConfirm': '¿Abrir una ventana de terminal en tu ordenador con este comando?', 'cmd.terminalYes': 'Sí, abrirla',
    'cmd.tty': 'Este te hace preguntas, así que se abre en una ventana de terminal.',
    'cmd.admin': 'Ejecutar como administrador', 'cmd.adminConfirm': '¿Ejecutar esto como administrador? Tu sistema te pedirá la contraseña.', 'cmd.adminYes': 'Sí, ejecutar como administrador',
    'cmd.adminAs': 'Se ejecutará así: {command}',
    'cmd.launched': 'Hay una ventana de terminal abierta. Termina allí y vuelve a comprobar.', 'cmd.check': 'Comprobar de nuevo', 'cmd.retry': 'Reintentar',
    'cmd.refreshed': 'El comando se ha renovado: haz clic de nuevo.', 'cmd.installPage': 'Abrir la página de instalación', 'cmd.eacces': 'No tienes permiso para instalar para todos.',
    'cmd.via.run': 'lanzado aquí', 'cmd.via.terminal': 'terminal', 'cmd.via.admin': 'administrador',
    'deliver.help.docker': 'Docker no está en marcha. Arráncalo y entrega de nuevo.', 'deliver.help.dockerMissing': 'Docker no está instalado en este ordenador.',
    'deliver.help.cli': 'Falta la herramienta {tool}.', 'deliver.help.login': 'No has iniciado sesión en {service}.', 'deliver.help.accounts': 'Cuentas y herramientas',
  },
  de: {
    'nav.connections': 'Verbindungen',
    'conn.self': 'spectoflow', 'conn.self.hint': 'Prüfe, ob die Schaltfläche Ausführen auf diesem Computer funktioniert.',
    'conn.title': 'Verbindungen',
    'conn.sub': 'Die Konten, bei denen dieser Computer angemeldet ist. spectoflow speichert weder Passwörter noch Tokens: Jedes Werkzeug behält seine eigene Anmeldung.',
    'conn.loading': 'Dieser Computer wird geprüft …', 'conn.error': 'Prüfung nicht möglich: {why}', 'conn.recheck': 'Erneut prüfen', 'conn.checked': 'Geprüft um {time}',
    'conn.notInstalled': 'Nicht installiert', 'conn.notConnected': 'Installiert, nicht verbunden', 'conn.connectedAs': 'Verbunden als {account}',
    'conn.tool': 'über {tool}', 'conn.disconnect': 'Trennen …', 'conn.installPage': 'Installationsseite öffnen',
    'conn.docker': 'Docker', 'conn.docker.hint': 'Nötig, um eine App auf diesem Computer auszuführen und auszuliefern.',
    'conn.docker.missing': 'Nicht installiert', 'conn.docker.stopped': 'Installiert, nicht gestartet', 'conn.docker.noAccess': 'Installiert, aber dein Benutzer darf es nicht verwenden',
    'conn.docker.running': 'Läuft (Version {version})', 'conn.docker.get': 'Docker herunterladen',
    'conn.envs': 'In diesem Projekt eingerichtetes Hosting', 'conn.envs.none': 'Noch keines. Füge eines mit deinem Agenten oder im Tab Info hinzu.', 'conn.envs.open': 'Auslieferung öffnen (Tab Info)',
    'conn.recent': 'Von hier gestartete Befehle', 'conn.recent.none': 'Von hier wurde noch nichts gestartet.',
    'conn.localOnly': 'Verbindungen gehören zum Computer, auf dem spectoflow läuft: Öffne diesen Tab dort.',
    'cmd.title.spectoflow-version': 'spectoflow-Version anzeigen', 'cmd.title.spectoflow-update': 'spectoflow in diesem Projekt aktualisieren',
    'cmd.title.install-cli': '{tool} installieren', 'cmd.title.install-cli-user': '{tool} nur für deinen Benutzer installieren', 'cmd.title.connect': '{service} verbinden',
    'cmd.title.disconnect': '{service} trennen', 'cmd.title.deliver': '{env} ausliefern', 'cmd.title.docker-start': 'Docker starten', 'cmd.title.git-push': 'Aktuellen Branch pushen',
    'cmd.suggested': 'Der Agent schlägt diesen Befehl vor', 'cmd.localOnly': 'Führe ihn auf dem Computer aus, auf dem spectoflow läuft, oder kopiere ihn.',
    'cmd.copy': 'Kopieren', 'cmd.copied': 'Kopiert', 'cmd.run': 'Ausführen', 'cmd.offering': 'Wird vorbereitet …',
    'cmd.confirm': 'Diesen Befehl auf deinem Computer ausführen?', 'cmd.confirmYes': 'Ja, ausführen', 'cmd.cancel': 'Abbrechen',
    'cmd.running': 'Läuft …', 'cmd.done': 'Fertig', 'cmd.failed': 'Das hat nicht geklappt (Exit-Code {code})', 'cmd.timedOut': 'Es dauerte zu lange und wurde gestoppt.',
    'cmd.notFound': 'Dieses Programm wurde auf diesem Computer nicht gefunden.', 'cmd.output': 'Ausgabe',
    'cmd.terminal': 'Terminal mit diesem Befehl öffnen', 'cmd.terminalConfirm': 'Ein Terminalfenster auf deinem Computer mit diesem Befehl öffnen?', 'cmd.terminalYes': 'Ja, öffnen',
    'cmd.tty': 'Dieser Befehl stellt dir Fragen und öffnet sich deshalb in einem Terminalfenster.',
    'cmd.admin': 'Als Administrator ausführen', 'cmd.adminConfirm': 'Das als Administrator ausführen? Dein System fragt nach deinem Passwort.', 'cmd.adminYes': 'Ja, als Administrator ausführen',
    'cmd.adminAs': 'Er läuft so: {command}',
    'cmd.launched': 'Ein Terminalfenster ist offen. Schließe dort ab und prüfe dann erneut.', 'cmd.check': 'Erneut prüfen', 'cmd.retry': 'Noch einmal versuchen',
    'cmd.refreshed': 'Der Befehl wurde erneuert: Klicke noch einmal.', 'cmd.installPage': 'Installationsseite öffnen', 'cmd.eacces': 'Keine Berechtigung, für alle zu installieren.',
    'cmd.via.run': 'hier gestartet', 'cmd.via.terminal': 'Terminal', 'cmd.via.admin': 'Administrator',
    'deliver.help.docker': 'Docker läuft nicht. Starte es und liefere dann erneut aus.', 'deliver.help.dockerMissing': 'Docker ist auf diesem Computer nicht installiert.',
    'deliver.help.cli': 'Das Werkzeug {tool} fehlt.', 'deliver.help.login': 'Nicht bei {service} angemeldet.', 'deliver.help.accounts': 'Konten und Werkzeuge',
  },
  pt: {
    'nav.connections': 'Ligações',
    'conn.self': 'spectoflow', 'conn.self.hint': 'Verifique se o botão Executar funciona neste computador.',
    'conn.title': 'Ligações',
    'conn.sub': 'As contas em que este computador tem sessão iniciada. O spectoflow não guarda palavras-passe nem tokens: cada ferramenta guarda o seu próprio início de sessão.',
    'conn.loading': 'A verificar este computador…', 'conn.error': 'Não foi possível verificar: {why}', 'conn.recheck': 'Verificar de novo', 'conn.checked': 'Verificado às {time}',
    'conn.notInstalled': 'Não instalado', 'conn.notConnected': 'Instalado, sem ligação', 'conn.connectedAs': 'Ligado como {account}',
    'conn.tool': 'através de {tool}', 'conn.disconnect': 'Desligar…', 'conn.installPage': 'Abrir a página de instalação',
    'conn.docker': 'Docker', 'conn.docker.hint': 'Necessário para executar e entregar uma aplicação neste computador.',
    'conn.docker.missing': 'Não instalado', 'conn.docker.stopped': 'Instalado, não iniciado', 'conn.docker.noAccess': 'Instalado, mas o seu utilizador não o pode usar',
    'conn.docker.running': 'Em execução (versão {version})', 'conn.docker.get': 'Obter o Docker',
    'conn.envs': 'Alojamento configurado neste projeto', 'conn.envs.none': 'Ainda nenhum. Adicione um com o seu agente ou no separador Info.', 'conn.envs.open': 'Abrir a entrega (separador Info)',
    'conn.recent': 'Comandos executados a partir daqui', 'conn.recent.none': 'Ainda nada foi executado a partir daqui.',
    'conn.localOnly': 'As ligações pertencem ao computador que executa o spectoflow: abra este separador aí.',
    'cmd.title.spectoflow-version': 'Mostrar a versão do spectoflow', 'cmd.title.spectoflow-update': 'Atualizar o spectoflow neste projeto',
    'cmd.title.install-cli': 'Instalar {tool}', 'cmd.title.install-cli-user': 'Instalar {tool} apenas para o seu utilizador', 'cmd.title.connect': 'Ligar {service}',
    'cmd.title.disconnect': 'Desligar {service}', 'cmd.title.deliver': 'Entregar {env}', 'cmd.title.docker-start': 'Iniciar o Docker', 'cmd.title.git-push': 'Enviar o ramo atual',
    'cmd.suggested': 'O agente sugere este comando', 'cmd.localOnly': 'Execute-o no computador que executa o spectoflow, ou copie-o.',
    'cmd.copy': 'Copiar', 'cmd.copied': 'Copiado', 'cmd.run': 'Executar', 'cmd.offering': 'A preparar…',
    'cmd.confirm': 'Executar este comando no seu computador?', 'cmd.confirmYes': 'Sim, executar', 'cmd.cancel': 'Cancelar',
    'cmd.running': 'Em curso…', 'cmd.done': 'Concluído', 'cmd.failed': 'Não funcionou (código de saída {code})', 'cmd.timedOut': 'Demorou demasiado e foi interrompido.',
    'cmd.notFound': 'Esse programa não foi encontrado neste computador.', 'cmd.output': 'Saída',
    'cmd.terminal': 'Abrir um terminal com este comando', 'cmd.terminalConfirm': 'Abrir uma janela de terminal no seu computador com este comando?', 'cmd.terminalYes': 'Sim, abrir',
    'cmd.tty': 'Este faz-lhe perguntas, por isso abre numa janela de terminal.',
    'cmd.admin': 'Executar como administrador', 'cmd.adminConfirm': 'Executar isto como administrador? O seu sistema vai pedir a palavra-passe.', 'cmd.adminYes': 'Sim, executar como administrador',
    'cmd.adminAs': 'Vai ser executado assim: {command}',
    'cmd.launched': 'Há uma janela de terminal aberta. Conclua aí e volte a verificar.', 'cmd.check': 'Verificar de novo', 'cmd.retry': 'Tentar de novo',
    'cmd.refreshed': 'O comando foi renovado: clique de novo.', 'cmd.installPage': 'Abrir a página de instalação', 'cmd.eacces': 'Sem permissão para instalar para todos.',
    'cmd.via.run': 'executado aqui', 'cmd.via.terminal': 'terminal', 'cmd.via.admin': 'administrador',
    'deliver.help.docker': 'O Docker não está em execução. Inicie-o e entregue de novo.', 'deliver.help.dockerMissing': 'O Docker não está instalado neste computador.',
    'deliver.help.cli': 'Falta a ferramenta {tool}.', 'deliver.help.login': 'Sem sessão iniciada em {service}.', 'deliver.help.accounts': 'Contas e ferramentas',
  },
  it: {
    'nav.connections': 'Connessioni',
    'conn.self': 'spectoflow', 'conn.self.hint': 'Verifica che il pulsante Esegui funzioni su questo computer.',
    'conn.title': 'Connessioni',
    'conn.sub': 'Gli account a cui questo computer è collegato. spectoflow non conserva password né token: ogni strumento conserva il proprio accesso.',
    'conn.loading': 'Controllo di questo computer…', 'conn.error': 'Controllo impossibile: {why}', 'conn.recheck': 'Ricontrolla', 'conn.checked': 'Controllato alle {time}',
    'conn.notInstalled': 'Non installato', 'conn.notConnected': 'Installato, non collegato', 'conn.connectedAs': 'Collegato come {account}',
    'conn.tool': 'tramite {tool}', 'conn.disconnect': 'Scollega…', 'conn.installPage': 'Apri la pagina di installazione',
    'conn.docker': 'Docker', 'conn.docker.hint': 'Serve per eseguire e consegnare un’app su questo computer.',
    'conn.docker.missing': 'Non installato', 'conn.docker.stopped': 'Installato, non avviato', 'conn.docker.noAccess': 'Installato, ma il tuo utente non può usarlo',
    'conn.docker.running': 'In esecuzione (versione {version})', 'conn.docker.get': 'Ottieni Docker',
    'conn.envs': 'Hosting configurato in questo progetto', 'conn.envs.none': 'Ancora nessuno. Aggiungine uno con il tuo agente o nella scheda Info.', 'conn.envs.open': 'Apri la consegna (scheda Info)',
    'conn.recent': 'Comandi lanciati da qui', 'conn.recent.none': 'Da qui non è ancora stato lanciato nulla.',
    'conn.localOnly': 'Le connessioni appartengono al computer che esegue spectoflow: apri questa scheda lì.',
    'cmd.title.spectoflow-version': 'Mostra la versione di spectoflow', 'cmd.title.spectoflow-update': 'Aggiorna spectoflow in questo progetto',
    'cmd.title.install-cli': 'Installa {tool}', 'cmd.title.install-cli-user': 'Installa {tool} solo per il tuo utente', 'cmd.title.connect': 'Collega {service}',
    'cmd.title.disconnect': 'Scollega {service}', 'cmd.title.deliver': 'Consegna {env}', 'cmd.title.docker-start': 'Avvia Docker', 'cmd.title.git-push': 'Invia il branch corrente',
    'cmd.suggested': 'L’agente propone questo comando', 'cmd.localOnly': 'Eseguilo sul computer che esegue spectoflow, oppure copialo.',
    'cmd.copy': 'Copia', 'cmd.copied': 'Copiato', 'cmd.run': 'Esegui', 'cmd.offering': 'Preparazione…',
    'cmd.confirm': 'Eseguire questo comando sul tuo computer?', 'cmd.confirmYes': 'Sì, eseguilo', 'cmd.cancel': 'Annulla',
    'cmd.running': 'In corso…', 'cmd.done': 'Fatto', 'cmd.failed': 'Non ha funzionato (codice di uscita {code})', 'cmd.timedOut': 'Ha impiegato troppo tempo ed è stato interrotto.',
    'cmd.notFound': 'Questo programma non è stato trovato su questo computer.', 'cmd.output': 'Output',
    'cmd.terminal': 'Apri un terminale con questo comando', 'cmd.terminalConfirm': 'Aprire una finestra di terminale sul tuo computer con questo comando?', 'cmd.terminalYes': 'Sì, aprila',
    'cmd.tty': 'Questo ti fa delle domande, quindi si apre in una finestra di terminale.',
    'cmd.admin': 'Esegui come amministratore', 'cmd.adminConfirm': 'Eseguire questo come amministratore? Il sistema ti chiederà la password.', 'cmd.adminYes': 'Sì, esegui come amministratore',
    'cmd.adminAs': 'Verrà eseguito così: {command}',
    'cmd.launched': 'Una finestra di terminale è aperta. Concludi lì, poi ricontrolla.', 'cmd.check': 'Ricontrolla', 'cmd.retry': 'Riprova',
    'cmd.refreshed': 'Il comando è stato rinnovato: fai clic di nuovo.', 'cmd.installPage': 'Apri la pagina di installazione', 'cmd.eacces': 'Nessun permesso di installare per tutti.',
    'cmd.via.run': 'lanciato da qui', 'cmd.via.terminal': 'terminale', 'cmd.via.admin': 'amministratore',
    'deliver.help.docker': 'Docker non è in esecuzione. Avvialo, poi consegna di nuovo.', 'deliver.help.dockerMissing': 'Docker non è installato su questo computer.',
    'deliver.help.cli': 'Manca lo strumento {tool}.', 'deliver.help.login': 'Accesso a {service} non effettuato.', 'deliver.help.accounts': 'Account e strumenti',
  },
};
if (typeof I18N !== 'undefined') for (const lang of Object.keys(CMD_I18N)) if (I18N[lang]) Object.assign(I18N[lang], CMD_I18N[lang]);

// Brand names are not translated.
const CMD_SERVICES = { github: 'GitHub', gitlab: 'GitLab', vercel: 'Vercel', netlify: 'Netlify', cloudflare: 'Cloudflare' };
const CMD_OUT_MAX = 40000;

// ---- the card -----------------------------------------------------------------------------------------------------------
// One state per key, shared by every element showing it: the chat renders a card in the floating widget AND the Chat tab, a re-render of
// the Info tab builds a new element — all of them are redrawn from the same state, so a run in progress never loses its output.
const CARDS = new Map();

function cmdTitle(st) {
  const p = st.spec.params || {};
  const key = 'cmd.title.' + st.spec.id;
  const s = t(key, { tool: p.tool || '', service: CMD_SERVICES[p.service] || p.service || '', env: p.env || '' });
  return s === key ? (st.offer && st.offer.title) || st.spec.id : s;
}
async function cmdPost(path, body) {
  try {
    const r = await fetch(withProject(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    let data = {}; try { data = await r.json(); } catch { /* an empty body */ }
    return { ok: r.ok, status: r.status, data };
  } catch (e) { return { ok: false, status: 0, data: { error: String(e && e.message || e) } }; }
}
function cmdRefresh(key) { document.querySelectorAll('.cmd-card').forEach((box) => { if (box.dataset.key === key) cmdFill(box, CARDS.get(key)); }); }

async function cmdOffer(key) {
  const st = CARDS.get(key); if (!st) return;
  st.phase = 'offering'; cmdRefresh(key);
  const r = await cmdPost('/api/command/offer', { id: st.spec.id, params: st.spec.params });
  if (!r.ok) { st.phase = 'error'; st.notice = (r.data && r.data.error) || String(r.status); }
  else if (r.data.ok === false) { st.phase = 'unavailable'; st.offer = r.data; }
  else { st.offer = r.data; st.offerFor = { run: r.data.offerId, terminal: r.data.offerId, admin: r.data.offerId }; st.phase = 'ready'; st.stage = null; }
  cmdRefresh(key);
}
const cmdStale = (st) => !st.offer || !st.offer.expiresAt || Date.now() > Date.parse(st.offer.expiresAt) - 15000;

// Asks for the inline confirmation of `how` ('run' | 'terminal' | 'admin'). An old offer is refreshed first (they last two minutes).
async function cmdAsk(key, how) {
  const st = CARDS.get(key); if (!st) return;
  if (st.phase === 'ready' && cmdStale(st)) await cmdOffer(key);
  st.confirm = how; st.notice = ''; cmdRefresh(key);
}
async function cmdGo(key) {
  const st = CARDS.get(key); if (!st || !st.confirm) return;
  const how = st.confirm; st.confirm = null;
  const offerId = (st.offerFor || {})[how];
  if (!offerId) return cmdOffer(key);
  st.cmdId = String(offerId).split('.')[0]; // the server names the command after its offer: lines may arrive before the answer does
  st.text = ''; st.code = null; st.follow = null; st.timedOut = false; st.notFound = false;
  st.phase = how === 'terminal' ? 'launching' : 'running'; cmdRefresh(key);
  const r = how === 'run' ? await cmdPost('/api/command/run', { offerId }) : await cmdPost('/api/command/escalate', { offerId, how });
  if (!r.ok) {
    st.cmdId = null;
    if (r.status === 410 || r.status === 403) { await cmdOffer(key); st.notice = t('cmd.refreshed'); }
    else { st.phase = st.follow ? 'failed' : 'ready'; st.notice = (r.data && r.data.error) || String(r.status); }
    return cmdRefresh(key);
  }
  if (r.data.launched) { st.phase = 'launched'; st.terminal = r.data.terminal; }
  cmdRefresh(key);
}
function cmdReset(key) { const st = CARDS.get(key); if (!st) return; Object.assign(st, { phase: 'idle', text: '', code: null, follow: null, confirm: null, notice: '', cmdId: null }); cmdOffer(key); }
function cmdUseAlternative(key, alt) {
  const st = CARDS.get(key); if (!st) return;
  st.spec = { id: alt.id, params: alt.params || st.spec.params };
  st.offer = alt; st.offerFor = { run: alt.offerId, terminal: alt.offerId, admin: alt.offerId };
  Object.assign(st, { phase: 'ready', text: '', code: null, follow: null, confirm: 'run', notice: '' });
  cmdRefresh(key);
}

// SSE: the output of the command a card started, and how it ended.
function cmdOnEvent(m) {
  for (const [key, st] of CARDS) {
    if (!st.cmdId || st.cmdId !== m.id) continue;
    if (m.type === 'command-line') {
      st.text = ((st.text || '') + String(m.chunk || '')).slice(-CMD_OUT_MAX);
      document.querySelectorAll('.cmd-card').forEach((box) => { if (box.dataset.key !== key) return; const pre = box.querySelector('.cmd-out'); if (pre) { pre.textContent = st.text; pre.scrollTop = pre.scrollHeight; } else cmdFill(box, st); });
      return;
    }
    if (m.type === 'command-end') {
      st.code = m.code; st.timedOut = !!m.timedOut; st.notFound = !!m.notFound; st.follow = m.followUps || {};
      if (m.launched) { st.phase = 'launched'; st.terminal = m.terminal; }
      else if (m.code === 0) { st.phase = 'done'; showNote(cmdTitle(st) + ' — ' + t('cmd.done')); }
      else {
        st.phase = 'failed';
        st.offerFor = { run: st.offerFor && st.offerFor.run, terminal: st.follow.terminal && st.follow.terminal.offerId, admin: st.follow.admin && st.follow.admin.offerId };
      }
      cmdRefresh(key);
      if (m.code === 0 || m.launched) { if (typeof st.onDone === 'function') { try { st.onDone(st); } catch { /* the card's own business */ } } if (typeof connLoad === 'function') connLoad(true); }
      return;
    }
  }
}

function cmdBtn(text, cls, fn) { const b = el('button', 'btn btn-xs ' + (cls || ''), text); b.type = 'button'; b.addEventListener('click', fn); return b; }
function cmdCopy(text, btn) {
  const done = () => { btn.textContent = t('cmd.copied'); setTimeout(() => { btn.textContent = t('cmd.copy'); }, 1400); };
  try { navigator.clipboard.writeText(text).then(done, () => cmdCopyOld(text, done)); } catch { cmdCopyOld(text, done); }
}
function cmdCopyOld(text, done) { const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.append(ta); ta.select(); try { document.execCommand('copy'); done(); } catch { /* nothing more to try */ } ta.remove(); }

function cmdFill(box, st) {
  if (!st) return;
  box.textContent = '';
  box.className = 'cmd-card is-' + st.phase;
  const head = el('div', 'cmd-head'); head.append(el('span', 'cmd-title', cmdTitle(st)));
  box.append(head);
  const offer = st.offer && st.offer.ok !== false ? st.offer : null;
  if (offer) {
    const line = el('div', 'cmd-line');
    const code = el('code', 'cmd-code', offer.display); code.title = offer.display;
    const cp = cmdBtn(t('cmd.copy'), 'cmd-copy', () => cmdCopy(offer.display, cp));
    line.append(code, cp); box.append(line);
  }
  const actions = el('div', 'cmd-actions');
  const phase = st.phase;
  if (phase === 'idle' || phase === 'offering') box.append(el('div', 'cmd-status', t('cmd.offering')));
  const key = st.key;
  if (phase === 'error') { box.append(el('div', 'cmd-status is-bad', st.notice || '…')); actions.append(cmdBtn(t('cmd.retry'), '', () => cmdReset(key))); }
  if (phase === 'unavailable') {
    box.append(el('div', 'cmd-status', (st.offer && st.offer.message) || ''));
    if (st.offer && /^https:\/\//.test(st.offer.page || '')) { const a = el('a', 'cmd-link', t('cmd.installPage')); a.href = st.offer.page; a.target = '_blank'; a.rel = 'noopener'; actions.append(a); }
  }
  if (phase === 'ready' || phase === 'failed' || phase === 'launched') {
    if (st.confirm) {
      const conf = el('div', 'cmd-confirm'); conf.setAttribute('role', 'group');
      const text = st.confirm === 'run' ? t('cmd.confirm') : st.confirm === 'terminal' ? t('cmd.terminalConfirm') : t('cmd.adminConfirm');
      conf.append(el('div', 'cmd-confirm-q', text));
      const adminOffer = st.confirm === 'admin' && ((st.follow && st.follow.admin) || (offer && offer.admin)) || null;
      if (adminOffer && adminOffer.display) conf.append(el('code', 'cmd-code cmd-code-sub', t('cmd.adminAs', { command: adminOffer.display })));
      const row = el('div', 'cmd-actions');
      row.append(cmdBtn(st.confirm === 'run' ? t('cmd.confirmYes') : st.confirm === 'terminal' ? t('cmd.terminalYes') : t('cmd.adminYes'), 'primary', () => cmdGo(key)));
      row.append(cmdBtn(t('cmd.cancel'), '', () => { st.confirm = null; cmdRefresh(key); }));
      conf.append(row); box.append(conf);
    } else if (phase === 'ready') {
      if (offer && offer.tty) { box.append(el('div', 'cmd-status', t('cmd.tty'))); actions.append(cmdBtn(t('cmd.terminal'), 'primary', () => cmdAsk(key, 'terminal'))); }
      else {
        actions.append(cmdBtn(t('cmd.run'), 'primary cmd-run', () => cmdAsk(key, 'run')));
        if (offer && offer.admin && offer.admin.available) actions.append(cmdBtn(t('cmd.admin'), '', () => cmdAsk(key, 'admin')));
        if (offer) actions.append(cmdBtn(t('cmd.terminal'), '', () => cmdAsk(key, 'terminal')));
      }
    }
  }
  if (phase === 'running' || phase === 'launching') box.append(el('div', 'cmd-status is-running', t('cmd.running')));
  if (phase === 'launched') {
    box.append(el('div', 'cmd-status', t('cmd.launched')));
    if (!st.confirm) { actions.append(cmdBtn(t('cmd.check'), 'primary', () => { if (typeof connLoad === 'function') connLoad(true); cmdReset(key); })); }
  }
  if (phase === 'done') { box.append(el('div', 'cmd-status is-good', '✓ ' + t('cmd.done'))); }
  if (phase === 'failed') {
    box.append(el('div', 'cmd-status is-bad', st.timedOut ? t('cmd.timedOut') : st.notFound ? t('cmd.notFound') : t('cmd.failed', { code: st.code == null ? '—' : st.code })));
    if (!st.confirm) {
      const f = st.follow || {};
      (f.alternatives || []).forEach((alt) => actions.append(cmdBtn(t('cmd.title.' + alt.id, { tool: (alt.params || {}).tool || '' }), 'primary', () => cmdUseAlternative(key, alt))));
      if (f.terminal) actions.append(cmdBtn(t('cmd.terminal'), '', () => cmdAsk(key, 'terminal')));
      if (f.admin) actions.append(cmdBtn(t('cmd.admin'), '', () => cmdAsk(key, 'admin')));
      actions.append(cmdBtn(t('cmd.retry'), '', () => cmdReset(key)));
    }
  }
  if (st.notice && phase !== 'error') box.append(el('div', 'cmd-status is-note', st.notice));
  if (actions.children.length) box.append(actions);
  if ((st.text && st.text.length) || phase === 'running' || phase === 'failed' || phase === 'done') {
    const pre = el('pre', 'cmd-out', st.text || ''); pre.setAttribute('aria-label', t('cmd.output')); pre.tabIndex = 0;
    box.append(pre); pre.scrollTop = pre.scrollHeight;
  }
}

// A card for `spec` = { id, params }. Online (REMOTE) a card cannot run anything: the command is on the person's own computer.
function cmdCard(key, spec, opts = {}) {
  let st = CARDS.get(key);
  if (!st || st.spec.id !== spec.id || JSON.stringify(st.spec.params || {}) !== JSON.stringify(spec.params || {})) {
    st = { key, spec: { id: spec.id, params: spec.params || {} }, phase: 'idle', text: '' };
    CARDS.set(key, st);
  }
  if (opts.onDone) st.onDone = opts.onDone;
  const box = el('div', 'cmd-card'); box.dataset.key = key;
  if (typeof REMOTE !== 'undefined' && REMOTE) {
    box.className = 'cmd-card is-remote';
    box.append(el('div', 'cmd-head', cmdTitle(st)), el('div', 'cmd-status', t('cmd.localOnly')));
    return box;
  }
  cmdFill(box, st);
  if (st.phase === 'idle') setTimeout(() => { if (CARDS.get(key) === st && st.phase === 'idle') cmdOffer(key); }, 0);
  return box;
}

// ---- chat: a `::spectoflow suggest` message ------------------------------------------------------------------------------
// Called by app.js's bubble() for a message of kind 'suggest' ({ suggest: { id, params } }, set by the runner from a validated line).
function suggestBubble(m) {
  if (!m || m.kind !== 'suggest' || !m.suggest || typeof m.suggest.id !== 'string') return null;
  const node = el('div', 'msg agentmsg k-suggest');
  node.append(el('div', 'msg-role', m.role + (m.agent && m.agent !== m.role ? ' · ' + m.agent : '')));
  const bub = el('div', 'bubble'); bub.append(el('div', 'cmd-suggested', t('cmd.suggested')), cmdCard('suggest:' + m.id, m.suggest));
  node.append(bub); node.dataset.id = m.id;
  return node;
}

// ---- Info › Delivery: what a failed delivery needs, as a card ---------------------------------------------------------------
// The delivery types whose login the Connections tab can do (the environment type → the service to connect).
const DELIVER_LOGIN = { vercel: 'vercel', netlify: 'netlify', 'cloudflare-pages': 'cloudflare' };
function deliveryHelp(d) {
  if (typeof REMOTE !== 'undefined' && REMOTE) return null;
  const l = d && d.last; const wrap = el('div', 'deliver-help');
  if (l && l.status === 'failed') {
    const envType = ((d.environments || []).find((e) => e.name === l.env) || {}).type;
    if (l.code === 'docker-daemon') { wrap.append(el('p', 'iso-hint', t('deliver.help.docker')), cmdCard('deliver:docker-start', { id: 'docker-start' })); }
    else if (l.code === 'docker-missing') { wrap.append(el('p', 'iso-hint', t('deliver.help.dockerMissing')), linkEl(t('conn.docker.get'), 'https://docs.docker.com/get-docker/')); }
    else if (['vercel-missing', 'netlify-missing', 'wrangler-missing'].includes(l.code)) { const tool = l.code.replace('-missing', ''); wrap.append(el('p', 'iso-hint', t('deliver.help.cli', { tool })), cmdCard('deliver:install-' + tool, { id: 'install-cli', params: { tool } })); }
    else if (l.code === 'platform-auth' && DELIVER_LOGIN[envType]) { const sv = DELIVER_LOGIN[envType]; wrap.append(el('p', 'iso-hint', t('deliver.help.login', { service: CMD_SERVICES[sv] })), cmdCard('deliver:connect-' + sv, { id: 'connect', params: { service: sv } })); }
  }
  const go = el('button', 'btn btn-xs', t('deliver.help.accounts')); go.type = 'button'; go.addEventListener('click', () => navigateTab('connections'));
  wrap.append(go);
  return wrap;
}

// ---- Connections tab -----------------------------------------------------------------------------------------------------
const CONN = { data: null, loading: false, at: 0, error: null };
const CONN_STALE_MS = 60 * 1000;

async function connLoad(refresh) {
  if (typeof REMOTE !== 'undefined' && REMOTE) return;
  if (CONN.loading) return;
  CONN.loading = true; CONN.error = null; connRender();
  try {
    const r = await fetch(withProject('/api/connections' + (refresh ? '?refresh=1' : '')));
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || String(r.status));
    CONN.data = d; CONN.at = Date.now();
  } catch (e) { CONN.error = String(e && e.message || e); }
  CONN.loading = false; connRender();
}
// Called by app.js on every render tick: loads when the tab is showing and the data is old; redraws "Commands run from here" when it changed.
function cmdTick(visible) {
  if (!visible || (typeof REMOTE !== 'undefined' && REMOTE)) return;
  if (!CONN.data && !CONN.loading && !CONN.error) connLoad(false);
  else if (CONN.data && !CONN.loading && Date.now() - CONN.at > CONN_STALE_MS) connLoad(false);
  connRenderRecent();
}

function connChip(kind, text) { const c = el('span', 'chip conn-chip s-' + kind, text); return c; }
function connStageOf(s) { return !s.installed ? 'install' : !s.connected ? 'connect' : 'connected'; }

function connServiceRow(s) {
  const row = el('div', 'conn-row'); row.dataset.service = s.id;
  const top = el('div', 'conn-top');
  const name = el('div', 'conn-name'); name.append(el('span', 'conn-title', s.name), el('span', 'conn-sub', t('conn.tool', { tool: s.tool })));
  top.append(name);
  const stage = connStageOf(s);
  top.append(stage === 'install' ? connChip('todo', t('conn.notInstalled')) : stage === 'connect' ? connChip('in_progress', t('conn.notConnected')) : connChip('done', t('conn.connectedAs', { account: s.account || '—' })));
  row.append(top);
  // Only the card of the current stage lives: the others' state is dropped (a finished install must not show again after an uninstall).
  for (const st of ['install', 'connect', 'disconnect']) if (st !== stage && !(stage === 'connected' && st === 'disconnect')) CARDS.delete(`conn:${s.id}:${st}`);
  if (stage === 'install') {
    row.append(cmdCard(`conn:${s.id}:install`, { id: 'install-cli', params: { tool: s.tool } }));
    if (/^https:\/\//.test(s.installPage || '')) { const a = el('a', 'cmd-link', t('conn.installPage')); a.href = s.installPage; a.target = '_blank'; a.rel = 'noopener'; row.append(a); }
  } else if (stage === 'connect') {
    row.append(cmdCard(`conn:${s.id}:connect`, { id: 'connect', params: { service: s.id } }));
  } else {
    const det = el('details', 'conn-more'); det.append(el('summary', '', t('conn.disconnect')));
    det.append(cmdCard(`conn:${s.id}:disconnect`, { id: 'disconnect', params: { service: s.id } }));
    row.append(det);
  }
  return row;
}

function connDockerRow(d) {
  const row = el('div', 'conn-row'); row.dataset.service = 'docker';
  const top = el('div', 'conn-top');
  const name = el('div', 'conn-name'); name.append(el('span', 'conn-title', t('conn.docker')), el('span', 'conn-sub', t('conn.docker.hint')));
  top.append(name);
  if (!d.installed) top.append(connChip('todo', t('conn.docker.missing')));
  else if (d.running) top.append(connChip('done', t('conn.docker.running', { version: d.version || '' })));
  else top.append(connChip('in_progress', t(d.detail === 'no-access' ? 'conn.docker.noAccess' : 'conn.docker.stopped')));
  row.append(top);
  if (!d.installed) row.append(linkEl(t('conn.docker.get'), 'https://docs.docker.com/get-docker/'));
  else if (!d.running && d.detail !== 'no-access') row.append(cmdCard('conn:docker:start', { id: 'docker-start' }));
  else CARDS.delete('conn:docker:start');
  return row;
}

function connSelfRow() {
  const row = el('div', 'conn-row'); row.dataset.service = 'spectoflow';
  const top = el('div', 'conn-top');
  const name = el('div', 'conn-name'); name.append(el('span', 'conn-title', t('conn.self')), el('span', 'conn-sub', t('conn.self.hint')));
  top.append(name); row.append(top);
  row.append(cmdCard('conn:self:version', { id: 'spectoflow-version' }));
  return row;
}

function connRecentList() {
  const list = ((P && P.runtime && P.runtime.commands) || []).slice(-10).reverse();
  const box = el('div', 'conn-recent');
  if (!list.length) { box.append(el('p', 'iso-hint', t('conn.recent.none'))); return box; }
  const ul = el('ul', 'flatlist');
  list.forEach((c) => {
    const li = el('li', 'conn-recent-row');
    const code = c.launched ? t('cmd.via.terminal') : c.code === 0 ? '✓' : c.code == null ? '…' : '✗ ' + c.code;
    li.append(el('code', 'cmd-code', c.display || c.cmd), el('span', 'conn-recent-meta', [t('cmd.via.' + (c.via || 'run')), code, c.at ? new Date(c.at).toLocaleTimeString() : ''].filter(Boolean).join(' · ')));
    ul.append(li);
  });
  box.append(ul);
  return box;
}
let connRecentSig = '';
function connRenderRecent() {
  const holder = $('#connRecent'); if (!holder) return;
  const sig = JSON.stringify(((P && P.runtime && P.runtime.commands) || []).slice(-10));
  if (sig === connRecentSig && holder.firstChild) return;
  connRecentSig = sig; holder.textContent = ''; holder.append(connRecentList());
}

function connRender() {
  const box = $('#connBody'); if (!box) return;
  if (typeof REMOTE !== 'undefined' && REMOTE) { box.textContent = ''; box.append(el('p', 'iso-hint', t('conn.localOnly'))); return; }
  box.textContent = '';
  // The hosting and the recent commands sit below the repository blocks (repo-ui.js, D100a): their own holder when the page has one.
  const tail = $('#connTail') || box; if (tail !== box) tail.textContent = '';
  const bar = el('div', 'conn-bar');
  const re = cmdBtn(t('conn.recheck'), '', () => connLoad(true)); re.disabled = CONN.loading;
  bar.append(re);
  if (CONN.loading) bar.append(el('span', 'conn-when', t('conn.loading')));
  else if (CONN.data) bar.append(el('span', 'conn-when', t('conn.checked', { time: new Date(CONN.data.at).toLocaleTimeString() })));
  box.append(bar);
  if (CONN.error) box.append(el('p', 'cmd-status is-bad', t('conn.error', { why: CONN.error })));
  if (CONN.data) {
    const list = el('div', 'conn-list');
    CONN.data.services.forEach((s) => list.append(connServiceRow(s)));
    list.append(connDockerRow(CONN.data.docker));
    list.append(connSelfRow());
    box.append(list);
    const envs = el('div', 'conn-section'); envs.append(el('h3', 'conn-h', t('conn.envs')));
    const ee = CONN.data.environments || [];
    if (!ee.length) envs.append(el('p', 'iso-hint', t('conn.envs.none')));
    else { const ul = el('ul', 'flatlist'); ee.forEach((e) => ul.append(el('li', '', `${e.name} · ${e.type}`))); envs.append(ul); }
    envs.append(cmdBtn(t('conn.envs.open'), '', () => navigateTab('info')));
    tail.append(envs);
  } else if (!CONN.error) box.append(el('p', 'iso-hint', t('conn.loading')));
  const rec = el('div', 'conn-section'); rec.append(el('h3', 'conn-h', t('conn.recent')));
  const holder = el('div', ''); holder.id = 'connRecent'; rec.append(holder);
  tail.append(rec);
  connRecentSig = ''; connRenderRecent();
  if (typeof repoRender === 'function') repoRender(false); // the repository blocks depend on which accounts are connected (repo-ui.js, D100a)
}

if (typeof module !== 'undefined' && module.exports) module.exports = { CMD_I18N, CARDS, cmdOnEvent };

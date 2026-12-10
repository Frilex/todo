# ToDo

Persönliche ToDo-App im Stil eines Kanban-Boards: **jede Spalte ist ein Tag**. Läuft als ein einzelner Docker-Container mit SQLite, gedacht für den Betrieb auf dem eigenen NAS hinter Nginx Proxy Manager.

## Funktionen (Version 1)

- **Tages-Board**: 14 Tage nebeneinander, dazu die Spalten „Ohne Datum“ und (wenn nötig) „Überfällig“. Mit ‹ › wochenweise blättern, „Heute“ springt zurück, das Datumsfeld springt zu einem beliebigen Tag.
- **Drag & Drop** zwischen den Tagen und innerhalb eines Tages. Am Handy die Karte kurz gedrückt halten, dann ziehen.
- **ToDos mit oder ohne Uhrzeit**. Termine mit Uhrzeit stehen oben im Tag, nach Uhrzeit sortiert. Schnell-Eingabe: `14:30 Kundentermin` legt direkt einen Termin um 14:30 an.
- **Karten-Details**: Titel, Datum, Uhrzeit, Kunde/Projekt, Arbeitszeit (Std./Min.), Notizen mit Editor (Fett, Kursiv, Überschriften, Listen, Checklisten, Zitate, Code, Links, Markieren), Dateianhänge (Bilder mit Vorschau).
- **Unteraufgaben**: das Haupt-ToDo lässt sich erst abhaken, wenn alle Unteraufgaben erledigt sind. Wird eine Unteraufgabe wieder geöffnet oder neu angelegt, ist auch das Haupt-ToDo wieder offen.
- **Kunden & Projekte** in einem eigenen Bereich: anlegen, bearbeiten (Name, Farbe, Kontakt, Notizen), archivieren, löschen. Pro Kunde: offene/erledigte ToDos und die Summe der Arbeitszeit.
- **Filter** nach Kunde/Projekt und „Erledigte anzeigen“.
- **Handy & PC**: responsive, auf dem Handy als App installierbar (PWA), heller und dunkler Modus nach Systemeinstellung.
- **Google Kalender**: per Haken „Als Termin eintragen“ wird ein ToDo als Termin in Google Kalender kopiert und bei Änderungen aktualisiert (siehe unten).
- **Claude-Anbindung**: Claude kann über einen eigenen Connector ToDos, Unteraufgaben und Kunden/Projekte lesen, anlegen und ändern (siehe unten).
- **Login** für einen Benutzer (Zugangsdaten über Umgebungsvariablen), Sperre nach 8 Fehlversuchen für 15 Minuten.

## Einrichtung auf dem NAS

Voraussetzungen: Docker + Portainer, Nginx Proxy Manager im Netzwerk `nextcloud_default`, Ports 80/443 sind bereits zum Proxy Manager weitergeleitet (wie für Nextcloud).

### 1. DNS-Eintrag

Beim Domain-Anbieter für die gewünschte Subdomain (z. B. `todo.deinedomain.de`) einen Eintrag anlegen, der auf deinen Anschluss zeigt, genau wie bei Nextcloud:

- feste IP: `A`-Eintrag auf die öffentliche IP, oder
- DynDNS: `CNAME`-Eintrag auf deinen DynDNS-Namen (z. B. den, den auch Nextcloud nutzt).

Prüfen kannst du das mit `nslookup todo.deinedomain.de`, das sollte dieselbe IP liefern wie deine Nextcloud-Domain.

### 2. Stack in Portainer anlegen

Portainer holt den Code direkt aus GitHub und baut das Image auf dem NAS selbst. Dafür braucht es weder GitHub Actions noch GitHub Packages. Das Repository ist öffentlich, deshalb ist kein GitHub-Token nötig.

1. Portainer → *Stacks* → *Add stack*, Name z. B. `todo`.
2. Als Build-Methode **Repository** wählen und eintragen:
   - *Repository URL*: `https://github.com/Frilex/todo`
   - *Repository reference*: `refs/heads/main`
   - *Compose path*: `docker-compose.yml`
   - *Authentication*: aus
3. Unten bei *Environment variables* hinzufügen:
   - `APP_PASSWORD` = ein langes, zufälliges Passwort (die App ist aus dem Internet erreichbar)
   - optional `APP_USERNAME` (Standard: `alex`)
   - optional `MAX_UPLOAD_MB` (Standard: `50`)
   - `PUBLIC_URL` = die Adresse der App, genau wie im Browser, z. B. `https://todo.deinedomain.de` oder mit eigenem Port `https://todo.deinedomain.de:4443` (wichtig für die Claude-Anbindung)
   - optional `DATA_PATH` = Ordner auf dem NAS für Datenbank und Anhänge, z. B. `/volume1/docker/todo` (Ordner vorher anlegen, die Rechte setzt der Container selbst). Ohne diese Variable landen die Daten im Docker-Volume `todo_todo-data`.
4. *Deploy the stack*. Der erste Build dauert auf dem NAS ein paar Minuten (Pakete laden, Oberfläche bauen).

Der Container heißt `todo-app`, hängt im Netzwerk `nextcloud_default` und öffnet keinen Port nach außen.

Falls das Repository später auf privat gestellt wird: in GitHub ein *Fine-grained personal access token* mit Lesezugriff (*Contents: Read-only*) auf `Frilex/todo` erstellen und in Portainer bei *Authentication* Benutzername `Frilex` und das Token als Passwort eintragen.

### 3. Proxy Host im Nginx Proxy Manager

*Hosts* → *Proxy Hosts* → *Add Proxy Host*:

| Reiter | Feld | Wert |
| --- | --- | --- |
| Details | Domain Names | `todo.deinedomain.de` |
| Details | Scheme | `http` |
| Details | Forward Hostname / IP | `todo-app` |
| Details | Forward Port | `3000` |
| Details | Block Common Exploits | an |
| SSL | SSL Certificate | *Request a new SSL Certificate* (Let's Encrypt) |
| SSL | Force SSL, HTTP/2 Support | an |
| SSL | HSTS Enabled | an (empfohlen) |

Speichern, dann `https://todo.deinedomain.de` öffnen und mit `APP_USERNAME` / `APP_PASSWORD` anmelden.

Falls große Uploads abbrechen: im Proxy Host unter *Advanced* `client_max_body_size 100m;` eintragen.

### 4. Auf dem Handy als App installieren

- **Android (Chrome):** Seite öffnen → Menü ⋮ → *App installieren* bzw. *Zum Startbildschirm hinzufügen*.
- **iPhone (Safari):** Seite öffnen → Teilen-Symbol → *Zum Home-Bildschirm*.

## Claude-Anbindung

Die App enthält einen MCP-Server unter `/mcp`. Damit kann Claude (claude.ai, Desktop- und Handy-App, Claude Code) deine ToDos lesen, anlegen und bearbeiten, z. B. „Leg mir für Donnerstag 10 Uhr einen Termin bei Müller an, mit den Unteraufgaben Angebot und Rechnung“.

**Einrichten:**

1. Im Stack die Variable `PUBLIC_URL` auf die Adresse der App setzen, genau wie sie im Browser steht, inklusive Port, z. B. `https://todo.deinedomain.de:4443`. Stack neu deployen.
2. In Claude: **Customize → Connectors → + Add → Add custom connector** (deutsche Oberfläche: „Anpassen → Connectors“).
3. Als URL `https://todo.deinedomain.de:4443/mcp` eintragen (also `PUBLIC_URL` + `/mcp`), **Continue**. Die Anmeldung erkennt Claude als „OAuth“; Client-ID und Secret leer lassen. **Add**, dann **Connect**.
4. Es öffnet sich eine Seite der ToDo-App: mit `APP_USERNAME`/`APP_PASSWORD` anmelden und **Erlauben** klicken.
5. Im Chat über das „+“-Menü bzw. die Connector-Auswahl „ToDo“ aktivieren.

In der App unter ⚙ (oben rechts) stehen die Adresse zum Kopieren und alle verbundenen Zugänge; dort lässt sich jede Verbindung wieder trennen.

**Was Claude kann:** ToDos auflisten und suchen (Zeitraum, Kunde, Status, Text), ein ToDo mit Notizen ansehen, ToDos anlegen/ändern/abschließen/löschen, Arbeitszeit setzen oder addieren, Unteraufgaben anlegen/abhaken/löschen, Kunden/Projekte auflisten, anlegen und ändern. Die Regel „erst alle Unteraufgaben, dann das ToDo“ gilt auch für Claude. Dateianhänge kann Claude nur sehen, nicht hochladen.

**Sicherheit:** Die Anmeldung läuft über OAuth 2.1 mit PKCE. Registrieren können sich nur Clients mit den Rücksprung-Adressen von Claude, und jede Verbindung muss mit deinem Passwort freigegeben werden. Zugriffstokens gelten eine Stunde und werden automatisch erneuert; eine getrennte Verbindung ist sofort gesperrt. Claudes Server greifen aus dem Netz `160.79.104.0/21` zu; wer im Router oder Proxy nach Ländern/IPs filtert, muss dieses Netz für den Port der App zulassen.

**Wenn das Verbinden scheitert:** Prüfen, ob `https://todo.deinedomain.de:4443/.well-known/oauth-protected-resource/mcp` im Browser eine Antwort mit genau dieser Adresse unter `resource` zeigt. Steht dort eine andere Adresse (z. B. ohne Port), ist `PUBLIC_URL` nicht oder falsch gesetzt.

## Google Kalender

Bei jedem ToDo gibt es den Haken **„Als Termin eintragen“**. Ist er gesetzt, legt die App im Google Kalender einen Termin an:

- mit Uhrzeit: Termin zur Uhrzeit, Dauer einstellbar unter ⚙ (Standard 1 Std.); ohne Uhrzeit: ganztägiger Termin,
- Notizen und Unteraufgaben (☐/☑) stehen in der Beschreibung, dazu ein Link zurück zum ToDo,
- Änderungen an Titel, Datum, Uhrzeit (auch per Drag & Drop), Notizen und Unteraufgaben werden übernommen, erledigte ToDos bekommen ein „✓“ vor den Titel,
- Haken entfernen, Datum entfernen oder ToDo löschen entfernt den Termin.

Der Abgleich geht nur in eine Richtung (App → Google). Änderungen, die du direkt im Google Kalender am Termin machst, werden beim nächsten Abgleich überschrieben. Ein im Kalender gelöschter Termin wird bei der nächsten Änderung am ToDo neu angelegt. Klappt eine Übertragung nicht (z. B. Google nicht erreichbar), versucht die App es alle 15 Minuten erneut; unter ⚙ gibt es außerdem „Jetzt abgleichen“. Claude kann den Haken über den Connector ebenfalls setzen.

### Einmalige Einrichtung in der Google Cloud Console

Du brauchst einen eigenen OAuth-Client bei Google. Das kostet nichts und dauert etwa 10 Minuten.

**1. Projekt und Client anlegen (empfohlen: „Personal mode“)**

Der Personal mode ist für Apps gedacht, die nur dein eigenes Google-Konto nutzt: keine Prüfung durch Google, keine Warnung „App nicht überprüft“ und die Anmeldung läuft nicht nach 7 Tagen ab.

1. Mit dem Google-Konto anmelden, dessen Kalender du nutzen willst, und <https://console.cloud.google.com/auth/overview/personal> öffnen.
2. Projekt auswählen oder neu anlegen lassen (Vorschlag: `personal-mode-app`, Name egal).
3. Als Anwendungstyp **Webanwendung** (*Web application*) wählen, Nutzungsbedingungen akzeptieren, **Weiter**.
4. **Client-ID** und **Clientschlüssel** (*Client secret*) kopieren oder als JSON herunterladen. Den Schlüssel wie ein Passwort behandeln.

Die Wahl „Personal“ lässt sich später nicht mehr ändern; das ist für diese App aber egal.

**2. Weiterleitungs-URI eintragen**

1. In der Cloud Console links *Google Auth Platform* → **Clients** (bzw. *APIs & Dienste* → *Anmeldedaten*) und den eben angelegten Client öffnen.
2. Unter **Autorisierte Weiterleitungs-URIs** → *URI hinzufügen*:
   `https://todo.deinedomain.de/api/google/callback`
   (also `PUBLIC_URL` + `/api/google/callback`, genau so wie die App im Browser erreichbar ist; die exakte Adresse steht auch unter ⚙ in der App, solange Google noch nicht eingerichtet ist).
3. **Speichern**. Google sagt, dass es bis zu ein paar Minuten dauern kann, bis die Änderung greift.

**3. Google Calendar API aktivieren**

*APIs & Dienste* → **Bibliothek** → nach „Google Calendar API“ suchen → **Aktivieren**. Ohne diesen Schritt meldet die App beim Eintragen einen Fehler wie „Google Calendar API has not been used in project … or it is disabled“.

**4. Umgebungsvariablen in Portainer setzen**

Portainer → *Stacks* → `todo` → *Editor* bzw. *Environment variables*:

- `GOOGLE_CLIENT_ID` = die Client-ID (endet auf `.apps.googleusercontent.com`)
- `GOOGLE_CLIENT_SECRET` = der Clientschlüssel
- `PUBLIC_URL` muss gesetzt sein (z. B. `https://todo.deinedomain.de`), damit die Weiterleitungs-URI stimmt.

Dann **Update the stack** bzw. *Pull and redeploy*.

**5. In der App verbinden**

In der App oben rechts ⚙ → Karte **Google Kalender** → **Mit Google verbinden** → Google-Konto wählen und den Zugriff auf deine Kalender erlauben. Danach den Ziel-Kalender auswählen (Standard: dein Hauptkalender) und die Dauer für Termine mit Uhrzeit.

Die App fragt zwei Berechtigungen an: Termine anlegen, ändern und löschen (`calendar.events`) und die Liste deiner Kalender lesen (`calendar.calendarlist.readonly`, nur für die Auswahl des Kalenders).

**Wenn der Personal mode nicht angeboten wird**

Dann unter *Google Auth Platform* → **Erste Schritte** eine App mit Zielgruppe **Extern** anlegen und danach den Client wie oben (Typ Webanwendung, Weiterleitungs-URI) erstellen. Wichtig:

- Unter **Zielgruppe** auf **App veröffentlichen** klicken (Status „In Produktion“). Im Status „Test“ läuft die Verbindung nach 7 Tagen ab und du müsstest jede Woche neu verbinden.
- Beim Verbinden zeigt Google dann „Google hat diese App nicht überprüft“: auf **Erweitert** → **Weiter zu … (unsicher)** klicken. Das ist bei einer selbst angelegten App für den Eigengebrauch normal; eine Prüfung durch Google ist nicht nötig.
- Bleibt die App im Status „Test“, dich selbst unter *Zielgruppe* → **Testnutzer** eintragen.

**Fehlersuche**

- `redirect_uri_mismatch` bei Google: die Weiterleitungs-URI in der Cloud Console weicht von der in der App (⚙) ab, z. B. `http` statt `https`, fehlender Port oder Schrägstrich am Ende.
- „Die Verbindung zu Google ist abgelaufen …“ unter ⚙: auf **Neu verbinden** klicken (passiert z. B., wenn du den Zugriff unter <https://myaccount.google.com/permissions> entfernt hast oder die App im Status „Test“ ist).
- **Trennen** unter ⚙ widerruft den Zugriff bei Google. Bereits eingetragene Termine bleiben im Kalender stehen.

## Updates

Portainer → *Stacks* → `todo` → *Pull and redeploy*. Portainer holt den neuen Stand von `main` und baut das Image neu. Die Daten bleiben im Volume erhalten; Datenbank-Änderungen spielt die App beim Start automatisch ein.

Optional automatisch: in den Stack-Einstellungen *GitOps updates* einschalten (z. B. Polling alle 5 Minuten). Dann wird jeder neue Stand auf `main` von selbst gebaut und ausgerollt.

## Alternative: fertiges Image von GHCR

Wenn GitHub Actions und GitHub Packages für das Konto laufen, baut die Action bei jedem Push auf `main` ein Image unter `ghcr.io/frilex/todo:latest` (Intel/AMD und ARM). Dann muss das NAS nichts bauen:

1. Nach dem ersten erfolgreichen Lauf das Paket öffentlich machen: GitHub → Profil → *Packages* → `todo` → *Package settings* → *Change visibility* → *Public*. (Oder privat lassen und in Portainer unter *Registries* `ghcr.io` mit einem Token mit `read:packages` hinterlegen.)
2. Stack per *Web editor* mit dem Inhalt von [`docker-compose.ghcr.yml`](docker-compose.ghcr.yml) anlegen, Umgebungsvariablen wie oben.
3. Updates: *Update the stack* mit *Re-pull image and redeploy*.

## Backup

Alles Wichtige liegt in `/data` im Container: `todo.db` (SQLite-Datenbank) und der Ordner `attachments/`. Für ein Backup den Volume- bzw. NAS-Ordner sichern, am besten bei gestopptem Container (oder mit `sqlite3 todo.db ".backup backup.db"`).

## Umgebungsvariablen

| Variable | Pflicht | Standard | Bedeutung |
| --- | --- | --- | --- |
| `APP_USERNAME` | ja | – | Benutzername für den Login |
| `APP_PASSWORD` | ja | – | Passwort für den Login |
| `MAX_UPLOAD_MB` | nein | `50` | maximale Größe pro Anhang |
| `PUBLIC_URL` | für Claude und Google | aus den Proxy-Headern | öffentliche Adresse der App inkl. Port, z. B. `https://todo.example.de:4443` |
| `GOOGLE_CLIENT_ID` | für Google Kalender | – | Client-ID des OAuth-Clients aus der Google Cloud Console |
| `GOOGLE_CLIENT_SECRET` | für Google Kalender | – | Clientschlüssel dazu |
| `DATA_PATH` | nein | Volume `todo-data` | nur im Stack: NAS-Ordner für die Daten |
| `PORT` | nein | `3000` | Port im Container |
| `DATA_DIR` | nein | `/data` | Ordner für Datenbank und Anhänge |

Ein Login bleibt 30 Tage gültig. Wer das Passwort ändert, startet den Stack mit dem neuen Wert neu.

## Entwicklung

```bash
npm install
APP_USERNAME=alex APP_PASSWORD=test-passwort npm run dev   # API auf :3000, Oberfläche auf :5173
npm test                                                   # API-Tests
npm run build && APP_USERNAME=alex APP_PASSWORD=test-passwort npm start
```

Aufbau:

- `server/`: Express-API, SQLite über `better-sqlite3`, Login, Datei-Uploads. Datenbank-Änderungen stehen als Migrationen in `server/db.js`. Datenzugriff in `store.js`, Google Kalender in `google.js`, Claude-Anbindung in `oauth.js` (Anmeldung) und `mcp.js` (Werkzeuge).
- `web/`: React-Oberfläche (Vite), Drag & Drop mit dnd-kit, Editor mit Tiptap.
- `Dockerfile`, `docker-compose.yml` (Portainer baut selbst), `docker-compose.ghcr.yml` (fertiges Image), `.github/workflows/docker.yml`: Image-Build und Betrieb.

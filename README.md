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
- **Login** für einen Benutzer (Zugangsdaten über Umgebungsvariablen), Sperre nach 8 Fehlversuchen für 15 Minuten.

## Einrichtung auf dem NAS

Voraussetzungen: Docker + Portainer, Nginx Proxy Manager im Netzwerk `nextcloud_default`, Ports 80/443 sind bereits zum Proxy Manager weitergeleitet (wie für Nextcloud).

### 1. Docker-Image verfügbar machen

Bei jedem Push auf `main` baut GitHub Actions das Image und legt es unter `ghcr.io/frilex/todo:latest` ab (für Intel/AMD und ARM).

Neue Pakete auf GHCR sind zunächst **privat**. Einmalig nach dem ersten erfolgreichen Lauf eine der beiden Varianten wählen:

- **Öffentlich machen (einfachste Variante):** GitHub → dein Profil → *Packages* → `todo` → *Package settings* → *Change visibility* → *Public*. Das Image enthält keine Daten oder Passwörter.
- **Privat lassen:** In GitHub ein *Personal access token (classic)* mit dem Recht `read:packages` erstellen. In Portainer unter *Registries* → *Add registry* → *Custom registry*: URL `ghcr.io`, Benutzername `Frilex`, Passwort = Token.

### 2. DNS-Eintrag

Beim Domain-Anbieter für die gewünschte Subdomain (z. B. `todo.deinedomain.de`) einen Eintrag anlegen, der auf deinen Anschluss zeigt, genau wie bei Nextcloud:

- feste IP: `A`-Eintrag auf die öffentliche IP, oder
- DynDNS: `CNAME`-Eintrag auf deinen DynDNS-Namen (z. B. den, den auch Nextcloud nutzt).

Prüfen kannst du das mit `nslookup todo.deinedomain.de`, das sollte dieselbe IP liefern wie deine Nextcloud-Domain.

### 3. Stack in Portainer anlegen

1. Portainer → *Stacks* → *Add stack*, Name z. B. `todo`.
2. *Web editor* wählen und den Inhalt von [`docker-compose.yml`](docker-compose.yml) einfügen.
3. Unten bei *Environment variables* hinzufügen:
   - `APP_PASSWORD` = ein langes, zufälliges Passwort (die App ist aus dem Internet erreichbar)
   - optional `APP_USERNAME` (Standard: `alex`)
   - optional `MAX_UPLOAD_MB` (Standard: `50`)
4. *Deploy the stack*.

Der Container heißt `todo-app`, hängt im Netzwerk `nextcloud_default` und öffnet keinen Port nach außen. Daten (Datenbank und Anhänge) liegen im Volume `todo_todo-data`. Wer die Daten lieber in einem NAS-Ordner haben will (einfacher fürs Backup), ersetzt in der Stack-Datei die Volume-Zeile durch z. B. `- /volume1/docker/todo:/data`. Den Ordner vorher anlegen, die Rechte setzt der Container selbst.

### 4. Proxy Host im Nginx Proxy Manager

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

### 5. Auf dem Handy als App installieren

- **Android (Chrome):** Seite öffnen → Menü ⋮ → *App installieren* bzw. *Zum Startbildschirm hinzufügen*.
- **iPhone (Safari):** Seite öffnen → Teilen-Symbol → *Zum Home-Bildschirm*.

## Updates

Nach einem neuen Build auf `main`: Portainer → *Stacks* → `todo` → *Editor* → *Update the stack* mit *Re-pull image and redeploy*. Die Daten bleiben im Volume erhalten; Datenbank-Änderungen spielt die App beim Start automatisch ein.

## Backup

Alles Wichtige liegt in `/data` im Container: `todo.db` (SQLite-Datenbank) und der Ordner `attachments/`. Für ein Backup den Volume- bzw. NAS-Ordner sichern, am besten bei gestopptem Container (oder mit `sqlite3 todo.db ".backup backup.db"`).

## Umgebungsvariablen

| Variable | Pflicht | Standard | Bedeutung |
| --- | --- | --- | --- |
| `APP_USERNAME` | ja | – | Benutzername für den Login |
| `APP_PASSWORD` | ja | – | Passwort für den Login |
| `MAX_UPLOAD_MB` | nein | `50` | maximale Größe pro Anhang |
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

- `server/`: Express-API, SQLite über `better-sqlite3`, Login, Datei-Uploads. Datenbank-Änderungen stehen als Migrationen in `server/db.js`.
- `web/`: React-Oberfläche (Vite), Drag & Drop mit dnd-kit, Editor mit Tiptap.
- `Dockerfile`, `docker-compose.yml`, `.github/workflows/docker.yml`: Image-Build und Betrieb.

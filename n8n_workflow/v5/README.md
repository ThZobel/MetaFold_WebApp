# MetaFold v5 – Modularer n8n Hub (eLabFTW · OMERO ohne Proxy · Local Storage)

Dieses Verzeichnis enthält die **modulare v5-Architektur** für n8n (Hub-and-Spoke mit Sub-Workflows). Der bestehende v3/v4-Workflow im übergeordneten Ordner bleibt davon vollständig unberührt.

---

## 📁 Dateien in `n8n_workflow/v5/`

| Datei | Rolle | Besonderheiten |
| :--- | :--- | :--- |
| **[`main_metafold_v5.json`](./main_metafold_v5.json)** | **Haupt-Workflow (Orchestrator)** | Einziger öffentlicher Webhook (`/webhook/metafold-v5`), zentrale NFC/QR+PIN-Auth (`USERS_DB`), `discover_capabilities`, `uniGPT` AI-Assistent, ruft Sub-Workflows sequenziell auf und sammelt alle Links/Ergebnisse inkl. Cross-Linking. |
| **[`sub_elabftw.json`](./sub_elabftw.json)** | **Sub-Workflow: eLabFTW** | Experiment anlegen (`POST /api/v2/experiments` + `PATCH` Extra Fields) sowie Template-Abruf (`get_templates`, `get_template_details`). |
| **[`sub_omero.json`](./sub_omero.json)** | **Sub-Workflow: OMERO (Direct)** | **Kein Proxy nötig!** Direkte serverseitige HTTPS-Kommunikation mit OMERO.web (`GET /api/v0/token/` → `POST /api/v0/login/` → `POST /api/v0/m/save/` → `POST /webclient/annotate_map/`). Default-Gruppe + neues Dataset + Map Annotations inkl. Gruppen-Namespaces & eLabFTW Cross-Link. |
| **[`sub_local_storage.json`](./sub_local_storage.json)** | **Sub-Workflow: Local Storage** | Legt auf einem in n8n gemounteten Netzlaufwerk pro Nutzer den Projektordner, die dynamische Template-Ordnerstruktur, `<Projekt>-metadata.json` (100 % MetaFold-Desktop-v2.0-kompatibel) und `<Projekt>-README.html` (äquivalent zur Desktop-App inkl. eLabFTW- & OMERO-Links) an. |

---

## 🔄 Architektur & Cross-Linking

```mermaid
flowchart TD
    PWA["MetaFold PWA v5"] -->|"POST /webhook/metafold-v5"| MAIN["Main Orchestrator"]
    MAIN --> AUTH["User Auth & Lookup (USERS_DB + Capabilities)"]
    AUTH -->|"ping / login / discover_capabilities"| FAST["Respond Fast"]
    AUTH -->|"get_elabftw_*"| SUB_ELAB_TPL["Sub: eLabFTW (Vorlagen)"]
    AUTH -->|"ai_assistant"| LLM["uniGPT LLM Draft"]
    AUTH -->|"direct / approve_and_create"| CTX["Prepare Execution Context"]

    CTX -->|"1. wenn aktiv"| SUB_ELAB["Sub: eLabFTW"]
    SUB_ELAB -->|"2. wenn aktiv (+ eLab-URL)"| SUB_OMERO["Sub: OMERO (ohne Proxy)"]
    SUB_OMERO -->|"3. wenn aktiv (+ eLab- & OMERO-URL)"| SUB_LOCAL["Sub: Local Storage (Mount)"]
    SUB_LOCAL --> AGG["Aggregate & Format Response"]
    AGG --> PWA
```

**Warum diese Reihenfolge?**
1. **eLabFTW** erstellt zuerst das Experiment und liefert `elabftw_url`.
2. **OMERO** erhält `elabftw_url` automatisch als Cross-Link in `System Metadata by MetaFold` und liefert `omero_url`.
3. **Local Storage** schreibt **beide Links** direkt in `<Projekt>-metadata.json` und als klickbare Buttons in `<Projekt>-README.html`.
4. Alle `Execute Workflow`-Knoten laufen mit `Continue On Fail` (`continueRegularOutput`) – fällt z. B. OMERO aus, laufen eLabFTW und Local Storage trotzdem sauber durch.

---

## 🛠️ Einrichtung in n8n (auch für andere Universitäten)

### Schritt 1: Sub-Workflows importieren
Importiere in n8n (**Workflows → Import from File...**) zuerst die Sub-Workflows, die deine Institution benötigt:
1. `sub_elabftw.json` → Speichern *(Sub-Workflows müssen nicht als Webhook aktiviert werden, nur gespeichert sein)*
2. `sub_omero.json` → Speichern
3. `sub_local_storage.json` → Speichern

### Schritt 2: Haupt-Workflow importieren & verknüpfen
1. Importiere `main_metafold_v5.json`.
2. Öffne die **5 `Execute Workflow`-Knoten** im Haupt-Workflow und wähle im Dropdown **Workflow** jeweils den importierten Sub-Workflow aus:
   - `Sub: eLabFTW (Vorlagen)` → **MetaFold v5 - Sub: eLabFTW**
   - `Sub: eLabFTW (Create)` → **MetaFold v5 - Sub: eLabFTW**
   - `Sub: OMERO (Direct)` → **MetaFold v5 - Sub: OMERO (Direct)**
   - `Sub: eLabFTW (OMERO Link)` → **MetaFold v5 - Sub: eLabFTW** *(schreibt den OMERO-Dataset-Link bidirektional ins eLabFTW-Experiment zurück)*
   - `Sub: Local Storage` → **MetaFold v5 - Sub: Local Storage**
3. Öffne **`User Auth & Lookup`**:
   - Passe `SERVER_MODULES` an (z. B. `['elabftw', 'omero', 'local_storage', 'llm']` – entferne Module, die deine Uni nicht nutzt; die PWA v5 erkennt dies automatisch über *„Server abfragen“*).
   - Pflege `USERS_DB` (NFC/QR `badge_id`, `pin`, `elab_api_key`, `omero_host`, `omero_username`, `local_mount_default_path`, `local_mount_allowed_prefix`).
   - **OMERO-Passwort-Optionen:**
     - **Option A (Session-only in PWA – empfohlen für geteilte Terminals):** `omero_password: ''` leer lassen. Die PWA v5 erkennt `omero_credentials_stored: false` und fragt Benutzername/Passwort direkt vor dem Senden ab. Das Passwort bleibt **ausschließlich im RAM** (niemals `localStorage`) und wird beim Abmelden/Nutzerwechsel sofort gelöscht!
     - **Option B (Serverseitig in `USERS_DB`):** `omero_password` direkt hinterlegen (komfortabel, kein Tippen am Terminal nötig).
4. Optional: In **`uniGPT LLM Draft Request`** deinen LLM-Endpoint und Bearer-Token eintragen.
5. Schalte **`MetaFold v5 - Main Orchestrator`** oben rechts auf **Active** (grün).

---

## 🐳 Docker-Setup auf VM für Local Storage (Netzlaufwerk-Mount)

### 1. Netzlaufwerk auf der Linux-VM per Automount einbinden (Beispiel SMB/CIFS)

Erstelle eine geschützte Credentials-Datei `/etc/smb-metafold.cred` (`chmod 600`):
```ini
username=DEIN_SERVICE_USER
password=DEIN_PASSWORT
domain=UNI-DOMAIN
```

Füge den Mount in `/etc/fstab` hinzu (`uid=1000,gid=1000` entspricht dem `node`-User im offiziellen `n8nio/n8n`-Docker-Image!):
```fstab
//fileserver.uni.de/labshare /mnt/metafold_share cifs credentials=/etc/smb-metafold.cred,uid=1000,gid=1000,file_mode=0664,dir_mode=0775,x-systemd.automount,_netdev,nofail 0 0
```

Aktivieren & testen:
```bash
sudo mkdir -p /mnt/metafold_share
sudo systemctl daemon-reload
sudo mount -a
ls -la /mnt/metafold_share
```
*(Optional: Eine leere Marker-Datei `.metafold_mount_ok` auf dem Share anlegen und `METAFOLD_MOUNT_MARKER=.metafold_mount_ok` setzen. Falls der Automount einmal getrennt ist, bricht n8n sauber mit Fehlermeldung ab, statt in den lokalen Container zu schreiben!)*

### 2. `docker-compose.yml` für n8n anpassen

```yaml
services:
  n8n:
    image: docker.n8n.io/n8nio/n8n:latest
    restart: unless-stopped
    ports:
      - "5678:5678"
    environment:
      - N8N_HOST=n8n.your-lab.de
      - N8N_PROTOCOL=https
      - WEBHOOK_URL=https://n8n.your-lab.de/
      # Erforderlich für sub_local_storage.json (Code-Node Dateisystem-Zugriff):
      - NODE_FUNCTION_ALLOW_BUILTIN=fs,path,crypto
      - METAFOLD_MOUNT_ROOT=/data/metafold
      # Optionaler Mount-Schutz (Datei auf dem Netzlaufwerk):
      # - METAFOLD_MOUNT_MARKER=.metafold_mount_ok
    volumes:
      - n8n_data:/home/node/.n8n
      - /mnt/metafold_share:/data/metafold:rw
```

> **Sicherheit:** `sub_local_storage.json` blockiert jegliches Path Traversal (`..`, absolute Pfade, Laufwerksbuchstaben) und prüft zusätzlich `local_mount_allowed_prefix` aus `USERS_DB`, sodass Nutzer ausschließlich innerhalb ihres freigegebenen Arbeitsgruppen-Ordners unterhalb von `/data/metafold` schreiben können.

# Eisenhower Matrix+

**A free Eisenhower matrix in your browser, in the size that suits you: 2×2, 3×3, 5×5 or anything in between.**
No installation, no account, no data upload.

👉 **Open the tool: https://master-d1990.github.io/eisenhower-matrix/**

[English](#english) · [Deutsch](#deutsch) · [For developers](#for-developers)

![Eisenhower Matrix+ on the desktop (dark mode) and on a phone: a 3×3 matrix with due dates, labels and gold coins, synced with Google Drive](docs/eisenhower-matrix-desktop-phone.png)

---

## English

### What is an Eisenhower matrix?

The Eisenhower matrix sorts tasks by two questions: **how important** is it, and **how urgent**? The classic version has four fields: do it now, plan it, delegate it, drop it. Many tasks are "a bit important" or "fairly urgent", so this tool lets you choose **three levels per axis (recommended)** or anything from one to five.

### What can the tool do?

- **Adjustable size:** 2×2 classic, 3×3 recommended, 4×4 and 5×5, or your own, e.g. 4×1 for importance only. When you change the size, every task keeps its position and comes back to its old field when you change back.
- **Axes like a chart:** importance upwards (blue to red, like temperature), urgency to the right (green to red, like a traffic light). Swap the axes or reverse a direction, e.g. "urgent" on the left as in the classic scheme. Field names and levels can be renamed by double-click.
- **Tasks:** add them with **+** in the field, move them by drag & drop, open them for a description, due date, labels and more. Overdue and soon-due dates are highlighted.
- **Inbox:** jot something down without sorting it yet, sort it in later. Can be switched off.
- **Archive:** done tasks go to the archive, from where you can restore them.
- **Repeat** like in a calendar (daily, weekdays, weekly, monthly, yearly or your own). Repeats have no due date unless you set one; then every repeat gets its due date at the same distance from the day it occurs.
- **Steps:** break a task into smaller steps, each one ticked off on its own and paying its coins at once, see [Steps](#steps).
- **Labels** such as "Work" and "Private" with your own colours, and a filter to show or hide them. **Sort** by label (its tasks move to the top of every cell) or by coins (most or fewest first), once per click: afterwards drag & drop works as usual, and undo takes it back.
- **Gold coins (optional):** give tasks a coin value, collect coins when you finish them and spend them on your own rewards. Rule of thumb: 1 coin ≈ 15 minutes of work. New tasks start with **?**: you name the value when the task is done, or set it in the task right away.
- **Sounds (optional, per device):** short sounds when you add, move, finish, delete or undo, a chime for every coin.
- **Phone:** the list of the chosen field at the top, the matrix as buttons at the bottom; long-press a card and drop it on a button to move it, swipe right to finish it.
- **Export** to CSV or PDF (print), **dark mode**, colour strength, **English and Swiss German**, built-in help.

### Steps

Break a bigger task into smaller steps and tick them off one by one.

- **Add:** open the task and press **+** next to "Steps". Enter adds the step and opens the next one; a pasted list adds one step per line. Or drag a task onto the middle of another task: it becomes its last step (on a phone: "Add as step to …" in the task).
- **Work:** the arrow on the card (`▸ 2/5`) unfolds the steps inside the card. ✓ ticks a step off, it stays in the list struck through; ✓ again takes the tick back.
- **Coins:** a task with steps pays only through its steps, each step pays its value the moment it is ticked off. Steps differ in size, so nothing is spread: a new step starts with **?** like a new task, and you give it its value in the task (click **? 🪙**) or when you tick it off. A task dropped onto another keeps its value as a step.
- **Finish:** you finish the task yourself, also when all steps are done; the app offers it in the message. Steps still open are asked about and then ticked off with the task.
- **Move:** drag a step onto another step to reorder, onto another task to move it there, between tasks or into an empty field to make it a task of its own (or ↗ in the task). A step that came from a task brings back its description, due date, labels and field.
- **Not for steps:** steps have no due date and no repeat of their own, the task has them. A repeating task brings its steps along to the next date, all open again. A repeating task cannot become a step. When a step needs its own date, make it a task again.

### Where is my data stored?

**Only on your own computer.** The tool does not upload anything.

- Your matrix is cached in your browser automatically. That cache is **not a backup**: it is lost if you clear your browser data or use another browser.
- **Chrome and Edge:** choose a file once (e.g. in a cloud folder like OneDrive, Google Drive, Dropbox or Syncthing). With **Auto-save** on, every change is written to that file right away.
- **Firefox and Safari:** click **Save** regularly. This downloads a `.matrix.json` file.
- **Google Drive (optional, every browser):** **File → Connect Google Drive** saves your matrix in your own Google Drive and keeps it in sync across devices. Changes made on two devices, even offline, are merged task by task. **File → New** adds another matrix in Drive (e.g. work and private), switch between them or delete one (to the Drive trash) in the **File** menu. The tool only gets access to the files it creates (`drive.file`).
- To use the matrix on several devices, keep the file in a synced folder and open it there. Only one device should edit it at a time.

### Privacy, security and warranty

- **Privacy:** the tool sends no data, except to your own Google Drive if you connect it ([privacy policy](https://master-d1990.github.io/eisenhower-matrix/privacy.html)). The website is hosted on GitHub Pages, and GitHub may log technical data such as your IP address ([GitHub privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)).
- **Security:** `.matrix.json` files contain only data, no code. The tool checks every file when opening it.
- **Warranty:** use at your own risk, without any warranty. See the [MIT License](LICENSE).

### Use it offline

Click **? Help → Download the tool (use offline)**, or download [`index.html`](index.html). Double-click the file and the tool works without internet. It contains only the tool, not your data.

**Install as an app:** in Chrome or Edge click the install icon in the address bar (or menu → *Install*). The tool then opens in its own window, has its own icon and also starts without internet. On Android: menu → *Add to home screen*.

### Questions, bugs, ideas

Open an [issue on GitHub](https://github.com/Master-D1990/eisenhower-matrix/issues).

---

## Deutsch

### Was ist eine Eisenhower-Matrix?

Die Eisenhower-Matrix ordnet Aufgaben nach zwei Fragen: **Wie wichtig** ist sie, und **wie dringend**? Die klassische Form hat vier Felder: sofort erledigen, planen, delegieren, streichen. Viele Aufgaben sind aber „ein bisschen wichtig“ oder „ziemlich dringend“. Darum kannst du hier **drei Stufen pro Achse (empfohlen)** wählen oder alles von einer bis fünf.

### Was kann das Tool?

- **Einstellbare Grösse:** 2×2 klassisch, 3×3 empfohlen, 4×4 und 5×5 oder eigene Formate, etwa 4×1 nur für die Wichtigkeit. Beim Umstellen merkt sich jede Aufgabe ihre Lage und kommt beim Zurückstellen wieder ins alte Feld.
- **Achsen wie im Diagramm:** Wichtigkeit nach oben (blau nach rot, wie Temperatur), Dringlichkeit nach rechts (grün nach rot, wie eine Ampel). Du kannst die Achsen tauschen oder eine Richtung umkehren, etwa „dringend“ links wie im klassischen Schema. Feldnamen und Stufen änderst du per Doppelklick.
- **Aufgaben:** mit **+** direkt im Feld anlegen, per Drag & Drop verschieben, öffnen für Beschreibung, Frist, Labels und mehr. Überfällige und bald fällige Fristen sind markiert.
- **Ablage:** schnell etwas notieren, ohne es gleich einzuordnen, und später einsortieren. Lässt sich ausschalten.
- **Archiv:** Erledigtes wandert ins Archiv und lässt sich von dort wiederherstellen.
- **Wiederholen** wie im Kalender (täglich, werktags, wöchentlich, monatlich, jährlich oder eigene). Wiederholungen haben keine Frist, ausser du setzt eine; dann bekommt jede Wiederholung ihre Frist im gleichen Abstand zu ihrem Termin.
- **Schritte:** eine Aufgabe in kleine Schritte zerlegen, jeder wird einzeln abgehakt und bringt seine Münzen sofort, siehe [Schritte](#schritte).
- **Labels** wie „Beruf“ und „Privat“ mit eigenen Farben, dazu ein Filter zum Ein- und Ausblenden. **Sortieren** nach Label (seine Tasks kommen in jedem Feld nach oben) oder nach Münzen (viele oder wenige zuerst), einmal pro Klick: Danach gilt wieder Drag & Drop, Rückgängig nimmt es zurück.
- **Goldmünzen (freiwillig):** Gib Aufgaben einen Münzwert, sammle die Münzen beim Erledigen und gönn dir damit deine eigenen Belohnungen. Faustregel: 1 Münze ≈ 15 Minuten Arbeit. Neue Aufgaben starten mit **?**: Den Wert nennst du beim Erledigen oder gleich in der Aufgabe.
- **Töne (freiwillig, pro Gerät):** kurze Töne beim Erstellen, Verschieben, Erledigen, Löschen und Rückgängig, ein Klingeln für jede Münze.
- **Handy:** oben die Liste des gewählten Felds, unten die Matrix als Knöpfe. Karte lange drücken und auf einen Knopf ziehen zum Verschieben, nach rechts wischen zum Erledigen.
- **Export** als CSV oder PDF (Drucken), **Dark Mode**, Farbstärke, **Schweizerdeutsch und Englisch**, eingebaute Hilfe.

### Schritte

Eine grössere Aufgabe in kleine Schritte zerlegen und diese einzeln abhaken.

- **Anlegen:** Aufgabe öffnen und **+** neben „Schritte“ drücken. Enter fügt den Schritt hinzu und öffnet gleich den nächsten; eine eingefügte Liste ergibt einen Schritt pro Zeile. Oder eine Aufgabe mitten auf eine andere ziehen: Sie wird deren letzter Schritt (auf dem Handy: „Als Schritt zu …“ in der Aufgabe).
- **Arbeiten:** Der Pfeil auf der Karte (`▸ 2/5`) klappt die Schritte in der Karte auf. ✓ hakt einen Schritt ab, er bleibt durchgestrichen in der Liste; nochmals ✓ nimmt den Haken zurück.
- **Münzen:** Eine Aufgabe mit Schritten zahlt nur über ihre Schritte, jeder Schritt bringt seinen Wert im Moment des Abhakens. Schritte sind verschieden gross, deshalb wird nichts verteilt: Ein neuer Schritt startet wie eine neue Aufgabe mit **?**, seinen Wert gibst du ihm in der Aufgabe (Klick auf **? 🪙**) oder beim Abhaken. Eine Aufgabe, die du auf eine andere ziehst, behält als Schritt ihren Wert.
- **Abschliessen:** Die Aufgabe schliesst du selbst ab, auch wenn alle Schritte erledigt sind; die App bietet es in der Meldung an. Noch offene Schritte werden nachgefragt und dann mit der Aufgabe abgehakt.
- **Verschieben:** Einen Schritt auf einen anderen Schritt ziehen sortiert um, auf eine andere Aufgabe verschiebt ihn dorthin, zwischen Aufgaben oder in ein leeres Feld macht ihn zu einer eigenen Aufgabe (oder ↗ in der Aufgabe). Ein Schritt, der aus einer Aufgabe entstanden ist, bringt Beschreibung, Frist, Labels und Feld wieder mit.
- **Nicht für Schritte:** Schritte haben keine eigene Frist und keine eigene Wiederholung, die hat die Aufgabe. Eine wiederholende Aufgabe nimmt ihre Schritte zum nächsten Termin mit, alle wieder offen. Eine wiederholende Aufgabe kann kein Schritt werden. Braucht ein Schritt ein eigenes Datum, mach ihn wieder zur Aufgabe.

### Wo werden meine Daten gespeichert?

**Nur auf deinem eigenen Computer.** Das Tool lädt nichts hoch.

- Deine Matrix wird automatisch im Browser zwischengespeichert. Dieser Zwischenspeicher ist **keine Sicherung**: Er geht verloren, wenn du die Browserdaten löschst oder einen anderen Browser nutzt.
- **Chrome und Edge:** Wähle einmal eine Datei, zum Beispiel in einem Cloud-Ordner wie OneDrive, Google Drive, Dropbox oder Syncthing. Mit **Automatisch speichern** landet danach jede Änderung sofort in dieser Datei.
- **Firefox und Safari:** Klicke regelmässig auf **Speichern**. Das lädt eine `.matrix.json`-Datei herunter.
- **Google Drive (freiwillig, jeder Browser):** Mit **Datei → Mit Google Drive verbinden** liegt deine Matrix in deinem eigenen Google Drive und bleibt auf allen Geräten aktuell. Änderungen auf zwei Geräten, auch offline, werden Aufgabe für Aufgabe zusammengeführt. **Datei → Neu** legt eine weitere Matrix in Drive an (z. B. Arbeit und Privat), gewechselt oder gelöscht (in den Drive-Papierkorb) wird im Menü **Datei**. Das Tool erhält nur Zugriff auf die Dateien, die es selbst anlegt (`drive.file`).
- Für mehrere Geräte legst du die Datei in einen synchronisierten Ordner und öffnest sie dort. Es sollte immer nur ein Gerät gleichzeitig daran arbeiten.

### Datenschutz, Sicherheit und Gewähr

- **Datenschutz:** Das Tool sendet keine Daten, ausser an dein eigenes Google Drive, wenn du es verbindest ([Datenschutzerklärung](https://master-d1990.github.io/eisenhower-matrix/privacy.html)). Die Seite liegt auf GitHub Pages, GitHub kann technische Daten wie die IP-Adresse protokollieren ([Datenschutzerklärung von GitHub](https://docs.github.com/de/site-policy/privacy-policies/github-general-privacy-statement)).
- **Sicherheit:** `.matrix.json`-Dateien enthalten nur Daten, keinen Code. Das Tool prüft jede Datei beim Öffnen.
- **Gewähr:** Nutzung auf eigenes Risiko, ohne Gewähr. Siehe [MIT-Lizenz](LICENSE).

### Offline nutzen

Klicke auf **? Hilfe → Tool herunterladen (offline nutzen)** oder lade [`index.html`](index.html) herunter. Ein Doppelklick auf die Datei genügt, und das Tool läuft ohne Internet. Die Datei enthält nur das Tool, nicht deine Daten.

**Als App installieren:** In Chrome oder Edge auf das Installieren-Symbol in der Adressleiste klicken (oder Menü → *Installieren*). Das Tool öffnet sich dann in einem eigenen Fenster, hat ein eigenes Symbol und startet auch ohne Internet. Auf Android: Menü → *Zum Startbildschirm hinzufügen*.

### Fragen, Fehler, Ideen

Eröffne ein [Issue auf GitHub](https://github.com/Master-D1990/eisenhower-matrix/issues).

---

## For developers

The whole tool is a single file, [`index.html`](index.html): HTML, CSS and plain JavaScript, **no dependencies and no build step**. What is in the repository is exactly what runs, so the tool also works offline with a double-click. GitHub Pages serves the `main` branch directly.

### Google Drive helper

Google gives a browser-only app a one-hour sign-in only. [`worker/token-worker.js`](worker/token-worker.js) is a tiny Cloudflare Worker that adds the OAuth client secret and forwards two requests to Google's token endpoint, so the connection lasts. It stores nothing and never sees the matrix. Its settings are `GOOGLE_CLIENT_ID` (text) and `GOOGLE_CLIENT_SECRET` (secret); the page points to it with `GDRIVE_TOKEN_URL`.

### Tests

`node tests/run.mjs` runs the browser tests (Node 22+ and Chrome or Chromium, no `npm install`): loading, axes in every direction on desktop and phone, view settings, merging changes of two devices and the Google Drive sync against an emulated Drive. They also run on every push via GitHub Actions.

### File format (`.matrix.json`)

```json
{
  "format": "eisenhower-matrix",
  "version": 1,
  "title": "My matrix",
  "rows": 3, "cols": 3,
  "swapped": false, "flipX": false, "flipY": false,
  "axisY": "Importance", "axisX": "Urgency",
  "rowLabels": ["very important", "important", "less important"],
  "colLabels": ["less urgent", "urgent", "very urgent"],
  "cellNames": [["Schedule", "Plan", "Now"], ["…"], ["…"]],
  "labels": [{ "id": "l_1", "name": "Work", "color": "#1f77b4" }],
  "tasks": [{ "id": "t_1", "title": "…", "desc": "…", "due": "2026-11-05",
              "cell": [0, 2], "at": [0.83, 0.83], "labels": ["l_1"], "coins": 10,
              "created": "2026-11-02T10:00:00.000Z" }],
  "archive": [{ "…": "same as a task", "doneAt": "…", "fromCell": [0, 2] }],
  "coins": { "enabled": false, "balance": 0, "rewards": [], "log": [] }
}
```

- `rows` are the levels of the vertical axis (index 0 = top = highest), `cols` the levels of the horizontal axis (index 0 = left = lowest). `swapped`, `flipX` and `flipY` only change how the matrix is shown.
- `cell` is `null` for tasks in the inbox. `at` is the task's position on both axes (0 to 1); it decides the field again whenever the size changes.
- `steps` (optional) lists the steps of a task: `{"id": "s1a2b3c", "title": "…", "coins": 2}`, with `"ask": true` when the value is asked on ticking, `"done"` (time) and `"got"` (coins paid) once ticked, `"n"` counts the ticks (it names the coin log entry, so a step ticked on two devices is booked once), `"from"` keeps what a dropped task had (`desc`, `due`, `labels`, `at`, `created`, `id`). Steps have no due date or repeat of their own; with steps the task's `coins` is what its open steps still pay.
- `repeat` (optional) makes a task repeat: `{"f": "w", "n": 1, "days": [0]}` (`f` = `d`/`w`/`m`/`y`, every `n`; `days` 0 = Monday, `md` day of month, `nth` + `wd` e.g. last Friday, `mo` month, `until`, `left`, `fromDone`, `stack`). `day` is the date the repeating task occurs on. `dueIn` gives every repeat a due date that many days after its `day`; without it the repeats have no due date. A repeating task without `day` (older files) counts from its `due` with `dueIn` 0. The next entry gets `series` and, until its day, `sleep`.
- Personal view settings (theme, language, colour strength, filters, hidden axes) are kept in the browser only, not in the file.

## License

[MIT](LICENSE) © 2026 Master-D1990

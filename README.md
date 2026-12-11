# Smart OT Staff Allocation

Web app for the SQUH Operating Theatres daily assignment sheet. It reads the monthly
duty roster PDF, proposes the next day's allocation by fixed rules, lets team leaders
correct it by drag and drop, checks it, and publishes a printable A4 sheet that keeps
the look of the existing paper form.

No staff data goes to an outside service: PDF reading and allocation are plain
rule-based code, with no AI.

## Two editions, one code base

| | Website edition | Hospital server edition |
|---|---|---|
| Where | GitHub Pages: **https://yusuf-albusaidi.github.io/ot-staff-allocation/** (or any static web host) | A hospital-controlled server (`npm start`) |
| Data | Kept in **this browser** on this computer (IndexedDB). Nothing is uploaded: the roster PDF is read on the computer. | One shared database on the server |
| Users | One person per browser, no sign-in | Accounts and roles (administrator, team leader, read-only), sign-in, audit trail per person |
| Sharing between computers | Download data / Restore data (Data & audit page) | Everyone uses the same server |
| Backups | Download data (a .zip laid out like the server's data folder) | Automatic daily backups |

The website edition runs the very same server code inside the browser (routes, rules,
roster reading, Excel export) on SQLite compiled to WebAssembly; `web/` holds the small
browser stand-ins for the Node parts and the build script. Every change to the rules is
made once, in `shared/` or `server/`, and both editions get it.

### Website edition (GitHub Pages)

Each push to `main` runs the tests and publishes the site (`.github/workflows/pages.yml`).
One-time setup on GitHub: **Settings → Pages → Build and deployment → Source: GitHub
Actions**.

- **Embed in Google Sites**: Insert → Embed → By URL → paste
  `https://yusuf-albusaidi.github.io/ot-staff-allocation/` → Insert, then resize the
  frame (full width works best). Inside a frame some browsers keep the data apart from
  the stand-alone site, and Safari may not keep it at all: for daily work, open the site
  in its own tab (and use Download data to keep a copy).
- Build and try it locally: `npm install && npm run build:web && npm run preview:web`
  (http://127.0.0.1:8090/).
- Data stays in the browser until "Delete all data" or the browser's site data is
  cleared. Download data regularly.

### Hospital server edition

Requirements: Node.js 22.13 or newer (uses the built-in `node:sqlite`); one runtime
dependency, `pdfjs-dist`, to read the roster PDF.

```bash
npm install --omit=dev
npm run cli -- create-user <username> admin     # asks for a password (10+ characters)
npm start                                       # http://127.0.0.1:8080
```

| Variable | Default | Meaning |
|---|---|---|
| `OT_PORT` / `OT_HOST` | `8080` / `127.0.0.1` | Where the server listens. Put it behind the hospital's HTTPS reverse proxy. |
| `OT_SECURE_COOKIES` | off | Set to `1` when served over HTTPS. |
| `OT_DATA_DIR` | `./data` | Database, uploaded roster PDFs and backups. Keep it outside any web root and include it in server backups. |
| `OT_BACKUP_KEEP` | `30` | Number of daily database backups kept. |
| `OT_SESSION_HOURS` | `12` | Sign-in lifetime (hours). |

To move data from the website edition to the server: Download data, stop the server,
unzip the download into the data folder (`ot.db` and `uploads/`), start the server and
create the user accounts.

## Daily use

1. **Rosters**: upload the roster PDF. The app shows a preview of the period, the
   departments, each person's duties and anything it was unsure of (unknown codes, rows
   without a department, totals that do not match). Confirm it to save it. Uploading the
   same file twice is detected. A corrected roster for the same period replaces the old one.
2. **Daily allocation**: opens on tomorrow (hospital time, Asia/Muscat). **Generate** fills
   the sheet. Move people by dragging, or tap a person and then tap where they should go
   (this works on phones). Manual moves are kept when you regenerate.
   - **One person covering two rooms** is allowed by hand only: hold Ctrl (or Alt) while
     dropping, or select the name and press **Also cover…**. The name is highlighted in
     both places (on screen, in print and in Excel) and listed as a warning.
   - **Change a room's specialty for the day**: click the room heading, then pick a team, a
     specialty, or "Any specialty". Permanent changes go in Settings → Rooms / Weekly plan.
3. The issues panel lists **conflicts**, which block publishing, and **shortages**, which
   must be acknowledged before publishing. **Finalize & publish** makes the sheet visible to
   read-only users.
4. **Print** gives one A4 landscape page; use the browser's "Save as PDF" to get a PDF.
   **Excel** downloads the saved version as .xlsx.
5. **History** lists every saved version of a day, and any version can be restored.
   **Change log** shows who changed what on that day: moves, second places, duty
   changes, room changes and acknowledgements. Settings, staff, roster and user changes
   are in the administrator's audit trail, with the values before and after.

## Roles

| Role | Can do |
|---|---|
| Administrator | Everything: settings, users, staff directory, backups, audit trail, editing past days |
| Team leader | Upload and confirm rosters, edit and publish today and later days, edit the staff directory |
| Read-only | See published sheets only |

## Command line

```bash
npm run cli -- create-user <username> <admin|team_leader|viewer>
npm run cli -- reset-password <username>
npm run cli -- backup
npm run cli -- restore <backup-file>          # stop the server first
npm run cli -- import-roster <file.pdf> [--confirm]
```

## Tests

```bash
npm test                                      # synthetic data only
ROSTER_PDF=/path/to/roster.pdf npm test       # also checks the parser on a real roster
```

Real rosters contain personal data, so they are never committed. The real-roster test
checks only counts and dates.

## Hospital rules in the defaults

- Clerk: Hisham. Ahmed Al Hanawi is placed in **Others** by default and can be moved by hand.
- **Weekly timetable**: the New OR Timetable (Sept 2026) is the weekly plan for OT 1–13,
  DOT, Minor OT 1–4 (the ENDO 1–4 rows) and radiology lists. "Closed" and empty cells
  close the room that day. Days marked yellow show a **C-arm** badge on the room.
  Edit it in Settings → Weekly room timetable; a single day can be changed from the room
  heading on the daily sheet.
- OR 1 takes emergency cases of any specialty, every day.
- Gynae nurses go to **DOT** first, then to the **Emergency** (gynae) room, which may also
  be staffed from other specialties.
- **Filling rooms**: each room first gets a senior team leader and at least 2 nurses of
  its own specialty. Then the emergency rooms are filled to their minimum, then the
  remaining places: own specialty first, then spare nurses of other specialties.
- **Rotation**: when generating, people who were in a room during the last 14 days are
  moved to another room of their own specialty where possible. They are never taken out
  of their specialty for this. On the Nov–Dec roster, Sunday to Thursday, same-room
  repeats dropped from 71 to 17 of 288 placements.
- MOT staff fill the minor OT (ENDO) rooms that have a list: a team leader, then 2 per room.
- **Weekend (Friday and Saturday)**: no rooms and no specialties. The sheet lists who is
  on duty in the morning, evening and night shifts (OR, MOT and ANA/RR rows), and who is
  team leader (the most senior OT nurse on that shift), with the staff status and the
  medical orderlies. The weekend days are set in Settings → Rules. Any single day, such as
  a public holiday, can be switched with "Use weekend / holiday layout" on the day sheet;
  the switch is recorded in the change log.
- **Evening team leader**: if no senior OT nurse is on evening duty, the most senior OT
  nurse on a 12-hour day (d) also leads the evening, because she covers both shifts. She
  keeps her morning place and shows in both places, without the duplicate highlight. If
  no senior is on d, the junior leads and the sheet shows a warning. This applies every
  day, weekends included.
- **Main OT, Anaesthesia and Minor OT (endoscopy)** are units of the one OT department,
  but each is staffed by its own staff: anaesthesia places (A.N, recovery, MRI/Cath/IR)
  take anaesthesia staff and the ENDO rooms take MOT staff, with no automatic
  cross-cover. On the shift lists and in Staff Status they are listed in separate rows
  (OR, MOT, ANA).
- **Main Reception**: Amal and Zuweina by default, both when they are on duty (can be
  changed in Settings → Fixed assignments).
- **Main RR**: Khadija, Divya and Mohmd.H (Mohammad Al-Hosni) are always in the Main RR
  on weekdays (Settings → Fixed assignments → "Main RR – always").
- **Theatre rooms are for nurses only.** Medical orderlies always go to their own box.
  An orderly put in a room by hand is shown as a conflict.
- **IR in OT 8** (Tuesday in the timetable) means the IR team uses the theatre with
  its own staff: the room shows "no OT staff needed" and nobody is allocated to it. Any
  team can be set this way in Settings → Team mapping ("No OT staff"), or for one day in
  the room dialog.
- **MRI, Cath Lab and IR (the separate box)** are for patients who need anaesthesia. They
  open on timetable days (MRI Mon/Thu, Cath Lab Wed), or on any day when a team leader
  ticks "Patient needs anaesthesia today" (click the row name). Each gets one anaesthesia
  staff member, after the recovery rooms and theatres. If none is left, the sheet shows
  a shortage. Only an administrator can add places for a day or change the default in
  Settings → Rooms.
- **SSN (sterile store nurse)** is set for each rota in Settings → Fixed assignments →
  SSN → Per rota; a rota left empty uses the default (Fahad Al Jahwari for now). If the
  SSN is on leave or absent on a working day (Sun–Thu), a spare senior OT nurse covers.
  The cover is taken after every room has its minimum, and the admin or team leader can
  change it on the sheet.
- **Short names**: long first names are shortened in a recognisable way ("Abdul Rahman"
  → "A.Rahman", "Josnamol" → "Josna", "Ajithkumar" → "Ajith", "Mohammed" → "Mohmd"),
  unless the short form is someone else's name. When two or more Mohammeds are on the same
  sheet, each gets the first letter of the family name: "Mohmd.H", "Mohmd.G" (two letters
  when needed: "Mohmd.Ha", "Mohmd.Ho"). A name set in the Staff Directory always wins, and the full
  name shows when you hover over or tap a name.
- **Names fit their cells**: a name wider than its cell is drawn a little smaller (and, if
  needed, the duty code becomes a small superscript) instead of being cut, so the
  columns keep their size. Before printing, the sizes are worked out again for the A4
  landscape page, and the sheet is scaled to fit one page on busy days. In Excel, name
  cells use "shrink to fit".
- **Staffing census** opens in its own window with the **Census** button (click again or ×
  to hide it; the window can be moved and stays open from day to day until hidden). It
  counts nursing staff on duty in two parts: **Main OT & Anaesthesia** (HN, DHN, morning
  TLs — the Main and 3rd Floor reception leaders, or the weekend morning TL) and **Minor
  OT**, which has its own TLs (the MOT TL in the morning). For each: morning SN on regular
  hours (D) and 12-hour (d) staff apart, evening TL and SN, night TL, SN (N) and 12-hour
  (n), medical orderlies by shift (D, d, E, N, n) with their total, orientees and total
  nursing. Staff in Sick /
  Emergency Leave, C/Q or Courses are not counted, nor are the clerk and "Others". Tick
  "Show names" to see who is behind each number. The census is not printed with the sheet;
  instead each shift section has a small summary in its corner ("TL 1 · SN 6", d / n =
  12-hour staff); the medical orderlies section shows them by duty code ("D 1 · d 8 · n 1 |
  MOT D 3"). In Excel the census is on its own "Census" sheet.
- **Medical orderlies: main OT or minor OT.** Orderlies on regular day duty (D) work in
  minor OT, except Hanan, who works in main OT; all other orderlies work in main OT. On the
  sheet minor OT orderlies have their own row ("D · MOT"), and they are counted with minor
  OT. Change the codes or the exceptions in Settings → Medical orderlies.
- **Minor OT team leader in a shift**: when minor OT staff work an evening, night or weekend
  shift, they get their own row, led by the most senior of them.
- **Orientation**: new staff have an orientation period (3 months by default, Settings →
  Rules). Enter the orientation start date in the Staff Directory; during that period a
  star (*) is shown after the name on the sheet and in Excel, and they are counted under
  "Orientees" in the census.
- The summer closed-rooms schedule (14 June – 27 August 2026) is loaded as dated
  closures. A new schedule can be imported from Settings → Closed rooms by date (.xlsx);
  the year is worked out from the weekdays in the file.

## Rules that still need confirmation

The app does not invent hospital rules. Each item below has a temporary default that an
administrator can change in **Settings**, where they are also listed as a checklist:

- **Seniority threshold**: staff IDs up to 12999 count as senior (threshold 13000).
- **C-arm days** were read from the yellow marks, including the small yellow dots.
- **Pain and Plastic** lists have no nursing section in the roster, so they are
  staffed as open rooms (any specialty) until a specialty is chosen.
- **SSN cover**: a spare senior nurse, Sunday to Thursday only.
- **Shift sections**: currently D and d go to morning, E to evening, N and n to night.
  Confirm where `d` belongs.
- **Team to specialty mapping**, for example GS III → Gen/VAS.
- **Emergency room and working days**: Emergency runs every day; the other rooms run
  Sunday to Thursday.
- Unknown roster codes found in the Nov–Dec roster: `G`, `B` and `/*`. These are never
  allocated automatically and are listed for review.
- Specialty for the Plastic and ERCP/Pead GI teams (they appear in the closed-rooms
  schedule but have no matching nursing section in the roster).

## Security notes

- Passwords are hashed with scrypt. Sessions use an HttpOnly, SameSite=Strict cookie.
  Write requests need a custom header (CSRF protection). Sign-in attempts are rate-limited.
- A strict Content-Security-Policy is applied: no external scripts, fonts or images.
- Saves use version checks, so two people editing the same day cannot overwrite each other.
- Every change is recorded in the audit trail.
- Daily SQLite backups are written to `data/backups`.
- Website edition: the site itself holds no staff data. Rosters, the staff directory and
  allocations stay in the browser of the computer that uploaded them; the page's
  Content-Security-Policy stops it from loading anything from, or sending anything to,
  another site. There is no sign-in: anyone who can use that browser profile can see the
  data, so use it on a personal or locked computer, or use the hospital server edition.

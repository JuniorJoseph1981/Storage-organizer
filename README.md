# VMC Hub: Storage Organisation

A home storage inventory for the family. Every shelf, box or cupboard ("area") gets a printed QR code; scanning it opens that area on your phone. One search box finds an item and tells you which area it is in.

- **One Cloudflare Worker** serves the API and the front-end (Workers Static Assets)
- **D1** (SQLite) for data, **Workers KV** for photos (no payment card needed)
- Plain HTML/CSS/vanilla JS, **no build step**, no third-party services
- Runs inside the Cloudflare **free tier**

## Features

| | |
|---|---|
| Home | Big search box plus list of areas and recent activity |
| Search | Matches name, category, detail, notes (and area name/location). Grouped by category, then item, with quantity and area. Plurals work ("bulbs" finds "bulb") |
| Area page `/a/<id>` | The QR target: photo, notes, items with big **+** / **−**, add / edit / delete item, move item to another area |
| Photos | Resized on the phone (max 1280 px JPEG) before upload, stored in KV, only served to logged-in users |
| Print `/print` | A4 sheet of QR codes with names (6, 12, 24 or 32 per page), generated in the browser with `qrcode-generator` |
| Areas | Add / edit in the app. Names are unique (case-insensitive), so the same area can't be created twice |
| Activity log | Who added, removed or changed what, and when |
| Wine / flavours | Optional per-item **flavour tags**, **vintage** and **drink-by year** (chips, with a red warning once past). Search is loose: "crisp citrus dry" ranks wines matching all words first, then partial matches ("2 of 3 words"). Filler words ("with", "and") are ignored |
| Numbered shelves | **Numbered shelves** on the home page creates "Wine fridge shelf 1…N" in one go, each with its own QR code. The print page has an extra-large 2-per-page layout |
| Kiosk mode | Read-mostly wall display (search, browse, +/−) that can sit in a Home Assistant dashboard, see below |
| Sites | Several separate inventories (houses, offices, a workshop) in one app. Each site has its own areas, items, photos, people and activity log. People can belong to several sites; **only members of a site can see anything in it** (office staff in the Office site only, family in Home only). A switcher on the home page changes site; "Search all my sites" searches just the ones you belong to |
| Voice | **🎤 Voice** on an area page: hands-free "add 3 AA batteries", "remove two light bulbs", "one more", "set batteries to 10", "undo". Replies by voice. Unknown names are added as new items. Typed/dictated fallback box |
| Login | Email + password per person, family join code to register, PBKDF2-SHA256 + salt, `HttpOnly` / `Secure` / `SameSite=Lax` cookie, login attempts rate-limited. A QR link opened while logged out goes to login, then on to that area |

## Project layout

```
src/worker.js   router, security headers, static serving   public/        pages (home, area, print, login)
src/auth.js     register / login / sessions / rate limit    public/static/ css, js, vendored qrcode lib, logo
src/api.js      areas, items, photos, search, activity      schema.sql     D1 tables (+ migrations/)
src/sites.js    sites, members, invites, access checks      public/static/voice*.js  voice commands
wrangler.toml   bindings + settings                         .dev.vars.example  local secret template
```

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars          # edit JOIN_CODE
npx wrangler d1 execute storage-organizer --local --file=schema.sql
npx wrangler dev                        # http://localhost:8787 (local D1 + KV, no account needed)
```

Open http://localhost:8787, choose **Create account**, enter the owner code from `.dev.vars` (`JOIN_CODE`), then create your first site.

## Deploy from the cloud (no computer needed)

A GitHub Actions workflow (`.github/workflows/deploy.yml`) creates the database and photo bucket if needed, applies `schema.sql` and deploys. All of this can be done from a phone browser.

**One-time setup**
1. In the Cloudflare dashboard: open **Workers & Pages** once and choose your `workers.dev` subdomain if asked, (no payment card is needed).
2. Create an API token (**My Profile → API Tokens → Create Token → Custom token**) with these *Account* permissions: **Workers Scripts: Edit**, **D1: Edit**, **Workers KV Storage: Edit**. Limit it to your one account.
3. Copy your **Account ID** (Workers & Pages overview page).
4. In GitHub: repository **Settings → Secrets and variables → Actions → New repository secret**, add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `JOIN_CODE` (your owner code: make it long and private)
5. Run it: **Actions → Deploy → Run workflow**, choosing the branch to deploy. (The button appears once the workflow file is on the default branch; before that, merge this branch into `main`, which also starts a deploy by itself.)

The log of the "Deploy the Worker" step shows your app's address.

**Working on the app remotely afterwards:** open a Claude Code session on the web (or edit in github.com / github.dev), make the change on a branch, and merge it into `main`. The workflow tests and deploys it automatically. Database changes that alter existing tables need their file in `migrations/` run once; `schema.sql` only creates what is missing.

## Deploy from your own computer (alternative)

1. **Log in** (free account is fine): `npx wrangler login`
2. **Create the database** and paste the printed `database_id` into `wrangler.toml`:
   ```bash
   npx wrangler d1 create storage-organizer
   ```
3. **Create the photo store** and paste the printed `id` into `wrangler.toml` in place of `PHOTOS_KV_ID`:
   ```bash
   npx wrangler kv namespace create storage-organizer-photos
   ```
4. **Create the tables** in the remote database:
   ```bash
   npx wrangler d1 execute storage-organizer --remote --file=schema.sql
   ```
5. **Set the family join code** (secret, never stored in the repo):
   ```bash
   npx wrangler secret put JOIN_CODE
   ```
6. **Deploy**: `npx wrangler deploy`. Wrangler prints your address, e.g. `https://storage-organizer.<you>.workers.dev`.

### Create the first account and your sites
1. Open your address, tap **Create account**, enter your name, email, a password (8+ characters) and the **owner code** (`JOIN_CODE`). Accounts made with the owner code can create sites. Keep this code to yourself.
2. You land on a welcome screen: tap **Create a site** (e.g. "Home"). You become its admin. Make another for each place ("Office", "Holiday house").
3. Open **⚙ Site** to bring people in. Each person always sets their own email and password:
   - **Join code:** give them the site's code. They tap **Create account**, enter it as the code, and land in that site only. (Someone who already has an account uses **Join a site**.) You can close joining or make a new code at any time.
   - **Invite by email:** type their address. If they have an account they are added immediately; otherwise they create an account with that email and leave the code empty (valid 14 days). There is no email verification, so only invite addresses you trust people to claim promptly.
4. **Who sees what:** a site's code/invite only ever opens that one site. Staff given the Office code can't see Home, and the owner code isn't needed by them. Site admins can promote/demote/remove people; a site always keeps at least one admin.

Accounts created with a site code or invite can't create new sites. Only owner-code accounts can.

*Forgot a password?* Delete the person's row, then they register again:
`npx wrangler d1 execute storage-organizer --remote --command "DELETE FROM users WHERE email='them@example.com'"`

### Add areas and print the QR sheet
1. On the home page tap **New area**, give it a name and where it is (e.g. "Garage, top shelf"). Repeat for each area.
2. Open **Print QR** (`/print`), pick a layout and which areas, then print from a computer at **100% / Actual size** (not "Fit to page"). Try plain paper first, then sticker paper. Layouts are plain grids on A4 with 10 mm margins; pick the one closest to your label sheet.
3. Stick one on each area. Scanning opens `/a/<id>` (logging in first if needed).

The QR codes contain the address you were on when you opened `/print`, so open the print page on your **deployed** address, not localhost. If you later add a custom domain, reprint.

## Install on a phone (home-screen app)

The site is an installable web app (manifest + icons, opens full-screen with the VMC Hub icon, no browser bars). Open your deployed address on the phone, log in, then:
- **iPhone / iPad (Safari):** Share button → **Add to Home Screen**.
- **Android (Chrome):** menu ⋮ → **Install app** (or **Add to Home screen**).

It needs a connection (data is live, so there is deliberately no offline mode). Scanning a QR sticker with the camera opens the link in the browser as usual; once logged in there, the installed icon stays logged in for 60 days.

## Wine fridge on a Home Assistant dashboard

Idea: make each shelf an area ("Wine fridge shelf 1…N"), add each wine as an item (category "Red wine", detail "Nebbiolo", vintage, flavour tags, quantity = bottles). Then search "oaky dry" on the dashboard and it tells you the shelf.

A normal login can't live inside a dashboard iframe (the app refuses to be framed, and browsers block login cookies in cross-site iframes). So each site can have its own limited **display link**:

1. Open the site, **⚙ Site → Wall display → Create display link**, and copy the link (it looks like `https://storage-organizer.<you>.workers.dev/?k=…`). No redeploy is needed.
2. Allow your Home Assistant to frame it: in `wrangler.toml` set `FRAME_ANCESTORS = "http://192.168.1.50:8123"` (your Home Assistant's address and port exactly as you open it in the browser; space-separate several, e.g. also `http://homeassistant.local:8123`), then `npx wrangler deploy`.
3. In Home Assistant, edit the dashboard, add a **Webpage** card (YAML):
   ```yaml
   type: iframe
   url: https://storage-organizer.<you>.workers.dev/?k=YOUR_DISPLAY_KEY
   aspect_ratio: 100%
   ```
   Your Home Assistant can stay on a local `http://` IP; the app itself is on `https`, which is fine inside an http page.

What the link allows: opening pages, search, viewing photos and +/− on quantities, **in that one site only**. It can't add, edit or delete anything, open the print page or settings, or see the activity log, and it can't see your other sites. Wrong guesses are rate-limited. Anyone who can read your dashboard config can read the link (and look at that site's inventory), so treat it like a Wi-Fi password; **New link** or **Turn off** (in ⚙ Site) cancels the old one immediately. Voice isn't offered on the display (iframes don't get microphone access by default).

## Fill in a bottle from its photo

In **Add item**, take a photo of the front label, then tap **✨ Fill in details from photo**. Name, category, grape or region, vintage, flavour words and a short note are filled into any empty fields. Check them and save; your photo is the entry's picture.

It uses Cloudflare Workers AI (Gemma 4), from the photo and what the model already knows. It doesn't search the web, so it can be wrong, especially about small producers. It shares the free daily allowance with voice (very roughly a few hundred photos a day), and fails rather than bills when that runs out.

## Names, and wine & drinks fields

Items keep the exact name you give them. Saying "add 2 Zigbee bulbs" makes its own item, even if the box already has "Bulbs". Searching "E27 bulbs" lists every E27 kind. When removing, a shorter name works if only one item fits; otherwise it asks which one.

Flavours, vintage, drink-by year and label photo fill-in appear only on wine & drinks sites: those with wine, bar, cellar, drinks or champagne in the name, or switched on in **⚙ Site → Wine & drinks**.

## Shelves and moving things

- **Shelves in a cabinet:** open the area, tap **Edit area**, set **Shelves inside**. Each shelf (and "On top") gets its own section with **＋ Add here**. Search results show the shelf.
- **Move:** tap **⇄ Move** on an item and choose the area and shelf (within the same site).
- **By voice:** "add 2 PTFE tubes to shelf 3", "remove one bulb from shelf 2", "add a ladder on top".

## Everyday extras

- **Passwords:** tap your name to change yours. Forgotten: a site admin taps **⚙ Site → People → Reset password** for a one-time code (24 hours), used under **Forgot password?**. Owners (and anyone an admin isn't allowed to reset) use the owner code (`JOIN_CODE`) there instead, so keep that code private: it can reset any account.
- **Export:** buttons at the bottom of the home page download a CSV spreadsheet (photos not included).
- **Find by voice:** 🎤 beside the search box; ask "where's the PTFE tube?".
- **Move several / split:** **☑ Move several** at the top of an area; moving a single item asks how many.
- **Running low, Borrowed, Drink soon, Recently opened:** lists on the home page. Set **Keep at least** on an item, tap **🤝 Lend**, or **Opened one** with a rating. **Opened one** appears in areas where **Food or drink is kept here** is ticked (Edit area; wine sites are ticked automatically); food there can have a **Use by** date.
- **Home Assistant:** in **⚙ Site**, create a display link and enter your Home Assistant address, then add the link as a Webpage card.

## Voice control

On an area page tap **🎤 Voice** (or open `/a/<id>?voice=1`, e.g. from a second QR sticker). Say things like:
- "add 3 AA batteries", "put in two torches", "bought a dozen screws"
- "remove 2 light bulbs", "take out one tape measure", "used 4 batteries"
- "set batteries to 10", "one more", "one less", "another one" (applies to the last item you named)
- "undo", "stop listening"

It matches what you say to items in *that box* (plurals, spacing and hyphens don't matter). "Add" only goes to an item with that exact name, otherwise it creates one; "remove" says if it can't find it or needs to know which. Removing more than there is takes it to zero and says so. Replies are spoken (you can mute them), and everything is logged in the activity feed under your name.

Notes: the microphone stays open while the voice panel is showing, and each thing you say is sent to your own app, which turns it into text with Cloudflare Workers AI (Whisper). Recordings aren't stored by the app. The free allowance is about 200 minutes of speech a day; past it voice stops until midnight UTC, and you can still type. It needs microphone permission and a signal. Other people talking nearby can be picked up, so **Pause** when you're done; **Undo** reverses a mistake. The typed box also works with your keyboard's dictation button.

Running locally: Workers AI has no local simulation, so `wrangler dev` needs `wrangler login` for voice.

## Upgrading an existing database

- Before wine fields existed (version 1): `npx wrangler d1 execute storage-organizer --remote --file=migrations/001_item_tags_vintage.sql`
- Before sites existed (single inventory): `npx wrangler d1 execute storage-organizer --remote --file=migrations/002_sites.sql`. Everything you have moves into one site called "Home" and all current users become its admins. (If you used the old `KIOSK_KEY` secret, create a display link under ⚙ Site instead; the secret is no longer used.)

New installs need neither: `schema.sql` already has everything.

## Free-tier notes
- **No payment card anywhere.** Stay on the Workers Free plan: at its limits it stops with an error instead of charging.
- Workers: 100k requests/day. D1: 500 MB per database, 5M rows read/day, 100k written/day. KV (photos): 1 GB stored, 100k reads/day, 1,000 writes/day and 1,000 deletes/day.
- Photos are ~100-300 KB after resizing; the server rejects anything over 1 MB or not a real JPEG, and stops at 4,000 photos.
- Search scans the items table (fine for thousands of items).
- Not yet verified on a real deployment: the free plan allows little CPU time per request, and password hashing at sign-in is the heaviest thing the app does. If sign-in fails with "exceeded resource limits", tell Claude.

## Security summary
Every data route checks site membership server-side (non-members get a plain 404, so other sites' ids aren't even revealed; photos too); parameterised SQL everywhere; all input validated and length-limited; passwords PBKDF2-SHA256 (100,000 iterations, the Workers maximum) with a per-user random salt; only a hash of each session token is stored; sessions last 60 days; login limited to 5 failed attempts per email+IP and 20 per IP per 15 minutes (also applied to wrong join codes); cross-origin writes refused; strict Content-Security-Policy; every page, API call and photo requires a session (or the limited kiosk key). The app's own scripts, styles and logo are public static files; they contain no data. Pages can't be framed except a display-link page by the address in `FRAME_ANCESTORS`.

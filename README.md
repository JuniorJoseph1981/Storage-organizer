# VMC Hub: Storage Organisation

A home storage inventory for the family. Every shelf, box or cupboard ("area") gets a printed QR code; scanning it opens that area on your phone. One search box finds an item and tells you which area it is in.

- **One Cloudflare Worker** serves the API and the front-end (Workers Static Assets)
- **D1** (SQLite) for data, **R2** for photos
- Plain HTML/CSS/vanilla JS, **no build step**, no third-party services
- Runs inside the Cloudflare **free tier**

## Features

| | |
|---|---|
| Home | Big search box plus list of areas and recent activity |
| Search | Matches name, category, detail, notes (and area name/location). Grouped by category, then item, with quantity and area. Plurals work ("bulbs" finds "bulb") |
| Area page `/a/<id>` | The QR target: photo, notes, items with big **+** / **−**, add / edit / delete item, move item to another area |
| Photos | Resized on the phone (max 1280 px JPEG) before upload, stored in R2, only served to logged-in users |
| Print `/print` | A4 sheet of QR codes with names (6, 12, 24 or 32 per page), generated in the browser with `qrcode-generator` |
| Areas | Add / edit in the app. Names are unique (case-insensitive), so the same area can't be created twice |
| Activity log | Who added, removed or changed what, and when |
| Wine / flavours | Optional per-item **flavour tags**, **vintage** and **drink-by year** (chips, with a red warning once past). Search is loose: "crisp citrus dry" ranks wines matching all words first, then partial matches ("2 of 3 words"). Filler words ("with", "and") are ignored |
| Numbered shelves | **Numbered shelves** on the home page creates "Wine fridge shelf 1…N" in one go, each with its own QR code. The print page has an extra-large 2-per-page layout |
| Kiosk mode | Read-mostly wall display (search, browse, +/−) that can sit in a Home Assistant dashboard, see below |
| Login | Email + password per person, family join code to register, PBKDF2-SHA256 + salt, `HttpOnly` / `Secure` / `SameSite=Lax` cookie, login attempts rate-limited. A QR link opened while logged out goes to login, then on to that area |

## Project layout

```
src/worker.js   router, security headers, static serving   public/        pages (home, area, print, login)
src/auth.js     register / login / sessions / rate limit    public/static/ css, js, vendored qrcode lib, logo
src/api.js      areas, items, photos, search, activity      schema.sql     D1 tables (+ migrations/)
wrangler.toml   bindings + settings                         .dev.vars.example  local secret template
```

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars          # edit JOIN_CODE
npx wrangler d1 execute storage-organizer --local --file=schema.sql
npx wrangler dev                        # http://localhost:8787 (local D1 + R2, no account needed)
```

Open http://localhost:8787, choose **Create account**, enter the join code from `.dev.vars`.

## Deploy to Cloudflare

1. **Log in** (free account is fine): `npx wrangler login`
2. **Create the database** and paste the printed `database_id` into `wrangler.toml`:
   ```bash
   npx wrangler d1 create storage-organizer
   ```
3. **Create the photo bucket** (name must match `wrangler.toml`; R2 must be enabled once in the dashboard):
   ```bash
   npx wrangler r2 bucket create storage-organizer-photos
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

### Create the first account
Open your address, tap **Create account**, enter your name, email, a password (8+ characters) and the join code. Share the address and the join code with the family; each person registers with their own password.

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

A normal login can't live inside a dashboard iframe (the app refuses to be framed, and browsers block login cookies in cross-site iframes). So there is a separate, limited **kiosk key**:

1. Make a key of 24+ random characters and store it as a secret: `openssl rand -hex 24`, then `npx wrangler secret put KIOSK_KEY`.
2. Allow your Home Assistant to frame the kiosk page: in `wrangler.toml` set `FRAME_ANCESTORS = "http://192.168.1.50:8123"` (your Home Assistant's address and port exactly as you open it in the browser; space-separate several, e.g. also `http://homeassistant.local:8123`). Then `npx wrangler deploy`.
3. In Home Assistant, edit the dashboard, add a **Webpage** card (YAML):
   ```yaml
   type: iframe
   url: https://storage-organizer.<you>.workers.dev/?k=YOUR_KIOSK_KEY
   aspect_ratio: 100%
   ```
   Your Home Assistant can stay on a local `http://` IP; the app itself is on `https`, which is fine inside an http page. For a wall tablet, a panel dashboard view gives the biggest fit.

What the key allows: opening pages, search, viewing photos, and +/− on quantities. It **cannot** add, edit or delete anything, open the print page, or see the activity log. Editing is done on your phone with a normal login. Wrong guesses are rate-limited. Anyone who can read your dashboard config can read the key (and so look at your inventory), so treat it like a Wi-Fi password; to revoke it, set a new `KIOSK_KEY` secret and update the card. If no `KIOSK_KEY` is set, kiosk mode is off.

*Upgrading an existing database?* If you created the D1 database before these wine fields existed, run `npx wrangler d1 execute storage-organizer --remote --file=migrations/001_item_tags_vintage.sql` once. New installs get the columns from `schema.sql`.

## Free-tier notes
- Workers free: 100k requests/day. D1 free: 5 GB, 5M rows read/day, 100k rows written/day. R2 free: 10 GB.
- Photos are ~100-300 KB after resizing; the server rejects anything over 3 MB or not a real JPEG.
- Search scans the items table (fine for thousands of items).

## Security summary
Parameterised SQL everywhere; all input validated and length-limited; passwords PBKDF2-SHA256 (100,000 iterations, the Workers maximum) with a per-user random salt; only a hash of each session token is stored; sessions last 60 days; login limited to 5 failed attempts per email+IP and 20 per IP per 15 minutes (also applied to wrong join codes); cross-origin writes refused; strict Content-Security-Policy; every page, API call and photo requires a session (or the limited kiosk key). The app's own scripts, styles and logo are public static files; they contain no data. Pages can't be framed except the kiosk page by the address in `FRAME_ANCESTORS`.

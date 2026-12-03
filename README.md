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
| Login | Email + password per person, family join code to register, PBKDF2-SHA256 + salt, `HttpOnly` / `Secure` / `SameSite=Lax` cookie, login attempts rate-limited. A QR link opened while logged out goes to login, then on to that area |

## Project layout

```
src/worker.js   router, security headers, static serving   public/        pages (home, area, print, login)
src/auth.js     register / login / sessions / rate limit    public/static/ css, js, vendored qrcode lib, logo
src/api.js      areas, items, photos, search, activity      schema.sql     D1 tables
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

## Free-tier notes
- Workers free: 100k requests/day. D1 free: 5 GB, 5M rows read/day, 100k rows written/day. R2 free: 10 GB.
- Photos are ~100-300 KB after resizing; the server rejects anything over 3 MB or not a real JPEG.
- Search scans the items table (fine for thousands of items).

## Security summary
Parameterised SQL everywhere; all input validated and length-limited; passwords PBKDF2-SHA256 (100,000 iterations, the Workers maximum) with a per-user random salt; only a hash of each session token is stored; sessions last 60 days; login limited to 5 failed attempts per email+IP and 20 per IP per 15 minutes (also applied to wrong join codes); cross-origin writes refused; strict Content-Security-Policy; every page, script, API call and photo (except the login page and its CSS/JS) requires a session.

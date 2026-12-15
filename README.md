# ShotSpot

ShotSpot is a full-stack web app where photographers pin good photo locations on a map. Each spot has a photo, tags and notes. Anyone can browse spots on a map or in a list, then search, filter and sort them by distance. Logged-in users can save favorites and leave ratings and comments. Admins moderate users and content.

Built for the CSCI 3210 final project with Node.js, Express, SQLite and plain HTML, CSS and JavaScript. Maps use Leaflet with OpenStreetMap tiles, so no API key is needed.

---

## Quick start

Requirements: **Node.js 20 or newer** (tested on Node 22).

```bash
git clone <this repo>
cd shotspot
npm install
cp .env.example .env      # then edit .env (see below)
npm start                 # http://localhost:3000
```

For development, `npm run dev` restarts the server when files change (`node --watch`).

On first start the server creates the SQLite database in `data/shotspot.db` and seeds the 10 tags. It also creates the admin account from `ADMIN_USERNAME` and `ADMIN_PASSWORD`. Log in with those credentials to reach the **Admin** panel.

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `PORT` | no | Port to listen on (default `3000`). |
| `NODE_ENV` | no | `production` enables Secure cookies, `trust proxy` and HTTPS upgrades. |
| `SESSION_SECRET` | **yes in production** | A long random string (32+ characters). The server **refuses to start** in production without it. In development a random secret is generated for each run, and nothing is hardcoded. |
| `ADMIN_USERNAME` | yes | Username of the first admin (3–25 characters, `[a-zA-Z0-9_]`). |
| `ADMIN_PASSWORD` | yes | Password of the first admin (8–64 characters). It's only read at startup and never shown in the UI. |
| `DATA_DIR` | no | Folder for the database and uploaded photos. Point it at a persistent disk when you deploy. By default the database goes in `./data` and photos in `./uploads`. |

To generate a secret: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

---

## The 15 features

| # | Feature | What it does |
|---|---|---|
| 1 | **Register** | Checks the username (3–25 characters, `[a-zA-Z0-9_]`) and the password (8–64 characters) on both the client and the server. A duplicate username returns **409** with a clear message, and the new user is logged in automatically. |
| 2 | **Log in** | Shows the same "Invalid username or password" message for a wrong username and a wrong password. Limited to 5 failed attempts per 15 minutes per IP, the session ID is regenerated on login, and banned users are refused. |
| 3 | **Log out** | Destroys the server session, clears the cookie and returns to the map view. |
| 4 | **Role-based access** | `requireAuth` and `requireAdmin` middleware protect every protected route on the server. Role changes and bans take effect on the user's next request. |
| 5 | **Profile** | Shows a user's username, bio, join date and posted spots. You can edit your own bio (200 characters max); other people's profiles are read-only. |
| 6 | **Create spot** | Click the map (or use **Use my location** / **Use map center**) to set the position, then add a title, description and tags. Coordinates always come from the map, and the server checks their ranges. |
| 7 | **Photo upload** | Accepts JPEG, PNG or WebP up to 5 MB, checked by the file's real bytes (`file-type`). `sharp` resizes it to at most 1600px, re-encodes it to WebP and strips **all** metadata, including GPS EXIF. The file gets a random name, and you see a preview before submitting. |
| 8 | **Browse spots** | Spots show as map pins (colored by tag, with popups) and in a list view. Opening one shows a detail panel. With no spots, both the map and the list offer an **Add the first spot** button. |
| 9 | **Edit spot** | Only the owner or an admin can edit; anyone else gets **403** from the server. Replacing or removing the photo deletes the old file from disk. |
| 10 | **Delete spot** | Asks for confirmation first, and only the owner or an admin can delete. The photo file is removed, and reviews, tags and favorites are deleted with the spot. |
| 11 | **Filter by tag** | Select several tags as chips (a spot matches if it has **any** of them). The map and the list both update. |
| 12 | **Keyword search** | Searches titles and descriptions as you type (300 ms debounce) using parameterized `LIKE … ESCAPE` queries. "No results" has its own empty state with **Clear filters**. |
| 13 | **Near me** | Uses browser geolocation to center the map and sort spots by Haversine distance, showing "x km away". A denied permission, an unsupported browser or a timeout each get a clear message. |
| 14 | **Favorites** | Save and unsave spots. **Favorites** has its own page and an empty state. |
| 15 | **Ratings, comments and admin panel** | Users give a 1–5 star rating with an optional comment (one review per user per spot, editable). Each spot shows its average rating, and owners can't rate their own spots. The **Admin panel** lists users, spots and reviews; admins can ban or unban users and promote or demote roles (not their own), and delete any spot or review. |

---

## Security measures

- **Passwords** are hashed with `bcryptjs` at cost 12. Login compares against a dummy hash when the user doesn't exist, so response timing doesn't reveal which usernames exist.
- **Sessions** use `express-session` with a SQLite-backed store. Cookies are `HttpOnly` and `SameSite=Lax`, and `Secure` in production. The session ID is regenerated on login and registration, and logout destroys the session.
- **CSRF**: a synchronizer token (`middleware/csrf.js`) is stored in the session. Every POST, PUT, PATCH and DELETE request must send it in the `X-CSRF-Token` header, checked with a timing-safe comparison.
- **SQL injection**: every query uses prepared statements with `?` placeholders. Sort keys and tag names come from allowlists, and `LIKE` wildcards in user input are escaped.
- **XSS**: user content is never put into `innerHTML`. The frontend builds DOM nodes with `textContent` and `setAttribute` through an `h()` helper, and has no inline event handlers (event delegation instead).
- **Content Security Policy** (helmet, CSP on): `script-src 'self'`, `style-src 'self'`, `script-src-attr 'none'`, `object-src 'none'`, `frame-ancestors 'none'`. Images may only come from `self`, `data:`, `blob:` (for the upload preview) and `https://tile.openstreetmap.org`. Leaflet is self-hosted in `public/vendor/leaflet`.
- **Authorization** is checked on the server for every write: spot owner or admin for spots, review author or admin for reviews, and admin for everything under `/api/admin/*`. Admins can't change their own role or ban themselves.
- **Uploads** are validated by their bytes, re-encoded and stripped of metadata, and stored **outside `public/`**. `GET /uploads/:filename` only serves names matching `^[a-f0-9]{32}\.webp$`, which blocks path traversal.
- **Validation** applies the same rules on the client (for UX) and the server (for security). JSON bodies are limited to 100 KB, and multipart uploads limit file size, field size and field count.
- **Rate limiting**: login allows 5 failed attempts per 15 minutes, registration 10 per hour, and the API as a whole 1000 requests per 15 minutes per IP.
- **Errors**: stack traces and database errors are logged on the server only. The client always gets a friendly JSON message.
- **Secrets** are only read from environment variables. `.env` is git-ignored, and there are no API keys anywhere.

## UX and accessibility

- Semantic `header`, `nav`, `main` and `aside` landmarks, a skip link, a visible focus outline on every control, and a logical tab order.
- Dialogs use native `<dialog>` as modals, keep focus inside while open, close with Esc and return focus when they close.
- Every input has a label, icon-only buttons have an `aria-label`, and photo alt text uses the spot title.
- A loading bar shows on every request, and in-flight buttons are disabled and show a spinner, which prevents double submits.
- Success and error toasts use `role="status"` and `aria-live`, and each form shows its errors inline.
- The map is keyboard-accessible (Leaflet keyboard panning and zoom, focusable pins). Locations can also be set without a mouse using **Use map center** or **Use my location**.
- Responsive layout: on desktop (1024px and up) the map is on the left with the list and detail on the right. Tablets get a stacked layout with a fixed-height map. On mobile (600px and down) a Map/List toggle switches views, dialogs are full screen and admin tables become cards, with no horizontal scrolling.

## Project structure

```
├── server.js            # app setup, helmet/CSP, sessions, rate limits, route mounting, error handler
├── db.js                # SQLite connection, schema, seed (tags + admin), session store
├── middleware/
│   ├── auth.js          # loadUser, requireAuth, requireAdmin, canModify
│   ├── csrf.js          # synchronizer-token CSRF protection
│   └── validate.js      # shared validation helpers
├── lib/
│   ├── photos.js        # multer → file-type → sharp pipeline, safe file serving
│   └── spots.js         # shared spot queries, Haversine, delete helper
├── routes/              # auth, users, spots (+ favorites), comments (reviews), admin
├── scripts/copy-leaflet.js  # `npm run vendor` re-copies Leaflet into public/vendor
├── uploads/             # uploaded photos (git-ignored, served through a route)
└── public/              # index.html, styles.css, app.js, vendor/leaflet
```

## API overview

| Method | Path | Access |
|---|---|---|
| GET | `/api/auth/me` | public: current user and CSRF token |
| POST | `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | public (rate-limited) |
| GET | `/api/users/:username` | public |
| PUT | `/api/users/me` | logged in |
| GET | `/api/spots?q=&tags=&sort=&lat=&lng=` | public |
| GET | `/api/spots/:id` | public |
| POST | `/api/spots` | logged in (multipart) |
| PUT/DELETE | `/api/spots/:id` | owner or admin |
| GET | `/api/spots/favorites` | logged in |
| PUT/DELETE | `/api/spots/:id/favorite` | logged in |
| POST | `/api/spots/:id/reviews` | logged in, not the owner |
| DELETE | `/api/reviews/:id` | author or admin |
| GET/PUT/DELETE | `/api/admin/...` | admin |

## Decisions and notes

- **Commits:** the spec asks for a commit after each build phase. I chose to publish the whole project as a single commit instead.
- **Tag filter** matches spots that have **any** of the selected tags, the more forgiving choice for discovery.
- **Reviews:** one per user per spot, and posting again updates your review. Owners can't rate their own spots.
- **Photos** are always re-encoded to WebP, which keeps transparency for PNGs and gives small files.
- **Usernames** are unique regardless of case (`Alice` and `alice` count as the same).
- **Banned users** are logged out on their next request. Their spots stay visible, and an admin can delete them if needed.
- **Console:** browsing is free of console errors. Chrome does log a red "Failed to load resource" line whenever the API correctly answers with a 4xx status (for example a wrong password, which gets 401). That's the browser reporting the status code, not a script error.

## Deployment (Render, Railway or Fly.io)

1. Create a web service from this repo, with build command `npm install` and start command `npm start`.
2. Attach a **persistent disk or volume** (for example mounted at `/var/data`) and set `DATA_DIR=/var/data`. Without one, the SQLite database and uploaded photos are wiped on every redeploy.
3. In the host's environment settings, set `NODE_ENV=production`, `SESSION_SECRET`, `ADMIN_USERNAME` and `ADMIN_PASSWORD`.
4. The app sets `trust proxy` in production so Secure cookies work behind the host's HTTPS proxy, and the CSP upgrades insecure requests.

A `render.yaml` blueprint is included that sets this up on Render (a paid instance, since persistent disks aren't available on the free tier).

## Testing checklist (verified)

- [x] Wrong password, then repeated attempts: the 6th is rejected with 429
- [x] Duplicate username gets 409; a 2-character username and a 7-character password are rejected on the client and server
- [x] A spot titled `<script>alert(1)</script>` shows as plain text everywhere
- [x] Searching `' OR 1=1 --` returns no results
- [x] A `.txt` file renamed to `.jpg` is rejected (415), and so is a file over 5 MB (413)
- [x] An uploaded photo with GPS EXIF has no EXIF or GPS data when downloaded
- [x] User A can't edit or delete User B's spot through the API (403)
- [x] A non-admin gets 403 from `/api/admin/*`
- [x] A banned user can't log in
- [x] Denying location permission shows a friendly message
- [x] An empty database shows empty states on the map, list, favorites and profile
- [x] The whole app works with only the keyboard
- [x] There is no horizontal scrolling at 375px, 768px or 1280px

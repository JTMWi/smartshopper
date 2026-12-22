# SmartShopper: price alerts for clothing

A small personal tracker. Dorina shares a product link from a shop app on her phone, sets the price she wants to pay (or the discount she wants), and gets a push notification when the shop reaches it. One container, SQLite inside, no accounts beyond a single password.

Shops that work in version 1: **Zalando, About You, De Bijenkorf**. Any other shop whose product page carries schema.org `Product` or `ProductGroup` data will usually work too. ASOS and Amazon are deliberately left out: their terms forbid automated reading.

## How it works

1. Share a product link to the app (Android share sheet once the app is installed to the home screen; iOS via a Shortcut that opens `https://<your-host>/add?url=` + the shared link; or paste the link in the form).
2. The server fetches the page, reads the schema.org data (price, stock and barcode per size) and shows a preview.
3. Pick a size and a target: a maximum price, a minimum discount against the price on the day you added it, or both.
4. Every day at `CHECK_HOUR` the server re-reads every watched page. When the chosen size is in stock and the target is met, it sends one alert (ntfy push and/or email) with a link straight back to the shop. The alert re-arms if the price goes back up.

### The same item in several shops

Open the card of a watched item and choose **Add another shop** (or share the other shop's link and pick "Another shop for: …" in the form). The app reads the other page for the same size and compares it with what you already watch:

- same barcode (GTIN) for that size: certain;
- otherwise brand, name and colour are compared (colour words in Dutch, French, German and English count as equal): likely, possible or unlikely, with the reasons listed.

Nothing is saved until you press **Yes, this is the same item**. After that every daily check reads every shop. Each shop alerts on its own when its price for your size is in stock and reaches your target price, or your discount measured against the price when you added the item, and the alert links to that shop. A failed check at one shop only shows on that shop. **A link that matches something you already track.** When you share or paste a link for a new item, the app compares it with your tracked items (same barcode, or brand, name and colour). If one fits, a box offers "Add as another shop" with one tap; you still confirm the comparison before anything is saved.

**Finding the item at the other shops.** In the same form the app offers:

- *About You, found for you.* About You's storefront API can be asked for a barcode. If the item you watch has a barcode (Zalando and About You both publish one per size), the same barcode at About You is shown as a certain match; otherwise look-alikes by brand and name are shown. Pick one with "Check this one", then confirm as above.
- *Search links* for Zalando, About You and De Bijenkorf, filled in with brand and model. Zalando and De Bijenkorf refuse automated search pages and De Bijenkorf publishes no barcode, so you open the search, find the item and share its link back.

About You product pages contain no product data in their HTML, so About You links are read through that same storefront API, both when you add them and in the daily check. The API is unofficial: if it ever stops answering, the item shows "check failed" for that shop only. About You turns away plain server requests (HTTP 403, seen 22 Dec 2026). With the in-app browser on (`IN_APP_BROWSER=true`, image `:browser`) the app then opens the same API address once in the server's Chrome; without it, About You links cannot be read and the message says so. Run `npm run probe-aboutyou -- <About You product link>` once on the server to see the sizes, barcodes and prices as the app reads them, and compare with the page. Zalando and De Bijenkorf are read from the server's own (home) connection; they answer 403 to datacenter addresses.

### Browse a shop inside the app (optional)

Shops do not allow their pages to be shown inside another site, so the app cannot embed them. With `IN_APP_BROWSER=true` the server runs a real Chrome instead and the app shows a live picture of it: tap the picture to click, swipe or use the arrows to scroll, type through the field under it. **Use this page** puts the product on screen into the normal form, where it is tracked as a new item or, if it matches one you already track, added to it as another shop.

With the browser on, the **Search About You**, **Search Zalando** and **Search De Bijenkorf** buttons under "Add another shop" open that shop's search here instead of in a new tab. Open the right product and tap **Import into: …**: the link goes straight to that item, with the usual comparison and your confirmation before anything is added.

- It is an ordinary Chrome from your home connection with a normal Chrome name and Belgian language settings, steered one action at a time by you. It does not fake a fingerprint, script mouse movement or solve CAPTCHAs; if a shop shows a CAPTCHA you solve it in the picture. A shop may still refuse it, in which case use the share link.
- It only opens Zalando, About You, De Bijenkorf, ASOS and Amazon, and nothing in it can load from a private network address, so it cannot reach your home network. ASOS and Amazon are there for browsing; their terms forbid automated reading, so think twice before tracking their items daily.
- It needs the image with Chrome: `ghcr.io/jtmwi/smartshopper:browser` (about 1.5 GB larger) and `shm_size: 1gb` in the compose file. One browser per signed-in user, closed after five minutes without use.
- Intended for personal use. If the app is ever shared with other people, replace this with another solution first.

### iPhone

- **Share from a shop app:** iPhone Safari cannot receive shared links, so a one-time Shortcut does it. The steps are in the app at `/shortcut`. The **Paste link** button is the fallback.
- **Alerts:** add SmartShopper to the Home Screen, open it from there and tap **Turn on alerts**. No ntfy app needed, although ntfy and email keep working.

### More than one user (prepared, not offered)

Items, sessions, alert channels and push subscriptions belong to a user, and the daily check reads each product once however many users watch it. There is still one user and one password; there is no sign-up. Get legal advice before sharing the app beyond personal use.

## Install on the server

```bash
git clone https://github.com/JTMWi/smartshopper.git
cd smartshopper
cp .env.example .env
nano .env                 # APP_PASSWORD, NTFY_URL; later COOKIE_SECURE=true and TRUSTED_PROXY_HOPS=1
docker compose up -d --build
docker compose logs -f    # "SmartShopper listening on :3000. Alerts via: ntfy"
```

The app listens on `127.0.0.1:3000` only. Point a Pangolin resource at that port, then set `COOKIE_SECURE=true` and `TRUSTED_PROXY_HOPS=1` in `.env` and run `docker compose up -d` again. Data lives in the `smartshopper-data` volume (`/data/tracker.sqlite` inside the container).

To update: `git pull && docker compose up -d --build`. To use the image CI publishes instead of building, swap `build: .` for the `image:` line in `docker-compose.yml` (private packages need `docker login ghcr.io` first).

On the phone: open the app's address in Chrome and choose "Add to home screen"; after that, Android lists SmartShopper in the share sheet of every shop app. On iPhone add it to the home screen too and create a Shortcut that opens `https://<your-host>/add?url=` followed by the shared link.

Without Docker: `npm ci && npm start` (Node 24; Node 22.13+ works too).

### Alerts

- **ntfy** (recommended for the phone): install the ntfy app, subscribe to a private topic such as `https://ntfy.sh/dorina-<random>`, and set `NTFY_URL` to that URL. With a self-hosted ntfy that needs auth, set `NTFY_TOKEN`.
- **Email**: set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `ALERT_EMAIL_TO`.

`npm run check-now` runs one check of every item from the command line.

## Development

```bash
npm ci
npm run check      # syntax
npm test           # unit and API tests (stand-in shop and ntfy servers, in-memory SQLite)
npm run test:ui    # Playwright: phone, phone dark mode and desktop, plus an axe-core accessibility scan
```

Layout: `server.js` (HTTP, auth, routes), `lib/schema-product.js` (page data to one shape), `lib/alert-rules.js` (the only place that decides on an alert; the browser loads it too), `lib/checker.js` (daily run), `lib/notify.js`, `lib/db.js`, `public/` (the phone-first page).

## Limits

- Discount is measured against the price on the day the item was added, because shops do not publish the old price in their structured data.
- Other shops are added by link, not found automatically. The other shop must use the same currency, and its size label must match (for example 36 at both) or you give the size it uses.
- If a shop changes its page or blocks the request, the item shows "check failed" with the reason, and the daily run carries on with the rest.

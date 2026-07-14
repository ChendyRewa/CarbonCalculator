# Carbon Calculator

Estimate how much CO2 a website produces per pageview, built on the open
**Sustainable Web Design model (v4)** published by the Green Web Foundation,
via the official [`@tgwf/co2`](https://www.npmjs.com/package/@tgwf/co2)
reference implementation.

## How it works

1. The server loads the target URL in a real headless Chrome (Puppeteer) and
   measures the actual bytes transferred over the network for every request
   (HTML, CSS, JS, images, fonts, XHR).
2. It checks the Green Web Foundation's public Green Check API to see if the
   site is on certified green/renewable hosting.
3. It runs the bytes + green flag through the SWD v4 model to get grams of
   CO2, a letter grade (A+–F), and a segment breakdown (data centre /
   network / device).
4. It also computes a "per visit" figure that accounts for a realistic mix
   of first-time and returning (partially cached) visitors, and projects an
   annual footprint (plus illustrative real-world equivalents like trees,
   cups of tea, phone charges, EV kilometres, and CO2 bubble volume) based
   on an expected monthly pageview count.

## Tech stack

- **Backend:** Node.js + [Express](https://expressjs.com/) (`server.js`),
  with the estimation engine in [`src/calculator.js`](src/calculator.js).
- **Page measurement:** [Puppeteer](https://pptr.dev/) (headless Chrome) via
  the Chrome DevTools Protocol, to capture real network transfer sizes.
- **Emissions model:** [`@tgwf/co2`](https://www.npmjs.com/package/@tgwf/co2)
  (Sustainable Web Design model v4) from the Green Web Foundation.
- **Green hosting check:** Green Web Foundation's public Green Check API.
- **Frontend:** static HTML/CSS/vanilla JS (`public/`) served by Express.

## Project structure

```
server.js          Express app: routes, throttling, error handling
src/calculator.js   Estimation engine: measurement, CO2 model, recommendations
public/             Static frontend (index.html, script.js, style.css)
```

## Run it

```bash
npm install
npm start        # or: npm run dev (auto-restart on change)
```

Then open http://localhost:3000 and enter a URL.

## API

### `GET /api/analyze?url=<url>&monthlyVisits=<n>`

Analyzes a page and returns a JSON report: page weight/requests, green
hosting status, CO2 per load and per visit (with a data centre / network /
device breakdown), an A+–F rating with percentile, tailored
recommendations, and a projected annual footprint (with real-world
equivalents). `monthlyVisits` is optional (defaults to 10000) and only
affects the annual projection. Errors return `{ "error": "..." }` with a
4xx/5xx status. At most 3 analyses run concurrently; extra requests get a
429.

### `GET /health`

Returns `{ "ok": true }`.

## Notes

- First install downloads a bundled Chromium via Puppeteer (~200MB).
- Requests to localhost/private IPs are blocked server-side (SSRF guard).
- This is an independent implementation for educational purposes. It is not
  affiliated with or endorsed by the Green Web Foundation — it just uses
  their open model/library.

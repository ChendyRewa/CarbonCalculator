"use strict";

/**
 * Core carbon-estimation engine.
 *
 * Methodology:
 *  1. Load the page in a real browser and measure the total bytes transferred
 *     over the wire (HTML + CSS + JS + images + fonts + XHR, exactly like a
 *     real visitor's browser would download).
 *  2. Check whether the site is served by a host running on renewable /
 *     green energy, via the Green Web Foundation's public Green Check API.
 *  3. Run the bytes + green flag through the official "Sustainable Web
 *     Design" model v4, via the @tgwf/co2 reference implementation, to get
 *     grams of CO2.
 */

const puppeteer = require("puppeteer");
const { co2, hosting } = require("@tgwf/co2");

// Same visitor-mix constants used by the SWD model docs:
// https://sustainablewebdesign.org/estimating-digital-emissions/
const VISIT_OPTIONS = {
  firstVisitPercentage: 0.75, // 75% of visits are a fresh, uncached load
  returnVisitPercentage: 0.25, // 25% are a returning visitor
  dataReloadRatio: 0.02, // returning visitors re-download ~2% of the page (cache)
};

// SWDMv4 percentile bands (from @tgwf/co2): grams-of-CO2 thresholds at which
// a given percentage of tested pages fall at or below that figure. e.g. 5% of
// pages emit <= 0.04g per load. We use these as anchor points to estimate a
// continuous "this page is dirtier than X% of pages tested" percentile.
const PERCENTILE_POINTS = [
  { grams: 0, percentileRank: 0 },
  { grams: 0.04, percentileRank: 5 },
  { grams: 0.079, percentileRank: 10 },
  { grams: 0.145, percentileRank: 20 },
  { grams: 0.209, percentileRank: 30 },
  { grams: 0.278, percentileRank: 40 },
  { grams: 0.359, percentileRank: 50 },
];
// Beyond the 50th-percentile breakpoint the real-world distribution has a
// long, heavy tail (a small number of very heavy pages drag the tail out a
// long way), so percentile rank keeps climbing quickly rather than linearly.
// This decay rate is calibrated so ~0.432g (a real F-rated page) lands at
// ~69% — matching a known real-world reference point — and asymptotes toward
// (but never quite reaches) the 99th percentile for very heavy pages.
const TAIL_DECAY_RATE = 6.71;
const TAIL_MAX_PERCENTILE = 99;

/** Estimate what % of tested web pages this page is dirtier than (0-100). */
function estimateDirtierThanPercent(grams) {
  if (grams <= 0) return 0;
  const last = PERCENTILE_POINTS[PERCENTILE_POINTS.length - 1];
  if (grams <= last.grams) {
    for (let i = 1; i < PERCENTILE_POINTS.length; i++) {
      const prev = PERCENTILE_POINTS[i - 1];
      const cur = PERCENTILE_POINTS[i];
      if (grams <= cur.grams) {
        const ratio = (grams - prev.grams) / (cur.grams - prev.grams);
        return prev.percentileRank + ratio * (cur.percentileRank - prev.percentileRank);
      }
    }
  }
  const diff = grams - last.grams;
  const span = TAIL_MAX_PERCENTILE - last.percentileRank;
  return last.percentileRank + span * (1 - Math.exp(-diff * TAIL_DECAY_RATE));
}

// Rough, clearly-labelled real-world equivalents used for the "negative
// impact" comparison stats. All derived from the model's own global grid
// intensity (494 gCO2/kWh) so they stay internally consistent with the
// headline CO2 figure, rather than being independently sourced numbers.
const GLOBAL_GRID_INTENSITY = 494; // gCO2/kWh, same constant the SWD v4 model uses
const KETTLE_KWH_PER_CUP = 0.03; // ~30Wh to boil water for one cup of tea
const PHONE_KWH_PER_CHARGE = 0.013; // ~13Wh for a full smartphone charge
const EV_KWH_PER_KM = 0.18; // ~180Wh/km, typical electric car consumption
const ML_PER_BUBBLE = 10; // illustrative bubble size for the CO2-volume visual
const CO2_ML_PER_GRAM = 509; // ideal gas molar volume: 22.4L / 44g CO2 * 1000

// `results: "segment"` and `rating: true` must be set on the constructor —
// the CO2 wrapper class's perByte()/perVisit() methods ignore extra args
// passed at call time, they only read these instance flags.
const co2Emission = new co2({ model: "swd", version: 4, results: "segment", rating: true });

/** Reject requests aimed at internal/private infrastructure (SSRF guard). */
function assertPublicHttpUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new HttpError(400, "That doesn't look like a valid URL.");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new HttpError(400, "Only http:// and https:// URLs are supported.");
  }

  const host = url.hostname.toLowerCase();
  const privatePatterns = [
    /^localhost$/,
    /^127\./,
    /^0\.0\.0\.0$/,
    /^10\./,
    /^169\.254\./,
    /^192\.168\./,
    /^172\.(1[6-9]|2\d|3[0-1])\./,
    /^::1$/,
    /^\[::1\]$/,
  ];
  if (privatePatterns.some((re) => re.test(host))) {
    throw new HttpError(400, "URLs pointing at local/private addresses aren't allowed.");
  }

  return url;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Load a page with a real browser and measure real transferred bytes. */
async function measurePage(url) {
  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (compatible; CarbonCalculatorBot/1.0; +https://example.local)"
    );
    await page.setViewport({ width: 1366, height: 900 });

    const client = await page.target().createCDPSession();
    await client.send("Network.enable");

    let totalBytes = 0;
    let requestCount = 0;
    const seen = new Set();

    client.on("Network.responseReceived", (event) => {
      requestCount += 1;
      seen.add(event.requestId);
    });
    client.on("Network.loadingFinished", (event) => {
      totalBytes += event.encodedDataLength || 0;
    });

    let response;
    try {
      response = await page.goto(url.toString(), {
        waitUntil: "networkidle2",
        timeout: 45000,
      });
    } catch (err) {
      throw new HttpError(
        502,
        `Couldn't load that page (${err.message.split("\n")[0]}). Check the URL and try again.`
      );
    }

    if (!response) {
      throw new HttpError(502, "The page didn't return a response.");
    }

    const title = await page.title().catch(() => "");
    const statusCode = response.status();

    return { totalBytes, requestCount, title, statusCode };
  } finally {
    await browser.close();
  }
}

/** Ask the Green Web Foundation whether this domain runs on green hosting. */
async function checkGreenHosting(hostname) {
  try {
    const result = await Promise.race([
      hosting.check(hostname, "carbon-calculator-clone"),
      new Promise((resolve) => setTimeout(() => resolve(false), 8000)),
    ]);
    return Boolean(result);
  } catch {
    return false;
  }
}

/**
 * Turn the measured stats into a tailored, actionable checklist of what to
 * fix to reduce this specific page's carbon footprint, ordered roughly by
 * impact (hosting first, since it's usually the single biggest lever).
 */
function generateRecommendations({ green, greenHostingSavingsPercent, bytes, requestCount, breakdown }) {
  const recs = [];
  const mb = bytes / 1024 / 1024;
  const totalCO2 = breakdown.dataCenter + breakdown.network + breakdown.device;
  const deviceShare = totalCO2 > 0 ? breakdown.device / totalCO2 : 0;

  if (green) {
    recs.push({
      id: "hosting",
      status: "good",
      title: "Already on green hosting",
      detail:
        "This site runs on renewable/verified green energy — usually the single biggest lever, and it's already pulled.",
    });
  } else {
    const savings =
      greenHostingSavingsPercent != null
        ? ` Switching could cut roughly ${greenHostingSavingsPercent.toFixed(0)}% off this page's emissions.`
        : "";
    recs.push({
      id: "hosting",
      status: "warning",
      title: "Move to a green web host",
      detail: `This site isn't on certified renewable hosting.${savings} Check thegreenwebfoundation.org/green-web-check to see if your current host is listed, or migrate to one that is.`,
    });
  }

  if (mb < 0.5) {
    recs.push({
      id: "weight",
      status: "good",
      title: "Lightweight page",
      detail: `At ${mb.toFixed(2)}MB, this page is well under the ~2MB global average page weight. Keep an eye on this as you add features.`,
    });
  } else if (mb < 2) {
    recs.push({
      id: "weight",
      status: "warning",
      title: "Trim the page weight",
      detail: `This page is ${mb.toFixed(2)}MB. Compress and lazy-load images, serve modern formats (WebP/AVIF), and minify CSS/JS to bring it down further.`,
    });
  } else {
    recs.push({
      id: "weight",
      status: "warning",
      title: "This page is heavy — biggest opportunity here",
      detail: `At ${mb.toFixed(2)}MB, this page is well above the ~2MB global average. Audit large images and video, remove unused fonts/libraries, and consider code-splitting or a lighter design.`,
    });
  }

  if (requestCount <= 50) {
    recs.push({
      id: "requests",
      status: "good",
      title: "Few network requests",
      detail: `${requestCount} requests is lean — fewer round trips means less network and device energy spent per visit.`,
    });
  } else {
    recs.push({
      id: "requests",
      status: "warning",
      title: "Reduce the number of requests",
      detail: `${requestCount} separate requests were made to load this page. Bundle assets, sprite/inline small icons, and audit third-party scripts (ads, trackers, widgets, embeds) — each one adds its own download and execution cost.`,
    });
  }

  if (deviceShare > 0.5) {
    recs.push({
      id: "device",
      status: "warning",
      title: "Cut down on JavaScript / rendering work",
      detail: `${(deviceShare * 100).toFixed(0)}% of this page's emissions come from the visitor's device (CPU, decoding, rendering). Defer non-critical JS, avoid heavy client-side frameworks for simple pages, and remove unused analytics/ad scripts.`,
    });
  } else {
    recs.push({
      id: "device",
      status: "good",
      title: "Device load looks reasonable",
      detail: `Only ${(deviceShare * 100).toFixed(0)}% of this page's emissions come from device-side processing.`,
    });
  }

  return recs;
}

function describeRating(dirtierThanPercent) {
  const cleanerThanPercent = 100 - dirtierThanPercent;
  if (dirtierThanPercent < 50) {
    return `This is cleaner than ${cleanerThanPercent.toFixed(0)}% of web pages globally.`;
  }
  return `This is dirtier than ${dirtierThanPercent.toFixed(0)}% of web pages globally.`;
}

/**
 * Analyze a URL end-to-end and return a structured carbon report.
 * @param {string} rawUrl
 * @param {number} monthlyVisits used only for the annual-footprint projection
 */
async function analyzeUrl(rawUrl, monthlyVisits = 10000) {
  const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
  const url = assertPublicHttpUrl(normalized);

  const [{ totalBytes, requestCount, title, statusCode }, green] = await Promise.all([
    measurePage(url),
    checkGreenHosting(url.hostname),
  ]);

  if (totalBytes < 1) {
    throw new HttpError(502, "No data was transferred while loading that page.");
  }

  // Headline number: grams of CO2 for a single, uncached page load.
  const perLoad = co2Emission.perByte(totalBytes, green);

  // A more realistic per-visit figure that accounts for the mix of first-time
  // vs. returning (partially cached) visitors, as described in the SWD model.
  const perVisit = co2Emission.perVisitTrace(totalBytes, green, VISIT_OPTIONS).co2;

  const annualGrams = perVisit.total * monthlyVisits * 12;
  const annualKg = annualGrams / 1000;

  const dirtierThanPercent = estimateDirtierThanPercent(perLoad.total);

  // What this page would emit if it were on certified green hosting instead
  // (green hosting removes the operational, but not embodied, data-centre
  // emissions) — used for the "negative impact of your hosting choice" line.
  let greenHostingSavingsPercent = null;
  if (!green) {
    const hypotheticalGreen = co2Emission.perByte(totalBytes, true);
    greenHostingSavingsPercent =
      ((perLoad.total - hypotheticalGreen.total) / perLoad.total) * 100;
  }

  const breakdown = {
    dataCenter: perLoad.dataCenterCO2e,
    network: perLoad.networkCO2e,
    device: perLoad.consumerDeviceCO2e,
  };

  const recommendations = generateRecommendations({
    green,
    greenHostingSavingsPercent,
    bytes: totalBytes,
    requestCount,
    breakdown,
  });

  return {
    url: url.toString(),
    hostname: url.hostname,
    title,
    statusCode,
    pageWeight: {
      bytes: totalBytes,
      kb: totalBytes / 1024,
      mb: totalBytes / 1024 / 1024,
      requests: requestCount,
    },
    green,
    greenHostingSavingsPercent,
    rating: {
      grade: perLoad.rating,
      dirtierThanPercent,
      description: describeRating(dirtierThanPercent),
    },
    co2: {
      perLoadGrams: perLoad.total,
      perVisitGrams: perVisit.total,
      breakdown,
    },
    recommendations,
    annual: {
      monthlyVisits,
      totalKg: annualKg,
      // rough, clearly-labelled real-world equivalents illustrating the
      // negative impact of the emissions, all derived from the same global
      // grid intensity constant the core model uses
      treesNeeded: annualKg / 21, // ~21kg CO2 absorbed per mature tree per year
      cupsOfTea: annualGrams / (KETTLE_KWH_PER_CUP * GLOBAL_GRID_INTENSITY),
      smartphoneCharges: annualGrams / (PHONE_KWH_PER_CHARGE * GLOBAL_GRID_INTENSITY),
      evKm: annualGrams / (GLOBAL_GRID_INTENSITY * EV_KWH_PER_KM),
      bubbles: (annualGrams * CO2_ML_PER_GRAM) / ML_PER_BUBBLE,
    },
    model: {
      name: "Sustainable Web Design v4",
      reference: "https://sustainablewebdesign.org/estimating-digital-emissions/",
    },
  };
}

module.exports = { analyzeUrl, HttpError };

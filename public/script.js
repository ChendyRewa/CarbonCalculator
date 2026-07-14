const form = document.getElementById("analyze-form");
const urlInput = document.getElementById("url-input");
const submitBtn = document.getElementById("submit-btn");

const loadingEl = document.getElementById("loading");
const errorEl = document.getElementById("error");
const errorMsgEl = document.getElementById("error-msg");
const resultsEl = document.getElementById("results");

const monthlyVisitsInput = document.getElementById("monthly-visits");

let lastReport = null;

function showState(state) {
  loadingEl.classList.toggle("hidden", state !== "loading");
  errorEl.classList.toggle("hidden", state !== "error");
  resultsEl.classList.toggle("hidden", state !== "results");
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes.toFixed(0)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

// Always returns a number formatted in grams (no unit) so it's safe to
// append a "g" suffix in the markup regardless of magnitude.
function formatGrams(g) {
  if (g === 0) return "0";
  if (g < 0.001) return g.toFixed(6);
  if (g < 1) return g.toFixed(4);
  if (g < 10) return g.toFixed(2);
  return g.toFixed(1);
}

const SEGMENT_COLORS = {
  dataCenter: "#0b6e4f",
  network: "#12a86b",
  device: "#8bd6ae",
};
const SEGMENT_LABELS = {
  dataCenter: "Data centre",
  network: "Network",
  device: "Device",
};

function renderBreakdown(breakdown) {
  const bar = document.getElementById("breakdown-bar");
  const legend = document.getElementById("breakdown-legend");
  bar.innerHTML = "";
  legend.innerHTML = "";

  const total = Object.values(breakdown).reduce((a, b) => a + b, 0) || 1;

  Object.entries(breakdown).forEach(([key, value]) => {
    const pct = (value / total) * 100;
    const seg = document.createElement("div");
    seg.className = "bar-segment";
    seg.style.width = `${pct}%`;
    seg.style.background = SEGMENT_COLORS[key];
    bar.appendChild(seg);

    const legendItem = document.createElement("div");
    legendItem.innerHTML = `<span class="dot" style="background:${SEGMENT_COLORS[key]}"></span>${SEGMENT_LABELS[key]} (${pct.toFixed(0)}%)`;
    legend.appendChild(legendItem);
  });
}

// Same illustrative-equivalent constants used server-side, kept in sync so
// the slider (monthly visits) can recompute instantly without a round-trip.
const GLOBAL_GRID_INTENSITY = 494; // gCO2/kWh
const KETTLE_KWH_PER_CUP = 0.03;
const PHONE_KWH_PER_CHARGE = 0.013;
const EV_KWH_PER_KM = 0.18;
const ML_PER_BUBBLE = 10;
const CO2_ML_PER_GRAM = 509;

function renderAnnual(report, monthlyVisits) {
  const perVisitGrams = report.co2.perVisitGrams;
  const annualGrams = perVisitGrams * monthlyVisits * 12;
  const annualKg = annualGrams / 1000;

  document.getElementById("annual-kg").textContent = annualKg.toFixed(1);
  document.getElementById("annual-trees").textContent = (annualKg / 21).toFixed(2);
  document.getElementById("annual-tea").textContent = Math.round(
    annualGrams / (KETTLE_KWH_PER_CUP * GLOBAL_GRID_INTENSITY)
  );
  document.getElementById("annual-phone").textContent = Math.round(
    annualGrams / (PHONE_KWH_PER_CHARGE * GLOBAL_GRID_INTENSITY)
  );
  document.getElementById("annual-ev").textContent = Math.round(
    annualGrams / (GLOBAL_GRID_INTENSITY * EV_KWH_PER_KM)
  );
  document.getElementById("annual-bubbles").textContent = Math.round(
    (annualGrams * CO2_ML_PER_GRAM) / ML_PER_BUBBLE
  ).toLocaleString();
}

const STATUS_ICON = { good: "✓", warning: "!" };

function renderRecommendations(recommendations) {
  const list = document.getElementById("recommendations-list");
  list.innerHTML = "";

  (recommendations || []).forEach((rec) => {
    const li = document.createElement("li");
    li.className = `checklist-item status-${rec.status}`;

    const icon = document.createElement("span");
    icon.className = "checklist-icon";
    icon.textContent = STATUS_ICON[rec.status] || "•";

    const text = document.createElement("span");
    text.className = "checklist-text";
    const strong = document.createElement("strong");
    strong.textContent = rec.title;
    const span = document.createElement("span");
    span.textContent = rec.detail;
    text.appendChild(strong);
    text.appendChild(span);

    li.appendChild(icon);
    li.appendChild(text);
    list.appendChild(li);
  });
}

function renderRatingSlider(dirtierThanPercent, grade) {
  const marker = document.getElementById("rating-marker");
  const label = document.getElementById("rating-marker-label");
  const clamped = Math.max(0, Math.min(100, dirtierThanPercent));
  marker.style.left = `${clamped}%`;
  label.textContent = grade;
}

function renderReport(report) {
  lastReport = report;

  document.getElementById("grade-badge").textContent = report.rating.grade;
  document.getElementById("grade-badge").dataset.grade = report.rating.grade.replace("+", "");
  document.getElementById("grams-value").innerHTML =
    `${formatGrams(report.co2.perLoadGrams)}<span>g</span>`;
  document.getElementById("rating-desc").textContent = report.rating.description;
  renderRatingSlider(report.rating.dirtierThanPercent, report.rating.grade);

  const hostingBanner = document.getElementById("hosting-banner");
  const hostingIcon = document.getElementById("hosting-icon");
  const hostingText = document.getElementById("hosting-text");
  const hostingSavings = document.getElementById("hosting-savings");
  if (report.green) {
    hostingBanner.classList.remove("grey");
    hostingIcon.textContent = "🌱";
    hostingText.textContent = `${report.hostname} runs on green hosting (renewable energy).`;
    hostingSavings.classList.add("hidden");
  } else {
    hostingBanner.classList.add("grey");
    hostingIcon.textContent = "⚡";
    hostingText.textContent = `${report.hostname} doesn't appear to use certified green hosting.`;
    if (report.greenHostingSavingsPercent != null) {
      hostingSavings.textContent = `If this site used green hosting, it would emit ~${report.greenHostingSavingsPercent.toFixed(0)}% less CO2 per pageview.`;
      hostingSavings.classList.remove("hidden");
    } else {
      hostingSavings.classList.add("hidden");
    }
  }

  document.getElementById("stat-weight").textContent = formatBytes(report.pageWeight.bytes);
  document.getElementById("stat-requests").textContent = report.pageWeight.requests;
  document.getElementById("stat-per-load").textContent = `${formatGrams(report.co2.perLoadGrams)} g CO2`;
  document.getElementById("stat-per-visit").textContent = `${formatGrams(report.co2.perVisitGrams)} g CO2`;

  renderBreakdown(report.co2.breakdown);
  renderRecommendations(report.recommendations);
  renderAnnual(report, Number(monthlyVisitsInput.value) || 10000);

  showState("results");
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const rawUrl = urlInput.value.trim();
  if (!rawUrl) return;

  submitBtn.disabled = true;
  showState("loading");

  try {
    const res = await fetch(`/api/analyze?url=${encodeURIComponent(rawUrl)}`);
    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.error || "Something went wrong.");
    }

    renderReport(data);
  } catch (err) {
    errorMsgEl.textContent = err.message;
    showState("error");
  } finally {
    submitBtn.disabled = false;
  }
});

monthlyVisitsInput.addEventListener("input", () => {
  if (lastReport) {
    renderAnnual(lastReport, Number(monthlyVisitsInput.value) || 10000);
  }
});

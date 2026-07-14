"use strict";

const path = require("path");
const express = require("express");
const cors = require("cors");
const { analyzeUrl, HttpError } = require("./src/calculator");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// simple in-memory throttle so one browser tab can't fire off a pile of
// concurrent headless-Chrome runs
let activeJobs = 0;
const MAX_CONCURRENT_JOBS = 3;

app.get("/api/analyze", async (req, res) => {
  const { url, monthlyVisits } = req.query;

  if (!url || typeof url !== "string") {
    return res.status(400).json({ error: "Please provide a ?url= to analyze." });
  }

  if (activeJobs >= MAX_CONCURRENT_JOBS) {
    return res.status(429).json({ error: "Busy right now — please try again in a few seconds." });
  }

  const visits = Number(monthlyVisits) > 0 ? Number(monthlyVisits) : 10000;

  activeJobs += 1;
  try {
    const report = await analyzeUrl(url, visits);
    res.json(report);
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
    } else {
      console.error(err);
      res.status(500).json({ error: "Something went wrong while analyzing that page." });
    }
  } finally {
    activeJobs -= 1;
  }
});

app.get("/health", (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`Carbon calculator running at http://localhost:${PORT}`);
});

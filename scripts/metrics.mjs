#!/usr/bin/env node
// Holt täglich die Kennzahlen jedes Dashboards (Börse über Yahoo Finance, Zinsen und Preise über die EZB, Fußball über OpenLigaDB)
// und schreibt sie nach <dashboard>/data/metrics.json. Für KI-Dashboards zusätzlich arXiv und Hugging Face.
// Ohne Abhängigkeiten und ohne Schlüssel. Fällt eine Quelle aus, bleibt der alte Wert stehen.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchLameiro } from "./lameiro.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const UA = { "user-agent": "Mozilla/5.0 (News-Dashboards; +https://jamhivemind.github.io/news/)" };
const load = (f, d) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };

async function get(url, type = "json") {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return type === "json" ? res.json() : res.text();
}
async function attempt(name, fn) {
  try { return await fn(); } catch (e) { console.log(`  ${name} übersprungen: ${e.message}`); return undefined; }
}

// Schlusskurse der letzten 3 Monate
async function stock(sym) {
  const j = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=3mo&interval=1d`);
  const r = j.chart.result[0], close = r.indicators.quote[0].close;
  return r.timestamp
    .map((t, i) => [new Date(t * 1000).toISOString().slice(0, 10), close[i]])
    .filter(([, c]) => typeof c === "number")
    .map(([d, c]) => [d, Math.round(c * 100) / 100]);
}

// EZB-Datenportal: Reihe als [[JJJJ-MM, Wert]], Tageswerte auf den letzten Wert im Monat verdichtet
async function ecb(key) {
  const [flow, ...rest] = key.split(".");
  const start = new Date(Date.now() - 3 * 365 * 864e5).toISOString().slice(0, 7);
  const csv = await get(`https://data-api.ecb.europa.eu/service/data/${flow}/${rest.join(".")}?format=csvdata&detail=dataonly&startPeriod=${start}`, "text");
  const [head, ...rows] = csv.trim().split(/\r?\n/);
  const cols = head.split(","), ti = cols.indexOf("TIME_PERIOD"), vi = cols.indexOf("OBS_VALUE");
  const byMonth = new Map();
  for (const r of rows) {
    const c = r.split(","), v = Number(c[vi]);
    if (c[ti] && !Number.isNaN(v)) byMonth.set(c[ti].slice(0, 7), Math.round(v * 1000) / 1000);
  }
  if (!byMonth.size) throw new Error("keine Werte");
  return [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b));
}

// Fußball über OpenLigaDB (frei, ohne Schlüssel): Spiele des Vereins und Tabelle
async function football(f) {
  const all = await get(`https://api.openligadb.de/getmatchdata/${f.league}/${f.season}`);
  const end = m => (m.matchResults || []).find(r => r.resultTypeID === 2) || null;
  const matches = all.filter(m => m.team1.teamId === f.teamId || m.team2.teamId === f.teamId).map(m => ({
    day: m.group.groupOrderID, utc: m.matchDateTimeUTC, done: !!m.matchIsFinished,
    home: m.team1.teamName, homeShort: m.team1.shortName, homeId: m.team1.teamId,
    away: m.team2.teamName, awayShort: m.team2.shortName, awayId: m.team2.teamId,
    g1: end(m)?.pointsTeam1 ?? null, g2: end(m)?.pointsTeam2 ?? null,
    stadium: m.location?.locationStadium || null,
  })).sort((a, b) => a.utc.localeCompare(b.utc));
  if (!matches.length) throw new Error("keine Spiele");
  const tab = await get(`https://api.openligadb.de/getbltable/${f.league}/${f.season}`);
  const table = tab.map((t, i) => ({ pos: i + 1, id: t.teamInfoId, team: t.teamName, short: t.shortName,
    pts: t.points, sp: t.matches, w: t.won, d: t.draw, l: t.lost, g: t.goals, o: t.opponentGoals, diff: t.goalDiff }));
  // Punkteverlauf aller Vereine: { teamId: [[Spieltag, Punkte gesamt], …] } für den Vergleich mit der Spitze
  const progress = {};
  for (const m of all.filter(m => m.matchIsFinished && end(m)).sort((a, b) => a.group.groupOrderID - b.group.groupOrderID)) {
    const r = end(m), day = m.group.groupOrderID;
    for (const [id, own, opp] of [[m.team1.teamId, r.pointsTeam1, r.pointsTeam2], [m.team2.teamId, r.pointsTeam2, r.pointsTeam1]]) {
      const list = (progress[id] ??= []), before = list.at(-1)?.[1] ?? 0;
      list.push([day, before + (own > opp ? 3 : own === opp ? 1 : 0)]);
    }
  }
  return { matches, table, progress, fetched: new Date().toISOString() };
}

// Neue Einreichungen auf arXiv in KI-Kategorien, laut Tagesliste: { day, "cs.AI": n, … }
async function arxiv(cats) {
  const out = {};
  let day = null;
  for (const cat of cats) {
    const html = await get(`https://arxiv.org/list/${cat}/new`, "text");
    const n = html.match(/New submissions \(showing \d+ of (\d+) entries\)/);
    const d = html.match(/new listings for \w+, (\d{1,2} \w+ \d{4})/);
    if (!n || !d) throw new Error(`Format ${cat} unbekannt`);
    out[cat] = Number(n[1]);
    day = new Date(`${d[1]} 12:00 UTC`).toISOString().slice(0, 10);
  }
  return { day, counts: out };
}

// Meistbeachtete offene Modelle auf Hugging Face gerade
async function hf() {
  const j = await get("https://huggingface.co/api/models?sort=trendingScore&direction=-1&limit=6");
  return j.map(m => ({ id: m.id, likes: m.likes, downloads: m.downloads, task: m.pipeline_tag || "" }));
}

// Starke Erdbeben der letzten 7 Tage (USGS), ab Magnitude minMag
async function usgs(minMag) {
  const j = await get("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson");
  return j.features.filter(f => f.properties.mag >= minMag)
    .map(f => ({ mag: f.properties.mag, place: f.properties.place, time: new Date(f.properties.time).toISOString(),
      lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], url: f.properties.url }))
    .sort((a, b) => b.mag - a.mag).slice(0, 12);
}

// Laufende Katastrophen (GDACS, UN/EU): orange und rot, in den letzten 14 Tagen aktiv. Dürren nur bei Rot.
const GDACS_TYPES = { EQ: "Erdbeben", TC: "Wirbelsturm", FL: "Überschwemmung", VO: "Vulkan", WF: "Waldbrand", DR: "Dürre" };
async function gdacs() {
  const j = await get("https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?alertlevel=Orange;Red&eventlist=EQ;TC;FL;VO;WF;DR");
  const since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  return j.features.map(f => ({ p: f.properties, c: f.geometry.coordinates }))
    .filter(({ p }) => (p.todate || "").slice(0, 10) >= since && (p.eventtype !== "DR" || p.alertlevel === "Red"))
    .map(({ p, c }) => ({ type: p.eventtype, art: GDACS_TYPES[p.eventtype] || p.eventtype, level: p.alertlevel,
      name: p.name, country: (p.country || "").split(",").slice(0, 3).join(",").trim(),
      from: (p.fromdate || "").slice(0, 10), to: (p.todate || "").slice(0, 10), lon: c[0], lat: c[1], url: p.url?.report || "" }))
    .sort((a, b) => (a.level === b.level ? b.to.localeCompare(a.to) : a.level === "Red" ? -1 : 1)).slice(0, 12);
}

const dashboards = readdirSync(ROOT, { withFileTypes: true })
  .filter(d => d.isDirectory() && existsSync(join(ROOT, d.name, "config.json")))
  .map(d => d.name);

for (const name of dashboards) {
  const cfg = load(join(ROOT, name, "config.json"), {});
  const file = join(ROOT, name, "data", "metrics.json");
  const m = load(file, {});
  console.log(`${name}:`);
  for (const [sym] of Object.entries(cfg.metrics?.stocks || {})) {
    const v = await attempt(`Aktie ${sym}`, () => stock(sym));
    if (v) (m.stocks ??= {})[sym] = v;
  }
  for (const s of cfg.metrics?.ecb || []) {
    const v = await attempt(`EZB ${s.key}`, () => ecb(s.key));
    if (v) (m.ecb ??= {})[s.key] = v;
  }
  if (cfg.metrics?.arxiv?.length) {
    const v = await attempt("arXiv", () => arxiv(cfg.metrics.arxiv));
    if (v) (m.arxiv ??= {})[v.day] = v.counts;
  }
  if (cfg.metrics?.hf) {
    const v = await attempt("Hugging Face", hf);
    if (v) m.hf = v;
  }
  if (cfg.metrics?.usgs) {
    const v = await attempt("USGS", () => usgs(cfg.metrics.usgs));
    if (v) m.quakes = v;
  }
  if (cfg.metrics?.gdacs) {
    const v = await attempt("GDACS", gdacs);
    if (v) m.gdacs = v;
  }
  if (cfg.lameiro) {
    // Algarve: Wetter, Warnungen, Brandrisiko, aktive Brände (scripts/lameiro.mjs, jeder Teil einzeln abgesichert)
    m.lameiro = await fetchLameiro(cfg.lameiro, m.lameiro);
  }
  if (cfg.football) {
    const v = await attempt("Fußball", () => football(cfg.football));
    if (v) m.football = v;
  }
  m.updated = new Date().toISOString();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(m, null, 1) + "\n");
  console.log(`  Aktien ${Object.keys(m.stocks || {}).length}, EZB-Reihen ${Object.keys(m.ecb || {}).length}`);
}

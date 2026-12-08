// Lameiro (Algarve-Dashboard): Wetter-Duell Quarteira gegen das Ende der Welt, Unwetterwarnungen, Waldbrandrisiko,
// aktive Brände und Rennkalender. config.json → "lameiro". Ohne Abhängigkeiten und ohne Schlüssel.
//   fetchLameiro(L, alt)  → metrics.lameiro (läuft in scripts/metrics.mjs; fällt ein Teil aus, bleibt der alte Wert)
//   renderLameiro(...)    → Kopfbereich (fan), Diagramme (panels)

import { lines, legend, fmt } from "./charts.mjs";

const UA = { "user-agent": "Mozilla/5.0 (News-Dashboards; +https://jamhivemind.github.io/news/)" };
const get = async url => {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
};
const versuch = async (name, fn) => { try { return await fn(); } catch (e) { console.log(`  ${name} übersprungen: ${e.message}`); return undefined; } };

// Gemeinden des Distrikts Faro (IPMA-Kennung DDCC)
const KREISE = {
  "0801": "Albufeira", "0802": "Alcoutim", "0803": "Aljezur", "0804": "Castro Marim", "0805": "Faro", "0806": "Lagoa",
  "0807": "Lagos", "0808": "Loulé", "0809": "Monchique", "0810": "Olhão", "0811": "Portimão", "0812": "São Brás de Alportel",
  "0813": "Silves", "0814": "Tavira", "0815": "Vila do Bispo", "0816": "Vila Real de Santo António",
};
const WARN_DE = {
  "Agitação Marítima": "Hoher Seegang", "Nevoeiro": "Nebel", "Tempo Quente": "Hitze", "Tempo Frio": "Kälte",
  "Precipitação": "Starkregen", "Neve": "Schnee", "Trovoada": "Gewitter", "Vento": "Sturm",
};
const LEVEL_DE = { yellow: "Gelb", orange: "Orange", red: "Rot" };
const RISIKO = ["", "gering", "mäßig", "hoch", "sehr hoch", "extrem"];

// ---------- Abruf ----------

export async function fetchLameiro(L, alt = {}) {
  const out = { ...alt };
  const orte = L.orte || [];
  const lat = orte.map(o => o.lat).join(","), lon = orte.map(o => o.lon).join(",");

  const w = await versuch("Open-Meteo", async () => {
    const f = await get(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=Europe%2FLisbon&forecast_days=7` +
      "&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,weather_code" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max");
    const m = await versuch("Open-Meteo Meer", () => get(`https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}` +
      "&timezone=Europe%2FLisbon&current=sea_surface_temperature,wave_height"));
    const fl = [f].flat(), ml = m ? [m].flat() : [];
    return orte.map((o, i) => ({
      name: o.name, zeit: fl[i].current.time, temp: fl[i].current.temperature_2m, gefuehlt: fl[i].current.apparent_temperature,
      wind: fl[i].current.wind_speed_10m, boeen: fl[i].current.wind_gusts_10m, code: fl[i].current.weather_code,
      meer: ml[i]?.current?.sea_surface_temperature ?? null, wellen: ml[i]?.current?.wave_height ?? null,
      tage: fl[i].daily.time.map((d, k) => ({ d, code: fl[i].daily.weather_code[k], max: fl[i].daily.temperature_2m_max[k],
        min: fl[i].daily.temperature_2m_min[k], regen: fl[i].daily.precipitation_sum[k], boeen: fl[i].daily.wind_gusts_10m_max[k] })),
    }));
  });
  if (w) out.wetter = { stand: new Date().toISOString(), orte: w };

  if (L.warnArea) {
    const v = await versuch("IPMA-Warnungen", async () => (await get("https://api.ipma.pt/open-data/forecast/warnings/warnings_www.json"))
      .filter(x => x.idAreaAviso === L.warnArea && LEVEL_DE[x.awarenessLevelID])
      .map(x => ({ typ: WARN_DE[x.awarenessTypeName] || x.awarenessTypeName, level: x.awarenessLevelID, von: x.startTime, bis: x.endTime, text: x.text || "" })));
    if (v) out.warnungen = { stand: new Date().toISOString(), liste: v };
  }

  const risiko = {};
  for (const tag of ["d0", "d1"]) {
    const v = await versuch(`IPMA-Brandrisiko ${tag}`, () => get(`https://api.ipma.pt/open-data/forecast/meteorology/rcm/rcm-${tag}.json`));
    if (v) risiko[tag] = { datum: v.dataPrev, kreise: Object.fromEntries(Object.keys(KREISE).map(k => [k, v.local?.[k]?.data?.rcm ?? null])) };
  }
  if (risiko.d0) out.risiko = { stand: new Date().toISOString(), ...risiko };

  if (L.feuer) {
    // Ohne all=1 liefert fogos.pt nur ländliche Brände (Wald, Busch, Landwirtschaft). Eine Abfrage je Lauf (Grenze ohne Schlüssel).
    const v = await versuch("fogos.pt", async () => (await get("https://api.fogos.pt/v2/incidents/active")).data
      .filter(x => /faro/i.test(x.district || ""))
      .map(x => ({ ort: x.location, kreis: x.concelho, status: x.status || "", natur: x.natureza || "", seit: `${x.date || ""} ${x.hour || ""}`.trim(),
        leute: x.man ?? null, fahrzeuge: x.terrain ?? null, luft: x.aerial ?? null })));
    if (v) out.feuer = { stand: new Date().toISOString(), liste: v };
  }
  return out;
}

// ---------- Darstellung ----------

const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const WETTER = c => c === 0 ? ["☀️", "klar"] : c <= 2 ? ["🌤️", "leicht bewölkt"] : c === 3 ? ["☁️", "bedeckt"] : c <= 48 ? ["🌫️", "Nebel"]
  : c <= 57 ? ["🌦️", "Niesel"] : c <= 67 ? ["🌧️", "Regen"] : c <= 77 ? ["🌨️", "Schnee"] : c <= 82 ? ["🌦️", "Schauer"] : ["⛈️", "Gewitter"];
const uhr = iso => new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Lisbon" }).format(new Date(iso));
const tagMonat = iso => { const [y, m, d] = iso.slice(0, 10).split("-"); return `${Number(d)}.${Number(m)}.${y}`; };
const frisch = (x, std) => x?.stand && Date.now() - Date.parse(x.stand) < std * 36e5;

function duell(W, L) {
  if (!W?.orte?.length || !frisch(W, 30)) return `<div class="lm-leer">Wetterdaten folgen mit dem nächsten Lauf.</div>`;
  // Die Seite wird morgens gebaut: groß steht deshalb die Vorhersage für heute (gilt den ganzen Tag), klein der Messwert beim Abruf.
  const heute = o => o.tage?.[0] || { max: o.temp, min: o.temp, code: o.code };
  const karte = (o, cfgOrt) => {
    const t = heute(o), [ico, txt] = WETTER(t.code);
    return `<div class="lm-ort"><div class="lm-ort-n">${esc(o.name)}${cfgOrt?.lang ? ` <span>${esc(cfgOrt.lang)}</span>` : ""}</div>` +
      `<div class="lm-temp">${fmt(t.max, 0)}<small>°C</small> <i aria-hidden="true">${ico}</i></div>` +
      `<div class="lm-det">heute ${esc(txt)} · nachts ${fmt(t.min, 0)}°${t.regen ? ` · ${fmt(t.regen, 0)} mm Regen` : ""}</div>` +
      `<div class="lm-det">Böen bis ${fmt(t.boeen ?? o.boeen, 0)} km/h</div>` +
      (o.meer != null ? `<div class="lm-det">Meer ${fmt(o.meer, 1)}° · Wellen ${fmt(o.wellen, 1)} m</div>` : "") +
      `<div class="lm-det">um ${uhr(W.stand)} Uhr: ${fmt(o.temp, 1)}°</div>` +
      (cfgOrt?.rolle ? `<div class="lm-rolle">${esc(cfgOrt.rolle)}</div>` : "") + `</div>`;
  };
  const [a, b] = W.orte, diff = heute(a).max - heute(b).max;
  const dort = n => /^Ende\b/.test(n) ? `am ${n}` : `in ${n}`; // „am Ende der Welt“, „in Quarteira“
  const [warm, kalt] = diff > 0 ? [a, b] : [b, a], vorn = dort(warm.name);
  const satz = Math.abs(diff) < 0.5 ? "Heute wird es an beiden Enden etwa gleich warm." :
    `${esc(vorn[0].toUpperCase() + vorn.slice(1))} wird es heute bis zu <b>${fmt(Math.abs(diff), 0)} Grad</b> wärmer als ${esc(dort(kalt.name))}.`;
  return `<div class="lm-duell">${karte(a, L.orte[0])}<div class="lm-vs"><b>${diff >= 0 ? "+" : "−"}${fmt(Math.abs(diff), 0)}°</b><span>Höchstwert</span></div>${karte(b, L.orte[1])}</div>` +
    `<p class="lm-satz">${satz} <span>Vorhersage für heute, Ortszeit</span></p>`;
}

function lage(M, L, date) {
  const kaesten = [];
  // Unwetter
  const warn = frisch(M.warnungen, 30) ? M.warnungen.liste : null;
  const stufe = l => ({ yellow: 1, orange: 2, red: 3 }[l] || 0);
  if (warn) {
    const max = warn.reduce((s, x) => Math.max(s, stufe(x.level)), 0);
    const art = [...new Set(warn.sort((x, y) => stufe(y.level) - stufe(x.level)).map(x => `${x.typ} (${LEVEL_DE[x.level]})`))];
    kaesten.push(`<div class="lm-box lm-w${max}"><div class="lm-box-h">Unwetter, Distrikt Faro</div>` +
      (art.length ? `<div class="lm-box-v">${art.slice(0, 3).map(esc).join(", ")}</div><div class="lm-box-n">bis ${tagMonat(warn[0].bis)}, ${warn[0].bis.slice(11, 16)} Uhr · Warnung des IPMA</div>`
        : `<div class="lm-box-v">Keine Warnung</div><div class="lm-box-n">laut IPMA, Wetterdienst Portugal</div>`) + `</div>`);
  }
  // Feuer
  const feuer = frisch(M.feuer, 12) ? M.feuer.liste : null;
  const ris = M.risiko?.d0?.kreise ? Math.max(...Object.values(M.risiko.d0.kreise).filter(Number.isFinite)) : 0;
  if (feuer || ris) {
    const n = feuer?.length ?? null;
    kaesten.push(`<div class="lm-box lm-f${n ? 3 : ris >= 4 ? 2 : ris >= 3 ? 1 : 0}"><div class="lm-box-h">Feuer an der Algarve</div>` +
      `<div class="lm-box-v">${n === null ? "Lage unbekannt" : n ? `${n} aktive${n === 1 ? "r" : ""} Brand${n === 1 ? "" : "e"}` : "Kein aktiver Brand"}</div>` +
      `<div class="lm-box-n">${feuer?.slice(0, 2).map(f => esc(f.ort)).join(" · ") || (ris ? `Brandrisiko heute bis „${RISIKO[ris]}“` : "")}` +
      `${feuer ? ` · Stand ${uhr(M.feuer.stand)} Uhr` : ""} · <a href="https://fogos.pt/" target="_blank" rel="noopener">jetzt live</a></div></div>`);
  }
  // Nächstes Rennen
  const next = (L.termine || []).filter(t => (t.bis || t.von) >= date).sort((a, b) => a.von.localeCompare(b.von))[0];
  if (next) {
    const tage = Math.round((Date.parse(`${next.von}T12:00:00Z`) - Date.parse(`${date}T12:00:00Z`)) / 864e5);
    kaesten.push(`<div class="lm-box lm-rennen"><div class="lm-box-h">Nächstes Rennen</div>` +
      `<div class="lm-box-v">${tage > 0 ? `noch ${fmt(tage)} Tage` : "läuft gerade"}</div>` +
      `<div class="lm-box-n">${esc(next.was)} · ${tagMonat(next.von)}${next.sicher === false ? " · noch nicht endgültig" : ""}</div></div>`);
  }
  return kaesten.length ? `<div class="lm-lage">${kaesten.join("")}</div>` : "";
}

export function renderLameiro(cfg, M = {}, date, panel) {
  const L = cfg.lameiro || {};
  const fan = `<section class="lm-kopf">${duell(M.wetter, L)}${lage(M, L, date)}</section>`;
  let panels = "";

  // Wochenvorschau beider Orte
  const W = M.wetter;
  if (W?.orte?.length && frisch(W, 30)) {
    const farben = ["var(--lm-warm)", "var(--lm-kalt)"];
    const reihe = key => W.orte.map((o, i) => ({ name: o.name, color: farben[i] || `var(--s${i + 1})`, points: o.tage.map(t => [t.d, t[key]]) }));
    const regen = W.orte.map(o => `${esc(o.name)}: ${fmt(o.tage.reduce((s, t) => s + (t.regen || 0), 0), 0)} mm`).join(" · ");
    panels += panel("Die Woche: warm gegen windig", "Höchsttemperatur je Tag, nächste 7 Tage",
      legend(reihe("max")) + lines(reihe("max"), { decimals: 0, unit: " °C" }), `Regen in der Woche: ${regen}. Quelle: Open-Meteo.`);
    panels += panel("Wind an beiden Enden", "Stärkste Böen je Tag in km/h, nächste 7 Tage",
      legend(reihe("boeen")) + lines(reihe("boeen"), { decimals: 0, unit: " km/h" }), "Ab etwa 60 km/h wird es an der Küste ungemütlich. Quelle: Open-Meteo.");
  }

  // Brandrisiko je Gemeinde, heute und morgen
  const R = M.risiko;
  if (R?.d0 && frisch(R, 36)) {
    const zeilen = Object.entries(KREISE).map(([k, name]) => {
      const h = R.d0.kreise[k], m = R.d1?.kreise?.[k];
      const chip = v => v ? `<span class="lm-r lm-r${v}" title="${RISIKO[v]}">${RISIKO[v]}</span>` : `<span class="lm-r">–</span>`;
      return `<li><span>${esc(name)}</span>${chip(h)}${chip(m)}</li>`;
    }).join("");
    panels += panel("Waldbrandrisiko je Gemeinde", `Heute (${tagMonat(R.d0.datum)}) und morgen, Stufen gering bis extrem`,
      `<ul class="lm-risiko"><li class="kopf"><span></span><b>heute</b><b>morgen</b></li>${zeilen}</ul>`,
      "Quelle: IPMA (Wetterdienst Portugal). Ab „hoch“ gelten oft Verbote für Grillen und Feuer im Freien.");
  }

  // Aktive Brände
  const F = M.feuer;
  if (F && frisch(F, 12) && F.liste.length)
    panels += panel("Aktive Brände im Distrikt Faro", `Stand ${uhr(F.stand)} Uhr (Ortszeit)`,
      `<ul class="lm-feuer">${F.liste.map(f => `<li><b>${esc(f.ort)}</b><span>${esc([f.status, f.seit && `seit ${f.seit}`, f.leute != null && `${f.leute} Einsatzkräfte`, f.luft ? `${f.luft} Luftfahrzeuge` : ""].filter(Boolean).join(" · "))}</span></li>`).join("")}</ul>`,
      "Quelle: fogos.pt mit Daten des Zivilschutzes ANEPC. Aktuelle Lage immer auch bei den Behörden prüfen.");

  // Rennkalender
  const T = (L.termine || []).filter(t => (t.bis || t.von) >= date).sort((a, b) => a.von.localeCompare(b.von));
  if (T.length)
    panels += panel("Rennkalender Portugal", "Große Rennen an der Algarve und in Portugal",
      `<ul class="lm-termine">${T.map(t => `<li><time>${tagMonat(t.von)}${t.bis && t.bis !== t.von ? `–${tagMonat(t.bis)}` : ""}</time>` +
        `<b>${esc(t.was)}</b><span>${esc(t.ort)}${t.sicher === false ? " · noch nicht endgültig" : ""}${t.hinweis ? ` · ${esc(t.hinweis)}` : ""}</span></li>`).join("")}</ul>`,
      "Von Hand gepflegt. Rennmeldungen des Tages stehen unten unter Motorsport.");

  return { fan, panels };
}

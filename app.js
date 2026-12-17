/*
 * Frag Herbert – dein Stellplatzbuch.
 *
 * Statische Seite ohne Server: alle Daten liegen in der Datenbank des Browsers (speicher.js). daten.js = Datenschicht, plaetze.js = Rechenregeln,
 * backup.js + zip.js = Sichern und Einspielen, karte.js + kartenstil.js = Karte (MapLibre), blatt.js = Bedienfeld/ziehbares Blatt.
 */
import { icon } from "./icons.js?v=36";
import { quelle, lesen, schreiben, SPEICHER, APP_URL } from "./daten.js?v=36";
import { speicher, BESTAND } from "./speicher.js?v=36";
import { ha } from "./ha.js?v=36";
import { backupErstellen, backupLesen, backupEinspielen, backupUebernehmen, kmlErstellen } from "./backup.js?v=36";
import { dateiLesen, fotosLesen, auswerten } from "./import.js?v=36";
import { abgleichen, aufloesen, folgefragen, entfernungen, FELDNAMEN } from "./abgleich.js?v=36";
import { km, koordinatenLesen, lokal, tagVon, letzteAenderung, park4nightNormal, PREIS_MAX, UMKREIS_KM, PAPIERKORB_TAGE } from "./plaetze.js?v=36";
import { Karte } from "./karte.js?v=36";
import { EBENEN } from "./kartenstil.js?v=36";
import { Blatt } from "./blatt.js?v=36";
import { DATENSCHUTZ, LIZENZEN } from "./info.js?v=36";
import { landName, landSuchen } from "./laender.js?v=36";

const VERSION = "0.25.0";
const TESTVERSION = VERSION.startsWith("0."); // bis 1.0: Hinweis beim Start, frühere Backup-Erinnerung
const HA = BESTAND === "ha"; // Kopie aus Home Assistant, Änderungen gehen zurück nach HA (KONZEPT-WEBAPP.md 12.2.1)
const HA_TAKT_S = 60; // Abgleich mit HA, solange die App sichtbar ist (nur Änderungen: auf dem Pi ca. 13 ms, ca. 11 KB)
const ERINNERN_TAGE = TESTVERSION ? 7 : 14; // Backup-Erinnerung frühestens so lange nach dem letzten Backup

// Symbole = Namen aus icons.js (Material Design Icons, wie in der HA-Karte)
// Versorgung: Orte nur mit Dienstleistungen (Waschsalon, Wasserstelle, Entsorgung …), meist ohne Übernachtung
// Freizeit: Plätze bei einer Freizeit- oder Sporteinrichtung (Kletterhalle, Pumptrack, Skatepark, Schwimmbad …)
const ARTEN = [["Parkplatz", "parking"], ["Natur", "pine-tree"], ["Stellplatz", "rv-truck"], ["Campingplatz", "tent"], ["Versorgung", "faucet"], ["Freizeit", "stadium-variant"]];
const ART_SYMBOL = Object.fromEntries(ARTEN);
const AUSSTATTUNG = [["strom", "Strom", "power-plug"], ["entsorgung", "Entsorgung", "water-sync"], ["wasser", "Wasser", "water-pump"],
  ["dusche", "Dusche", "shower-head"], ["muell", "Müll", "trash-can-outline"], ["toilette", "Toilette", "toilet"], ["waschmaschine", "Waschmaschine", "washing-machine"]];
const AKTIVITAETEN = [["klettern_indoor", "Klettern/Bouldern (indoor)", "wall"], ["klettern_outdoor", "Klettern/Bouldern (outdoor)", "image-filter-hdr"],
  ["wandern", "Wandern", "hiking"], ["laufen", "Laufen", "run"], ["schwimmen_outdoor", "Schwimmen (outdoor)", "swim"],
  ["schwimmbad_sauna", "Schwimmbad/Sauna", "pool"], ["fitness", "Fitness", "dumbbell"], ["skatepark", "Skatepark", "skateboarding"], ["pumptrack", "Pumptrack", "bike-fast"],
  ["fahrrad", "Fahrrad", "bike"]];
const artName = (art) => ART_SYMBOL[art] || "map-marker";
const artFarbe = (art) => `--farbe: var(--art-${ART_SYMBOL[art] ? art : ""})`;
const PREIS_FILTER = [[-1, "alle"], [0, "kostenlos"], [5, "bis 5 €"], [10, "bis 10 €"], [15, "bis 15 €"], [20, "bis 20 €"], [30, "bis 30 €"], [50, "bis 50 €"]];
// Plätze ohne Besuch stehen hinten
const zuletzt = (a, b) => (b.letzter_besuch || "").localeCompare(a.letzter_besuch || "") || a.name.localeCompare(b.name, "de");
const SORTIERUNG = {
  zuletzt: ["Zuletzt besucht", (a, b) => zuletzt(a, b)],
  entfernung: ["Entfernung", (a, b) => (a._km ?? 1e9) - (b._km ?? 1e9)],
  bewertung: ["Bewertung", (a, b) => (b.bewertung || 0) - (a.bewertung || 0) || zuletzt(a, b)],
  preis: ["Preis", (a, b) => (a.preis ?? 999) - (b.preis ?? 999) || (b.bewertung || 0) - (a.bewertung || 0)],
  naechte: ["Übernachtungen", (a, b) => b.naechte - a.naechte || b.geparkt - a.geparkt || b.besuche - a.besuche],
  besuche: ["Besuche", (a, b) => b.besuche - a.besuche || b.naechte - a.naechte],
  name: ["Name", (a, b) => a.name.localeCompare(b.name, "de")],
  neu: ["Zuletzt angelegt", (a, b) => (b.angelegt || "").localeCompare(a.angelegt || "") || a.name.localeCompare(b.name, "de")],
};
// Reihenfolge je Sortierung in Worten: [wie gedacht („auf“), umgekehrt („ab“)]
const RICHTUNG = { zuletzt: ["neueste zuerst", "älteste zuerst"], entfernung: ["nächste zuerst", "fernste zuerst"], bewertung: ["beste zuerst", "schwächste zuerst"],
  preis: ["günstigste zuerst", "teuerste zuerst"], naechte: ["meiste zuerst", "wenigste zuerst"], besuche: ["meiste zuerst", "wenigste zuerst"], name: ["A–Z", "Z–A"], neu: ["neueste zuerst", "älteste zuerst"] };
const NUR_MIT_BESUCHEN = ["zuletzt", "naechte", "besuche"]; // Sortierungen, die es ohne „Besuche und Übernachtungen“ nicht gibt
// Ohne Wert (kein Besuch, Entfernung unbekannt, Preis unbekannt) stehen in beiden Richtungen hinten
const OHNE_WERT = { zuletzt: (p) => !p.letzter_besuch, entfernung: (p) => p._km === null || p._km === undefined, preis: (p) => p.preis === null || p.preis === undefined };
const UMGEBUNG_KM = 25; // Details: eigene Plätze „In der Umgebung“
const ENTFERNUNG_FILTER = [[0, "alle"], [5, "bis 5 km"], [10, "bis 10 km"], [25, "bis 25 km"], [50, "bis 50 km"], [100, "bis 100 km"], [250, "bis 250 km"]];
const FILTER_LEER = { arten: [], laender: [], ausstattung: [], aktivitaeten: [], maxPreis: -1, minSterne: 0, unbeschrieben: false, vorgemerkt: false, unbesucht: false, maxKm: 0, ohneNotiz: false };

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (z) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[z]));
const datum = (iso) => (iso ? new Date(iso).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "");
const uhrzeit = (iso) => (iso ? new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const uhr = (iso) => new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
const plural = (n, eins, mehr) => `${n} ${n === 1 ? eins : mehr}`;
/** Nacht = Datum des Abends → „Fr., 06.11.“ */
const nachtDatum = (n) => new Date(`${n}T12:00`).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });
const naechteText = (n, g) => [n ? plural(n, "Übernachtung", "Übernachtungen") : "", g ? `${g}× über Nacht geparkt` : ""].filter(Boolean).join(" · ");
const preisText = (p) => (p === null || p === undefined ? "" : p === 0 ? "kostenlos" : p >= PREIS_MAX ? "über 50 €" : `${p} €`);
const kmText = (k) => (k < 10 ? `${k.toFixed(1).replace(".", ",")} km` : `${Math.round(k).toLocaleString("de-DE")} km`);
const sterneHtml = (n) => `<span class="sterne" role="img" aria-label="${n} von 5 Sternen">${[1, 2, 3, 4, 5].map((i) => icon("star", i <= n ? "" : "aus")).join("")}</span>`;
const platzLink = (id) => `#/platz/${encodeURIComponent(id)}`;
const fahrtLink = (start) => `#/fahrten/${encodeURIComponent(start)}`;
const dauerText = (min) => { const m = Math.max(0, Math.round(min)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
const minuten = (von, bis) => (new Date(bis) - new Date(von)) / 60000;

function vorZeit(iso) {
  const tag = (d) => Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 864e5);
  const d = new Date(iso), tage = tag(new Date()) - tag(d);
  if (tage <= 0) return "heute";
  if (tage === 1) return "gestern";
  if (tage < 14) return `vor ${tage} Tagen`;
  if (tage < 60) return `vor ${Math.round(tage / 7)} Wochen`;
  if (tage < 330) return `vor ${Math.round(tage / 30.4)} Monaten`;
  return d.toLocaleDateString("de-DE", { month: "short", year: "numeric" });
}

/** Kurz für die Kacheln: „vor 3 Tagen“ → „3 Tage“, „vor 2 Wochen“ → „2 Wochen“, sonst wie vorZeit. */
const kurzZeit = (iso) => vorZeit(iso).replace(/^vor (\d+ (?:Tag|Monat)e)n$/, "$1").replace(/^vor /, "");

/** „12.–14. Okt. 2026“, über Monatsgrenzen „30. Okt. – 2. Nov. 2026“. */
function zeitraum(von, bis) {
  const a = new Date(von), b = bis ? new Date(bis) : null;
  const lang = (d, jahr = true) => d.toLocaleDateString("de-DE", { day: "numeric", month: "short", ...(jahr ? { year: "numeric" } : {}) });
  if (!b || a.toDateString() === b.toDateString()) return lang(a);
  if (a.getFullYear() !== b.getFullYear()) return `${lang(a)} – ${lang(b)}`;
  if (a.getMonth() !== b.getMonth()) return `${lang(a, false)} – ${lang(b)}`;
  return `${a.getDate()}.–${lang(b)}`;
}

// Ein Text für den Hinweis „Auf den Home-Bildschirm“ (Hinweisleiste, Willkommen, Einstellungen)
const INSTALL_TEXT = "Im Browser kann Safari deine Plätze löschen, wenn du länger nicht hier warst. Auf dem Home-Bildschirm sind sie sicher.";
const installiert = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const android = /Android/.test(navigator.userAgent); // Die Foto-Auswahl von Android (ab 13) entfernt den Ort aus den Fotos

// Kleine Vorschau je Kartenebene im Ebenen-Menü
const MUSTER = {
  standard: `<rect width="120" height="46" fill="#f4f4ec"/><path d="M0 0h52q-8 18-26 22T0 30Z" fill="#cfe2c3"/><path d="M74 46q4-22 24-26t22-10v36Z" fill="#a6d3e0"/><path d="M0 40Q50 34 66 14T120 4" fill="none" stroke="#dc9f57" stroke-width="6"/><path d="M0 40Q50 34 66 14T120 4" fill="none" stroke="#f6c583" stroke-width="4"/>`,
  topo: `<rect width="120" height="46" fill="#eef0dc"/><g fill="none" stroke="#b98a56" stroke-width="1"><path d="M-5 40Q30 2 62 20T125 10"/><path d="M-5 48Q34 10 62 27T125 18"/><path d="M-5 30Q28-8 64 12T125 2"/><path d="M14 52Q40 22 66 34T125 27"/><path d="M34 54Q52 34 70 42T125 36"/></g>`,
  rad: `<rect width="120" height="46" fill="#f5f2e8"/><path d="M0 0h44L22 46H0Z" fill="#d4e6c3"/><path d="M8 46Q40 10 120 22" fill="none" stroke="#2a62c9" stroke-width="3"/><path d="M60 0Q66 24 90 46" fill="none" stroke="#b3472f" stroke-width="2" stroke-dasharray="5 3"/>`,
  satellit: `<rect width="120" height="46" fill="#3c5236"/><path d="M0 46V22l34-10 18 18-12 16Z" fill="#6d6a48"/><path d="M62 0h58v30q-30 10-44-6T62 0Z" fill="#17384a"/><path d="M44 12l22 8-8 18-20-8Z" fill="#54703f"/>`,
};

// ================================================================ App

const app = {
  daten: null,
  // richtung: „auf“ = wie die Sortierung gedacht ist (z. B. neueste zuerst), „ab“ = umgekehrt; bezug: Entfernung vom Gerät oder vom Camper (nur mit HA)
  ansicht: { text: "", ...FILTER_LEER, sort: "zuletzt", richtung: "auf", bezug: "geraet", ebene: "standard", darstellung: "auto", ...lesen(SPEICHER.ansicht, {}) },
  hier: null,
  karte: null, blatt: null,
  route: { platz: null, bearbeiten: false, fahrten: null }, // fahrten: null = zu, "" = Fahrtenbuch, sonst Start der gewählten Fahrt
  umgebungArt: "", // Details: Art-Filter in „In der Umgebung“ (leer = alle)
  offen: new Set(), // aufgeklappte Abschnitte in den Details (bleiben beim Wechsel des Platzes offen)

  async start() {
    this.ansicht.text = "";
    this.ansicht.arten = this.ansicht.arten.filter((a) => ART_SYMBOL[a]);
    // Rückkehr von „App-Dateien neu laden“ (?r=…): Adresse wieder sauber
    if (new URLSearchParams(location.search).has("r")) history.replaceState(null, "", APP_URL + location.hash);
    document.documentElement.classList.toggle("ha-bestand", HA); // Merkmal für tools/test.py
    ha.aufraeumen();
    // Rückkehr von der Anmeldung bei Home Assistant (?code=…): verbunden → zum HA-Bestand wechseln
    try { if (await ha.rueckkehr()) { this.besucheSetzen(true); return ha.wechseln("ha"); } } catch (e) { this.haFehler = e.message; }
    if ("serviceWorker" in navigator) this.updatesEinrichten();
    this.abstandMessen();
    this.steuerungAufbauen();
    window.addEventListener("hashchange", () => this.routeLesen());
    speicher.beiAenderung(() => this.laden()); // anderes Fenster hat etwas geändert
    this.routeLesen(false);
    this.karteAufbauen();
    this.zeichnen();
    await this.laden();
    if (this.haFehler) this.meldung(this.haFehler, true);
    if (HA) this.haHolen(true);
    this.camperHolen();
    // Solange sichtbar: jede Minute Camper-Standort und (HA-Bestand) Änderungen aus HA; nicht während ein Formular offen ist
    const takt = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      this.camperHolen();
      if (HA && !this.formularOffen() && Date.now() - (this.haZuletzt || 0) > (HA_TAKT_S - 5) * 1000) this.haHolen(true);
      if (this.route.fahrten !== null) this.fahrtenbuchHolen();
    };
    setInterval(takt, HA_TAKT_S * 1000);
    const nachladen = () => {
      if (document.visibilityState !== "visible") return;
      this.laden();
      this.standortHolen();
      this.camperHolen();
      if (HA && Date.now() - (this.haZuletzt || 0) > HA_TAKT_S * 1000) this.haHolen(true);
    };
    document.addEventListener("visibilitychange", nachladen);
    this.standortHolen();
  },

  /** Sicherer Abstand oben (Dynamic Island) als Zahl für blatt.js – env() ist in JS nicht lesbar. */
  abstandMessen() {
    const messen = () => {
      const d = document.createElement("div");
      d.style.cssText = "position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top, 0px);padding-bottom:env(safe-area-inset-bottom, 0px)";
      document.body.append(d);
      const s = getComputedStyle(d);
      document.documentElement.style.setProperty("--oben-px", parseFloat(s.paddingTop) || 0);
      this.untenPx = parseFloat(s.paddingBottom) || 0;
      d.remove();
    };
    messen();
    addEventListener("resize", messen);
  },

  // ------------------------------------------------------------ Daten

  async laden() {
    try {
      this.daten = await quelle.daten();
      if (HA) this.steckbriefe = (await speicher.meta("ha-steckbrief").catch(() => null))?.plaetze || {};
      this.hinweisWaehlen();
      // Leeres Buch: am Handy ganz aufziehen, sonst lägen die Knöpfe unter dem Rand
      if (!this.daten.plaetze.length && !this.blatt.breit && !this.willkommenGezeigt) { this.willkommenGezeigt = true; this.blatt.setzen("voll"); }
      if (this.formularOffen()) this.formularFotosZeichnen();
      this.zeichnen();
      // Erst wenn es etwas zu schützen gibt: um dauerhaften Speicher bitten (manche Browser fragen nach)
      if (this.daten.plaetze.length && !this.speicherGefragt) { this.speicherGefragt = true; navigator.storage?.persist?.().catch(() => {}); }
      this.haPlanen();
    } catch (e) {
      this.hinweis(`Die Daten konnten nicht gelesen werden: ${e.message}`, true);
    }
  },

  /** Standort still holen, wenn er schon erlaubt ist (Entfernung, „Du bist hier“). */
  async standortHolen() {
    if (!(await quelle.standortErlaubt())) return;
    try { this.standortSetzen(await quelle.position()); } catch (e) { /* bleibt unbekannt */ }
  },
  standortSetzen(pos) {
    this.hier = [pos.latitude, pos.longitude];
    if (this.daten) this.hinweisWaehlen();
    if (!this.formularOffen()) this.zeichnen();
  },

  /** Hinweis über der Liste: erst Installation (Datenverlust droht), dann Backup. Beides lässt sich für eine Weile ausblenden. */
  hinweisWaehlen() {
    const d = this.daten, aus = lesen(SPEICHER.hinweise, {}), ruhe = (k) => (aus[k] || 0) > Date.now();
    if (HA) {
      const offen = [...Object.values(d.offen || {}), ...Array(d.fotosOffen || 0).fill({})], fehler = offen.find((e) => e.fehler);
      if (!ha.verbunden) return this.hinweis(`Die Anmeldung bei Home Assistant ist abgelaufen.${offen.length ? ` ${plural(offen.length, "Änderung ist", "Änderungen sind")} noch nicht übertragen.` : ""}`, !!offen.length, { text: "Verbinden", tun: () => this.haVerbindenZeigen(), ruhe: "ha-anmeldung", tage: 1 });
      if (fehler) return this.hinweis(`Nicht in Home Assistant übernommen: ${fehler.fehler}`, true, { text: "Erneut", tun: () => this.haHolen(), ruhe: "ha-fehler", tage: 1 });
      if (offen.length) return this.hinweis(`${plural(offen.length, "Änderung", "Änderungen")} noch nicht in Home Assistant.`, false, { text: "Abgleichen", tun: () => this.haHolen(), ruhe: "ha-offen", tage: 0.01 });
      return this.hinweis(null);
    }
    if (!d.plaetze.length) return this.hinweis(null);
    // Offener Besuch von gestern oder früher, obwohl das Gerät woanders ist (oder der Ort unbekannt): sonst zählen die Nächte endlos weiter.
    // Nicht mit Home Assistant: dort trägt die Stellplatz-Erkennung die Abfahrt beim nächsten Platz ein; der Camper-Standort folgt
    // der Fahrt, ohne Ausnahme käme der Hinweis während jeder Fahrt.
    const heute = tagVon(new Date());
    for (const p of this.besucheAn() && !d.ha ? d.plaetze : []) {
      const b = p.besuche_liste.find((x) => !x.abfahrt && x.ankunft.slice(0, 10) < heute);
      if (b && p.id !== this.hierId() && !ruhe(`abfahrt-${b.id}`)) {
        return this.hinweis(`„${p.name}“: Die Abfahrt ist noch offen.`, false, { text: "Eintragen", tun: () => this.besuchZeigen(p, b), ruhe: `abfahrt-${b.id}`, tage: 1 });
      }
    }
    if (ios && !installiert() && !ruhe("installation")) {
      return this.hinweis(INSTALL_TEXT, false, { text: "So geht’s", tun: () => this.installationZeigen(), ruhe: "installation" });
    }
    const tage = d.backup ? (Date.now() - Date.parse(d.backup)) / 864e5 : Infinity;
    if (d.aenderungen && tage > ERINNERN_TAGE && d.plaetze.length >= (TESTVERSION ? 1 : 3) && !ruhe("backup")) {
      return this.hinweis(d.backup ? `Letztes Backup ${vorZeit(d.backup)}. Seitdem hat sich etwas geändert.` : "Deine Plätze liegen nur auf diesem Gerät. Es gibt noch kein Backup.", false, { text: "Backup", tun: () => this.backupZeigen(), ruhe: "backup" });
    }
    this.hinweis(null);
  },
  installationZeigen() {
    this.frage({ titel: "Auf den Home-Bildschirm", text: `1. In Safari unten auf „Teilen“ tippen
2. „Zum Home-Bildschirm“ wählen
3. Frag Herbert von dort starten

Die App dort hat einen eigenen Speicher. Plätze aus dem Browser nimmst du mit einem Backup mit: hier sichern, dort einspielen.`, knopf: "Verstanden", nurEins: true });
  },

  // ------------------------------------------------------------ Updates
  // sw.js übernimmt eine neue Version sofort (skipWaiting + clients.claim). Damit nicht alte app.js und neue Dateien gemischt
  // laufen, lädt die Seite danach neu: kurz nach dem Start automatisch, später erst auf Knopfdruck (Leiste oben).
  // Geprüft wird beim Start, beim Zurückkehren in die App (iOS lässt Web-Apps oft nur ruhen) und über das Menü.

  updatesEinrichten() {
    const sw = navigator.serviceWorker;
    const hatteSteuerung = !!sw.controller;
    this.gestartet = Date.now();
    sw.addEventListener("controllerchange", () => { if (hatteSteuerung) this.updateBereit(); });
    sw.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      this.swReg = reg;
      if (reg.waiting) reg.waiting.postMessage("aktivieren"); // hängengebliebene neue Version
      this.updatePruefen();
    }).catch((e) => (this.swFehler = e.message));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - (this.updateGeprueft || 0) > 15 * 60000) this.updatePruefen();
    });
  },

  /** Fragt nach einer neuen sw.js. Ergebnis: "neu" | "aktuell" | "offline" | "fehler" | "kein". */
  async updatePruefen() {
    const reg = this.swReg || (await navigator.serviceWorker?.getRegistration?.().catch(() => null));
    if (!reg) return "kein";
    this.updateGeprueft = Date.now();
    try { await reg.update(); } catch (e) { return navigator.onLine ? "fehler" : "offline"; }
    const neu = reg.installing || reg.waiting;
    if (!neu) return this.updateWartet ? "neu" : "aktuell";
    // Installation abwarten (lädt alle App-Dateien neu); scheitert sie, bleibt die alte Version unverändert in Betrieb
    const zustand = await new Promise((ok) => {
      const fertig = () => ["activated", "redundant"].includes(neu.state) && ok(neu.state);
      neu.addEventListener("statechange", fertig);
      if (neu.state === "installed") neu.postMessage("aktivieren");
      fertig();
      setTimeout(() => ok(neu.state), 60000);
    });
    return zustand === "redundant" ? "fehler" : "neu";
  },

  updateBereit() {
    this.updateWartet = true;
    const frisch = Date.now() - this.gestartet < 20000;
    if ((frisch && !this.route.bearbeiten) || this.sofortNeu) return location.reload();
    const u = $("#update");
    u.innerHTML = `${icon("update")}<span>Neue Version geladen.</span><button class="knopf haupt flach" id="u-jetzt">Aktualisieren</button>`;
    u.hidden = false;
    $("#u-jetzt").onclick = () => location.reload();
  },

  /** Notfall: App-Dateien und Service Worker dieser App verwerfen und frisch holen (Plätze, Fotos und Karten bleiben). */
  async appNeuLaden() {
    try {
      for (const n of await caches.keys()) if (/^herbert-app-/.test(n)) await caches.delete(n);
      await (await navigator.serviceWorker.getRegistration(APP_URL))?.unregister();
    } catch (e) { /* trotzdem neu laden */ }
    location.replace(`${APP_URL}?r=${Date.now()}${location.hash}`);
  },

  // ------------------------------------------------------------ Hinweise und Rückfragen

  /** aktion: { text, tun, ruhe, tage } – Knopf und „später“ (so viele Tage Ruhe unter diesem Namen, sonst 30). */
  hinweis(text, fehler = false, aktion = null) {
    const h = $("#hinweis");
    h.hidden = !text;
    h.innerHTML = text ? `${icon("information-outline")}<span>${esc(text)}</span>${aktion ? `<span class="h-knoepfe"><button class="knopf flach" data-tun>${esc(aktion.text)}</button><button class="rund" data-spaeter aria-label="Ausblenden">${icon("close")}</button></span>` : ""}` : "";
    h.classList.toggle("fehler", fehler);
    if (!text || !aktion) return;
    h.querySelector("[data-tun]").onclick = aktion.tun;
    h.querySelector("[data-spaeter]").onclick = () => { schreiben(SPEICHER.hinweise, { ...lesen(SPEICHER.hinweise, {}), [aktion.ruhe]: Date.now() + (aktion.tage || 30) * 864e5 }); this.hinweisWaehlen(); };
  },

  meldung(text, fehler = false) {
    // Als Popover über allem, auch über offenen Fenstern (die liegen sonst darüber); ältere Browser: wie bisher
    const m = $("#meldung"), oben = typeof m.showPopover === "function";
    m.textContent = text;
    m.classList.toggle("fehler", fehler);
    m.hidden = false;
    if (oben) { if (m.matches(":popover-open")) m.hidePopover(); m.showPopover(); } // neu zeigen = über das zuletzt geöffnete Fenster
    clearTimeout(this.meldungZeit);
    this.meldungZeit = setTimeout(() => { if (oben && m.matches(":popover-open")) m.hidePopover(); m.hidden = true; }, fehler || text.length > 40 ? 7000 : 3000);
  },

  /** Rückfrage im Stil der App → true, wenn bestätigt. */
  frage({ titel, text, knopf, warnung = false, nurEins = false }) {
    const d = $("#frage");
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>${esc(titel)}</h2></div><div class="f-rollen"><p class="umbruch">${esc(text)}</p></div>
      <div class="f-fuss">${nurEins ? "" : `<button class="knopf" value="nein">Abbrechen</button>`}<button class="knopf ${warnung ? "warnung" : "haupt"}" style="flex:1" value="ja">${esc(knopf)}</button></div>`;
    d.returnValue = "nein";
    d.onclick = (e) => { const b = e.target.closest("button"); if (b) d.close(b.value); else if (e.target === d) d.close("nein"); };
    d.showModal();
    return new Promise((ok) => d.addEventListener("close", () => ok(d.returnValue === "ja"), { once: true }));
  },

  fensterOeffnen(id) {
    const d = $(id);
    if (!d.dataset.bereit) { d.dataset.bereit = "1"; d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-zu]")) d.close(); }); }
    if (!d.open) d.showModal();
    return d;
  },

  // ------------------------------------------------------------ Route (#/platz/<id>[/bearbeiten], #/fahrten[/<Start>])

  routeLesen(zeichnen = true) {
    const m = location.hash.match(/^#\/platz\/([^/]+)(\/bearbeiten)?/), f = HA ? location.hash.match(/^#\/fahrten(?:\/([^/]+))?/) : null;
    const vorher = this.route, offen = (r) => !!r.platz || (r.fahrten ?? null) !== null;
    this.route = { platz: m ? decodeURIComponent(m[1]) : null, bearbeiten: !!m?.[2], fahrten: f ? (f[1] ? decodeURIComponent(f[1]) : "") : null };
    if (this.blatt && !this.blatt.breit) {
      if (this.route.bearbeiten) this.blatt.setzen("voll");
      else if (offen(this.route) && !offen(vorher)) {
        this.stufeVorher = this.blatt.stufe;
        if (this.blatt.stufe === "klein") this.blatt.setzen("halb");
      } else if (!offen(this.route) && offen(vorher) && this.stufeVorher) this.blatt.setzen(this.stufeVorher);
    }
    // Liste des Fahrtenbuchs: Rollposition merken, bevor eine Fahrt sie ersetzt
    if (vorher.fahrten === "" && this.route.fahrten) this.fahrtenRollen = $("#detail .d-rollen")?.scrollTop || 0;
    if (this.route.fahrten !== null && (vorher.fahrten ?? null) === null) this.fahrtenbuchHolen();
    if (zeichnen) this.zeichnen();
    if (this.blatt) this.blatt.gesperrt = this.route.bearbeiten;
    const p = this.route.platz && this.platz(this.route.platz);
    if (zeichnen && p && this.route.platz !== vorher.platz) this.karte?.zeigen(p);
    if (zeichnen && this.route.fahrten !== null && this.route.fahrten !== vorher.fahrten) this.fahrtenAusschnitt();
  },
  /** Im Blatt steht ein Platz oder das Fahrtenbuch statt der Liste. */
  detailOffen() { return !!this.route.platz || this.route.fahrten !== null; },
  formularOffen() { return this.route.bearbeiten; },

  // ------------------------------------------------------------ Bedienfeld, Schnellfilter, Filter

  steuerungAufbauen() {
    $("#suchsymbol").innerHTML = icon("magnify");
    $("#sortiersymbol").innerHTML = icon("chevron-down");
    $("#menueknopf").innerHTML = icon("cog-outline");
    $("#hierknopf").innerHTML = icon("map-marker-plus");
    $("#hierknopf").onclick = () => this.neuZeigen();
    this.sortierungZeichnen();
    $("#sortierung").onchange = (e) => { this.ansicht.sort = e.target.value; this.merken(); this.richtungZeichnen(); this.zeichnen(); $("#rollen").scrollTop = 0; };
    $("#sortrichtung").onclick = () => { this.ansicht.richtung = this.ansicht.richtung === "ab" ? "auf" : "ab"; this.richtungZeichnen(); this.merken(); this.zeichnen(); $("#rollen").scrollTop = 0; };
    $("#suche").oninput = (e) => { this.ansicht.text = e.target.value; this.zeichnen(); this.ausschnittAnpassen(600); };
    $("#suche").onfocus = () => { if (!this.blatt.breit) this.blatt.setzen("voll"); };
    $("#suche").onkeydown = (e) => { if (e.key === "Enter") e.target.blur(); };
    // Einstellungen: Zahnrad in der Kartenleiste; am Handy bei ganz aufgezogenem Blatt (Kartenleiste verdeckt) im Kopf der Liste
    document.addEventListener("click", (e) => { if (e.target.closest("[data-menue]")) { this.ebenenZeigen(false); this.menueZeichnen(); } });
    $("#schnellfilter").onclick = (e) => {
      if (e.target.closest("#filterknopf")) return this.filterZeichnen();
      this.filterKlick(e);
    };
    $("#filter").addEventListener("click", (e) => this.filterKlick(e));
    // iOS schiebt die Seite für die Tastatur hoch und lässt sie danach manchmal verschoben stehen
    document.addEventListener("focusout", () => setTimeout(() => { if (!document.activeElement?.matches?.("input, textarea, select")) scrollTo(0, 0); }, 50));
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      if (!$("#ebenen").hidden) return this.ebenenZeigen(false);
      if (this.detailOffen() && !this.route.bearbeiten) location.hash = this.route.fahrten ? "#/fahrten" : "#/";
    });
    // Maus über einem Listeneintrag (Mac): Punkt auf der Karte hervorheben
    // nur mit echter Maus: auf dem Handy meldet ein Tipp sonst „hover“ und der Punkt bliebe hervorgehoben
    if (matchMedia("(hover: hover)").matches) {
      $("#liste").addEventListener("mouseover", (e) => this.hover(e.target.closest(".platz")?.dataset.id || null));
      $("#liste").addEventListener("mouseleave", () => this.hover(null));
    }
    // Navigationsknopf im Listeneintrag: Google Maps öffnen statt das Detail
    $("#liste").addEventListener("click", (e) => {
      const nav = e.target.closest("[data-nav]");
      if (nav) {
        e.preventDefault();
        e.stopPropagation();
        window.open(nav.dataset.nav, "_blank", "noopener");
      } else if (e.target.closest("[data-neu]")) this.neuZeigen();
      else if (e.target.closest("[data-import]")) this.importZeigen();
      else if (e.target.closest("[data-ha-holen]")) this.haHolen();
      else if (e.target.closest("[data-ha-verbinden]")) this.haVerbindenZeigen();
      else if (e.target.closest("[data-bestand-lokal]")) ha.wechseln("lokal");
      else if (e.target.closest("[data-installieren]")) this.installationZeigen();
      else if (e.target.closest("[data-zuruecksetzen]")) {
        Object.assign(this.ansicht, structuredClone(FILTER_LEER), { text: "" });
        $("#suche").value = "";
        this.merken();
        this.zeichnen();
        this.ausschnittAnpassen();
      }
    });
    this.blatt = new Blatt({
      wurzel: $("#blatt"), griff: $("#griff"),
      rollbereich: () => (this.detailOffen() ? $("#detail .d-rollen") : $("#rollen")),
      kleinHoehe: () => 22 + (this.detailOffen() ? ($("#detail .d-kopf")?.offsetHeight || 90) + ($("#detail .aktionen")?.offsetHeight || 0) : $("#uebersicht header").offsetHeight) + (this.untenPx || 0),
      aufStufe: (s) => { if (s === "klein") document.activeElement?.blur?.(); },
    });
  },
  merken() { const { text, ...rest } = this.ansicht; schreiben(SPEICHER.ansicht, rest); },

  /**
   * „Besuche und Übernachtungen“: im HA-Bestand immer an (dort automatisch erfasst); auf diesem Gerät von Hand in den Einstellungen
   * (Erweitert), Vorgabe aus – außer es war schon einmal Home Assistant verbunden. Aus heißt nur ausgeblendet: Besuche bleiben gespeichert.
   */
  besucheAn() {
    if (HA) return true;
    try { const w = localStorage.getItem("herbert-besuche"); if (w !== null) return w === "1"; } catch (e) { /* gesperrt */ }
    return !!ha.adresse;
  },
  /** Sichtbare Aktivitäten: in den Einstellungen abwählbare (localStorage „herbert-aktivitaeten-aus“). Nur ausgeblendet: die Daten behalten alle. */
  aktivitaetenAus() { try { const w = JSON.parse(localStorage.getItem("herbert-aktivitaeten-aus")); return Array.isArray(w) ? w : []; } catch (e) { return []; } },
  aktivitaeten() { const aus = this.aktivitaetenAus(); return AKTIVITAETEN.filter(([k]) => !aus.includes(k)); },
  besucheSetzen(an) { try { localStorage.setItem("herbert-besuche", an ? "1" : "0"); } catch (e) { /* gesperrt */ } },
  /** Wirksame Sortierung: ohne Besuche statt „Zuletzt besucht“ & Co. „Zuletzt angelegt“ (die Wahl bleibt gemerkt). */
  sortierung() { const s = SORTIERUNG[this.ansicht.sort] ? this.ansicht.sort : "zuletzt"; return !this.besucheAn() && NUR_MIT_BESUCHEN.includes(s) ? "neu" : s; },
  sortierungZeichnen() {
    $("#sortierung").innerHTML = Object.entries(SORTIERUNG).filter(([k]) => this.besucheAn() || !NUR_MIT_BESUCHEN.includes(k)).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join("");
    $("#sortierung").value = this.sortierung();
    this.richtungZeichnen();
  },
  /** Knopf für die Reihenfolge: in Worten passend zur Sortierung („neueste zuerst“), Antippen dreht sie um. */
  richtungZeichnen() {
    const ab = this.ansicht.richtung === "ab", [auf, um] = RICHTUNG[this.sortierung()], k = $("#sortrichtung");
    k.innerHTML = `${icon("swap-vertical")}<span>${ab ? um : auf}</span>`;
    k.setAttribute("aria-label", `Reihenfolge: ${ab ? um : auf}. Umkehren: ${ab ? auf : um}`);
  },

  filterZahl() {
    const a = this.ansicht;
    return a.arten.length + a.laender.length + a.ausstattung.length + a.aktivitaeten.length + (a.maxPreis >= 0) + (a.minSterne > 0) + a.unbeschrieben + !!a.vorgemerkt + (!!a.unbesucht && this.besucheAn()) + (a.maxKm > 0) + !!a.ohneNotiz;
  },

  chip(gruppe, wert, text, an, stil = "") {
    return `<button class="chip ${an ? "an" : ""}" data-gruppe="${gruppe}" data-wert="${esc(wert)}" aria-pressed="${!!an}" style="${stil}">${text}</button>`;
  },

  schnellfilterZeichnen() {
    const a = this.ansicht, n = this.filterZahl(), neu = (this.daten?.plaetze || []).filter((p) => !p.gepflegt).length, vor = (this.daten?.plaetze || []).filter((p) => p.vorgemerkt).length;
    const html = `<button class="chip" id="filterknopf" aria-label="Alle Filter">${icon("tune-variant")}Filter${n ? `<span class="zahl">${n}</span>` : ""}</button>` +
      (neu || a.unbeschrieben ? this.chip("unbeschrieben", "", `${icon("pencil")}Unbeschrieben <span class="zahl">${neu}</span>`, a.unbeschrieben) : "") +
      (vor || a.vorgemerkt ? this.chip("vorgemerkt", "", `${icon("bookmark")}Will ich hin <span class="zahl">${vor}</span>`, a.vorgemerkt) : "") +
      // Gewählte Arten bleiben als Chip sichtbar (abwählbar), die übrigen stehen unter „Filter“
      ARTEN.filter(([t]) => a.arten.includes(t)).map(([t, s]) => this.chip("arten", t, icon(s) + t, true, artFarbe(t))).join("") +
      this.chip("kostenlos", "", "Kostenlos", a.maxPreis === 0) + this.chip("gut", "", `${icon("star")}ab 4`, a.minSterne >= 4);
    if (html !== this.schnellHtml) { this.schnellHtml = html; $("#schnellfilter").innerHTML = html; }
  },

  filterZeichnen() {
    const a = this.ansicht, d = $("#filter");
    const rollen = d.querySelector(".f-rollen")?.scrollTop || 0;
    const gruppe = (titel, inhalt) => `<div><div class="ueber">${titel}</div><div class="chips">${inhalt}</div></div>`;
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Filter</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div><div class="f-rollen">` +
      gruppe("Art", ARTEN.map(([t, s]) => this.chip("arten", t, icon(s) + t, a.arten.includes(t), artFarbe(t))).join("")) +
      (() => { // Land: erst ab zwei Ländern (oder wenn noch eines gewählt ist)
        const l = this.laenderZaehlen().filter(([c]) => c);
        for (const c of a.laender) if (!l.some(([x]) => x === c)) l.push([c, 0]);
        return l.length > 1 || a.laender.length ? gruppe("Land", l.map(([c, n]) => this.chip("laender", c, `${esc(landName(c))}<span class="anzahl">${n}</span>`, a.laender.includes(c))).join("")) : "";
      })() +
      gruppe("Preis pro Nacht", PREIS_FILTER.map(([w, t]) => this.chip("preis", w, t, a.maxPreis === w)).join("")) +
      gruppe("Bewertung", [0, 2, 3, 4, 5].map((n) => this.chip("sterne", n, n ? `${icon("star")}${n === 5 ? "5" : `ab ${n}`}` : "alle", a.minSterne === n)).join("")) +
      gruppe("Ausstattung", AUSSTATTUNG.map(([k, t, s]) => this.chip("ausstattung", k, icon(s) + t, a.ausstattung.includes(k))).join("")) +
      (this.aktivitaeten().length ? gruppe("Aktivitäten", this.aktivitaeten().map(([k, t, s]) => this.chip("aktivitaeten", k, icon(s) + t, a.aktivitaeten.includes(k))).join("")) : "") +
      gruppe("Entfernung", ENTFERNUNG_FILTER.map(([w, t]) => this.chip("km", w, t, a.maxKm === w)).join("") +
        (ha.verbunden ? this.chip("bezug", "geraet", `${icon("cellphone")}von diesem Gerät`, a.bezug !== "camper") + this.chip("bezug", "camper", `${icon("rv-truck")}vom Camper`, a.bezug === "camper") : "")) +
      (a.maxKm && !this.bezugsort() ? `<p class="grau klein">${a.bezug === "camper" ? "Der Standort des Campers ist noch nicht bekannt." : "Der Standort dieses Geräts ist nicht bekannt."} Bis dahin gilt der Entfernungsfilter nicht.</p>` : "") +
      gruppe("Stand", this.chip("unbeschrieben", "", `${icon("pencil")}unbeschrieben`, a.unbeschrieben) + this.chip("ohneNotiz", "", `${icon("note-off-outline")}ohne Notiz`, a.ohneNotiz) + this.chip("vorgemerkt", "", `${icon("bookmark")}will ich hin`, a.vorgemerkt) +
        (this.besucheAn() ? this.chip("unbesucht", "", `${icon("map-marker-question-outline")}nicht besucht`, a.unbesucht) : "")) +
      `</div><div class="f-fuss"><button class="knopf" data-gruppe="zuruecksetzen" ${this.filterZahl() ? "" : "disabled"}>Zurücksetzen</button>
        <button class="knopf haupt" data-zu>${plural(this.gefiltert().length, "Platz", "Plätze")} anzeigen</button></div>`;
    d.querySelector(".f-rollen").scrollTop = rollen;
    if (!d.open) this.fensterOeffnen("#filter");
  },

  filterKlick(e) {
    const b = e.target.closest("[data-gruppe]");
    if (!b) return;
    const a = this.ansicht, { gruppe, wert } = b.dataset;
    if (["arten", "laender", "ausstattung", "aktivitaeten"].includes(gruppe)) a[gruppe] = a[gruppe].includes(wert) ? a[gruppe].filter((x) => x !== wert) : [...a[gruppe], wert];
    else if (gruppe === "preis") a.maxPreis = Number(wert);
    else if (gruppe === "sterne") a.minSterne = Number(wert);
    else if (gruppe === "kostenlos") a.maxPreis = a.maxPreis === 0 ? -1 : 0;
    else if (gruppe === "gut") a.minSterne = a.minSterne >= 4 ? 0 : 4;
    else if (gruppe === "unbeschrieben") a.unbeschrieben = !a.unbeschrieben;
    else if (gruppe === "vorgemerkt") a.vorgemerkt = !a.vorgemerkt;
    else if (gruppe === "unbesucht") a.unbesucht = !a.unbesucht;
    else if (gruppe === "ohneNotiz") a.ohneNotiz = !a.ohneNotiz;
    else if (gruppe === "km") a.maxKm = Number(wert);
    else if (gruppe === "bezug") { a.bezug = wert; if (wert === "camper") this.camperHolen(); }
    else if (gruppe === "zuruecksetzen") Object.assign(a, structuredClone(FILTER_LEER));
    this.merken();
    this.zeichnen();
    if ($("#filter").open) this.filterZeichnen();
    this.ausschnittAnpassen();
  },

  /** Nach Filter oder Suche: Karte auf die Treffer ausrichten (nur wenn sie sich geändert haben; ohne Treffer bleibt sie stehen). */
  ausschnittAnpassen(wartezeit = 200) {
    clearTimeout(this.ausschnittZeit);
    this.ausschnittZeit = setTimeout(() => {
      const liste = this.gefiltert(), sig = liste.map((p) => p.id).sort().join();
      if (!liste.length || sig === this.ausschnittSig || this.detailOffen()) return;
      this.ausschnittSig = sig;
      this.karte?.alle(liste);
    }, wartezeit);
  },

  // ------------------------------------------------------------ Einstellungen

  async menueZeichnen() {
    const d = $("#menue"), korb = this.daten?.papierkorb || [];
    this.offlineInfo = HA ? await this.offlineZaehlen().catch(() => null) : null;
    let belegt = "", dauerhaft = null;
    try { const s = await navigator.storage?.estimate?.(); if (s) belegt = `${(s.usage / 1048576).toFixed(1).replace(".", ",")} MB belegt`; } catch (e) { /* egal */ }
    try { dauerhaft = await navigator.storage?.persisted?.(); } catch (e) { /* unbekannt */ }
    const jn = (b) => (b ? "ja" : b === false ? "nein" : "?");
    const n = this.daten?.plaetze.length || 0, fotos = (this.daten?.plaetze || []).reduce((s, p) => s + p.fotos, 0);
    const rollen = d.querySelector(".f-rollen")?.scrollTop || 0;
    const zeile = (titel, klein, knopf) => `<div class="zeile"><span>${titel}<small>${klein}</small></span>${knopf}</div>`;
    const korbHtml = `<div class="block">${korb.map((k) => `<div class="zeile"><span>${esc(k.name)}<small>gelöscht am ${datum(k.geloescht)}</small></span>
        <button class="knopf flach" data-wieder="${esc(k.id)}">Zurückholen</button></div>`).join("")}</div>`;
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Einstellungen</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div><div class="f-rollen">
      <div><div class="ueber">Darstellung</div><div class="segmente" id="m-darstellung">${[["auto", "Automatisch"], ["hell", "Hell"], ["dunkel", "Dunkel"]].map(([k, t]) =>
        `<button data-darstellung="${k}" class="${this.ansicht.darstellung === k ? "an" : ""}">${t}</button>`).join("")}</div></div>
      ${ha.adresse || HA ? `<div><div class="ueber">Plätze</div><div class="segmente" id="m-bestand">
        <button data-bestand="lokal" class="${HA ? "" : "an"}">Auf diesem Gerät</button><button data-bestand="ha" class="${HA ? "an" : ""}">Home Assistant</button></div></div>` : ""}
      ${HA ? this.haDatenHtml(zeile) : `<div><div class="ueber">Deine Daten</div><div class="block">
        <div class="zeile"><span>${plural(n, "Platz", "Plätze")}, ${plural(fotos, "Foto", "Fotos")}<small>Liegt nur auf diesem Gerät, niemand sonst kann es sehen.</small></span></div>
        <div class="zeile"><span>Backup und Export<small>${this.daten?.backup ? `zuletzt ${uhrzeit(this.daten.backup)}${this.daten.aenderungen ? ", seitdem geändert" : ", aktuell"}` : "noch keines erstellt"}</small></span>
          <button class="knopf flach" id="m-backup" ${n || korb.length ? "" : "disabled"}>Exportieren</button></div>
        <div class="zeile"><span>Importieren<small>Backup, GPX, KML, GeoJSON, CSV, Google Maps, Fotos mit Ort</small></span><button class="knopf flach" id="m-import">Auswählen</button></div>
        ${ios && !installiert() ? `<div class="zeile"><span>Auf den Home-Bildschirm<small>${INSTALL_TEXT}</small></span><button class="knopf flach" id="m-install">So geht’s</button></div>` : ""}</div></div>`}
      ${ha.adresse || HA ? this.abschnitt("ha", "Home Assistant", ha.verbunden ? "verbunden" : "nicht angemeldet", this.haAnbindungHtml(zeile)) : ""}
      ${!korb.length ? "" : ha.verbunden ? this.abschnitt("korb", `Papierkorb (${PAPIERKORB_TAGE} Tage)`, plural(korb.length, "Platz", "Plätze"), korbHtml)
        : `<div><div class="ueber">Papierkorb (${PAPIERKORB_TAGE} Tage)</div>${korbHtml}</div>`}
      ${this.abschnitt("aktivitaeten", "Aktivitäten", `${this.aktivitaeten().length} von ${AKTIVITAETEN.length} sichtbar`, `<div class="block" id="m-aktivitaeten">
        <p class="grau klein">Welche Aktivitäten „In der Nähe“ in Formular, Details und Filter erscheinen. Ausblenden löscht nichts: Eingetragene bleiben gespeichert.</p>
        ${AKTIVITAETEN.map(([k, t, s]) => `<label class="zeile wahlzeile">${icon(s)}<span>${t}</span><input type="checkbox" class="schalter" data-akt="${k}" ${this.aktivitaetenAus().includes(k) ? "" : "checked"}></label>`).join("")}</div>`)}
      <div><div class="ueber">App</div><div class="block">
        <div class="zeile"><span>${TESTVERSION ? "Testversion" : "Version"} ${VERSION}<small id="m-updatestand">Wird bei jedem Start geprüft${this.updateGeprueft ? `, zuletzt ${uhrzeit(new Date(this.updateGeprueft).toISOString())}` : ""}.</small></span>
          <button class="knopf flach" id="m-update">Nach Update suchen</button></div>
        <div class="zeile"><span>Datenschutz und Lizenzen<small>Was auf dem Gerät bleibt, wer etwas mitbekommt; Software und Kartenquellen</small></span><button class="knopf flach" data-info="datenschutz">Lesen</button></div></div></div>
      ${this.abschnitt("erweitert", "Erweitert", "", `<div class="block">
        ${ha.adresse || HA ? "" : zeile("Mit Home Assistant verbinden", "Nur mit eigener Home-Assistant-Installation und der Integration „Frag Herbert“.", `<button class="knopf flach" id="m-ha-verbinden">Verbinden</button>`)}
        <label class="zeile"><span>Besuche und Übernachtungen<small>${HA ? "Mit Home Assistant immer an: Besuche und Nächte erfasst der Camper selbst."
          : "Wann du wo warst und wie viele Nächte. Aus: nur ausgeblendet, eingetragene Besuche bleiben gespeichert."}</small></span>
          <input type="checkbox" class="schalter" id="m-besuche" ${this.besucheAn() ? "checked" : ""} ${HA ? "disabled" : ""}></label>
        ${zeile("Alle Daten auf diesem Gerät löschen", "Plätze, Fotos, Kopie aus Home Assistant, Offline-Karten, Einstellungen", `<button class="knopf flach warnung" id="m-loeschen">Löschen …</button>`)}
        <details><summary>Diagnose</summary><p>HTTPS ${jn(window.isSecureContext)} · Offline-Dienst ${navigator.serviceWorker?.controller ? "aktiv" : "nicht aktiv"} · Speicher dauerhaft ${jn(dauerhaft)}${belegt ? ` · ${belegt}` : ""} · ${installiert() ? "installiert" : "im Browser"}${this.swFehler ? ` · Fehler: ${esc(this.swFehler)}` : ""}</p></details></div>`)}</div>`;
    // Aufgeklappte Abschnitte merken (auch über das Neuzeichnen hinweg)
    d.querySelectorAll("details[data-m]").forEach((x) => (x.ontoggle = () => {
      x.open ? this.menueOffen.add(x.dataset.m) : this.menueOffen.delete(x.dataset.m);
      try { localStorage.setItem("herbert-einstellungen-offen", JSON.stringify([...this.menueOffen])); } catch (e) { /* gesperrt */ }
    }));
    d.querySelector(".f-rollen").scrollTop = rollen;
    this.fensterOeffnen("#menue");
    $("#m-darstellung").onclick = (e) => {
      const b = e.target.closest("[data-darstellung]");
      if (!b) return;
      this.darstellungSetzen(b.dataset.darstellung);
      d.querySelectorAll("[data-darstellung]").forEach((x) => x.classList.toggle("an", x === b));
    };
    if ($("#m-backup")) $("#m-backup").onclick = () => { d.close(); this.backupZeigen(); };
    if ($("#m-import")) $("#m-import").onclick = () => { d.close(); this.importZeigen(); };
    this.haBlockVerdrahten(d);
    if ($("#m-install")) $("#m-install").onclick = () => this.installationZeigen();
    d.querySelectorAll("[data-info]").forEach((b) => (b.onclick = () => this.infoZeigen(b.dataset.info)));
    $("#m-update").onclick = async (e) => {
      const k = e.currentTarget, anzeige = $("#m-updatestand");
      k.disabled = true;
      anzeige.textContent = "Suche nach Update …";
      this.sofortNeu = true; // ausdrücklich gewünscht: nach der Übernahme gleich neu laden
      const r = await this.updatePruefen();
      this.sofortNeu = false;
      k.disabled = false;
      if (r === "neu") { anzeige.textContent = "Neue Version geladen – wird gestartet …"; setTimeout(() => location.reload(), 1500); }
      else {
        anzeige.textContent = { aktuell: `${VERSION} ist die neueste Version.`, offline: "Keine Verbindung – später erneut versuchen.", kein: "Der Offline-Dienst ist hier nicht aktiv.",
          fehler: "Das Update konnte nicht geladen werden. Die bisherige Version läuft weiter." }[r];
        // Falls trotzdem etwas klemmt: hier (statt einer eigenen Zeile) die App-Dateien frisch holen
        if (r !== "offline") anzeige.insertAdjacentHTML("beforeend", ` <button class="mehr" id="m-reparieren">Klemmt etwas? App-Dateien neu laden</button>`);
        const rep = $("#m-reparieren");
        if (rep) rep.onclick = async () => {
          if (await this.frage({ titel: "App-Dateien neu laden?", text: "Die App wird frisch geladen. Plätze, Fotos und Karten bleiben erhalten.", knopf: "Neu laden" })) this.appNeuLaden();
        };
      }
    };
    $("#m-loeschen").onclick = () => this.loeschenZeigen();
    if (!HA) $("#m-besuche").onchange = (e) => {
      this.besucheSetzen(e.target.checked);
      this.sortierungZeichnen();
      this.listeHtml = this.detailHtml = null; // alles neu zeichnen: Besuche ein- oder ausblenden
      this.karte?.markerNeu();
      this.hinweisWaehlen();
      this.zeichnen();
      this.meldung(e.target.checked ? "Besuche und Übernachtungen sind an." : "Besuche und Übernachtungen sind ausgeblendet – nichts gelöscht.");
    };
    d.querySelectorAll("[data-akt]").forEach((x) => (x.onchange = () => {
      const aus = [...d.querySelectorAll("[data-akt]")].filter((y) => !y.checked).map((y) => y.dataset.akt);
      try { localStorage.setItem("herbert-aktivitaeten-aus", JSON.stringify(aus)); } catch (e) { /* gesperrt */ }
      this.ansicht.aktivitaeten = this.ansicht.aktivitaeten.filter((k) => !aus.includes(k)); // kein unsichtbarer Filter
      this.merken();
      d.querySelector('[data-m="aktivitaeten"] .kurz').textContent = `${AKTIVITAETEN.length - aus.length} von ${AKTIVITAETEN.length} sichtbar`;
      this.listeHtml = this.detailHtml = null;
      this.zeichnen();
    }));
    d.querySelectorAll("[data-wieder]").forEach((b) => (b.onclick = async () => { await this.aktion(() => quelle.wiederherstellen(b.dataset.wieder), b, this.formularOffen() ? undefined : platzLink(b.dataset.wieder)); d.close(); }));
  },

  // ------------------------------------------------------------ Home Assistant (KONZEPT-WEBAPP.md 12.2.1)

  /** Einklappbarer Abschnitt in den Einstellungen; der Zustand bleibt (localStorage „herbert-einstellungen-offen“). */
  abschnitt(id, titel, kurz, inhalt) {
    if (!this.menueOffen) { try { this.menueOffen = new Set(JSON.parse(localStorage.getItem("herbert-einstellungen-offen")) || []); } catch (e) { this.menueOffen = new Set(); } }
    return `<details class="abschnitt" data-m="${id}" ${this.menueOffen.has(id) ? "open" : ""}><summary><span class="ueber">${titel}</span><span class="kurz">${kurz}</span>${icon("chevron-down", "pfeil")}</summary>${inhalt}</details>`;
  },

  /** HA-Bestand: Plätze aus HA – Stand und Abgleich, Fotos offline, Export (immer sichtbar). */
  haDatenHtml(zeile) {
    const n = this.daten?.plaetze.length || 0, stand = this.daten?.gelesen ? `Stand ${uhrzeit(this.daten.gelesen)}` : "noch nicht geholt";
    return `<div><div class="ueber">Plätze aus Home Assistant</div><div class="block">
        ${zeile(plural(n, "Platz", "Plätze"), `${stand}. Was du hier änderst, geht beim nächsten Abgleich nach Home Assistant.`, `<button class="knopf flach" id="m-ha-holen" ${ha.verbunden ? "" : "disabled"}>Abgleichen</button>`)}
        ${zeile("Exportieren", "Als Datei, mit oder ohne Fotos, oder als KML.", `<button class="knopf flach" id="m-backup" ${n ? "" : "disabled"}>Exportieren</button>`)}
        ${zeile("Importieren", "Backup, Dateien mit Datum, Fotos mit Ort – geht beim nächsten Abgleich nach Home Assistant.", `<button class="knopf flach" id="m-import">Auswählen</button>`)}
        ${zeile("Fahrtenbuch", "Gemessene Fahrten mit Route und die Stellplätze dazwischen.", `<button class="knopf flach" id="m-fahrtenbuch">Öffnen</button>`)}
        ${this.offlineInfo ? (({ n: nf, v, g, bytes }) => zeile("Fotos offline", `${v} von ${nf} Vorschauen auf diesem Gerät${this.vorabStand ? ` · ${this.vorabStand}` : ""}`, "")
          + `<label class="zeile"><span>Fotos in voller Größe offline<small>${g} von ${nf} auf diesem Gerät${bytes ? `, alle zusammen etwa ${(bytes / 1048576).toFixed(0)} MB` : ""}. Sonst lädt die App ein großes Foto erst beim Ansehen.</small></span>
            <input type="checkbox" class="schalter" id="m-fotos-offline" ${this.fotosOffline() ? "checked" : ""} ${ha.verbunden ? "" : "disabled"}></label>`)(this.offlineInfo) : ""}</div></div>`;
  },

  /** Anbindung an HA (einklappbar): Anmeldung, einmalige Übernahme der Plätze dieses Geräts. */
  haAnbindungHtml(zeile) {
    return `<div class="block">
        ${ha.verbunden ? zeile("Verbunden", esc(ha.adresse), `<button class="knopf flach" id="m-ha-abmelden">Abmelden</button>`)
          : zeile("Nicht angemeldet", esc(ha.adresse || ""), `<button class="knopf flach" id="m-ha-verbinden">Verbinden</button>`)}
        ${HA && ha.verbunden ? zeile("Plätze von diesem Gerät übernehmen", "Einmalig: deine Plätze aus „Auf diesem Gerät“ mit Vorschau nach Home Assistant.", `<button class="knopf flach" id="m-ha-lokal">Übernehmen</button>`) : ""}</div>`;
  },
  haBlockVerdrahten(d) {
    const k = (id, fn) => { const b = d.querySelector(id); if (b) b.onclick = fn; };
    k("#m-ha-verbinden", () => this.haVerbindenZeigen());
    k("#m-ha-lokal", () => this.haLokalUebernehmen());
    k("#m-fahrtenbuch", () => { d.close(); location.hash = "#/fahrten"; });
    const fo = d.querySelector("#m-fotos-offline");
    if (fo) fo.onchange = () => this.fotosOfflineSetzen(fo.checked);
    k("#m-ha-holen", async (e) => { e.currentTarget.disabled = true; await this.haHolen(); if ($("#menue").open) this.menueZeichnen(); });
    k("#m-ha-abmelden", async () => {
      const offen = Object.keys((await speicher.meta("ha-warteschlange").catch(() => null)) || {}).length;
      if (await this.frage({ titel: "Von Home Assistant abmelden?", text: `Die Kopie der Plätze aus Home Assistant wird von diesem Gerät gelöscht. In Home Assistant ändert sich nichts.${offen ? `\n\nAchtung: ${plural(offen, "Änderung ist", "Änderungen sind")} noch nicht in Home Assistant und ${offen === 1 ? "geht" : "gehen"} verloren.` : ""}`, knopf: "Abmelden", warnung: true })) ha.abmelden();
    });
    const seg = d.querySelector("#m-bestand");
    if (seg) seg.onclick = (e) => { const b = e.target.closest("[data-bestand]"); if (b && b.dataset.bestand !== BESTAND) ha.wechseln(b.dataset.bestand); };
  },
  /** Adresse eingeben und zur Anmeldeseite von HA. */
  haVerbindenZeigen() {
    const d = $("#frage");
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Mit Home Assistant verbinden</h2></div><div class="f-rollen">
      <p class="grau">Die Plätze aus deiner Home Assistant erscheinen dann hier, auch offline. Was du daran änderst, geht zurück nach Home Assistant. Deine Plätze auf diesem Gerät bleiben getrennt davon erhalten.</p>
      <div class="formular schlicht"><label class="feld"><span class="ueber">Adresse von Home Assistant</span><input id="ha-adresse" type="url" inputmode="url" autocomplete="url" placeholder="https://…" value="${esc(ha.adresse || "")}"></label></div>
      <p class="grau klein">Du meldest dich auf der Seite von Home Assistant an. Dort braucht es die Integration „Frag Herbert“ und diese App in „cors_allowed_origins“.</p></div>
      <div class="f-fuss"><button class="knopf" value="nein">Abbrechen</button><button class="knopf haupt" style="flex:1" value="ja">Anmelden</button></div>`;
    d.returnValue = "nein";
    d.onclick = (e) => {
      const b = e.target.closest("button");
      if (b?.value === "nein" || e.target === d) return d.close();
      if (b?.value !== "ja") return;
      try { ha.anmelden($("#ha-adresse").value); } catch (x) { this.meldung(x.message, true); }
    };
    d.showModal();
  },
  /**
   * Mit HA abgleichen und neu zeichnen: holen, dann offene Änderungen schicken (ha.abgleichen). still: ohne Erfolgsmeldung
   * (Start, Zurückkehren, automatisch nach einer Änderung).
   */
  async haHolen(still = false) {
    if (!HA || !ha.verbunden || this.haLaeuft) return;
    if (!navigator.onLine) { if (!still) this.meldung("Keine Verbindung – Änderungen bleiben vorgemerkt, es gilt der zuletzt geholte Stand."); return; }
    this.haLaeuft = true;
    clearTimeout(this.haPlan);
    try {
      const offen = Object.keys(this.daten?.offen || {}).length + (this.daten?.fotosOffen || 0);
      const z = offen ? await ha.abgleichen() : await ha.standHolen();
      await ha.steckbriefHolen().catch(() => {}); // Zusatz: ohne Steckbrief bleibt der zuletzt geholte
      this.haZuletzt = Date.now();
      this.haFehlerZeit = 0;
      await this.laden();
      this.vorabLaden();
      if (still) return;
      if (offen) this.meldung(z.fehler.length ? `Nicht übernommen: ${z.fehler[0]}` : z.offen ? `${plural(z.geschickt, "Änderung", "Änderungen")} übertragen, ${z.offen} offen` : `${plural(z.geschickt, "Änderung", "Änderungen")} in Home Assistant übernommen`, !!z.fehler.length);
      else this.meldung(z.art === "ganz" ? `${plural(z.plaetze, "Platz", "Plätze")} aus Home Assistant geholt` : z.plaetze ? `${plural(z.plaetze, "Platz", "Plätze")} geändert` : "Aktuell – nichts Neues in Home Assistant");
    } catch (e) {
      this.haFehlerZeit = Date.now();
      this.meldung(e.message, true);
      this.hinweisWaehlen();
    } finally { this.haLaeuft = false; }
  },
  /** Nach einer Änderung im HA-Bestand: 5 s später abgleichen (mehrere Änderungen kurz hintereinander gehen zusammen). Nach einem
   *  Fehler frühestens nach einer Minute wieder von selbst. */
  haPlanen() {
    if (!HA || !ha.verbunden || this.haLaeuft || this.formularOffen()) return;
    const offen = Object.values(this.daten?.offen || {}).filter((e) => !e.fehler);
    if ((!offen.length && !this.daten?.fotosOffen) || Date.now() - (this.haFehlerZeit || 0) < 60000) return;
    clearTimeout(this.haPlan);
    this.haPlan = setTimeout(() => this.haHolen(true), 5000);
  },

  /**
   * Alle Daten auf diesem Gerät löschen. Zwei Schritte, damit nichts aus Versehen passiert: erst genau zeigen, was weg ist (mit Zahlen)
   * und ein Backup anbieten, dann nur nach Eintippen von „LÖSCHEN“. In Home Assistant ändert sich nichts; die Anmeldung wird widerrufen.
   */
  async loeschenZeigen() {
    const d = $("#frage"), b = await speicher.bestaende(), lokal = b.lokal || { plaetze: 0, fotos: 0 };
    const backup = HA ? null : this.daten?.backup, geaendert = !HA && this.daten?.aenderungen;
    const punkte = [
      `<b>${plural(lokal.plaetze, "Platz", "Plätze")} und ${plural(lokal.fotos, "Foto", "Fotos")}</b> auf diesem Gerät, auch der Papierkorb`,
      ...(b.ha ? [`die Kopie aus Home Assistant (${plural(b.ha.plaetze, "Platz", "Plätze")}) und die Anmeldung dort – <b>in Home Assistant selbst ändert sich nichts</b>${HA && Object.keys(this.daten?.offen || {}).length ? `; <b>${plural(Object.keys(this.daten.offen).length, "Änderung", "Änderungen")} noch nicht übertragen</b>` : ""}`] : []),
      "gespeicherte Kartenausschnitte (offline) und alle Einstellungen",
    ];
    const sicherung = !lokal.plaetze ? "" : HA ? `<p class="aufruf">${icon("information-outline")}<span>Für ein Backup deiner Plätze auf diesem Gerät zuerst unter Einstellungen → Plätze zu „Auf diesem Gerät“ wechseln.</span></p>`
      : backup && !geaendert ? `<p class="grau">Letztes Backup ${uhrzeit(backup)}, seitdem unverändert.</p>`
      : `<p class="aufruf">${icon("information-outline")}<span>${backup ? `Seit dem letzten Backup (${uhrzeit(backup)}) hat sich etwas geändert.` : "Es gibt noch kein Backup."} Ohne Backup sind die Plätze unwiederbringlich weg.</span><button class="knopf flach" data-l="backup">Backup</button></p>`;
    const schritt1 = () => {
      d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Alle Daten auf diesem Gerät löschen?</h2></div><div class="f-rollen text">
        <p>Gelöscht werden:</p><ul class="liste-punkte">${punkte.map((x) => `<li>${x}</li>`).join("")}</ul>${sicherung}
        <p>Das lässt sich nicht rückgängig machen. Danach startet Frag Herbert wie neu.</p></div>
        <div class="f-fuss"><button class="knopf" data-l="nein">Abbrechen</button><button class="knopf warnung" style="flex:1" data-l="weiter">Weiter</button></div>`;
    };
    const schritt2 = () => {
      d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1">Wirklich alles löschen?</h2></div><div class="f-rollen text">
        <p>Zur Bestätigung bitte <b>LÖSCHEN</b> eintippen.</p>
        <div class="formular schlicht"><label class="feld"><span class="ueber">Bestätigung</span><input id="l-wort" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="done"></label></div></div>
        <div class="f-fuss"><button class="knopf" data-l="nein">Abbrechen</button><button class="knopf warnung" style="flex:1" data-l="loeschen" disabled>${lokal.plaetze ? `${plural(lokal.plaetze, "Platz", "Plätze")} und alles andere löschen` : "Alles löschen"}</button></div>`;
      const feld = $("#l-wort"), knopf = d.querySelector('[data-l="loeschen"]');
      feld.oninput = () => (knopf.disabled = feld.value.trim().toUpperCase() !== "LÖSCHEN");
      feld.focus();
    };
    d.onclick = async (e) => {
      const k = e.target.closest("[data-l]")?.dataset.l;
      if (k === "nein" || e.target === d) return d.close();
      if (k === "backup") { d.close(); $("#menue").close(); return this.backupZeigen(); }
      if (k === "weiter") return schritt2();
      if (k !== "loeschen" || $("#l-wort").value.trim().toUpperCase() !== "LÖSCHEN") return;
      d.querySelectorAll("button, input").forEach((x) => (x.disabled = true));
      try {
        await ha.vergessen();
        quelle.bilderVergessen();
        await speicher.allesLoeschen();
        for (const n of await caches.keys().catch(() => [])) if (n === "herbert-karte") await caches.delete(n);
        try { localStorage.clear(); sessionStorage.clear(); } catch (x) { /* gesperrt */ }
        location.replace(APP_URL);
      } catch (x) {
        d.close();
        this.meldung(`Nicht gelöscht: ${x.message}`, true);
      }
    };
    schritt1();
    d.showModal();
  },

  /** Datenschutz oder Lizenzen (info.js), über den Einstellungen. */
  /** Datenschutz und Lizenzen in einem Fenster, oben umschaltbar. */
  infoZeigen(art) {
    const d = $("#info"), lizenzen = art === "lizenzen";
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>${lizenzen ? "Lizenzen" : "Datenschutz"}</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div>
      <div class="f-rollen text"><div class="segmente">${[["datenschutz", "Datenschutz"], ["lizenzen", "Lizenzen"]].map(([k, t]) => `<button data-info="${k}" class="${(k === "lizenzen") === lizenzen ? "an" : ""}">${t}</button>`).join("")}</div>
      ${lizenzen ? LIZENZEN : DATENSCHUTZ}</div>`;
    d.querySelectorAll("[data-info]").forEach((b) => (b.onclick = () => this.infoZeigen(b.dataset.info)));
    this.fensterOeffnen("#info");
  },

  // ------------------------------------------------------------ Backup

  /**
   * Export (KONZEPT-WEBAPP.md 12.8.2): erst wählen (Plätze, Format, Fotos), dann erstellen und sichern oder teilen.
   * HA-Bestand: vorher den neuesten Stand holen (sonst „Stand vom …“); große Fotos, die nicht auf dem Gerät liegen, lädt der Export
   * aus HA nach (Anzahl und Größe stehen vorher da) – oder nur mit Vorschauen bzw. ohne Fotos.
   */
  async backupZeigen() {
    const d = $("#backup");
    const bild = (inhalt, fuss) => (d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Exportieren</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div><div class="f-rollen">${inhalt}</div><div class="f-fuss">${fuss}</div>`);
    let stand = "", da = null, fotoDaten = new Map();
    if (HA) {
      bild(`<p>Hole den neuesten Stand aus Home Assistant …</p>`, "");
      this.fensterOeffnen("#backup");
      const t0 = Date.now();
      if (ha.verbunden && navigator.onLine) {
        for (let i = 0; this.haLaeuft && i < 50; i++) await new Promise((ok) => setTimeout(ok, 500)); // läuft schon: abwarten
        await this.haHolen(true);
      }
      if (!d.open) return;
      const gelesen = this.daten?.gelesen ? uhrzeit(this.daten.gelesen) : "unbekannt";
      stand = (this.haZuletzt || 0) >= t0 ? `Aktueller Stand aus Home Assistant (${gelesen}).` : `<b>${ha.verbunden ? "Home Assistant ist gerade nicht erreichbar" : "Nicht bei Home Assistant angemeldet"}</b> – exportiert wird der Stand vom ${gelesen}.`;
      da = await speicher.bildSchluessel().catch(() => new Set());
      fotoDaten = new Map((await speicher.alles()).fotos.map((f) => [f.id, f]));
    }
    const alle = this.daten?.plaetze || [], gefiltert = this.gefiltert(), korb = this.daten?.papierkorb?.length || 0;
    const w = { umfang: "alle", format: "herbert", fotoart: "gross", notiz: true, ids: new Set(alle.map((p) => p.id)) };
    const wahl = (name, wert, text, klein) => `<label class="zeile"><input type="radio" name="${name}" value="${wert}" ${w[name] === wert ? "checked" : ""}><span>${text}${klein ? `<small>${klein}</small>` : ""}</span></label>`;
    const mb = (b) => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0).replace(".", ",")} MB`;
    const zeichnen = () => {
      const liste = w.umfang === "alle" ? null : w.umfang === "filter" ? gefiltert.map((p) => p.id) : alle.filter((p) => w.ids.has(p.id)).map((p) => p.id);
      const gewaehlt = liste ? alle.filter((p) => liste.includes(p.id)) : alle, n = gewaehlt.length;
      const fotos = gewaehlt.reduce((s, p) => s + (p.fotos || 0), 0), herbert = w.format === "herbert";
      // HA-Bestand: was müsste aus HA nachgeladen werden?
      const ids = gewaehlt.flatMap((p) => p.fotoliste.map((f) => f.name));
      const fehltG = HA ? ids.filter((id) => !da.has(`${id}|g`)) : [], fehltV = HA ? ids.filter((id) => !da.has(`${id}|v`)) : [];
      const bekannt = fehltG.map((id) => fotoDaten.get(id)?.groesse).filter(Boolean);
      const laden = !fehltG.length ? "alle liegen schon auf diesem Gerät"
        : `${fehltG.length} von ${fotos} werden aus Home Assistant geladen, ${bekannt.length ? `etwa ${mb((bekannt.reduce((s, x) => s + x, 0) / bekannt.length) * fehltG.length)}` : "Größe unbekannt"}. Unterwegs kostet das mobile Daten – am besten im WLAN des Campers.`;
      const hinweis = !herbert ? `Für andere Programme: Name, Ort${w.notiz ? " und Notiz" : ""}; Besuche, Fotos und Bewertungen fehlen. Google My Maps nimmt höchstens 2 000 Orte je Datei.${n > 2000 ? " <b>Hier sind es mehr.</b>" : ""}`
        : HA ? "Die Datei lässt sich unter „Auf diesem Gerät“ oder auf einem anderen Gerät einlesen. Sie enthält Besuche, Notizen und die genauen Orte."
        : liste ? "Enthält Besuche, Notizen und die genauen Orte der gewählten Plätze. Beim Einlesen anderswo wird nichts gelöscht."
        : w.fotoart === "gross" ? "Sichert alle Daten, auch den Papierkorb. Am besten in einen Ordner legen, der selbst gesichert wird (z. B. iCloud Drive)."
        : "Ohne Fotos zählt der Export nicht als vollständige Sicherung.";
      const fotoWahl = !herbert ? `<label class="zeile"><span>Mit Notiz</span><input type="checkbox" class="schalter" id="e-notiz" ${w.notiz ? "checked" : ""}></label>`
        : HA ? wahl("fotoart", "gross", `Mit Fotos in voller Größe (${fotos})`, laden)
          + wahl("fotoart", "vorschau", "Nur Vorschauen", `kleiner${fehltV.length ? `; ${fehltV.length} werden aus Home Assistant geladen` : ""}`)
          + wahl("fotoart", "ohne", "Ohne Fotos")
        : `<label class="zeile"><span>Mit Fotos<small>${plural(fotos, "Foto", "Fotos")}; große Exporte werden ab 500 MB aufgeteilt</small></span><input type="checkbox" class="schalter" id="e-fotos" ${w.fotoart === "gross" ? "checked" : ""}></label>`;
      bild(`${stand ? `<p class="grau klein">${stand}</p>` : ""}<div class="block">${wahl("umfang", "alle", `Alle Plätze (${alle.length})`, korb && herbert ? `dazu ${plural(korb, "Platz", "Plätze")} im Papierkorb` : "")}
          ${gefiltert.length < alle.length ? wahl("umfang", "filter", `Aktueller Filter (${gefiltert.length})`) : ""}
          ${wahl("umfang", "einzeln", "Einzeln auswählen", w.umfang === "einzeln" ? `${n} gewählt` : "")}</div>
        ${w.umfang === "einzeln" ? `<div class="block i-liste"><label class="zeile"><input type="checkbox" id="e-alle" ${n === alle.length ? "checked" : ""}><span><b>Alle</b></span></label>${alle.map((p) => `<label class="zeile i-zeile"><input type="checkbox" data-e="${esc(p.id)}" ${w.ids.has(p.id) ? "checked" : ""}><span>${esc(p.name)}<small>${esc([p.art, p.letzter_besuch && this.besucheAn() && datum(p.letzter_besuch)].filter(Boolean).join(" · "))}</small></span></label>`).join("")}</div>` : ""}
        <div class="block">${wahl("format", "herbert", "Frag Herbert", "alle Daten, wieder einlesbar")}${wahl("format", "kml", "KML", "für Google My Maps, Navis und andere Apps")}</div>
        <div class="block">${fotoWahl}</div>
        <p class="grau klein">${hinweis}</p>`,
        `<button class="knopf haupt" style="flex:1" id="b-erstellen" ${n ? "" : "disabled"}>${n ? `${plural(n, "Platz", "Plätze")} exportieren` : "Nichts ausgewählt"}</button>`);
      const rollen = d.querySelector(".f-rollen");
      const neu = () => { const pos = rollen.scrollTop; zeichnen(); d.querySelector(".f-rollen").scrollTop = pos; };
      d.querySelectorAll('input[type="radio"]').forEach((r) => (r.onchange = () => { w[r.name] = r.value; neu(); }));
      d.querySelectorAll("[data-e]").forEach((h) => (h.onchange = () => { h.checked ? w.ids.add(h.dataset.e) : w.ids.delete(h.dataset.e); neu(); }));
      if ($("#e-alle")) $("#e-alle").onchange = (e) => { w.ids = new Set(e.target.checked ? alle.map((p) => p.id) : []); neu(); };
      if ($("#e-fotos")) $("#e-fotos").onchange = (e) => { w.fotoart = e.target.checked ? "gross" : "ohne"; zeichnen(); };
      if ($("#e-notiz")) $("#e-notiz").onchange = (e) => { w.notiz = e.target.checked; zeichnen(); };
      $("#b-erstellen").onclick = async () => {
        const nachladen = HA && ha.verbunden && w.fotoart !== "ohne" && (w.fotoart === "gross" ? fehltG : fehltV).length ? (k) => ha.bildHolen(k, { merken: false }) : null;
        bild(`<p id="b-stand">${nachladen ? "Lade Fotos aus Home Assistant …" : "Export wird erstellt …"}</p>`, "");
        let e;
        try {
          if (herbert) {
            e = await backupErstellen(VERSION, { ids: liste, mitFotos: w.fotoart !== "ohne", nurVorschau: w.fotoart === "vorschau", nachladen }, (x, y, schritt) => {
              const z = $("#b-stand");
              if (z) z.textContent = schritt === "laden" ? `Lade Fotos aus Home Assistant … ${x} von ${y}` : `Export wird erstellt … ${x} von ${y}`;
            });
            if (HA) e.vollstaendig = false; // die Sicherung des HA-Bestands ist HA selbst
          } else { const datei = kmlErstellen(gewaehlt, { notiz: w.notiz }); e = { dateien: [datei], groesse: datei.size, plaetze: n, fotos: 0, fehlend: 0, vollstaendig: false }; }
        } catch (x) { return bild(`<p>Der Export ist fehlgeschlagen: ${esc(x.message)}</p>`, `<button class="knopf haupt" style="flex:1" data-zu>Schließen</button>`); }
        if (d.open) this.exportSichern(e, bild);
      };
    };
    zeichnen();
    if (!d.open) this.fensterOeffnen("#backup");
  },

  /** Fertigen Export sichern oder teilen (iPhone: Teilen-Menü, sonst Download). Nur „alle mit Fotos“ zählt als Backup. */
  exportSichern(e, bild) {
    const d = $("#backup");
    // nur iOS: Chrome auf Android lehnt .zip und .kml im Teilen-Menü ab („Permission denied“), obwohl canShare true meldet
    const teilen = ios && !!navigator.canShare?.({ files: e.dateien });
    const mb = (e.groesse / 1048576).toFixed(1).replace(".", ",");
    bild(`<p>${plural(e.plaetze, "Platz", "Plätze")}${e.fotos ? ` und ${plural(e.fotos, "Foto", "Fotos")}` : ""}, ${mb} MB${e.dateien.length > 1 ? `, aufgeteilt in ${e.dateien.length} Dateien. Zum Einlesen alle nacheinander öffnen.` : "."}${e.fehlend ? ` ${plural(e.fehlend, "Foto fehlt", "Fotos fehlen")}, weil die Bilddaten nicht lesbar sind.` : ""}</p>
      <p class="grau klein">${teilen ? "Zum Sichern „In Dateien sichern“ und iCloud Drive wählen, dann überlebt es auch ein verlorenes Gerät." : "Lege die Datei am besten in einen Ordner, der selbst gesichert wird."} Die Datei enthält die genauen Orte.</p>`,
      `<button class="knopf haupt" style="flex:1" id="b-sichern">${teilen ? "Sichern oder teilen" : e.dateien.length > 1 ? `${e.dateien.length} Dateien herunterladen` : "Herunterladen"}</button>`);
    $("#b-sichern").onclick = async () => {
      try {
        if (teilen) await navigator.share({ files: e.dateien });
        else {
          for (const datei of e.dateien) {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(datei);
            a.download = datei.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
            await new Promise((ok) => setTimeout(ok, 400)); // mehrere Downloads nacheinander, sonst blockt der Browser
          }
        }
      } catch (x) {
        if (x.name !== "AbortError") this.meldung(`Fehler: ${x.message}`, true);
        return; // abgebrochen: nicht als gesichert zählen
      }
      if (e.vollstaendig) await speicher.backupGemerkt(e.zeit, e.stand);
      d.close();
      await this.laden();
      this.meldung(e.vollstaendig ? "Backup gesichert" : "Export gesichert");
    };
  },

  // ------------------------------------------------------------ Import

  importZeigen() {
    if (this.formularOffen()) return this.meldung("Erst speichern oder abbrechen.");
    const d = $("#import");
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Importieren</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div>
      <div class="f-rollen"><div class="block">
        <label class="zeile wahlzeile">${icon("map")}<span>Datei wählen<small>Backup, GPX, KML/KMZ, GeoJSON, CSV oder Google Takeout („Saved Places.json“)</small></span><input type="file" id="i-datei" hidden></label>
        <label class="zeile wahlzeile">${icon("image-plus")}<span>Fotos mit Ort<small>Legt Plätze dort an, wo die Fotos aufgenommen wurden</small></span><input type="file" id="i-fotos" accept="image/jpeg,image/*" multiple hidden></label>${android ? `
        <label class="zeile wahlzeile">${icon("image-plus")}<span>Fotos mit Ort aus „Dateien“<small>Falls die Fotos sonst keinen Ort haben: Die Foto-Auswahl von Android entfernt ihn</small></span><input type="file" id="i-fotodateien" multiple hidden></label>` : ""}</div>
        <p class="grau klein">${HA ? "Vor dem Übernehmen siehst du, was gefunden wurde. Übernommenes geht beim nächsten Abgleich nach Home Assistant."
          : "Vor dem Übernehmen siehst du, was gefunden wurde. Nichts wird hochgeladen."}</p></div>`;
    $("#i-datei").onchange = (e) => { const f = e.target.files[0]; if (f) this.importLesen(f); };
    for (const i of ["#i-fotos", "#i-fotodateien"]) if ($(i)) $(i).onchange = (e) => { const f = [...e.target.files]; if (f.length) this.importFotos(f, i === "#i-fotodateien"); };
    this.fensterOeffnen("#import");
  },

  importBild(titel, inhalt, fuss) {
    const d = $("#import");
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1">${esc(titel)}</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div><div class="f-rollen">${inhalt}</div><div class="f-fuss">${fuss}</div>`;
    return d;
  },
  importFehler(text) { this.importBild("Importieren", `<p>${esc(text)}</p>`, `<button class="knopf" id="i-zurueck">Zurück</button><button class="knopf haupt" style="flex:1" data-zu>Schließen</button>`); $("#i-zurueck").onclick = () => this.importZeigen(); },

  async importLesen(datei) {
    this.importBild("Importieren", `<p>Datei wird gelesen …</p>`, "");
    let r;
    try { r = await dateiLesen(datei); } catch (e) { return this.importFehler(e.message); }
    if (r.backup) return this.einspielenZeigen(datei);
    const { plaetze: bestand } = await speicher.alles();
    await quelle.laenderLaden(); // Land aus den Koordinaten, wo die Datei keines nennt
    // HA-Bestand: das Datum ist zuerst der Besuch (abwählbar); Einträge ohne Datum kommen als „nicht besucht“
    let tauschen = false, besuche = HA, art = "", eintraege, aus, antworten;
    const mitDatum = r.kandidaten.some((k) => k.datum), ohneArt = r.kandidaten.some((k) => !k.art);
    // Ohne IDs und Änderungszeiten zählt nur der Ort. Treffer im Umkreis bleiben abgewählt, außer gleicher Name ≤ 30 m (füllt nur leere Felder).
    const rechnen = () => {
      const kand = r.kandidaten;
      ({ eintraege } = abgleichen({ bestand, plaetze: quelle.kandidatenAlsPlaetze(kand, { besuche, art }), mitZeiten: false }));
      eintraege.forEach((e, i) => (e.k = kand[i]));
      antworten = eintraege.map(() => []);
      aus = new Set();
    };
    rechnen();
    const zeigen = () => this.vorschau({
      titel: `Aus ${r.quelle}`, eintraege, aus, antworten,
      kopf: () => `${r.doppelt || r.ohneOrt || r.fotolinks || r.bilderFehlen ? `<p class="grau klein">${[r.doppelt && `${plural(r.doppelt, "Eintrag war", "Einträge waren")} doppelt.`, r.ohneOrt && `${plural(r.ohneOrt, "Eintrag hat", "Einträge haben")} keine Koordinaten und ${r.ohneOrt === 1 ? "fehlt" : "fehlen"}.`,
          r.fotolinks && `${plural(r.fotolinks, "Fotolink ins Netz wird", "Fotolinks ins Netz werden")} nicht geladen.`, r.bilderFehlen && `${plural(r.bilderFehlen, "Bild fehlt", "Bilder fehlen")} in der Datei.`].filter(Boolean).join(" ")}</p>` : ""}
        ${r.tauschbar ? `<label class="zeile"><span>Breite und Länge vertauschen<small>Falls die Koordinaten unten nicht stimmen können</small></span><input type="checkbox" class="schalter" id="i-tausch" ${tauschen ? "checked" : ""}></label>` : ""}
        ${!this.besucheAn() ? "" : mitDatum ? `<label class="zeile"><span>Datum als Besuch übernehmen<small>Aus: die Plätze kommen ohne Besuch. Bei GPX ist das Datum oft nur der Tag des Speicherns.</small></span><input type="checkbox" class="schalter" id="i-besuche" ${besuche ? "checked" : ""}></label>` : `<p class="grau klein">Die Plätze kommen ohne Besuch; Besuche kannst du danach eintragen.</p>`}
        ${ohneArt ? `<label class="zeile"><span>Art, wo sie fehlt</span><select id="i-art"><option value="">offen lassen</option>${ARTEN.map(([t]) => `<option ${t === art ? "selected" : ""}>${t}</option>`).join("")}</select></label>` : ""}`,
      zusatz: (e) => [e.platz.art, e.k.datum && datum(`${e.k.datum}T12:00`), e.k.bilder.length && `+${plural(e.k.bilder.length, "Foto", "Fotos")}`, `${e.platz.lat.toFixed(4)}, ${e.platz.lon.toFixed(4)}`].filter(Boolean).join(" · "),
      hinweis: "Orte in der Nähe vorhandener Plätze werden nur übernommen, wenn du es wählst; „derselbe Platz“ füllt dort nur leere Felder.",
      binden: () => {
        const neu = () => { rechnen(); zeigen(); };
        if ($("#i-tausch")) $("#i-tausch").onchange = (e) => { tauschen = e.target.checked; Object.assign(r, auswerten(r.roh, tauschen)); neu(); };
        if ($("#i-besuche")) $("#i-besuche").onchange = (e) => { besuche = e.target.checked; neu(); };
        if ($("#i-art")) $("#i-art").onchange = (e) => { art = e.target.value; neu(); };
      },
      uebernehmen: async (ergebnisse) => {
        const { z, rueck } = HA ? await speicher.haImport({ schreiben: ergebnisse.map((x) => x.platz) }) : await speicher.uebernehmen({ schreiben: ergebnisse.map((x) => x.platz), letzteAenderung });
        // Eingebettete Bilder (KMZ) wie ein Upload: verkleinert, ohne EXIF; Aufnahmezeit nur aus dem EXIF
        const kNach = new Map(eintraege.map((e) => [e.platz.id, e.k])), bilder = ergebnisse.flatMap((x) => (kNach.get(x.von)?.bilder || []).map((b) => [x.fotoZiel, b]));
        const fotos = [];
        let fehler = 0;
        for (const [i, [platz, b]] of bilder.entries()) {
          const s = $("#b-stand");
          if (s) s.textContent = `Foto ${i + 1} von ${bilder.length} …`;
          try { fotos.push(await quelle.fotoAnlegen(platz, new File([await b.laden()], b.name), { ohneZeit: true })); } catch (e) { fehler++; }
        }
        if (fotos.length) this.bilderNeu();
        const text = [z.neu && plural(z.neu, "neuer Platz", "neue Plätze"), z.aktualisiert && `${plural(z.aktualisiert, "vorhandener Platz", "vorhandene Plätze")} ergänzt`,
          fotos.length && plural(fotos.length, "Foto", "Fotos"), fehler && `${plural(fehler, "Bild", "Bilder")} nicht lesbar`,
].filter(Boolean);
        // HA-Bestand: kein Rückgängig (wie beim Backup) – geändert wird über die Warteschlange, löschen geht über den Papierkorb
        await this.importFertig(`Übernommen: ${text.join(", ") || "nichts"}.${HA ? " Geht beim nächsten Abgleich nach Home Assistant." : ""}`, !rueck ? null : async () => {
          for (const id of fotos) await quelle.fotoEntfernen(id, { vermerken: false });
          await speicher.zuruecknehmen(rueck);
          if (fotos.length) this.bilderNeu();
        }, ergebnisse.map((x) => x.platz.id));
      },
    });
    zeigen();
  },

  /** ausDateien: über den Dateimanager gewählt (Android), dort bleibt der Ort erhalten. */
  async importFotos(dateien, ausDateien = false) {
    this.importBild("Fotos mit Ort", `<p id="i-stand">Fotos werden gelesen …</p>`, "");
    const { gruppen, ohneOrt } = await fotosLesen(dateien, (n, g) => { const z = $("#i-stand"); if (z) z.textContent = `Foto ${n} von ${g} wird gelesen …`; });
    const hinweis = `${plural(ohneOrt, "Foto enthält", "Fotos enthalten")} keinen Ort.${ios ? " Auf dem iPhone beim Auswählen oben auf „Optionen“ tippen und „Standort“ einschalten."
      : android ? `${ausDateien ? "" : " Die Foto-Auswahl von Android entfernt den Ort: Unter „Importieren“ die Fotos über „Fotos mit Ort aus ‚Dateien‘“ wählen."} ${ausDateien ? "Vermutlich" : "Fehlt er dort auch,"} speichert die Kamera keinen Ort: in der Kamera-App „Standort-Tags“ oder „Standort speichern“ einschalten. Fotos, die nur in Google Fotos liegen, erst aufs Gerät laden.` : ""}`;
    if (!gruppen.length) return this.importFehler(hinweis);
    const eintraege = gruppen.map((g) => ({ g, da: quelle.bei(this.daten.plaetze, g.lat, g.lon) })).sort((a, b) => !!b.da - !!a.da), mitBesuch = this.besucheAn();
    this.importBild("Fotos mit Ort", `${ohneOrt ? `<p>${esc(hinweis)}</p>` : ""}<p class="grau klein">${mitBesuch ? "Je Ort ein Platz, je Tag ein Besuch ohne Übernachtung." : "Je Ort ein Platz."} Fotos an vorhandenen Plätzen kommen dort dazu.${HA ? " Geht beim nächsten Abgleich nach Home Assistant." : ""}</p>
      <div class="block i-liste">${eintraege.map((e, i) => `<label class="zeile i-zeile"><input type="checkbox" data-i="${i}" checked><span>${e.da ? `zu „${esc(e.da.name)}“` : `Neuer Platz <span class="grau">${e.g.lat.toFixed(4)}, ${e.g.lon.toFixed(4)}</span>`}<small>${plural(e.g.fotos.length, "Foto", "Fotos")}${mitBesuch && e.g.tage.length ? ` · ${e.g.tage.slice(0, 3).map((t) => datum(`${t}T12:00`)).join(", ")}${e.g.tage.length > 3 ? " …" : ""}` : ""}</small></span></label>`).join("")}</div>`,
      `<button class="knopf haupt" style="flex:1" id="i-ok">Übernehmen</button>`);
    const haken = [...$("#import").querySelectorAll("[data-i]")], knopf = $("#i-ok");
    haken.forEach((h) => (h.onchange = () => (knopf.disabled = !haken.some((x) => x.checked))));
    knopf.onclick = async () => {
      const wahl = haken.filter((h) => h.checked).map((h) => eintraege[h.dataset.i]), summe = wahl.reduce((s, e) => s + e.g.fotos.length, 0);
      this.importBild("Fotos mit Ort", `<p id="i-stand">Wird übernommen …</p>`, "");
      const neu = [], besuche = [], fotos = [], fehler = [];
      let n = 0;
      const zurueck = async () => {
        for (const f of fotos) await quelle.fotoEntfernen(f, { vermerken: false });
        for (const [p, b] of besuche) if (!neu.includes(p)) await quelle.besuchAendern(p, b, { weg: true }); // neue Plätze gehen samt Besuchen
        if (neu.length) await quelle.entfernen(neu);
      };
      try {
        for (const { g, da } of wahl) {
          const tag = (t) => ({ ankunft: `${t}T12:00`, abfahrt: `${t}T12:00`, ganztags: true });
          // HA-Bestand: der erste Tag ist gleich der Besuch beim Anlegen (ID = Ankunftsminute); ohne Aufnahmetag „nicht besucht“
          const erster = !da && HA && g.tage.length;
          const id = da?.id || (await quelle.anlegen({ lat: g.lat, lon: g.lon, besuch: erster ? tag(g.tage[0]) : null }));
          if (!da) neu.push(id);
          // Tage, die schon in einem Besuch liegen, nicht doppelt eintragen
          for (const t of mitBesuch ? g.tage.slice(erster ? 1 : 0) : []) if (!da?.besuche_liste.some((b) => b.ankunft.slice(0, 10) <= t && (!b.abfahrt || b.abfahrt.slice(0, 10) >= t))) besuche.push([id, await quelle.besuchAnlegen(id, tag(t))]);
          for (const f of g.fotos) {
            const z = $("#i-stand");
            if (z) z.textContent = `Foto ${++n} von ${summe} …`;
            try { fotos.push(await quelle.fotoAnlegen(id, f.datei)); } catch (e) { fehler.push(e.message); }
          }
        }
        await this.importFertig(`${plural(fotos.length, "Foto", "Fotos")} übernommen, ${plural(neu.length, "neuer Platz", "neue Plätze")}.${fehler.length ? ` Nicht übernommen: ${fehler.length} (${fehler[0]}).` : ""}${HA ? " Geht beim nächsten Abgleich nach Home Assistant." : ""}`, HA ? null : zurueck, wahl.map((e, i) => e.da?.id).concat(neu).filter(Boolean));
      } catch (e) {
        await zurueck().catch(() => {});
        await this.laden();
        this.importFehler(`Nichts übernommen: ${e.message}`);
      }
    };
  },

  /** Ergebnis mit „Rückgängig“; die Karte zeigt die übernommenen Plätze. */
  async importFertig(text, zurueck, ids) {
    this.importBild("Importiert", `<p>${esc(text)}</p>`, `${zurueck ? `<button class="knopf" id="i-rueck">Rückgängig</button>` : ""}<button class="knopf haupt" style="flex:1" data-zu>Fertig</button>`);
    if (zurueck) $("#i-rueck").onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { await zurueck(); $("#import").close(); await this.laden(); this.meldung("Import rückgängig gemacht"); } catch (x) { this.meldung(`Fehler: ${x.message}`, true); }
    };
    Object.assign(this.ansicht, structuredClone(FILTER_LEER), { text: "" });
    $("#suche").value = "";
    this.merken();
    await this.laden();
    this.karte?.alle(this.daten.plaetze.filter((p) => ids.includes(p.id)));
  },

  /**
   * Vorschau eines Abgleichs (abgleich.js) für Backup und fremde Formate. o: { titel, eintraege, aus: Set abgewählter, antworten,
   * kopf(): HTML über den Listen, zusatz(e): Text je neuem Platz, hinweis, bereit(): auch ohne Plätze übernehmbar, binden(): eigene Felder,
   * uebernehmen(ergebnisse, nichtZurueck), ersetzen(): Notfallknopf }
   */
  vorschau(o) {
    const { eintraege, aus, antworten } = o;
    const wert = (feld, w) => (w === null || w === undefined || w === "" ? "–" : feld === "preis" ? preisText(w) : feld === "bewertung" ? (w ? `${w} ★` : "–")
      : feld === "notiz" ? (String(w).length > 140 ? `${String(w).slice(0, 140)} …` : String(w)) : String(w));
    const zeitraum = (x) => `${datum(x.ankunft)}${x.abfahrt && x.abfahrt.slice(0, 10) !== x.ankunft.slice(0, 10) ? `–${datum(x.abfahrt)}` : ""}`;
    const frageText = (e, f) => ({
      vermerkt: () => `Hier am ${datum(f.zeit)} endgültig entfernt.`,
      ort: () => `Liegt ${Math.round(f.abstand * 1000)} m von „${e.ziel?.name || "Ohne Namen"}“.`,
      feld: () => `${FELDNAMEN[f.feld]}: hier „${wert(f.feld, f.hier)}“ · in der Datei „${wert(f.feld, f.dort)}“`,
      geloescht: () => (f.seite === "dort" ? "In der Datei gelöscht, hier danach geändert." : "Hier gelöscht, in der Datei danach geändert."),
      besuch: () => `Besuch ${zeitraum(f.besuch)} überschneidet sich mit ${zeitraum(f.mit)}.`,
    }[f.typ]());
    const TYPNAMEN = { vermerkt: "hier gelöscht", ort: "Platz in der Nähe", feld: "verschiedene Werte", geloescht: "gelöscht", besuch: "Besuche überschneiden sich" };
    const fragenVon = (i) => [...eintraege[i].fragen, ...folgefragen(eintraege[i], antworten[i])];
    const zeile = (e, i, zusatz) => `<label class="zeile i-zeile"><input type="checkbox" data-i="${i}" ${aus.has(i) ? "" : "checked"}><span>${esc(e.platz.name || "Ohne Namen")}<small>${esc(zusatz)}</small></span></label>`;
    const zeichnen = () => {
      const rollen = $("#import .f-rollen"), pos = rollen?.scrollTop || 0;
      const g = (n) => eintraege.map((e, i) => [e, i]).filter(([e]) => e.gruppe === n);
      const fr = g("frage"), ne = g("neu"), ak = g("aktualisiert"), gl = g("gleich");
      const anzahl = {};
      fr.forEach(([, i]) => fragenVon(i).forEach((f) => (anzahl[f.typ] = (anzahl[f.typ] || 0) + 1)));
      const typen = Object.keys(anzahl).filter((t) => anzahl[t] > 1); // „für alle“ erst ab zwei gleichen Fragen
      const alleGleich = typen.map((t) => {
        const opt = fr.flatMap(([, i]) => fragenVon(i)).find((f) => f.typ === t).optionen;
        return `<label class="zeile"><span>Alle „${TYPNAMEN[t]}“</span><select data-alle="${t}"><option value="">einzeln</option>${opt.map(([w, x]) => `<option value="${w}">${esc(x)}</option>`).join("")}</select></label>`;
      }).join("");
      const karten = fr.map(([e, i]) => `<div class="block i-frage">${zeile(e, i, e.fragen[0]?.typ === "vermerkt" ? "hier gelöscht" : e.ziel && e.fragen[0]?.typ !== "ort" ? "schon vorhanden" : o.zusatz?.(e) || "")}
        ${fragenVon(i).map((f, j) => `<div class="i-q"><p class="klein">${esc(frageText(e, f))}</p><div class="i-optionen">${f.optionen.map(([w, t]) =>
          `<label><input type="radio" name="q-${i}-${j}" value="${w}" data-q="${i}-${j}" ${(antworten[i][j] ?? f.vorgabe) === w ? "checked" : ""}>${esc(t)}</label>`).join("")}</div></div>`).join("")}</div>`).join("");
      const n = eintraege.filter((e, i) => e.gruppe !== "gleich" && !aus.has(i) && aufloesen(e, antworten[i]) !== null).length;
      const zusammen = [ne.length && plural(ne.length, "neuer Platz", "neue Plätze"), ak.length && `${ak.length} aktualisiert`, gl.length && `${gl.length} unverändert`, fr.length && plural(fr.length, "Frage", "Fragen")].filter(Boolean).join(", ") || "nichts Neues";
      const neuAlle = ne.length > 1 ? `<label class="zeile"><input type="checkbox" id="i-alle" ${ne.every(([, i]) => !aus.has(i)) ? "checked" : ""}><span><b>Alle neuen</b></span></label>` : "";
      this.importBild(o.titel, `<p>${esc(o.vorText || "Gefunden")}: ${zusammen}.</p>${o.kopf?.() || ""}
        ${fr.length ? `<h3 class="i-titel">Fragen</h3>${typen.length ? `<div class="block">${alleGleich}</div>` : ""}${karten}` : ""}
        ${ne.length ? `<h3 class="i-titel">Neu</h3><div class="block i-liste">${neuAlle}${ne.map(([e, i]) => zeile(e, i, o.zusatz?.(e) || "")).join("")}</div>` : ""}
        ${ak.length ? `<h3 class="i-titel">Wird aktualisiert</h3><div class="block i-liste">${ak.map(([e, i]) => zeile(e, i, ["jüngere Änderungen aus der Datei", e.neueFotos && `+${plural(e.neueFotos, "Foto", "Fotos")}`].filter(Boolean).join(" · "))).join("")}</div>` : ""}
        ${o.hinweis ? `<p class="grau klein">${esc(o.hinweis)}</p>` : ""}
        ${o.ersetzen ? `<button class="knopf warnung" id="i-ersetzen">Stattdessen alles ersetzen …</button>` : ""}`,
        `<button class="knopf haupt" style="flex:1" id="i-ok" ${n || o.bereit?.() ? "" : "disabled"}>${n ? `${plural(n, "Platz", "Plätze")} übernehmen` : o.bereit?.() ? "Übernehmen" : "Nichts ausgewählt"}</button>`);
      const d = $("#import");
      d.querySelector(".f-rollen").scrollTop = pos;
      d.querySelectorAll("[data-i]").forEach((h) => (h.onchange = () => { h.checked ? aus.delete(Number(h.dataset.i)) : aus.add(Number(h.dataset.i)); zeichnen(); }));
      if ($("#i-alle")) $("#i-alle").onchange = (x) => { ne.forEach(([, i]) => (x.target.checked ? aus.delete(i) : aus.add(i))); zeichnen(); };
      d.querySelectorAll("[data-q]").forEach((r) => (r.onchange = () => {
        const [i, j] = r.dataset.q.split("-").map(Number);
        antworten[i][j] = r.value;
        if (eintraege[i].fragen[j]?.typ === "ort") { antworten[i].length = 1; if (r.value !== "ueberspringen") aus.delete(i); } // Antwort heißt: übernehmen
        zeichnen();
      }));
      d.querySelectorAll("[data-alle]").forEach((s) => (s.onchange = () => {
        if (!s.value) return;
        fr.forEach(([, i]) => fragenVon(i).forEach((f, j) => { if (f.typ === s.dataset.alle && f.optionen.some(([w]) => w === s.value)) { antworten[i][j] = s.value; if (f.typ === "ort") aus.delete(i); } }));
        zeichnen();
      }));
      if ($("#i-ersetzen")) $("#i-ersetzen").onclick = () => o.ersetzen();
      o.binden?.(zeichnen);
      $("#i-ok").onclick = async () => {
        const ergebnisse = [];
        let nichtZurueck = 0;
        eintraege.forEach((e, i) => {
          if (aus.has(i) || e.gruppe === "gleich") return;
          const r = aufloesen(e, antworten[i]);
          if (r) ergebnisse.push({ von: e.platz.id, ...r }); else if (e.fragen[0]?.typ === "vermerkt") nichtZurueck++;
        });
        this.importBild(o.titel, `<p id="b-stand">Wird übernommen …</p>`, "");
        try { await o.uebernehmen(ergebnisse, nichtZurueck); } catch (e) { this.importFehler(`Nichts geändert. ${e.message}`); }
      };
    };
    zeichnen();
  },

  /** Backup: Vorschau mit Abgleich (KONZEPT-WEBAPP.md 12.8.3/12.8.4); bei leerem Bestand direkt einspielen. */
  async einspielenZeigen(datei) {
    if ($("#menue").open) $("#menue").close();
    if (!$("#import").open) this.fensterOeffnen("#import");
    this.importBild("Backup", `<p>Datei wird geprüft …</p>`, "");
    let b;
    try { b = await backupLesen(datei); } catch (e) { return this.importFehler(e.message); }
    return this.backupVorschau(b);
  },

  /**
   * Stufe 2e: die Plätze dieses Geräts (lokaler Bestand) einmalig in den HA-Bestand – wie ein Backup, mit derselben Vorschau und denselben
   * Fragen (12.8.4/12.8.5), auch Plätze ohne Besuch („nicht besucht“); danach überträgt der Abgleich alles nach HA.
   */
  async haLokalUebernehmen() {
    if ($("#menue").open) $("#menue").close();
    if (!$("#import").open) this.fensterOeffnen("#import");
    this.importBild("Plätze von diesem Gerät", `<p>Wird gelesen …</p>`, "");
    let l;
    try { l = await speicher.lokalLesen(); } catch (e) { return this.importFehler(e.message); }
    const aktiv = l.plaetze.filter((p) => !p.geloescht);
    if (!aktiv.length) return this.importFehler("Auf diesem Gerät gibt es keine Plätze.");
    const ids = new Set(aktiv.map((p) => p.id)), fotos = l.fotos.filter((f) => ids.has(f.platz));
    const zip = new Map(fotos.flatMap((f) => [[`fotos/${f.id}.jpg`, async () => new Uint8Array((await l.bild(`${f.id}|g`)) || new ArrayBuffer(0))],
      [`vorschau/${f.id}.jpg`, async () => new Uint8Array((await l.bild(`${f.id}|v`)) || new ArrayBuffer(0))]]));
    return this.backupVorschau({ zip, ordner: "", plaetze: aktiv, fotos, fotoVermerke: [], entfernt: [], erstellt: null, sichtbar: aktiv.length, verworfen: 0,
      titel: "Plätze von diesem Gerät", hinweis: "" });
  },

  async backupVorschau(b) {
    const { plaetze: bestand, fotos: fotosHier } = await speicher.alles();
    const vom = b.erstellt ? ` vom ${uhrzeit(b.erstellt)}` : "";
    const verworfen = (b.verworfen ? `<p class="grau klein">${plural(b.verworfen, "Eintrag ist", "Einträge sind")} unlesbar und ${b.verworfen === 1 ? "wird" : "werden"} übersprungen.</p>` : "") +
      (b.hinweis ? `<p class="grau klein">${esc(b.hinweis)}</p>` : "");
    if (!bestand.length && !HA) {
      this.importBild("Backup", `<p>Backup${esc(vom)}: ${plural(b.sichtbar, "Platz", "Plätze")}, ${plural(b.fotos.length, "Foto", "Fotos")}.</p>${verworfen}`,
        `<button class="knopf haupt" style="flex:1" id="i-ok">Einspielen</button>`);
      $("#i-ok").onclick = () => this.ersetzenAusfuehren(b);
      return;
    }
    const vermerke = await speicher.vermerke(), hierIds = new Set(fotosHier.map((f) => f.id));
    const { eintraege } = abgleichen({ bestand, plaetze: b.plaetze, fotos: b.fotos, vermerke, bekannteFotos: hierIds });
    const ent = entfernungen(bestand, b.entfernt), fotosWeg = b.fotoVermerke.filter((f) => hierIds.has(f.id)).length;
    let entfernen = true;
    this.vorschau({
      titel: b.titel || "Backup", vorText: b.titel || `Backup${vom}`, eintraege, aus: new Set(), antworten: eintraege.map(() => []),
      kopf: () => `${verworfen}
        ${ent.entfernen.length || fotosWeg ? `<label class="zeile"><span>Im Backup Gelöschtes auch hier entfernen<small>${esc([ent.entfernen.length && `${plural(ent.entfernen.length, "Platz", "Plätze")}: ${ent.entfernen.slice(0, 5).map((p) => p.name || "Ohne Namen").join(", ")}${ent.entfernen.length > 5 ? " …" : ""}`, fotosWeg && plural(fotosWeg, "Foto", "Fotos")].filter(Boolean).join(" · "))}</small></span><input type="checkbox" class="schalter" id="i-entfernen" ${entfernen ? "checked" : ""}></label>` : ""}
        ${ent.behalten.length ? `<p class="grau klein">${plural(ent.behalten.length, "Platz bleibt", "Plätze bleiben")}, obwohl im Backup gelöscht: hier danach geändert.</p>` : ""}`,
      zusatz: (e) => [e.platz.art, e.neueFotos && plural(e.neueFotos, "Foto", "Fotos"), `${e.platz.lat.toFixed(4)}, ${e.platz.lon.toFixed(4)}`].filter(Boolean).join(" · "),
      hinweis: HA ? "Vorhandene Werte werden nur durch jüngere Änderungen ersetzt; im Zweifel wird gefragt. Danach geht alles beim nächsten Abgleich nach Home Assistant."
        : "Vorhandene Werte werden nur durch jüngere Änderungen ersetzt; im Zweifel wird gefragt. Danach lässt sich alles rückgängig machen.",
      bereit: () => entfernen && !!(ent.entfernen.length || fotosWeg),
      binden: (neuZeichnen) => { if ($("#i-entfernen")) $("#i-entfernen").onchange = (e) => { entfernen = e.target.checked; neuZeichnen(); }; },
      // HA-Bestand: kein „alles ersetzen“ (das hieße alles in HA löschen)
      ersetzen: HA ? null : async () => {
        if (await this.frage({ titel: "Alles ersetzen?", text: `Alle ${plural(bestand.filter((p) => !p.geloescht).length, "vorhandene Platz", "vorhandenen Plätze")} samt Fotos werden gelöscht, auch der Papierkorb. Das lässt sich nicht rückgängig machen.`, knopf: "Ersetzen", warnung: true })) this.ersetzenAusfuehren(b);
      },
      uebernehmen: async (ergebnisse, nichtZurueck) => {
        const { z, rueck } = await backupUebernehmen(b, ergebnisse, { entfernen }, (x, y) => { const s = $("#b-stand"); if (s) s.textContent = `Foto ${x} von ${y} …`; });
        const text = [z.neu && plural(z.neu, "neuer Platz", "neue Plätze"), z.aktualisiert && `${z.aktualisiert} aktualisiert`, z.fotos && plural(z.fotos, "Foto", "Fotos"),
          z.entfernt && `${plural(z.entfernt, "Platz", "Plätze")} entfernt (im Backup gelöscht)`, z.fotosEntfernt && `${plural(z.fotosEntfernt, "Foto", "Fotos")} entfernt (im Backup gelöscht)`,
          z.behalten && `${plural(z.behalten, "Platz", "Plätze")} behalten (hier nach dem Löschen geändert)`, nichtZurueck && `${plural(nichtZurueck, "gelöschter Platz", "gelöschte Plätze")} nicht zurückgeholt`,
          z.fotosUebersprungen && `${plural(z.fotosUebersprungen, "gelöschtes Foto", "gelöschte Fotos")} nicht zurückgeholt`].filter(Boolean);
        this.bilderNeu();
        await this.importFertig(`Übernommen: ${text.join(", ") || "nichts geändert"}.${HA ? " Geht beim nächsten Abgleich nach Home Assistant." : ""}`,
          rueck ? async () => { await speicher.zuruecknehmen(rueck); this.bilderNeu(); } : null, ergebnisse.map((x) => x.platz.id));
      },
    });
  },

  /** Ganzes Backup einspielen und den Bestand ersetzen (leerer Bestand oder Notfall). */
  async ersetzenAusfuehren(b) {
    this.importBild("Backup", `<p id="b-stand">Wird eingespielt …</p>`, "");
    let z;
    try { z = await backupEinspielen(b, true, (n, g) => { const s = $("#b-stand"); if (s) s.textContent = `Foto ${n} von ${g} …`; }); } catch (e) {
      return this.importFehler(`Nichts geändert. ${e.message}`);
    }
    this.bilderNeu();
    $("#import").close();
    location.hash = "#/";
    await this.laden();
    this.meldung(`Backup eingespielt${z.uebersprungen ? ` · ${plural(z.uebersprungen, "gelöschter Platz", "gelöschte Plätze")} nicht zurückgeholt` : ""}`);
  },

  bilderNeu() {
    quelle.bilderVergessen();
    this.karte?.fotosVergessen();
    this.ersterAusschnitt = false;
    this.listeHtml = this.detailHtml = null;
  },

  /** Darstellung der ganzen App samt Karte: hell, dunkel oder automatisch (wie das Gerät). */
  darstellungSetzen(modus) {
    this.ansicht.darstellung = ["hell", "dunkel", "auto"].includes(modus) ? modus : "auto";
    this.merken();
    this.themaAnwenden();
  },
  themaAnwenden() {
    const a = this.ansicht.darstellung, dunkel = a === "dunkel" || (a === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.thema = dunkel ? "dunkel" : "hell";
    document.querySelector('meta[name="theme-color"]').content = dunkel ? "#16201d" : "#f4f4ec";
    this.karte?.stilSetzen({ dunkel });
    return dunkel;
  },

  // ------------------------------------------------------------ Liste

  /** Bezugsort für Entfernungen: dieses Gerät oder (mit HA) der Camper → [lat, lon] oder null. */
  bezugsort() {
    if (this.ansicht.bezug === "camper" && ha.verbunden) return this.camper ? [this.camper.lat, this.camper.lon] : null;
    return this.hier || null;
  },
  /** Standort des Campers aus HA: für „Der Camper steht hier“ und „Entfernung vom Camper“. */
  async camperHolen() {
    if (!ha.verbunden || !navigator.onLine) return;
    try { this.camper = await ha.camper(); this.zeichnen(); if ($("#filter").open) this.filterZeichnen(); } catch (e) { /* bleibt beim letzten Stand */ }
  },

  gefiltert() {
    const a = this.ansicht, text = a.text.trim().toLowerCase(), ort = this.bezugsort(), akt = this.aktivitaeten();
    const sort = this.sortierung(), vergleich = SORTIERUNG[sort][1], ohne = OHNE_WERT[sort] || (() => false), dreh = a.richtung === "ab" ? -1 : 1;
    return (this.daten?.plaetze || []).map((p) => ({ ...p, _km: ort ? km(ort[0], ort[1], p.lat, p.lon) : null }))
      .filter((p) =>
        (!text || [p.name, p.land, landName(p.land), p.art, p.notiz, preisText(p.preis), p.park4night, p.vorgemerkt ? "will ich hin" : "",
          ...AUSSTATTUNG.filter(([k]) => p[k]).map(([, t]) => t), ...akt.filter(([k]) => (p.aktivitaeten || []).includes(k)).map(([, t]) => t)]
          .join(" ").toLowerCase().includes(text)) &&
        (!a.arten.length || a.arten.includes(p.art)) && (!a.laender.length || a.laender.includes(p.land)) &&
        a.ausstattung.every((k) => p[k]) &&
        a.aktivitaeten.every((k) => (p.aktivitaeten || []).includes(k)) &&
        (a.maxPreis < 0 || (p.preis !== null && p.preis !== undefined && p.preis <= a.maxPreis)) &&
        (p.bewertung || 0) >= a.minSterne && (!a.unbeschrieben || !p.gepflegt) && (!a.vorgemerkt || p.vorgemerkt) && (!a.unbesucht || !this.besucheAn() || !p.besuche) &&
        (!a.ohneNotiz || !(p.notiz || "").trim()) && (!a.maxKm || p._km === null || p._km <= a.maxKm))
      .sort((x, y) => ohne(x) - ohne(y) || dreh * vergleich(x, y));
  },

  zeichnen() {
    document.body.classList.toggle("mit-detail", this.detailOffen());
    this.schnellfilterZeichnen();
    if (!this.daten) {
      $("#listenkopf").hidden = true;
      $("#liste").innerHTML = `<div class="leer">Lade Plätze …</div>`;
      return;
    }
    $("#listenkopf").hidden = !this.daten.plaetze.length;
    $("#schnellfilter").hidden = !this.daten.plaetze.length;
    const liste = this.gefiltert(), gesamt = this.daten.plaetze.length;
    $("#zaehler").textContent = liste.length === gesamt ? plural(gesamt, "Platz", "Plätze") : `${liste.length} von ${gesamt} Plätzen`;
    const gefiltert = this.filterZahl() || this.ansicht.text.trim();
    // Platz, an dem der Camper (ohne HA: das Gerät) gerade steht: immer oben, in jeder Sortierung und auch bei Filter und Suche.
    // Bei Filter/Suche trennt eine Überschrift die Treffer davon ab – der Platz oben gehört nicht unbedingt dazu.
    const hier = this.platz(this.hierId());
    let jahr = null;
    const zeilen = liste.filter((p) => p.id !== hier?.id).map((p) => {
      const j = this.sortierung() !== "zuletzt" ? null : p.letzter_besuch ? new Date(p.letzter_besuch).getFullYear() : "Noch nicht besucht";
      const kopf = j && j !== jahr && !gefiltert ? `<div class="jahr">${(jahr = j)}</div>` : "";
      return kopf + this.zeileHtml(p);
    }).join("");
    const trenner = hier && gefiltert ? `<div class="jahr auswahl">${icon("tune-variant")}${liste.length ? `${plural(liste.length, "Treffer", "Treffer")} für deine Auswahl${liste.some((p) => p.id === hier.id) ? ", der Platz oben ist dabei" : ""}` : "Deine Auswahl"}</div>` : "";
    const keine = `<div class="leer">Keine Plätze für diese Auswahl.<button class="knopf zart" data-zuruecksetzen>Suche und Filter zurücksetzen</button></div>`;
    const html = !gesamt ? this.willkommenHtml() : (hier ? this.zeileHtml(hier, true) : "") + trenner + (zeilen || (liste.length ? "" : keine));
    // Nur bei echten Änderungen neu setzen: sonst flackern die Bilder und die Rollposition springt
    if (html !== this.listeHtml) {
      this.listeHtml = html;
      $("#liste").innerHTML = html;
      this.bilderEinsetzen($("#liste"));
    }
    this.detailZeichnen();
    this.karteZeichnen(liste);
    this.blatt.anordnen();
  },

  willkommenHtml() {
    if (HA) {
      return `<div class="willkommen"><img src="icon-192.png?v=13" alt=""><h2>Plätze aus Home Assistant</h2>
        <p>${ha.verbunden ? (this.haLaeuft ? "Wird geholt …" : "Noch nichts geholt.") : "Nicht angemeldet."}</p>
        ${ha.verbunden ? `<button class="knopf haupt" data-ha-holen>Jetzt holen</button>` : `<button class="knopf haupt" data-ha-verbinden>Verbinden</button>`}
        <button class="knopf zart" data-bestand-lokal>Zu den Plätzen auf diesem Gerät</button></div>`;
    }
    return `<div class="willkommen"><img src="icon-192.png?v=13" alt=""><h2>Frag Herbert</h2><p>Dein Stellplatzbuch: Plätze sammeln, beschreiben und wiederfinden.<br>Alles bleibt auf deinem Gerät.</p>
      ${TESTVERSION ? `<p class="grau klein"><b>Testversion ${VERSION}</b> – Funktionen können sich noch ändern. Bitte regelmäßig ein Backup machen (Einstellungen → Exportieren).</p>` : ""}
      ${ios && !installiert() ? `<div class="aufruf">${icon("information-outline")}<span>${INSTALL_TEXT}</span><button class="knopf flach" data-installieren>So geht’s</button></div>` : ""}
      <button class="knopf haupt" data-neu>${icon("map-marker-plus")}Ersten Platz anlegen</button><button class="knopf zart" data-import>Importieren oder Backup einspielen</button></div>`;
  },

  zeileHtml(p, jetzt = false) {
    const s = this.sortierung(), besuche = this.besucheAn(); // jetzt: der Platz, an dem man gerade ist (oben angeheftet)
    const preis = preisText(p.preis);
    // Zweite Zeile: das Sortierkriterium steht vorn und hervorgehoben, der Rest grau
    const teile = [
      ["entfernung", p._km !== null && !jetzt ? kmText(p._km) : ""],
      [s === "besuche" ? "besuche" : "naechte", !besuche ? "" : s === "besuche" ? plural(p.besuche, "Besuch", "Besuche") : p.naechte ? plural(p.naechte, "Nacht", "Nächte") : p.geparkt ? `${p.geparkt}× geparkt` : ""],
      ["zuletzt", besuche && p.letzter_besuch ? vorZeit(p.letzter_besuch) : ""],
      ["vorgemerkt", p.vorgemerkt ? "will ich hin" : ""],
    ].filter(([, t]) => t).sort((a, b) => (b[0] === s) - (a[0] === s)).map(([k, t]) => (k === s && s !== "zuletzt" ? `<b>${t}</b>` : t));
    return `<a class="platz ${jetzt ? "jetzt" : ""}" href="${platzLink(p.id)}" data-id="${esc(p.id)}" style="${artFarbe(p.art)}">
      <div class="bild">${p.titelbild ? `<img data-medium="${esc(p.titelbild)}" alt="" loading="lazy">` : icon(artName(p.art))}</div>
      <div class="text">
        <div class="name"><span>${esc(p.name)}</span>${besuche && !p.besuche ? `<span class="etikett unbesucht">nicht besucht</span>` : ""}${this.daten?.offen?.[p.id] ? `<span class="etikett offen-ha">nicht in HA</span>` : p.gepflegt ? "" : `<span class="etikett">Unbeschrieben</span>`}</div>
        <div class="zeile1">${p.art && p.titelbild ? `<span class="art" role="img" title="${esc(p.art)}" aria-label="${esc(p.art)}">${icon(artName(p.art))}</span>` : ""}${sterneHtml(p.bewertung || 0)}${preis ? `<span class="${p.preis === 0 ? "frei" : ""}">${preis}</span>` : ""}</div>
        <div class="zeile2">${[jetzt ? (ha.verbunden && this.camper ? "Der Camper steht hier" : "Du bist gerade hier") : teile.join(" · "), p.land && p.land !== this.heimLand() ? esc(p.land) : ""].filter(Boolean).join(" · ")}</div>
      </div>
      <span class="nav-knopf" role="link" data-nav="${esc(p.google)}" title="Navigation mit Google Maps" aria-label="Navigation">${icon("directions")}</span></a>`;
  },

  bilderEinsetzen(wurzel) {
    wurzel.querySelectorAll("img[data-medium]").forEach(async (img) => {
      const url = await quelle.bild(img.dataset.medium).catch(() => null);
      if (url) img.src = url;
      if (!img.dataset.gut) return;
      const gut = await quelle.bild(img.dataset.gut).catch(() => null); // schärfer, sobald geladen
      if (gut) { const g = new Image(); g.onload = () => (img.src = gut); g.src = gut; }
    });
  },

  // ------------------------------------------------------------ Details

  platz(id) { return this.daten?.plaetze.find((p) => p.id === id); },

  /** Land der meisten Plätze: steht in der Liste nicht eigens dabei (die übrigen mit Ländercode). */
  heimLand() {
    if (this.heimVon !== this.daten) { this.heimVon = this.daten; this.heim = this.laenderZaehlen()[0]?.[0] || ""; }
    return this.heim;
  },
  /** Länder der Plätze, häufigste zuerst → [[Code, Anzahl], …] */
  laenderZaehlen() {
    const n = {};
    for (const p of this.daten?.plaetze || []) if (p.land) n[p.land] = (n[p.land] || 0) + 1;
    return Object.entries(n).sort((a, b) => b[1] - a[1] || landName(a[0]).localeCompare(landName(b[0]), "de"));
  },

  /** Platz, an dem man gerade ist: mit HA der Platz des Campers (wie in der Pi-Webapp), sonst der dieses Geräts. */
  hierOrt() { return ha.verbunden && this.camper ? [this.camper.lat, this.camper.lon] : this.hier; },
  hierId() { const o = this.hierOrt(); return (o && this.daten && quelle.bei(this.daten.plaetze, o[0], o[1])?.id) || null; },

  detailZeichnen() {
    if (this.route.fahrten !== null) return this.fahrtenbuchZeichnen();
    const ziel = $("#detail");
    const p = this.route.platz && this.platz(this.route.platz);
    ziel.hidden = !p;
    if (!p) {
      this.detailHtml = null;
      if (this.route.platz && this.daten) location.hash = "#/";
      return;
    }
    if (this.route.bearbeiten) {
      if (ziel.dataset.formular === p.id) return; // Eingaben nicht überschreiben
      ziel.dataset.formular = p.id;
      this.detailHtml = null;
      ziel.innerHTML = this.formularHtml(p);
      this.formularVerbinden(p);
      return;
    }
    const html = this.detailInhalt(p);
    if (html === this.detailHtml && !ziel.dataset.formular) return;
    delete ziel.dataset.formular;
    // Gleicher Platz mit neuen Daten: Rollposition, Foto und Aufgeklapptes behalten
    const gleich = this.detailId === p.id;
    const rollen = gleich ? ziel.querySelector(".d-rollen")?.scrollTop || 0 : 0, band = gleich ? ziel.querySelector(".fotoband")?.scrollLeft || 0 : 0;
    const korrigieren = gleich && !!ziel.querySelector(".besuche.korrigieren"), notizAuf = gleich && !!ziel.querySelector(".notiz:not(.gekuerzt)");
    this.detailHtml = html;
    this.detailId = p.id;
    ziel.innerHTML = html;
    this.bilderEinsetzen(ziel);
    this.detailVerbinden(p, { korrigieren, notizAuf });
    ziel.querySelector(".d-rollen").scrollTop = rollen;
    const b = ziel.querySelector(".fotoband");
    if (b) b.scrollLeft = band;
  },

  // ------------------------------------------------------------ Fahrtenbuch (nur mit Home Assistant)
  // Fahrten mit gemessener Route (HA: reise/fahrtenbuch.py), dazwischen die Stellplätze (Besuche) oder ein Halt. Neueste zuerst.

  async fahrtenbuchHolen() {
    if (!this.fahrtenbuch) {
      this.fahrtenbuch = (await speicher.meta("ha-fahrtenbuch").catch(() => null)) || null;
      if (this.fahrtenbuch && this.route.fahrten !== null) { this.zeichnen(); this.fahrtenAusschnitt(); }
    }
    if (!ha.verbunden || this.fahrtenbuchLaeuft) return;
    this.fahrtenbuchLaeuft = true;
    const neu = !this.fahrtenbuch;
    try { this.fahrtenbuch = await ha.fahrtenbuchHolen(); this.fahrtenbuchFehler = null; } catch (e) { this.fahrtenbuchFehler = e.message; }
    this.fahrtenbuchLaeuft = false;
    if (this.route.fahrten === null) return;
    this.zeichnen();
    if (neu) this.fahrtenAusschnitt();
  },

  fahrt(start) { return (this.fahrtenbuch?.fahrten || []).find((f) => f.start === start) || null; },
  platzAn(pos) { return pos && this.daten ? quelle.bei(this.daten.plaetze, pos[0], pos[1]) : null; },
  fahrtName(f, art) {
    const p = this.platzAn(art === "von" ? f.start_pos : f.ziel_pos);
    return p?.name || f[art] || (art === "nach" && f.laufend ? "unterwegs" : "?");
  },
  /** Strecke: gemessen, wenn Punkte da sind; sonst die Luftlinie (≈). */
  streckeText(f) {
    const k = f.punkte.length ? f.gemessen_km : f.km ?? f.gemessen_km;
    return Number.isFinite(k) ? `${f.punkte.length ? "" : "≈ "}${kmText(k)}` : "";
  },
  /** Linien für die Karte: Start, Messpunkte, Ziel (laufende Fahrt: bis zum Camper). */
  fahrtenWege() {
    return (this.fahrtenbuch?.fahrten || []).map((f) => ({ id: f.start, punkte: [f.start_pos, ...f.punkte.map((p) => [p[1], p[2]]),
      f.laufend && !f.ende && this.camper ? [this.camper.lat, this.camper.lon] : f.ziel_pos].filter(Boolean) }));
  },
  /** Karte auf die gewählte Fahrt, sonst auf die letzten fünf Fahrten. */
  fahrtenAusschnitt() {
    const wege = this.fahrtenWege(), w = this.route.fahrten ? wege.filter((x) => x.id === this.route.fahrten) : wege.slice(0, 5);
    const punkte = w.flatMap((x) => x.punkte).map(([lat, lon]) => ({ lat, lon }));
    if (punkte.length) setTimeout(() => this.karte?.alle(punkte), 50); // nach dem Anordnen des Blatts (verdeckter Rand)
  },

  fahrtenbuchZeichnen() {
    const ziel = $("#detail");
    ziel.hidden = false;
    delete ziel.dataset.formular;
    const f = this.route.fahrten && this.fahrt(this.route.fahrten);
    if (this.route.fahrten && !f && this.fahrtenbuch && !this.fahrtenbuchLaeuft) { location.hash = "#/fahrten"; return; }
    const html = f ? this.fahrtHtml(f) : this.fahrtenHtml();
    if (html === this.detailHtml) return;
    const id = `fahrten:${this.route.fahrten}`, gleich = this.detailId === id;
    const rollen = gleich ? ziel.querySelector(".d-rollen")?.scrollTop || 0 : this.route.fahrten === "" ? this.fahrtenRollen || 0 : 0;
    this.detailHtml = html;
    this.detailId = id;
    ziel.innerHTML = html;
    ziel.querySelector(".d-rollen").scrollTop = rollen;
    ziel.querySelectorAll("[data-fahrt-karte]").forEach((b) => (b.onclick = () => this.fahrtenAusschnitt()));
  },

  fahrtenHtml() {
    const fb = this.fahrtenbuch, fahrten = fb?.fahrten || [];
    const gemessen = fahrten.filter((f) => !f.laufend).reduce((s, f) => s + (f.punkte.length ? f.gemessen_km || 0 : f.km || 0), 0);
    let monat = null;
    const zeilen = fahrten.map((f, i) => {
      const m = new Date(f.start).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
      return (m !== monat ? `<div class="jahr">${esc((monat = m))}</div>` : "") + this.aufenthaltHtml(f, fahrten[i - 1]) + this.fahrtZeileHtml(f);
    }).join("");
    const leer = !fb ? (this.fahrtenbuchFehler ? esc(this.fahrtenbuchFehler) : "Lade Fahrten …") : "Noch keine Fahrten. Sie erscheinen hier, sobald Home Assistant die erste Fahrt erfasst hat.";
    return `<div class="d-kopf"><div class="d-titel"><h1>Fahrtenbuch</h1><div class="d-meta">
        ${fahrten.length ? `<span>${plural(fahrten.filter((f) => !f.laufend).length, "Fahrt", "Fahrten")}</span><span>${kmText(gemessen)}</span>` : ""}
        ${fb?.zeit ? `<span>${this.fahrtenbuchFehler ? `Stand ${uhrzeit(fb.zeit)}` : "aktuell"}</span>` : ""}</div></div>
        <a class="rund" href="#/" title="Schließen" aria-label="Fahrtenbuch schließen">${icon("close")}</a></div>
      <div class="d-rollen"><div class="fahrten">${zeilen || `<div class="leer">${leer}</div>`}</div></div>`;
  },

  fahrtZeileHtml(f) {
    const tag = new Date(f.start), bis = f.ende ? `–${uhr(f.ende)}` : "";
    const dauer = f.ende ? dauerText(f.min ?? minuten(f.start, f.ende)) : `seit ${dauerText(minuten(f.start, new Date()))}`;
    return `<a class="platz fahrt" href="${fahrtLink(f.start)}">
      <div class="f-tag"><b>${tag.getDate()}.</b><span>${tag.toLocaleDateString("de-DE", { weekday: "short" }).replace(".", "")}</span></div>
      <div class="text"><div class="name"><span>${esc(this.fahrtName(f, "von"))} → ${esc(this.fahrtName(f, "nach"))}</span>${f.laufend ? `<span class="etikett hier">${f.ende ? "Ziel folgt" : "läuft"}</span>` : ""}</div>
        <div class="zeile2">${[`${uhr(f.start)}${bis}`, this.streckeText(f) ? `<b>${this.streckeText(f)}</b>` : "", dauer].filter(Boolean).join(" · ")}</div></div></a>`;
  },

  /** Was nach der Fahrt kam (bis zur nächsten): Stellplatz mit Nächten oder ein Halt. */
  aufenthaltHtml(f, danach) {
    if (f.laufend || !f.ende) return "";
    const bis = danach ? new Date(danach.start) : new Date(), dauer = minuten(f.ende, bis), p = this.platzAn(f.ziel_pos);
    const dauerTxt = dauer >= 1440 ? plural(Math.round(dauer / 1440), "Tag", "Tage") : dauerText(dauer);
    if (p) {
      const von = new Date(f.ende).getTime() - 3600000, b = (p.besuche_liste || []).find((x) => new Date(x.ankunft) <= bis && (!x.abfahrt || new Date(x.abfahrt).getTime() >= von));
      const text = [!danach && p.id === this.hierId() ? "jetzt hier" : "", b && this.besucheAn() ? naechteText(b.naechte, b.geparkt) || "ohne Übernachtung" : "", dauerTxt].filter(Boolean).join(" · ");
      return `<a class="aufenthalt" href="${platzLink(p.id)}" style="${artFarbe(p.art)}">${icon(artName(p.art))}<span><b>${esc(p.name)}</b> · ${text}</span></a>`;
    }
    if (dauer < 3) return "";
    return `<div class="aufenthalt halt">${icon("timer-sand")}<span>${danach ? "Halt" : "Seitdem"}${f.nach ? ` in ${esc(f.nach)}` : ""} · ${dauerTxt}</span></div>`;
  },

  fahrtHtml(f) {
    const liste = this.fahrtenbuch.fahrten, i = liste.indexOf(f), aelter = liste[i + 1], neuer = liste[i - 1];
    const ende = f.ende || new Date().toISOString(), dauer = f.ende ? f.min ?? minuten(f.start, f.ende) : minuten(f.start, ende);
    const km = f.punkte.length ? f.gemessen_km : f.km, kmh = Number.isFinite(km) && dauer > 0 ? Math.round(km / (dauer / 60)) : null;
    const spitze = Math.max(0, ...f.punkte.map((p) => p[3] || 0));
    const ort = (pos, art, zeit) => {
      const p = this.platzAn(pos), name = esc(this.fahrtName(f, art));
      return `<dt>${art === "von" ? "Abfahrt" : "Ankunft"}</dt><dd>${zeit ? uhrzeit(zeit) : "–"}<small>${p ? `<a href="${platzLink(p.id)}">${name}</a>` : name}</small></dd>`;
    };
    const werte = [
      ort(f.start_pos, "von", f.start), ort(f.ziel_pos, "nach", f.ende),
      Number.isFinite(f.km) ? `<dt>Luftlinie</dt><dd>${kmText(f.km)}</dd>` : "",
      spitze ? `<dt>Höchste gemessene Geschwindigkeit</dt><dd>${spitze} km/h</dd>` : "",
      `<dt>Messpunkte</dt><dd>${f.punkte.length}</dd>`,
      Number.isFinite(f.wh) ? `<dt>Ladung durch die Lichtmaschine</dt><dd>${Math.round(f.wh)} Wh</dd>` : "",
    ].join("");
    return `<div class="d-kopf"><div class="d-titel"><h1>${esc(this.fahrtName(f, "von"))} → ${esc(this.fahrtName(f, "nach"))}</h1>
        <div class="d-meta"><span>${new Date(f.start).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" })}</span>
          ${f.laufend ? `<span class="etikett hier">${f.ende ? "Ziel folgt" : "läuft"}</span>` : ""}</div></div>
        <a class="rund" href="#/fahrten" title="Zurück zum Fahrtenbuch" aria-label="Zurück zum Fahrtenbuch">${icon("close")}</a></div>
      <div class="aktionen">
        <a class="knopf" href="#/fahrten">${icon("road-variant")}Alle Fahrten</a>
        <button class="knopf" data-fahrt-karte>${icon("map")}Karte</button>
        ${aelter ? `<a class="knopf" href="${fahrtLink(aelter.start)}">${icon("chevron-left")}Davor</a>` : `<span class="knopf" aria-disabled="true">${icon("chevron-left")}Davor</span>`}
        ${neuer ? `<a class="knopf" href="${fahrtLink(neuer.start)}">${icon("chevron-right")}Danach</a>` : `<span class="knopf" aria-disabled="true">${icon("chevron-right")}Danach</span>`}</div>
      <div class="d-rollen"><div class="inhalt">
        <div class="fakten">
          <div class="fakt"><b>${Number.isFinite(km) ? `${f.punkte.length ? "" : "≈ "}${kmText(km)}` : "–"}</b><span>${f.punkte.length ? "gemessen" : "Luftlinie"}</span></div>
          <div class="fakt"><b>${dauerText(dauer)}</b><span>${f.ende ? "Fahrzeit" : "bisher"}</span></div>
          <div class="fakt"><b>${kmh ?? "–"}</b><span>km/h im Schnitt</span></div></div>
        ${f.punkte.length ? "" : `<p class="grau klein">Für diese Fahrt gibt es keine gemessene Route, nur Start und Ziel.</p>`}
        <dl class="werte">${werte}</dl></div></div>`;
  },

  detailInhalt(p) {
    const hier = p.id === this.hierId();
    const merkmale = AUSSTATTUNG.filter(([k]) => p[k]).map(([, t, s]) => `<span class="merkmal">${icon(s)}${t}</span>`).join("");
    const aktiv = this.aktivitaeten().filter(([k]) => (p.aktivitaeten || []).includes(k)).map(([, t, s]) => `<span class="merkmal akt">${icon(s)}${t}</span>`).join("");
    const ort = this.bezugsort(); // wie in der Liste: vom Gerät oder (mit HA, falls gewählt) vom Camper
    const entf = ort && !hier ? `${kmText(km(ort[0], ort[1], p.lat, p.lon))}${this.ansicht.bezug === "camper" && ha.verbunden ? " vom Camper" : ""}` : "";
    const fotos = [...p.fotoliste].sort((a, b) => (b.name === p.titelfoto) - (a.name === p.titelfoto));
    const naechte = p.naechte + p.geparkt, besuche = this.besucheAn(); // Nächte wie in der Kurzfassung „Besuche“: Übernachtungen und geparkt zusammen
    return `
      <div class="d-kopf" style="${artFarbe(p.art)}"><div class="d-titel"><h1>${esc(p.name)}</h1>
        <div class="d-meta">${p.art ? `<span class="art">${icon(artName(p.art))}${esc(p.art)}</span>` : ""}${p.bewertung ? sterneHtml(p.bewertung) : ""}${hier ? `<span class="etikett hier">Du bist hier</span>` : ""}${besuche && !p.besuche ? `<span class="etikett unbesucht">Nicht besucht</span>` : ""}${p.vorgemerkt ? `<span class="etikett merk">${icon("bookmark")}Will ich hin</span>` : ""}
          ${[p.land && p.land !== this.heimLand() ? esc(landName(p.land)) : "", entf].filter(Boolean).map((t) => `<span>${t}</span>`).join("")}</div></div>
        <a class="rund" href="#/" title="Schließen" aria-label="Details schließen">${icon("close")}</a></div>
      <div class="aktionen">
        <a class="knopf haupt" href="${esc(p.google)}" target="_blank" rel="noopener">${icon("directions")}Navigation</a>
        <button class="knopf" data-aufkarte>${icon("map")}Karte</button>
        <label class="knopf">${icon("image-plus")}Fotos<input type="file" accept="image/*" multiple hidden id="upload"></label>
        <a class="knopf" href="${platzLink(p.id)}/bearbeiten">${icon("pencil")}Bearbeiten</a></div>
      <div class="d-rollen">
        ${fotos.length ? `<div class="fotos"><div class="fotoband">${fotos.map((f, i) => `<button class="foto ${f.hoch ? "hoch" : ""}" data-gross="${esc(f.name)}" aria-label="Foto ${i + 1} groß anzeigen">
          <img data-medium="${esc(f.vorschau)}" data-gut="${esc(f.foto)}" alt="" loading="lazy"></button>`).join("")}</div>${fotos.length > 1 ? `<span class="fotozahl">1 / ${fotos.length}</span>` : ""}</div>` : ""}
        <div id="fortschritt"></div>
        <div class="inhalt">
          ${p.gepflegt ? "" : `<div class="aufruf">${icon("pencil")}<span>Noch nicht beschrieben</span><a class="knopf flach" href="${platzLink(p.id)}/bearbeiten">Beschreiben</a></div>`}
          <div class="fakten">
            <div class="fakt ${p.preis === 0 ? "gut" : ""}"><b>${preisText(p.preis) || "?"}</b><span>${preisText(p.preis) ? "pro Nacht" : "Preis unbekannt"}</span></div>
            ${besuche ? `<div class="fakt"><b>${naechte}</b><span>${naechte === 1 ? "Nacht" : "Nächte"}${p.geparkt && !p.naechte ? " geparkt" : ""}</span></div>
            <div class="fakt ${hier ? "hier" : ""}"><b>${!p.letzter_besuch ? "–" : kurzZeit(p.letzter_besuch)}</b><span>${!p.letzter_besuch ? "noch kein Besuch" : /^vor /.test(vorZeit(p.letzter_besuch)) ? "her" : "zuletzt hier"}</span></div>`
              : `<div class="fakt"><b>${entf ? entf.replace(/ vom Camper$/, "") : "–"}</b><span>${entf ? (/vom Camper$/.test(entf) ? "vom Camper" : "entfernt") : "Entfernung"}</span></div>
            <div class="fakt"><b>${kurzZeit(p.angelegt)}</b><span>${/^vor /.test(vorZeit(p.angelegt)) ? "her angelegt" : "angelegt"}</span></div>`}</div>
          ${p.notiz ? `<div><div class="notiz gekuerzt">${esc(p.notiz)}</div><button class="mehr" hidden>Mehr anzeigen</button></div>` : ""}
          ${merkmale ? `<div><div class="ueber">Am Platz</div><div class="merkmale">${merkmale}</div></div>` : ""}
          ${aktiv ? `<div><div class="ueber">Aktivitäten</div><div class="merkmale">${aktiv}</div></div>` : ""}
          <div class="klappen">
            ${HA ? this.steckbriefHtml(p) : ""}
            ${!besuche ? "" : this.klappe("besuche", "calendar-month", "Besuche", [p.besuche ? plural(p.besuche, "Besuch", "Besuche") : "noch kein Besuch", naechte ? plural(naechte, "Nacht", "Nächte") : ""].filter(Boolean).join(" · "), this.besucheHtml(p))}
            ${this.umgebungHtml(p)}
            ${this.klappe("ort", "map-marker", "Ort", esc(p.koordinaten), `<dl class="werte"><dt>Koordinaten</dt><dd><button class="kopierbar" data-koordinaten title="In die Zwischenablage kopieren">${esc(p.koordinaten)}${icon("content-copy")}</button></dd>
              ${p.umkreis_km > UMKREIS_KM ? `<dt>Umkreis</dt><dd>${String(p.umkreis_km).replace(".", ",")} km</dd>` : ""}</dl>
              <div class="knoepfe"><a class="knopf flach" href="https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(5)},${p.lon.toFixed(5)}" target="_blank" rel="noopener">${icon("google-maps")}Google Maps</a>
              <a class="knopf flach" href="${esc(p.apple)}" target="_blank" rel="noopener">Route in Apple Karten</a>
              <button type="button" class="knopf flach" data-kurzbefehl title="Link für einen eigenen Siri-Kurzbefehl (Aktion „URLs öffnen“): startet die Route in Google Maps">${icon("link-variant")}Link für Kurzbefehl</button>
              ${p.park4night_link ? `<a class="knopf flach" href="${esc(p.park4night_link)}" target="_blank" rel="noopener">${icon("open-in-new")}In park4night öffnen</a>` : ""}</div>`)}
          </div>
        </div>
      </div>`;
  },

  /** „In der Umgebung“: bis zu fünf eigene Plätze im Umkreis von UMGEBUNG_KM, nächste zuerst (z. B. die nächste Versorgung).
   *  Liegen verschiedene Arten in der Nähe, filtern Chips nach Art; die Wahl bleibt beim Wechsel des Platzes (umgebungArt). */
  umgebungNahe(p) {
    return (this.daten?.plaetze || []).filter((q) => q.id !== p.id).map((q) => [q, km(p.lat, p.lon, q.lat, q.lon)])
      .filter(([, d]) => d <= UMGEBUNG_KM).sort((a, b) => a[1] - b[1]);
  },

  umgebungListe(nahe) {
    const art = this.umgebungArt, auswahl = (art ? nahe.filter(([q]) => (q.art || "") === art) : nahe).slice(0, 5);
    return auswahl.map(([q, d]) => `<li><a href="${platzLink(q.id)}" style="${artFarbe(q.art)}">${icon(artName(q.art))}<span>${esc(q.name)}<small>${esc(q.art || "ohne Art")}</small></span><b>${kmText(d)}</b></a></li>`).join("");
  },

  umgebungHtml(p) {
    const nahe = this.umgebungNahe(p);
    if (!nahe.length) return "";
    const zahl = {};
    for (const [q] of nahe) if (q.art) zahl[q.art] = (zahl[q.art] || 0) + 1;
    const arten = ARTEN.filter(([t]) => zahl[t]);
    if (this.umgebungArt && !zahl[this.umgebungArt]) this.umgebungArt = ""; // hier gibt es die gewählte Art nicht: alle zeigen
    const chips = arten.length > 1 || (arten.length === 1 && arten[0][0] === this.umgebungArt) ? `<div class="chips umgebung-arten">${arten.map(([t, s]) =>
      `<button class="chip ${t === this.umgebungArt ? "an" : ""}" data-umgebung-art="${esc(t)}" aria-pressed="${t === this.umgebungArt}" style="${artFarbe(t)}">${icon(s)}${t}<span class="anzahl">${zahl[t]}</span></button>`).join("")}</div>` : "";
    return this.klappe("umgebung", "map-marker-distance", "In der Umgebung", `${plural(nahe.length, "Platz", "Plätze")} bis ${UMGEBUNG_KM} km`,
      `${chips}<ul class="umgebung">${this.umgebungListe(nahe)}</ul>`);
  },

  /** „Gemessen“ (nur HA-Bestand): Solar-Ausbeute und je Jahreszeit, Verbrauch, Nachttemperatur aus dem Steckbrief von HA – wie in der Pi-Webapp. */
  steckbriefHtml(p) {
    const s = this.steckbriefe?.[p.id] || {};
    const grad = (t) => `${t.toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C`;
    const wh = (w) => `${Math.round(w).toLocaleString("de-DE")} Wh`;
    const zeile = (name, wert, basis) => `<dt>${name}</dt><dd>${wert}<small>${basis}</small></dd>`;
    const zeilen = [], kurz = [];
    const jz = Object.entries(s.solar?.jahreszeiten || {}).filter(([, w]) => typeof w?.wh === "number");
    if (typeof s.solar?.ausbeute === "number") {
      const basis = typeof s.solar.messungen === "number" ? plural(s.solar.messungen, "Messung", "Messungen") : plural(s.solar.tage || 0, "Tag", "Tage");
      kurz.push(`Solar ${s.solar.ausbeute} %`);
      zeilen.push(zeile("Solar-Ausbeute", `${s.solar.ausbeute} %${s.solar.stufe ? ` · ${esc(s.solar.stufe)}` : ""}`, basis),
        `<span class="balken ${esc(s.solar.stufe || "")}"><i style="width:${Math.min(100, Math.max(0, s.solar.ausbeute))}%"></i></span>`);
    }
    if (jz.length) {
      const monat = new Date().getMonth() + 1;
      const jetzt = [11, 12, 1, 2].includes(monat) ? "Winter" : [5, 6, 7, 8].includes(monat) ? "Sommer" : "Übergang";
      jz.sort(([a], [b]) => (b === jetzt) - (a === jetzt));
      if (!kurz.length) kurz.push(`Solar Ø ${wh(jz[0][1].wh)}`);
      for (const [name, w] of jz) zeilen.push(zeile(`Solar ${esc(name)}`, `Ø ${wh(w.wh)} je Tag`, plural(w.t || 0, "Tag", "Tage")));
    }
    if (s.verbrauch_tage) zeilen.push(zeile("Verbrauch", `Ø ${wh(s.verbrauch_wh / s.verbrauch_tage)} je Tag`, plural(s.verbrauch_tage, "Tag", "Tage")));
    if (s.naechte && typeof s.tmin === "number") {
      zeilen.push(zeile("Nacht außen", `Ø ${grad(s.tmin_summe / s.naechte)}`, `kälteste ${grad(s.tmin)} · ${plural(s.naechte, "Nacht", "Nächte")}`));
      kurz.push(`nachts Ø ${Math.round(s.tmin_summe / s.naechte)} °C`);
    }
    if (!kurz.length && s.verbrauch_tage) kurz.push(`Ø ${wh(s.verbrauch_wh / s.verbrauch_tage)}`);
    return zeilen.length ? this.klappe("steckbrief", "white-balance-sunny", "Gemessen", kurz.join(" · "), `<dl class="werte" id="steckbrief">${zeilen.join("")}</dl>`) : "";
  },

  // ------------------------------------------------------------ Fotos offline (HA-Bestand)

  fotosOffline() { try { return localStorage.getItem("herbert-fotos-offline") === "1"; } catch (e) { return false; } },

  /** Was liegt auf dem Gerät? → { n, v, g, bytes } (für die Einstellungen). */
  async offlineZaehlen() {
    const da = await speicher.bildSchluessel().catch(() => new Set()), { fotos } = await speicher.alles();
    return { n: fotos.length, v: fotos.filter((f) => da.has(`${f.id}|v`)).length, g: fotos.filter((f) => da.has(`${f.id}|g`)).length,
      bytes: fotos.reduce((s, f) => s + (f.groesse || 0), 0) };
  },

  /**
   * HA-Bestand: Vorschauen aller Fotos aufs Gerät holen, mit „Fotos in voller Größe offline“ auch die großen. Nacheinander im Hintergrund;
   * der erste Netzfehler beendet den Lauf, der nächste Abgleich macht weiter.
   */
  async vorabLaden() {
    if (!HA || !ha.verbunden || !navigator.onLine || this.vorabLaeuft) return;
    this.vorabLaeuft = true;
    try {
      const { fotos } = await speicher.alles(), da = await speicher.bildSchluessel();
      const liste = [...fotos.map((f) => `${f.id}|v`), ...(this.fotosOffline() ? fotos.map((f) => `${f.id}|g`) : [])].filter((k) => !da.has(k));
      for (const [i, k] of liste.entries()) {
        if (k.endsWith("|g") && !this.fotosOffline()) break; // inzwischen ausgeschaltet
        this.vorabStand = `lädt ${i + 1} von ${liste.length}`;
        if (i % 5 === 0) this.vorabAnzeigen();
        await ha.bildHolen(k);
      }
    } catch (e) { /* offline oder HA weg: beim nächsten Abgleich weiter */ }
    finally { this.vorabLaeuft = false; this.vorabStand = ""; this.vorabAnzeigen(); }
  },
  vorabAnzeigen() { if ($("#menue").open && $("#m-fotos-offline")) this.menueZeichnen(); },

  /** Schalter „Fotos in voller Größe offline“: an → laden; aus → große Bilder vom Gerät (außer noch nicht hochgeladenen). */
  async fotosOfflineSetzen(an) {
    try { localStorage.setItem("herbert-fotos-offline", an ? "1" : "0"); } catch (e) { /* gesperrt */ }
    if (an) { this.vorabLaden(); return this.menueZeichnen(); }
    const warten = new Set(((await speicher.meta("ha-fotos").catch(() => null))?.hoch || []).map((x) => x.id));
    const weg = [...(await speicher.bildSchluessel())].filter((k) => k.endsWith("|g") && !warten.has(k.slice(0, -2)));
    await speicher.bilderVergessen(weg);
    this.menueZeichnen();
  },

  klappe(id, symbol, titel, kurz, inhalt) {
    return `<details class="klappe" data-klappe="${id}" ${this.offen.has(id) ? "open" : ""}><summary>${icon(symbol)}<b>${titel}</b><span class="kurz">${kurz}</span>${icon("chevron-down", "pfeil")}</summary><div>${inhalt}</div></details>`;
  },

  besucheHtml(p) {
    const mitNaechten = p.besuche_liste.some((b) => b.naechte_liste.length);
    return `<ul class="besuche">${p.besuche_liste.slice().reverse().map((b) => {
      const jetzt = !b.abfahrt && p.id === this.hierId();
      const zusatz = [b.ganztags ? "" : `${uhr(b.ankunft)}${b.abfahrt ? `–${uhr(b.abfahrt)}` : ""} Uhr`, b.abfahrt ? naechteText(b.naechte, b.geparkt) || "ohne Übernachtung" : jetzt ? "jetzt hier" : "Abfahrt offen"].filter(Boolean).join(" · ");
      return `<li class="${jetzt ? "jetzt" : ""}"><div class="b-zeile"><div><b>${b.abfahrt ? zeitraum(b.ankunft, b.abfahrt) : `seit ${zeitraum(b.ankunft)}`}</b>
        <span>${zusatz}</span></div><button class="rund klein" data-besuch-bearbeiten="${esc(b.id)}" aria-label="Besuch ändern">${icon("pencil")}</button></div>${this.naechteHtml(b)}</li>`;
    }).join("") || `<li class="keine">Noch kein Besuch.</li>`}</ul>
      <div class="knoepfe"><button class="knopf flach" data-besuch-neu>${icon("calendar-month")}Besuch eintragen</button>${mitNaechten ? `<button class="knopf flach" data-korrigieren>${icon("weather-night")}Nächte korrigieren</button>` : ""}</div>`;
  },

  /** Nächte eines Besuchs als Schalter: Übernachtung ↔ über Nacht geparkt. */
  naechteHtml(b) {
    if (!b.naechte_liste.length) return "";
    return `<div class="naechte">${b.naechte_liste.map((n) => `<button class="chip nacht ${n.art}" data-besuch="${esc(b.id)}" data-nacht="${esc(n.nacht)}"
      data-wert="${n.art === "im" ? "aussen" : "im"}" title="Antippen zum Umschalten">${icon(n.art === "im" ? "weather-night" : "parking")}
      ${nachtDatum(n.nacht)} ${n.art === "im" ? "Übernachtung" : "geparkt"}</button>`).join("")}</div>`;
  },

  detailVerbinden(p, { korrigieren, notizAuf }) {
    const ziel = $("#detail");
    ziel.querySelectorAll("[data-gross]").forEach((el) => (el.onclick = () => this.grossZeigen(p, el.dataset.gross)));
    const band = ziel.querySelector(".fotoband"), zahl = ziel.querySelector(".fotozahl");
    // Hoch- und Querbilder sind verschieden breit: das Foto, dessen Anfang der Rollposition am nächsten liegt
    if (band && zahl) band.addEventListener("scroll", () => {
      const fotos = [...band.children], ende = band.scrollLeft >= band.scrollWidth - band.clientWidth - 2;
      const abstand = (f) => Math.abs(f.offsetLeft - band.offsetLeft - 14 - band.scrollLeft); // 14 = Innenabstand des Bands
      const i = ende ? fotos.length - 1 : fotos.reduce((best, f, j) => (abstand(f) < abstand(fotos[best]) ? j : best), 0);
      zahl.textContent = `${i + 1} / ${fotos.length}`;
    }, { passive: true });
    ziel.querySelectorAll("details.klappe").forEach((d) => d.addEventListener("toggle", () => this.offen[d.open ? "add" : "delete"](d.dataset.klappe)));
    // Zugeklapptes aufgetippt: am Handy das Blatt ganz aufziehen, sonst läge der Inhalt unter dem Rand
    ziel.querySelectorAll("details.klappe > summary").forEach((s) => s.addEventListener("click", () => { if (!this.blatt.breit) this.blatt.setzen("voll"); }));
    const notiz = ziel.querySelector(".notiz"), mehr = ziel.querySelector(".mehr");
    if (notiz) {
      if (notizAuf) notiz.classList.remove("gekuerzt");
      else if (notiz.scrollHeight > notiz.clientHeight + 4) {
        mehr.hidden = false;
        mehr.onclick = () => { notiz.classList.remove("gekuerzt"); mehr.hidden = true; if (!this.blatt.breit) this.blatt.setzen("voll"); };
      } else notiz.classList.remove("gekuerzt");
    }
    ziel.querySelector("[data-aufkarte]").onclick = () => {
      if (!this.blatt.breit) this.blatt.setzen("klein");
      this.karte?.zeigen(p, { mindestzoom: 14, immer: true });
    };
    // Art-Chips in „In der Umgebung“: nochmal tippen = wieder alle Arten
    ziel.querySelectorAll("[data-umgebung-art]").forEach((el) => (el.onclick = () => {
      this.umgebungArt = this.umgebungArt === el.dataset.umgebungArt ? "" : el.dataset.umgebungArt;
      ziel.querySelectorAll("[data-umgebung-art]").forEach((c) => { const an = c.dataset.umgebungArt === this.umgebungArt; c.classList.toggle("an", an); c.setAttribute("aria-pressed", an); });
      ziel.querySelector(".umgebung").innerHTML = this.umgebungListe(this.umgebungNahe(p));
    }));
    ziel.querySelector("[data-koordinaten]").onclick = () => this.kopieren(p.koordinaten, "Koordinaten kopiert");
    // Favorit per Siri: eigener Kurzbefehl mit der einzigen Aktion „URLs öffnen“ und diesem Link – startet die Route in Google Maps,
    // auch in CarPlay, ohne Netz zum Pi. Name des Kurzbefehls = Sprachbefehl (nicht mit „Fahre zu“ beginnen, sonst nimmt Siri Apple Karten)
    ziel.querySelector("[data-kurzbefehl]").onclick = () =>
      this.kopieren(`comgooglemaps://?daddr=${p.lat.toFixed(5)},${p.lon.toFixed(5)}&directionsmode=driving`, "Link kopiert – im Kurzbefehl bei „URLs öffnen“ einfügen");
    const up = ziel.querySelector("#upload");
    if (up) up.onchange = () => { const d = [...up.files]; up.value = ""; this.hochladen(p, d); };
    const kor = ziel.querySelector("[data-korrigieren]"), ul = ziel.querySelector(".besuche");
    if (kor) {
      const schalten = (an) => { ul.classList.toggle("korrigieren", an); kor.lastChild.textContent = an ? "Fertig" : "Nächte korrigieren"; };
      if (korrigieren) schalten(true);
      kor.onclick = () => schalten(!ul.classList.contains("korrigieren"));
    }
    ziel.querySelectorAll("[data-nacht]").forEach((el) => (el.onclick = () =>
      this.aktion(() => quelle.nachtSetzen(p.id, el.dataset.besuch, el.dataset.nacht, el.dataset.wert), el)));
    const neuB = ziel.querySelector("[data-besuch-neu]"); // fehlt ohne „Besuche und Übernachtungen“
    if (neuB) neuB.onclick = () => this.besuchZeigen(p, null);
    ziel.querySelectorAll("[data-besuch-bearbeiten]").forEach((el) => (el.onclick = () => this.besuchZeigen(p, p.besuche_liste.find((b) => b.id === el.dataset.besuchBearbeiten))));
  },

  /** Besuch eintragen oder ändern. Nur Tage: die Uhrzeit bleibt erhalten, solange der Tag gleich bleibt. */
  besuchZeigen(p, b) {
    const d = $("#besuch"), heute = tagVon(new Date());
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>${b ? "Besuch ändern" : "Besuch eintragen"}</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div>
      <div class="f-rollen"><form class="formular schlicht" onsubmit="return false"><label class="feld"><span class="ueber">Ankunft</span><input type="date" name="an" max="${heute}" value="${b ? b.ankunft.slice(0, 10) : heute}"></label>
        <label class="feld"><span class="ueber">Abfahrt</span><input type="date" name="ab" max="${heute}" value="${b?.abfahrt ? b.abfahrt.slice(0, 10) : b ? "" : heute}"><small class="grau">Leer lassen, solange du noch dort bist.</small></label><p class="fehlertext" hidden></p></form></div>
      <div class="f-fuss">${b ? `<button class="knopf warnung" id="bs-weg" aria-label="Besuch löschen">${icon("trash-can-outline")}</button>` : ""}<button class="knopf haupt" style="flex:1" id="bs-ok">Speichern</button></div>`;
    const f = d.querySelector("form"), fehler = d.querySelector(".fehlertext");
    d.querySelector("#bs-ok").onclick = (e) => {
      const an = f.an.value, ab = f.ab.value;
      const text = !an ? "Bitte den Tag der Ankunft eintragen." : ab && ab < an ? "Die Abfahrt liegt vor der Ankunft." : an > heute || ab > heute ? "Der Besuch liegt in der Zukunft." : "";
      fehler.hidden = !text;
      fehler.textContent = text;
      if (text) return;
      const anGleich = b && b.ankunft.slice(0, 10) === an, abGleich = b?.abfahrt && b.abfahrt.slice(0, 10) === ab;
      const werte = { ankunft: anGleich ? b.ankunft : `${an}T12:00`, abfahrt: !ab ? null : abGleich ? b.abfahrt : `${ab}T12:00`, ganztags: !(anGleich && !b.ganztags && (!ab || abGleich)) };
      if (werte.abfahrt && werte.abfahrt < werte.ankunft) werte.abfahrt = werte.ankunft;
      this.aktion(() => (b ? quelle.besuchAendern(p.id, b.id, werte) : quelle.besuchAnlegen(p.id, werte)), e.currentTarget).then(() => d.close());
    };
    if (b) d.querySelector("#bs-weg").onclick = async (e) => {
      const k = e.currentTarget;
      if (await this.frage({ titel: "Besuch löschen?", text: "Der Besuch wird gelöscht, der Platz bleibt.", knopf: "Löschen", warnung: true })) { await this.aktion(() => quelle.besuchAendern(p.id, b.id, { weg: true }), k); d.close(); }
    };
    this.fensterOeffnen("#besuch");
  },

  /** Text in die Zwischenablage. Ohne https gibt es navigator.clipboard nicht → Auswahl in einem Hilfsfeld kopieren. */
  async kopieren(text, meldung) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
      const t = document.createElement("textarea");
      t.value = text;
      t.readOnly = true; // keine Tastatur
      t.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
      document.body.append(t);
      t.focus({ preventScroll: true });
      t.setSelectionRange(0, text.length);
      try { ok = document.execCommand("copy"); } catch (f) { /* unten */ }
      t.remove();
    }
    if (ok) this.meldung(meldung); else prompt("Kopieren:", text);
  },

  // ------------------------------------------------------------ Formular

  formularHtml(p) {
    const ja = (b) => (b ? "checked" : "");
    const unbekannt = p.preis === null || p.preis === undefined;
    const haken = (name, t, s, an) => `<label class="wahl"><input type="checkbox" name="${name}" ${ja(an)}>${icon(s)}${t}</label>`;
    return `<div class="d-kopf"><div class="d-titel"><h1>${p.gepflegt ? "Platz bearbeiten" : "Platz beschreiben"}</h1></div>
        <button type="button" class="rund" data-abbrechen title="Abbrechen" aria-label="Abbrechen">${icon("close")}</button></div>
      <div class="d-rollen"><form class="formular" onsubmit="return false">
        <div class="feld"><label><span class="ueber">Name</span><input type="text" name="name" value="${p.name === "Ohne Namen" ? "" : esc(p.name)}" maxlength="100" placeholder="z. B. Waldparkplatz am See"></label></div>
        <label class="zeile merkzeile"><span>${icon("bookmark")}Will ich hin<small>Für später gemerkt, noch nicht dort gewesen</small></span><input type="checkbox" class="schalter" name="vorgemerkt" ${ja(p.vorgemerkt)}></label>
        <div class="feld"><span class="ueber">Fotos</span><div id="formfotos" class="formfotos">${this.formularFotosHtml(p)}</div><div id="fortschritt"></div></div>
        <div class="feld"><span class="ueber">Art</span><div class="artwahl">${ARTEN.map(([t, s]) => `<label class="wahl" style="${artFarbe(t)}"><input type="radio" name="art" value="${esc(t)}" ${ja(p.art === t)}>${icon(s)}${t}</label>`).join("")}</div></div>
        <div class="feld"><span class="ueber">Bewertung</span><div class="bewertung" data-wert="${p.bewertung || 0}">
          ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="s ${n <= (p.bewertung || 0) ? "an" : ""}" data-n="${n}" aria-label="${plural(n, "Stern", "Sterne")}">${icon("star")}</button>`).join("")}
          <button type="button" class="knopf flach" data-n="0">keine</button></div></div>
        <div class="feld"><div class="preiskopf"><span class="ueber" style="margin:0">Preis pro Nacht</span><b id="preiswert">${unbekannt ? "unbekannt" : preisText(p.preis)}</b></div>
          <input type="range" name="preis" min="0" max="${PREIS_MAX}" step="1" value="${p.preis ?? 0}" aria-label="Preis pro Nacht" ${unbekannt ? "disabled" : ""}>
          <div class="skala"><span>0 €</span><span>25 €</span><span>&gt; 50 €</span></div>
          <label class="zeile"><span>Preis unbekannt</span><input type="checkbox" class="schalter" name="preis_unbekannt" ${ja(unbekannt)}></label></div>
        <div class="feld"><span class="ueber">Am Platz</span><div class="haken">${AUSSTATTUNG.map(([k, t, s]) => haken(k, t, s, p[k])).join("")}</div></div>
        ${this.aktivitaeten().length ? `<div class="feld"><span class="ueber">Aktivitäten</span><div class="haken">${this.aktivitaeten().map(([k, t, s]) => haken(`akt_${k}`, t, s, (p.aktivitaeten || []).includes(k))).join("")}</div></div>` : ""}
        <label class="feld"><span class="ueber">Notiz</span><textarea name="notiz">${esc(p.notiz)}</textarea></label>
        <div class="feld"><label for="f-ort" class="ueber">Ort</label><div class="ortzeile"><input type="text" id="f-ort" name="koordinaten" value="${esc(p.koordinaten)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="f-ort-text">
          ${this.karte ? `<button type="button" class="knopf zart flach" id="f-ort-karte">${icon("map")}Auf der Karte</button>` : ""}</div><small class="grau" id="f-ort-text">Koordinaten oder Karten-Link</small></div>
        <label class="feld"><span class="ueber">park4night</span><input type="text" name="park4night" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(p.park4night || "")}" maxlength="300" placeholder="Platznummer oder Link aus park4night"></label>
        <button type="button" class="knopf warnung" id="loeschen">${icon("trash-can-outline")}Platz löschen</button>
      </form></div>
      <div class="fussleiste"><button type="button" class="knopf" data-abbrechen>Abbrechen</button><button type="button" class="knopf haupt" id="speichern">Speichern</button></div>`;
  },

  /** Fotos im Formular: antippen = Großansicht (Titelbild, Löschen), „Hinzufügen“ lädt sofort hoch – unabhängig vom Speichern. */
  formularFotosHtml(p) {
    const fotos = [...p.fotoliste].sort((a, b) => (b.name === p.titelfoto) - (a.name === p.titelfoto));
    return `<label class="fotoplus">${icon("image-plus")}Hinzufügen<input type="file" accept="image/*" multiple hidden id="upload"></label>` +
      fotos.map((f, i) => `<button type="button" data-gross="${esc(f.name)}" aria-label="Foto ${i + 1} groß anzeigen"><img data-medium="${esc(f.vorschau)}" alt="" loading="lazy">${f.name === p.titelfoto ? `<span>${icon("star")}</span>` : ""}</button>`).join("");
  },

  /** Nach neuen Daten nur die Fotos im offenen Formular erneuern; die Eingaben bleiben stehen. */
  formularFotosZeichnen() {
    const ziel = $("#formfotos"), p = this.route.platz && this.platz(this.route.platz);
    if (!ziel || !p) return;
    const html = this.formularFotosHtml(p);
    if (html !== this.formFotosHtml) { this.formFotosHtml = html; ziel.innerHTML = html; }
    else if (ziel.dataset.fertig === p.id) return;
    ziel.dataset.fertig = p.id;
    this.bilderEinsetzen(ziel);
    ziel.querySelectorAll("[data-gross]").forEach((b) => (b.onclick = () => this.grossZeigen(p, b.dataset.gross)));
    const up = ziel.querySelector("#upload");
    up.onchange = () => { const d = [...up.files]; up.value = ""; this.hochladen(p, d); };
  },

  formularVerbinden(p) {
    const ziel = $("#detail"), f = ziel.querySelector("form");
    this.formularFotosZeichnen();
    const regler = f.querySelector('[name="preis"]'), unbekannt = f.querySelector('[name="preis_unbekannt"]');
    const preisNeu = () => { regler.disabled = unbekannt.checked; $("#preiswert").textContent = unbekannt.checked ? "unbekannt" : preisText(Number(regler.value)); };
    regler.oninput = preisNeu; unbekannt.onchange = preisNeu;
    // Art wieder abwählen: noch einmal antippen
    let art = p.art;
    f.querySelectorAll('[name="art"]').forEach((r) => (r.onclick = () => { if (art === r.value) { r.checked = false; art = ""; } else art = r.value; }));
    const bew = f.querySelector(".bewertung");
    bew.onclick = (e) => {
      const n = e.target.closest("[data-n]")?.dataset.n;
      if (n === undefined) return;
      bew.dataset.wert = n;
      bew.querySelectorAll(".s").forEach((s) => s.classList.toggle("an", Number(s.dataset.n) <= Number(n)));
    };
    const land = p.land;
    // Ort: Koordinaten eintippen oder auf der Karte wählen; gespeichert wird erst mit „Speichern“
    const ortFeld = f.querySelector('[name="koordinaten"]'), ortText = ziel.querySelector("#f-ort-text");
    const ortNeu = () => {
      const k = koordinatenLesen(ortFeld.value), m = k ? Math.round(km(p.lat, p.lon, k.lat, k.lon) * 1000) : 0;
      ortText.classList.toggle("fehlertext", !k);
      ortText.textContent = !k ? "Darin sind keine Koordinaten." : m < 1 ? "Koordinaten oder Karten-Link" : `Wird um ${m < 1000 ? `${m} m` : kmText(m / 1000)} verschoben.`;
    };
    ortFeld.oninput = ortNeu;
    const ortKarte = ziel.querySelector("#f-ort-karte");
    if (ortKarte) ortKarte.onclick = () => {
      const start = koordinatenLesen(ortFeld.value) || p;
      this.waehlenZeigen({ start, danach: "voll", fertig: (lat, lon) => { ortFeld.value = `${lat.toFixed(5)}, ${lon.toFixed(5)}`; ortNeu(); } });
    };
    // Abbrechen bei einem gerade angelegten Platz ohne Fotos: wieder entfernen, damit nichts Leeres zurückbleibt
    ziel.querySelectorAll("[data-abbrechen]").forEach((k) => (k.onclick = async () => {
      const neu = this.frisch === p.id && !this.platz(p.id)?.fotos;
      this.frisch = null;
      if (neu) return this.aktion(() => quelle.entfernen(p.id), k, "#/");
      location.hash = platzLink(p.id);
    }));
    ziel.querySelector("#speichern").onclick = async (e) => {
      const knopf = e.currentTarget, d = new FormData(f), aus = this.aktivitaetenAus(); // nach await ist e.currentTarget leer
      const daten = {
        name: d.get("name").trim(), land, art: d.get("art") || "",
        preis: unbekannt.checked ? null : Number(regler.value),
        bewertung: Number(bew.dataset.wert || 0), notiz: d.get("notiz"),
        // ausgeblendete Aktivitäten stehen nicht im Formular und bleiben, wie sie waren
        aktivitaeten: AKTIVITAETEN.map(([k]) => k).filter((k) => (aus.includes(k) ? (p.aktivitaeten || []).includes(k) : d.get(`akt_${k}`) === "on")),
      };
      AUSSTATTUNG.forEach(([k]) => (daten[k] = d.get(k) === "on"));
      daten.vorgemerkt = d.get("vorgemerkt") === "on";
      const p4n = d.get("park4night").trim();
      daten.park4night = park4nightNormal(p4n);
      if (p4n && !daten.park4night) return this.meldung("park4night: bitte die Platznummer oder einen Link von park4night.com eintragen.", true);
      const ort = koordinatenLesen(d.get("koordinaten"));
      if (!ort) return this.meldung("Ort: bitte Koordinaten eintragen, z. B. 47.6553, 11.3610.", true);
      if (km(p.lat, p.lon, ort.lat, ort.lon) >= 0.001) Object.assign(daten, { lat: Math.round(ort.lat * 1e6) / 1e6, lon: Math.round(ort.lon * 1e6) / 1e6, land: (await landSuchen(ort.lat, ort.lon)) || land });
      this.frisch = null;
      this.aktion(() => quelle.speichern(p.id, daten), knopf, platzLink(p.id));
    };
    ziel.querySelector("#loeschen").onclick = async (e) => {
      const knopf = e.currentTarget;
      if (await this.frage({ titel: "Platz löschen?", text: `„${p.name}“ wird mit allen Besuchen und Fotos gelöscht und liegt danach ${PAPIERKORB_TAGE} Tage im Papierkorb (Einstellungen).`, knopf: "Löschen", warnung: true })) {
        this.aktion(() => quelle.loeschen(p.id), knopf, "#/");
      }
    };
  },

  // ------------------------------------------------------------ Platz anlegen

  neuZeigen() {
    if (this.formularOffen()) return this.meldung("Erst speichern oder abbrechen.");
    const d = $("#neu");
    d.innerHTML = `<div class="f-kopf"><h2 tabindex="-1" autofocus>Platz anlegen</h2><button class="rund" data-zu aria-label="Schließen">${icon("close")}</button></div>
      <div class="f-rollen"><div class="block">
        <button class="zeile wahlzeile" data-weg="standort">${icon("map-marker")}<span>Ich bin gerade hier<small>Standort dieses Geräts${this.besucheAn() ? ", Besuch ab jetzt" : ""}</small></span></button>
        ${this.karte ? `<button class="zeile wahlzeile" data-weg="karte">${icon("map")}<span>Auf der Karte wählen<small>${this.besucheAn() ? "Für später oder einen früheren Besuch" : "Die Stelle mit dem Fadenkreuz bestimmen"}</small></span></button>` : ""}</div>
        <form class="formular schlicht" onsubmit="return false"><div class="feld"><label for="n-ort" class="ueber">Koordinaten oder Karten-Link</label><div class="ortzeile"><input type="text" id="n-ort" name="ort" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" placeholder="47.6553, 11.3610">
          <button type="button" class="knopf zart flach" data-weg="text" disabled>Übernehmen</button></div></div><p class="fehlertext" hidden></p></form></div>`;
    const fehler = d.querySelector(".fehlertext"), zeigen = (t) => { fehler.hidden = !t; fehler.textContent = t; };
    const ausText = () => {
      const t = d.querySelector('[name="ort"]').value, k = koordinatenLesen(t);
      if (k) { d.close(); this.anlegen(k.lat, k.lon); } else zeigen(/maps\.app\.goo\.gl|goo\.gl\/maps/.test(t) ? "Kurze Google-Links enthalten keine Koordinaten. Öffne den Link und kopiere die Koordinaten oder die lange Adresse." : "Darin habe ich keine Koordinaten gefunden.");
    };
    const feld = d.querySelector('[name="ort"]');
    feld.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); ausText(); } };
    feld.oninput = () => { d.querySelector('[data-weg="text"]').disabled = !feld.value.trim(); zeigen(""); };
    d.querySelectorAll("[data-weg]").forEach((b) => (b.onclick = async () => {
      if (b.dataset.weg === "text") return ausText();
      if (b.dataset.weg === "karte") { d.close(); return this.waehlenZeigen(); }
      b.disabled = true;
      zeigen("");
      try {
        const pos = await quelle.position();
        this.standortSetzen(pos);
        d.close();
        await this.anlegen(pos.latitude, pos.longitude, this.besucheAn() ? { ankunft: lokal(new Date()) } : null);
      } catch (e) { zeigen(e.message); } finally { b.disabled = false; }
    }));
    this.fensterOeffnen("#neu");
  },

  /**
   * Karte unter einem festen Fadenkreuz verschieben und die Stelle übernehmen. Ohne Angaben: neuen Platz anlegen.
   * start: { lat, lon } zuerst unter das Kreuz holen; fertig(lat, lon): statt anlegen; danach: Höhe des Blatts am Handy hinterher.
   */
  waehlenZeigen({ start = null, fertig = null, danach = "halb" } = {}) {
    if (!fertig) location.hash = "#/";
    if (!this.blatt.breit) this.blatt.setzen("klein");
    document.body.classList.add("waehlt");
    if (start) this.karte.zeigen(start, { mindestzoom: 16, immer: true });
    const w = $("#waehlen"), r = this.karte.mitte();
    w.hidden = false;
    w.innerHTML = `<div class="kreuz" style="left:${r.x}px;top:${r.y}px">${icon("map-marker")}</div><div class="w-leiste"><span>Karte verschieben, bis die Nadel stimmt</span><button class="knopf" data-w="nein">Abbrechen</button><button class="knopf haupt" data-w="ja">Übernehmen</button></div>`;
    const ende = () => { w.hidden = true; w.innerHTML = ""; document.body.classList.remove("waehlt"); if (!this.blatt.breit) this.blatt.setzen(danach); };
    w.querySelector('[data-w="nein"]').onclick = ende;
    w.querySelector('[data-w="ja"]').onclick = () => { const o = this.karte.mitte(); ende(); (fertig || ((a, b) => this.anlegen(a, b)))(o.lat, o.lon); };
  },

  /** Liegt dort schon ein Platz? Dann nachfragen; sonst anlegen und das Formular öffnen. */
  async anlegen(lat, lon, besuch = null) {
    const da = quelle.bei(this.daten.plaetze, lat, lon);
    if (da) {
      const offen = besuch && da.besuche_liste.some((b) => !b.abfahrt || b.abfahrt.slice(0, 10) >= besuch.ankunft.slice(0, 10));
      const ja = await this.frage({ titel: "Hier gibt es schon einen Platz", text: besuch && !offen ? `„${da.name}“ liegt ganz in der Nähe. Dort einen Besuch ab jetzt eintragen?` : `„${da.name}“ liegt ganz in der Nähe (${kmText(km(lat, lon, da.lat, da.lon))}). Diesen Platz öffnen?`, knopf: besuch && !offen ? "Besuch eintragen" : "Öffnen" });
      if (ja) {
        if (besuch && !offen) await this.aktion(() => quelle.besuchAnlegen(da.id, besuch));
        location.hash = platzLink(da.id);
        return;
      }
      if (!(await this.frage({ titel: "Trotzdem neu anlegen?", text: "Du bekommst zwei Plätze nah beieinander.", knopf: "Neu anlegen" }))) return;
    }
    try {
      const id = await quelle.anlegen({ lat, lon, besuch });
      this.frisch = id;
      await this.laden();
      location.hash = `${platzLink(id)}/bearbeiten`;
      this.karte?.zeigen(this.platz(id), { mindestzoom: 13 });
    } catch (e) { this.meldung(`Fehler: ${e.message}`, true); }
  },

  /** Änderung ausführen (fn → Promise), neu laden, danach ggf. Adresse wechseln. */
  async aktion(fn, knopf, danach) {
    if (knopf) knopf.disabled = true;
    try {
      await fn();
      if (danach !== undefined) { delete $("#detail").dataset.formular; this.route.bearbeiten = false; }
      await this.laden();
      if (danach !== undefined) location.hash = danach;
    } catch (e) {
      this.meldung(`Fehler: ${e.message}`, true);
    } finally {
      if (knopf) knopf.disabled = false;
    }
  },

  async hochladen(p, dateien) {
    // Das Feld jedes Mal neu suchen: neue Daten können die Details zwischendurch neu zeichnen
    const anzeige = (t) => { const a = $("#fortschritt"); if (a) a.textContent = t; };
    let n = 0;
    const fehler = [];
    for (const d of dateien) {
      anzeige(`Foto ${++n} von ${dateien.length} wird gespeichert …`);
      try { await quelle.fotoAnlegen(p.id, d); } catch (e) { fehler.push(e.message); }
    }
    anzeige("");
    await this.laden();
    if (fehler.length) this.meldung(fehler.length === 1 ? fehler[0] : `${fehler.length} Fotos nicht gespeichert: ${fehler[0]}`, true);
  },

  // ------------------------------------------------------------ Großansicht (wischen, Titelbild, Löschen)

  async grossZeigen(p, name) {
    const g = $("#gross");
    const liste = [...p.fotoliste].sort((a, b) => (b.name === p.titelfoto) - (a.name === p.titelfoto)); // wie im Fotoband
    let i = Math.max(0, liste.findIndex((f) => f.name === name));
    const zeigen = async () => {
      const f = liste[i];
      g.innerHTML = `<div class="kopf"><span class="zaehlung" tabindex="-1" autofocus>${i + 1} / ${liste.length}</span><button data-a="zu" aria-label="Schließen">${icon("close")}</button></div>
        <div class="bildflaeche"><img alt="">
          ${liste.length > 1 ? `<button class="blaettern links" data-a="zurueck" aria-label="Vorheriges Foto">${icon("chevron-left")}</button>
            <button class="blaettern rechts" data-a="vor" aria-label="Nächstes Foto">${icon("chevron-right")}</button>` : ""}</div>
        <div class="leiste">${f.name === p.titelfoto ? `<button disabled>${icon("star")}Titelbild</button>` : `<button data-a="titel">${icon("star-outline")}Als Titelbild</button>`}
          <button class="warnung" data-a="loeschen">${icon("trash-can-outline")}Löschen</button></div>`;
      const img = g.querySelector("img");
      img.src = await quelle.bild(f.vorschau); // erst klein, dann das Original
      quelle.bild(f.foto).then((u) => { const gross = new Image(); gross.onload = () => (img.src = u); gross.src = u; });
    };
    const blaettern = (d) => { if (liste.length > 1) { i = (i + d + liste.length) % liste.length; zeigen(); } };
    await zeigen();
    if (!g.open) g.showModal();
    g.onkeydown = (e) => { if (e.key === "ArrowRight") blaettern(1); else if (e.key === "ArrowLeft") blaettern(-1); };
    g.onclose = () => (g.innerHTML = "");
    g.onclick = async (e) => {
      const a = e.target.closest("[data-a]")?.dataset.a; // auch beim Tipp genau aufs Symbol im Knopf
      if (a === "zu") g.close();
      else if (a === "vor") blaettern(1);
      else if (a === "zurueck") blaettern(-1);
      else if (a === "titel") { const f = liste[i]; g.close(); this.aktion(() => quelle.feld(p.id, { titelfoto: f.name }), null); }
      else if (a === "loeschen") {
        const f = liste[i];
        if (await this.frage({ titel: "Foto löschen?", text: "Das Foto wird endgültig gelöscht.", knopf: "Löschen", warnung: true })) {
          g.close();
          this.aktion(() => quelle.fotoEntfernen(f.name), null);
        }
      }
    };
    let x0 = null;
    g.ontouchstart = (e) => (x0 = e.touches.length === 1 ? e.touches[0].clientX : null);
    g.ontouchend = (e) => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 50) blaettern(dx < 0 ? 1 : -1);
      x0 = null;
    };
  },

  // ------------------------------------------------------------ Karte

  karteAufbauen() {
    const dunkel = this.themaAnwenden();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.themaAnwenden());
    if (!EBENEN[this.ansicht.ebene]) this.ansicht.ebene = "standard";
    const n = $("#kartenknoepfe");
    n.innerHTML = `<div class="kgruppe"><button data-menue title="Einstellungen" aria-label="Einstellungen">${icon("cog-outline")}</button></div>` + (!Karte.moeglich() ? "" : `<div class="kgruppe"><button data-k="ebenen" title="Kartenebene" aria-label="Kartenebene">${icon("layers-outline")}</button></div>
      <div class="kgruppe"><button data-k="standort" title="Mein Standort" aria-label="Mein Standort">${icon("map-marker")}</button>
        <button data-k="alle" title="Alle Plätze zeigen" aria-label="Alle Plätze zeigen">${icon("arrow-expand-all")}</button></div>
      <div class="kgruppe nur-mac"><button data-k="plus" class="zoom" title="Vergrößern" aria-label="Vergrößern">+</button><button data-k="minus" class="zoom" title="Verkleinern" aria-label="Verkleinern">−</button></div>`);
    n.onclick = (e) => {
      const k = e.target.closest("[data-k]")?.dataset.k;
      if (k === "ebenen") this.ebenenZeigen($("#ebenen").hidden);
      else if (k === "standort") {
        const b = e.target.closest("[data-k]");
        b.disabled = true;
        quelle.position().then((pos) => { this.standortSetzen(pos); this.karte.ort(pos.latitude, pos.longitude); }, (x) => this.meldung(x.message, true)).finally(() => (b.disabled = false));
      }
      else if (k === "alle") this.karte.alle(this.gefiltert());
      else if (k === "plus") this.karte.zoomen(1);
      else if (k === "minus") this.karte.zoomen(-1);
    };
    if (!Karte.moeglich()) { this.hinweis("Die Karte braucht WebGL, das dieser Browser nicht anbietet. Liste und Details funktionieren trotzdem.", true); return; }
    this.karte = new Karte({
      wurzel: $("#karte"), symbol: artName, bildUrl: (pfad) => quelle.bild(pfad),
      unbesucht: (p) => this.besucheAn() && !p.besuche,
      rand: () => (this.blatt.breit ? { top: 0, bottom: 0, right: 70, left: $("#blatt").getBoundingClientRect().right } : { top: this.oben(), bottom: this.blatt.verdeckt, left: 0, right: 0 }),
      aufPlatz: (id) => {
        this.ebenenZeigen(false);
        if (document.body.classList.contains("waehlt")) return;
        if (this.formularOffen()) return this.meldung("Erst speichern oder abbrechen.");
        if (!this.blatt.breit && this.blatt.stufe !== "halb" && this.detailOffen()) this.blatt.setzen("halb");
        location.hash = platzLink(id);
      },
      aufFahrt: (start) => { if (this.route.fahrten !== null) location.hash = fahrtLink(start); },
      aufLeer: () => { this.ebenenZeigen(false); if (!this.blatt.breit && !this.formularOffen()) this.blatt.setzen("klein"); },
      aufHover: (id) => this.hover(id, false),
    });
    this.karte.aufbauen({ dunkel, ebene: this.ansicht.ebene });
    $("#ebenen").onclick = (e) => {
      const b = e.target.closest("[data-ebene]");
      if (!b) return;
      this.ansicht.ebene = b.dataset.ebene;
      this.merken();
      this.karte.stilSetzen({ ebene: b.dataset.ebene });
      this.ebenenZeigen(false);
    };
  },
  oben() { return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--oben-px")) || 0; },

  ebenenZeigen(an) {
    const e = $("#ebenen");
    e.hidden = !an;
    $('[data-k="ebenen"]')?.classList.toggle("an", an);
    if (an) e.innerHTML = `<div class="ebenenliste">${Object.entries(EBENEN).map(([k, d]) => `<button data-ebene="${k}" class="${k === this.ansicht.ebene ? "an" : ""}" aria-pressed="${k === this.ansicht.ebene}">
      <i class="muster"><svg viewBox="0 0 120 46" preserveAspectRatio="xMidYMid slice">${MUSTER[k]}</svg></i><span>${d.name}<small>${d.text}</small></span></button>`).join("")}</div>`;
  },

  karteZeichnen(liste) {
    if (!this.karte) return;
    // Der geöffnete Platz bleibt sichtbar, auch wenn ihn der Filter ausblendet
    const p = this.route.platz && this.platz(this.route.platz);
    this.karte.setzen(liste, this.hier);
    this.karte.routenSetzen(this.route.fahrten !== null ? this.fahrtenWege() : [], this.route.fahrten);
    if (p && !liste.some((x) => x.id === p.id)) this.karte.plaetze.set(p.id, p);
    this.karte.waehlen(p?.id || null);
    if (!this.ersterAusschnitt && liste.length) {
      this.ersterAusschnitt = true;
      this.ausschnittSig = liste.map((x) => x.id).sort().join();
      if (p) this.karte.zeigen(p, { immer: true, mindestzoom: 12 }); else this.karte.alle(liste, false);
    }
  },

  /** Hervorheben per Maus: aus der Liste (Punkt) oder von der Karte (Listeneintrag). */
  hover(id, ausListe = true) {
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.karte?.hover(id);
    if (!ausListe) document.querySelectorAll("#liste .platz").forEach((z) => z.classList.toggle("markiert", z.dataset.id === id));
  },
};

app.start();

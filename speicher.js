/*
 * Lokale Datenbank (IndexedDB). Speicher:
 *   plaetze  Platz mit Besuchen (Schlüssel id); Felder siehe plaetze.js
 *   fotos    Angaben je Foto { id, platz, aufnahme, breite, hoehe, angelegt }
 *   bilder   Bilddaten (JPEG), Schlüssel "<Foto-ID>|g" (groß) und "<Foto-ID>|v" (Vorschau) → ArrayBuffer. Kein Blob: den nimmt
 *            WebKit in flüchtigen Sitzungen (privater Modus) nicht an
 *   meta     einzelne Werte (letztes Backup, Zahl der Änderungen seitdem, Vermerke „grabsteine“)
 * Vermerke: { plaetze: { ID: Zeitpunkt }, fotos: { ID: { zeit, platz } } } für endgültig entfernte Plätze und gelöschte Fotos.
 * Damit holt ein älteres Backup sie nicht zurück (KONZEPT-WEBAPP.md 12.8). Rücknahmen (Import, leerer neuer Platz) vermerken nichts.
 * Jede Änderung läuft in einer Transaktion und zählt die Änderungen seit dem letzten Backup mit.
 */
/*
 * Zwei Bestände in getrennten Datenbanken (KONZEPT-WEBAPP.md 12.2.1): „lokal“ (Vorgabe) und „ha“ = Kopie des Stands aus Home Assistant.
 * Im HA-Bestand darf nur geändert werden, was nach HA zurück kann (Stufe 2a: Felder und Nächte, 2b: Besuche, Löschen/Wiederherstellen –
 * über platzAendern(…, { ha: true })); jede solche Änderung kommt in die Warteschlange (meta „ha-warteschlange“, je Platz
 * { basis, seit, felder, naechte, besuche, fehler }).
 * Sonst schreiben dort nur haUebernehmen(), haZusammengefuehrt(), haBestaetigt() und bildMerken().
 * Gewählt wird vor dem Laden (localStorage); umschalten = Seite neu laden.
 */
export const BESTAND = (() => { try { return localStorage.getItem("herbert-bestand") === "ha" ? "ha" : "lokal"; } catch (e) { return "lokal"; } })();
export const NUR_LESEN = "Das geht bei Plätzen aus Home Assistant noch nicht – bitte in der Camper-App.";
const NAME = BESTAND === "ha" ? "frag-herbert-ha" : "frag-herbert", FASSUNG = 1;
const kanal = "BroadcastChannel" in window ? new BroadcastChannel(NAME) : null;
let dbVersprechen = null;

const warten = (anfrage) => new Promise((ok, f) => { anfrage.onsuccess = () => ok(anfrage.result); anfrage.onerror = () => f(anfrage.error); });

function oeffnen() {
  dbVersprechen ||= new Promise((ok, f) => {
    const a = indexedDB.open(NAME, FASSUNG);
    // Schrittweise je Fassung: eine Datenbank aus jeder früheren Version muss sich öffnen lassen (README, „Datenformat“).
    // Neue Fassung: FASSUNG erhöhen und hier einen Schritt `if (e.oldVersion < N)` anhängen, nie einen bestehenden ändern.
    a.onupgradeneeded = (e) => {
      const db = a.result;
      if (e.oldVersion < 1) {
        db.createObjectStore("plaetze", { keyPath: "id" });
        db.createObjectStore("fotos", { keyPath: "id" }).createIndex("platz", "platz");
        db.createObjectStore("bilder");
        db.createObjectStore("meta");
      }
    };
    a.onblocked = () => f(new Error("Die Datenbank ist in einem anderen Fenster offen. Bitte dort schließen."));
    a.onerror = () => f(a.error?.name === "VersionError" ? new Error("Deine Daten stammen aus einer neueren Version. Bitte die App neu laden.") : a.error);
    a.onsuccess = () => {
      a.result.onversionchange = () => { a.result.close(); dbVersprechen = null; };
      // iOS beendet die Verbindung im Hintergrund gelegentlich: beim nächsten Zugriff neu öffnen
      a.result.onclose = () => (dbVersprechen = null);
      ok(a.result);
    };
  });
  dbVersprechen.catch(() => (dbVersprechen = null));
  return dbVersprechen;
}

/** fn(stores) läuft synchron bis zum ersten await auf IndexedDB-Anfragen; Ergebnis erst nach Abschluss der Transaktion. */
async function transaktion(namen, modus, fn, zweiterVersuch = false) {
  let t;
  try { t = (await oeffnen()).transaction(namen, modus); } catch (e) {
    if (zweiterVersuch || e.name !== "InvalidStateError") throw e;
    dbVersprechen = null;
    return transaktion(namen, modus, fn, true);
  }
  const fertig = new Promise((ok, f) => {
    t.oncomplete = () => ok();
    t.onabort = () => f(t.error?.name === "QuotaExceededError" ? new Error("Der Speicher auf diesem Gerät ist voll.") : t.error || new Error("Speichern abgebrochen"));
  });
  let ergebnis;
  try {
    ergebnis = await fn(Object.fromEntries(namen.map((n) => [n, t.objectStore(n)])));
  } catch (e) {
    try { t.abort(); } catch (x) { /* schon beendet */ }
    fertig.catch(() => {});
    throw e;
  }
  await fertig;
  return ergebnis;
}

/** HA-Bestand: geänderte Felder und Nächte eines Platzes für die Übertragung vormerken. */
async function vormerken(meta, alt, neu) {
  const w = (await warten(meta.get("ha-warteschlange"))) || {};
  const basis = ((await warten(meta.get("ha-basis"))) || {})[neu.id] ?? 0;
  const e = w[neu.id] || { basis, felder: [], naechte: {}, besuche: [] };
  e.besuche ||= [];
  const zeitenVon = (b) => JSON.stringify([b?.ankunft, b?.abfahrt || null, !!b?.weg]);
  for (const b of neu.besuche || []) {
    if (zeitenVon(b) !== zeitenVon((alt.besuche || []).find((x) => x.id === b.id)) && !e.besuche.includes(b.id)) e.besuche.push(b.id);
  }
  for (const k of Object.keys(neu.zeiten || {})) if (neu.zeiten[k] !== alt.zeiten?.[k] && !e.felder.includes(k)) e.felder.push(k);
  for (const b of neu.besuche || []) {
    const a = (alt.besuche || []).find((x) => x.id === b.id), vorher = a?.naechte || {}, jetzt_ = b.naechte || {};
    for (const n of new Set([...Object.keys(vorher), ...Object.keys(jetzt_)])) {
      if (vorher[n] === jetzt_[n]) continue;
      const liste = (e.naechte[b.id] ||= []);
      if (!liste.includes(n)) liste.push(n);
    }
  }
  if (!e.felder.length && !Object.keys(e.naechte).length && !e.besuche.length) return;
  e.seit = jetzt();
  delete e.fehler;
  w[neu.id] = e;
  await warten(meta.put(w, "ha-warteschlange"));
}

/** HA-Bestand: Fotos zum Hochladen (hoch) und zum Löschen in HA (weg), meta „ha-fotos“. */
async function fotoVormerken(meta, fn) {
  const q = (await warten(meta.get("ha-fotos"))) || { hoch: [], weg: [] };
  fn(q);
  await warten(meta.put(q, "ha-fotos"));
}

const zaehlen = async (meta) => meta.put(((await warten(meta.get("aenderungen"))) || 0) + 1, "aenderungen");
const vermerkeLesen = async (meta) => ({ plaetze: {}, fotos: {}, ...((await warten(meta.get("grabsteine"))) || {}) });
const jetzt = () => new Date().toISOString();

/** Schreiben mit Zähler und Meldung an andere Fenster. */
async function schreibend(namen, fn, { ha = false } = {}) {
  if (BESTAND === "ha" && !ha) throw new Error(NUR_LESEN);
  const r = await transaktion([...new Set([...namen, "meta"])], "readwrite", async (s) => {
    const e = await fn(s);
    await zaehlen(s.meta);
    return e;
  });
  kanal?.postMessage("geaendert");
  return r;
}

export const speicher = {
  beiAenderung(fn) { if (kanal) kanal.onmessage = fn; },

  alles: () => transaktion(["plaetze", "fotos"], "readonly", async (s) => {
    const [plaetze, fotos] = await Promise.all([warten(s.plaetze.getAll()), warten(s.fotos.getAll())]);
    return { plaetze, fotos };
  }),
  platz: (id) => transaktion(["plaetze"], "readonly", (s) => warten(s.plaetze.get(id))),
  /** Schlüssel aller Bilder auf diesem Gerät ("<Foto-ID>|g" / "|v"), z. B. um vor dem Export fehlende zu zählen. */
  bildSchluessel: () => transaktion(["bilder"], "readonly", async (s) => new Set(await warten(s.bilder.getAllKeys()))),
  async bild(schluessel) {
    const daten = await transaktion(["bilder"], "readonly", (s) => warten(s.bilder.get(schluessel)));
    return daten ? new Blob([daten], { type: "image/jpeg" }) : null;
  },

  /** Platz lesen, mit fn ändern (darf ihn auch ersetzen) und schreiben – in einer Transaktion, damit nichts verloren geht. */
  platzAendern: (id, fn, { ha = false } = {}) => schreibend(["plaetze"], async (s) => {
    const alt = await warten(s.plaetze.get(id));
    if (!alt) throw new Error("Stellplatz nicht gefunden");
    const vorher = BESTAND === "ha" ? structuredClone(alt) : null;
    const neu = fn(alt) || alt;
    await warten(s.plaetze.put(neu));
    if (vorher) await vormerken(s.meta, vorher, neu);
    return neu;
  }, { ha }),
  platzAnlegen: (p) => schreibend(["plaetze"], async (s) => {
    await warten(s.plaetze.add(p));
    // HA-Bestand (Stufe 2c): neuer Platz, geht als „neu“ mit dem Änderungssatz nach HA
    if (BESTAND === "ha") {
      const w = (await warten(s.meta.get("ha-warteschlange"))) || {};
      w[p.id] = { basis: 0, neu: true, felder: [], naechte: {}, besuche: p.besuche.map((b) => b.id), seit: jetzt() };
      await warten(s.meta.put(w, "ha-warteschlange"));
    }
  }, { ha: true }),
  plaetzeAnlegen: (liste) => schreibend(["plaetze"], (s) => Promise.all(liste.map((p) => warten(s.plaetze.add(p))))),

  /** Platz samt Fotos endgültig entfernen; vermerken = nicht nur zurücknehmen, sondern als entfernt merken. */
  platzEntfernen(id, vermerken = false) { return this.plaetzeEntfernen([id], vermerken); },
  plaetzeEntfernen: (liste, vermerken = false) => schreibend(["plaetze", "fotos", "bilder"], async (s) => {
    // HA-Bestand: nur hier angelegte, noch nicht übertragene Plätze lassen sich zurücknehmen (Anlegen abbrechen)
    if (BESTAND === "ha") {
      const w = (await warten(s.meta.get("ha-warteschlange"))) || {};
      if (!liste.every((id) => w[id]?.neu)) throw new Error(NUR_LESEN);
      for (const id of liste) delete w[id];
      s.meta.put(w, "ha-warteschlange");
      vermerken = false;
    }
    const v = vermerken ? await vermerkeLesen(s.meta) : null, t = jetzt();
    for (const id of liste) {
      const ids = await warten(s.fotos.index("platz").getAllKeys(id));
      s.plaetze.delete(id);
      for (const f of ids) { s.fotos.delete(f); s.bilder.delete(`${f}|g`); s.bilder.delete(`${f}|v`); if (v) v.fotos[f] = { zeit: t, platz: id }; }
      if (v) v.plaetze[id] = t;
    }
    if (v) await warten(s.meta.put(v, "grabsteine"));
  }, { ha: true }),

  async fotoAnlegen(foto, gross, vorschau) {
    const [g, v] = await Promise.all([gross.arrayBuffer(), vorschau.arrayBuffer()]); // vor der Transaktion: sie wartet nicht auf andere Arbeit
    return schreibend(["fotos", "bilder"], async (s) => {
      s.bilder.put(g, `${foto.id}|g`);
      s.bilder.put(v, `${foto.id}|v`);
      await warten(s.fotos.add(foto));
      if (BESTAND === "ha") await fotoVormerken(s.meta, (q) => q.hoch.push({ id: foto.id, platz: foto.platz }));
    }, { ha: true });
  },
  fotoEntfernen: (id, vermerken = false) => schreibend(["fotos", "bilder"], async (s) => {
    const f = vermerken || BESTAND === "ha" ? await warten(s.fotos.get(id)) : null;
    s.bilder.delete(`${id}|g`);
    s.bilder.delete(`${id}|v`);
    await warten(s.fotos.delete(id));
    // HA-Bestand: noch nicht hochgeladen → nur aus der Warteschlange; sonst in HA löschen lassen
    if (BESTAND === "ha" && f) await fotoVormerken(s.meta, (q) => { if (q.hoch.some((x) => x.id === id)) q.hoch = q.hoch.filter((x) => x.id !== id); else q.weg.push({ id, platz: f.platz }); });
    if (BESTAND === "ha") return;
    if (f) {
      const v = await vermerkeLesen(s.meta);
      v.fotos[id] = { zeit: jetzt(), platz: f.platz };
      await warten(s.meta.put(v, "grabsteine"));
    }
  }, { ha: true }),
  vermerke: () => transaktion(["meta"], "readonly", (s) => vermerkeLesen(s.meta)),

  /**
   * Backup einspielen. Alles ist schon geprüft; ersetzen = vorher alles leeren (auch die Vermerke). Alles oder nichts.
   * entfernt/fotoVermerke: Vermerke aus dem Backup. Ein mitgebrachter Vermerk entfernt den Platz hier, außer er wurde danach noch geändert.
   * Vermerkte Plätze und Fotos aus dem Backup werden übersprungen. → Zahlen für die Meldung.
   */
  einspielen: ({ plaetze, fotos, bilder, ersetzen, zusammenfuehren, letzteAenderung, entfernt = [], fotoVermerke = [] }) => schreibend(["plaetze", "fotos", "bilder"], async (s) => {
    const v = ersetzen ? { plaetze: {}, fotos: {} } : await vermerkeLesen(s.meta);
    if (ersetzen) { s.plaetze.clear(); s.fotos.clear(); s.bilder.clear(); }
    const alt = new Map((ersetzen ? [] : await warten(s.plaetze.getAll())).map((p) => [p.id, p]));
    const bekannt = new Set(ersetzen ? [] : await warten(s.fotos.getAllKeys()));
    const z = { uebersprungen: 0, fotosUebersprungen: 0, entfernt: 0, fotosEntfernt: 0, behalten: 0 };
    const fotoWeg = (id) => { s.fotos.delete(id); s.bilder.delete(`${id}|g`); s.bilder.delete(`${id}|v`); bekannt.delete(id); };
    for (const e of entfernt) {
      const da = alt.get(e.id);
      if (da && letzteAenderung(da) > e.zeit) { z.behalten++; continue; } // nach dem Entfernen anderswo hier geändert: bleibt
      if (da) {
        for (const f of await warten(s.fotos.index("platz").getAllKeys(e.id))) { fotoWeg(f); v.fotos[f] ||= { zeit: e.zeit, platz: e.id }; }
        s.plaetze.delete(e.id);
        alt.delete(e.id);
        z.entfernt++;
      }
      if (!(v.plaetze[e.id] >= e.zeit)) v.plaetze[e.id] = e.zeit;
    }
    for (const f of fotoVermerke) {
      if (bekannt.has(f.id)) { fotoWeg(f.id); z.fotosEntfernt++; }
      v.fotos[f.id] ||= { zeit: f.geloescht, platz: f.platz };
    }
    for (const p of plaetze) {
      if (v.plaetze[p.id]) { z.uebersprungen++; continue; }
      s.plaetze.put(alt.has(p.id) ? zusammenfuehren(alt.get(p.id), p) : p);
    }
    for (const f of fotos) {
      if (bekannt.has(f.id)) continue;
      if (v.fotos[f.id] || v.plaetze[f.platz]) { z.fotosUebersprungen++; continue; }
      s.fotos.put(f);
      s.bilder.put(bilder.get(`${f.id}|g`), `${f.id}|g`);
      s.bilder.put(bilder.get(`${f.id}|v`), `${f.id}|v`);
    }
    await warten(s.meta.put(v, "grabsteine"));
    return z;
  }),

  /**
   * Ergebnis der Import-Vorschau übernehmen (abgleich.js), alles oder nichts. schreiben: fertige Plätze; fotos: schon dem Zielplatz
   * zugeordnet; vermerkeWeg: wieder angelegte Plätze; entfernt/fotoVermerke: Vermerke aus der Datei (wie bei einspielen).
   * → { z: Zahlen, rueck: Stand vorher } für zuruecknehmen().
   */
  /**
   * HA-Bestand (Stufe 2e): Plätze und Fotos aus der Import-Vorschau übernehmen – in die Kopie und in die Warteschlangen; HA bekommt sie beim
   * nächsten Abgleich. Plätze ohne Besuch gibt es in HA nicht (übersprungen); Löschvermerke der Quelle gelten hier nicht.
   */
  haImport: ({ schreiben, fotos = [], bilder = new Map() }) => schreibend(["plaetze", "fotos", "bilder"], async (s) => {
    const z = { neu: 0, aktualisiert: 0, fotos: 0, ohneBesuch: 0, entfernt: 0, fotosEntfernt: 0, behalten: 0, fotosUebersprungen: 0 };
    const bekannt = new Set(await warten(s.fotos.getAllKeys())), geschrieben = new Set();
    for (const p of schreiben) {
      if (!p.besuche.some((b) => !b.weg)) { z.ohneBesuch++; continue; }
      const alt = await warten(s.plaetze.get(p.id));
      s.plaetze.put(p);
      geschrieben.add(p.id);
      if (alt) { await vormerken(s.meta, alt, p); z.aktualisiert++; continue; }
      const w = (await warten(s.meta.get("ha-warteschlange"))) || {};
      w[p.id] = { basis: 0, neu: true, felder: [], naechte: {}, besuche: p.besuche.map((b) => b.id), seit: jetzt() };
      await warten(s.meta.put(w, "ha-warteschlange"));
      z.neu++;
    }
    for (const f of fotos) {
      if (bekannt.has(f.id) || (!geschrieben.has(f.platz) && !(await warten(s.plaetze.get(f.platz))))) continue;
      s.fotos.put(f);
      s.bilder.put(bilder.get(`${f.id}|g`), `${f.id}|g`);
      s.bilder.put(bilder.get(`${f.id}|v`), `${f.id}|v`);
      await fotoVormerken(s.meta, (q) => q.hoch.push({ id: f.id, platz: f.platz }));
      z.fotos++;
    }
    return { z, rueck: null };
  }, { ha: true }),

  /** Den lokalen Bestand (Datenbank „frag-herbert“) aus dem HA-Bestand heraus lesen, ohne ihn zu ändern → { plaetze, fotos, bild(schluessel) } */
  async lokalLesen() {
    const da = (await indexedDB.databases?.().catch(() => null)) || [{ name: "frag-herbert" }];
    if (!da.some((d) => d.name === "frag-herbert")) return { plaetze: [], fotos: [], bild: async () => null };
    const oeffnenLokal = () => new Promise((ok, f) => { const a = indexedDB.open("frag-herbert"); a.onsuccess = () => ok(a.result); a.onerror = () => f(a.error); });
    const lesen = async (stores, fn) => {
      const db = await oeffnenLokal();
      try { return await new Promise((ok, f) => { const t = db.transaction(stores, "readonly"); const r = fn(t); t.oncomplete = () => ok(r.result ?? r); t.onerror = () => f(t.error); }); } finally { db.close(); }
    };
    const plaetze = await lesen(["plaetze"], (t) => t.objectStore("plaetze").getAll());
    const fotos = await lesen(["fotos"], (t) => t.objectStore("fotos").getAll());
    return { plaetze, fotos, bild: (schluessel) => lesen(["bilder"], (t) => t.objectStore("bilder").get(schluessel)) };
  },

  uebernehmen: ({ schreiben, fotos = [], bilder = new Map(), vermerkeWeg = [], entfernt = [], fotoVermerke = [], letzteAenderung }) =>
    schreibend(["plaetze", "fotos", "bilder"], async (s) => {
      const v = await vermerkeLesen(s.meta);
      const rueck = { plaetze: new Map(), fotosNeu: [], fotosWeg: [], vermerke: JSON.parse(JSON.stringify(v)) };
      const alt = new Map((await warten(s.plaetze.getAll())).map((p) => [p.id, p]));
      const bekannt = new Set(await warten(s.fotos.getAllKeys()));
      const z = { neu: 0, aktualisiert: 0, entfernt: 0, fotosEntfernt: 0, behalten: 0, fotos: 0, fotosUebersprungen: 0 };
      const fotoWeg = async (id) => {
        const f = await warten(s.fotos.get(id));
        if (!f) return;
        rueck.fotosWeg.push({ f, g: await warten(s.bilder.get(`${id}|g`)), v: await warten(s.bilder.get(`${id}|v`)) });
        s.fotos.delete(id); s.bilder.delete(`${id}|g`); s.bilder.delete(`${id}|v`); bekannt.delete(id);
      };
      for (const id of vermerkeWeg) delete v.plaetze[id];
      for (const e of entfernt) {
        const da = alt.get(e.id);
        if (da && letzteAenderung(da) > e.zeit) { z.behalten++; continue; }
        if (da) {
          for (const f of await warten(s.fotos.index("platz").getAllKeys(e.id))) { await fotoWeg(f); v.fotos[f] ||= { zeit: e.zeit, platz: e.id }; }
          if (!rueck.plaetze.has(e.id)) rueck.plaetze.set(e.id, da);
          s.plaetze.delete(e.id);
          alt.delete(e.id);
          z.entfernt++;
        }
        if (!(v.plaetze[e.id] >= e.zeit)) v.plaetze[e.id] = e.zeit;
      }
      for (const f of fotoVermerke) {
        if (bekannt.has(f.id)) { await fotoWeg(f.id); z.fotosEntfernt++; }
        v.fotos[f.id] ||= { zeit: f.geloescht, platz: f.platz };
      }
      for (const p of schreiben) {
        if (v.plaetze[p.id]) continue; // in derselben Datei als entfernt vermerkt
        if (!rueck.plaetze.has(p.id)) rueck.plaetze.set(p.id, alt.get(p.id) || null);
        z[alt.has(p.id) ? "aktualisiert" : "neu"]++;
        s.plaetze.put(p);
      }
      for (const f of fotos) {
        if (bekannt.has(f.id)) continue;
        if (v.fotos[f.id] || v.plaetze[f.platz]) { z.fotosUebersprungen++; continue; }
        s.fotos.put(f);
        s.bilder.put(bilder.get(`${f.id}|g`), `${f.id}|g`);
        s.bilder.put(bilder.get(`${f.id}|v`), `${f.id}|v`);
        rueck.fotosNeu.push(f.id);
        z.fotos++;
      }
      await warten(s.meta.put(v, "grabsteine"));
      return { z, rueck };
    }),

  /** Übernahme zurücknehmen: Plätze, Fotos und Vermerke wie vorher. */
  zuruecknehmen: (rueck) => schreibend(["plaetze", "fotos", "bilder"], async (s) => {
    for (const id of rueck.fotosNeu) { s.fotos.delete(id); s.bilder.delete(`${id}|g`); s.bilder.delete(`${id}|v`); }
    for (const [id, p] of rueck.plaetze) { if (p) s.plaetze.put(p); else s.plaetze.delete(id); }
    for (const { f, g, v } of rueck.fotosWeg) { s.fotos.put(f); if (g) s.bilder.put(g, `${f.id}|g`); if (v) s.bilder.put(v, `${f.id}|v`); }
    await warten(s.meta.put(rueck.vermerke, "grabsteine"));
  }),

  /**
   * Stand aus HA übernehmen (nur im HA-Bestand): Plätze und Fotos ganz ersetzen; schon geholte Bilder bleiben, solange es das Foto noch gibt.
   * Kein Änderungszähler (keine eigenen Änderungen, nichts zu sichern).
   */
  async haUebernehmen({ plaetze, fotos, gelesen, ganz = true, entfernt = [], kennung = null, stand = null, basis = {} }) {
    if (BESTAND !== "ha") throw new Error("Nur im Bestand aus Home Assistant");
    const konflikte = [];
    await transaktion(["plaetze", "fotos", "bilder", "meta"], "readwrite", async (s) => {
      // Die Fotoliste kommt immer ganz (auch bei „Änderungen seit Stand N“), Plätze nur bei ganz
      // Fotos, die hier hinzugefügt und noch nicht hochgeladen sind, bleiben; hier gelöschte kommen nicht zurück
      const fq = (await warten(s.meta.get("ha-fotos"))) || { hoch: [], weg: [] }, weg = new Set(fq.weg.map((x) => x.id));
      const eigene = [];
      for (const x of fq.hoch) { const f = await warten(s.fotos.get(x.id)); if (f) eigene.push(f); }
      const bleiben = new Set([...fotos.map((f) => f.id), ...eigene.map((f) => f.id)]);
      for (const k of await warten(s.bilder.getAllKeys())) if (!bleiben.has(String(k).split("|")[0])) s.bilder.delete(k);
      // Plätze mit Änderungen, die noch nicht in HA sind: nicht überschreiben, sondern zum Abgleich zurückgeben (ha.js)
      const w = (await warten(s.meta.get("ha-warteschlange"))) || {};
      const lokal = new Map();
      for (const id of Object.keys(w)) { const p = await warten(s.plaetze.get(id)); if (p) lokal.set(id, p); }
      const neuBasis = ganz ? {} : (await warten(s.meta.get("ha-basis"))) || {};
      if (ganz) s.plaetze.clear();
      for (const id of entfernt) { s.plaetze.delete(id); delete w[id]; lokal.delete(id); }
      if (ganz) for (const id of Object.keys(w)) if (!w[id].neu && !plaetze.some((p) => p.id === id)) { delete w[id]; lokal.delete(id); } // in HA weg (neue sind dort noch nicht)
      s.fotos.clear();
      for (const p of plaetze) {
        neuBasis[p.id] = basis[p.id] ?? 0;
        if (lokal.has(p.id)) konflikte.push({ lokal: lokal.get(p.id), ha: p, offen: w[p.id], basis: basis[p.id] ?? 0 });
        else s.plaetze.put(p);
      }
      if (ganz) for (const [id, p] of lokal) if (!konflikte.some((k) => k.lokal.id === id)) s.plaetze.put(p);
      for (const f of fotos) if (!weg.has(f.id)) s.fotos.put(f);
      for (const f of eigene) s.fotos.put(f);
      s.meta.put(neuBasis, "ha-basis");
      s.meta.put(w, "ha-warteschlange");
      s.meta.put(gelesen, "ha-gelesen");
      await warten(s.meta.put({ kennung, stand }, "ha-stand"));
    });
    kanal?.postMessage("geaendert");
    return konflikte;
  },
  /** Ergebnis des Abgleichs (ha.js): zusammengeführte Plätze ablegen, ihre Basis ist nun der Stand aus HA. */
  async haZusammengefuehrt(liste) {
    await transaktion(["plaetze", "meta"], "readwrite", async (s) => {
      const w = (await warten(s.meta.get("ha-warteschlange"))) || {};
      for (const { platz, basis } of liste) { s.plaetze.put(platz); if (w[platz.id]) w[platz.id].basis = basis; }
      await warten(s.meta.put(w, "ha-warteschlange"));
    });
  },
  /** Antwort von HA auf den Änderungssatz: übernommene Plätze aus der Warteschlange (außer sie wurden seit dem Senden wieder geändert). */
  async haBestaetigt(ergebnisse, gesendet, fotoErgebnisse = []) {
    await transaktion(["meta"], "readwrite", async (s) => {
      const fq = (await warten(s.meta.get("ha-fotos"))) || { hoch: [], weg: [] }, erledigt = new Set(fotoErgebnisse.map((x) => x.id));
      fq.weg = fq.weg.filter((x) => !erledigt.has(x.id));
      s.meta.put(fq, "ha-fotos");
      const w = (await warten(s.meta.get("ha-warteschlange"))) || {}, b = (await warten(s.meta.get("ha-basis"))) || {};
      for (const r of ergebnisse) {
        const e = w[r.id];
        if (!e) continue;
        if (r.ergebnis === "uebernommen") {
          b[r.id] = r.s;
          if (e.seit > gesendet) e.basis = r.s; else delete w[r.id];
        } else if (r.ergebnis === "fehler" || r.ergebnis === "fehlt") e.fehler = r.grund || (r.ergebnis === "fehlt" ? "In Home Assistant nicht mehr vorhanden" : "Fehler");
      }
      s.meta.put(b, "ha-basis");
      await warten(s.meta.put(w, "ha-warteschlange"));
    });
    kanal?.postMessage("geaendert");
  },
  /** Foto ist in HA angekommen: aus der Warteschlange. */
  haFotoHochgeladen: (id) => transaktion(["meta"], "readwrite", async (s) => {
    const fq = (await warten(s.meta.get("ha-fotos"))) || { hoch: [], weg: [] };
    fq.hoch = fq.hoch.filter((x) => x.id !== id);
    await warten(s.meta.put(fq, "ha-fotos"));
  }),
  /** Aus HA geholtes Bild ablegen (Zwischenspeicher für offline). */
  /** HA-Bestand: Bilder vom Gerät entfernen (z. B. „Fotos in voller Größe offline“ aus); sie kommen bei Bedarf wieder aus HA. */
  bilderVergessen: (liste) => transaktion(["bilder"], "readwrite", async (s) => { for (const k of liste) s.bilder.delete(k); }),
  bildMerken: (schluessel, daten) => transaktion(["bilder"], "readwrite", (s) => warten(s.bilder.put(daten, schluessel))),

  /** Plätze (ohne Papierkorb) und Fotos je Bestand, ohne eine Datenbank anzulegen: { lokal, ha } mit { plaetze, fotos } oder null. */
  async bestaende() {
    const da = new Set((await indexedDB.databases?.().catch(() => null) || [{ name: "frag-herbert" }, { name: "frag-herbert-ha" }]).map((d) => d.name));
    const zaehlen = (name) => new Promise((ok) => {
      if (!da.has(name)) return ok(null);
      const a = indexedDB.open(name);
      a.onerror = () => ok(null);
      a.onsuccess = () => {
        const db = a.result;
        try {
          const t = db.transaction(["plaetze", "fotos"], "readonly"), e = {};
          t.objectStore("plaetze").getAll().onsuccess = (x) => (e.plaetze = x.target.result.filter((p) => !p.geloescht).length);
          t.objectStore("fotos").count().onsuccess = (x) => (e.fotos = x.target.result);
          t.oncomplete = () => { db.close(); ok(e); };
          t.onabort = () => { db.close(); ok(null); };
        } catch (x) { db.close(); ok(null); }
      };
    });
    return { lokal: await zaehlen("frag-herbert"), ha: await zaehlen("frag-herbert-ha") };
  },

  /** Beide Datenbanken löschen. Andere Fenster schließen ihre Verbindung von selbst (onversionchange). */
  async allesLoeschen() {
    if (dbVersprechen) { try { (await dbVersprechen).close(); } catch (e) { /* war nicht offen */ } dbVersprechen = null; }
    for (const name of ["frag-herbert", "frag-herbert-ha"]) {
      await new Promise((ok, f) => {
        const a = indexedDB.deleteDatabase(name);
        let frist = null;
        a.onsuccess = () => { clearTimeout(frist); ok(); };
        a.onerror = () => { clearTimeout(frist); f(a.error); };
        a.onblocked = () => { frist = setTimeout(() => f(new Error("Frag Herbert ist noch in einem anderen Fenster offen. Bitte dort schließen.")), 8000); };
      });
    }
    kanal?.postMessage("geaendert");
  },

  /** Einzelwert ablegen, ohne Änderungszähler (Verwaltungsangaben, auch im HA-Bestand). */
  metaSetzen: (schluessel, wert) => transaktion(["meta"], "readwrite", (s) => warten(s.meta.put(wert, schluessel))),
  meta: (schluessel) => transaktion(["meta"], "readonly", (s) => warten(s.meta.get(schluessel))),
  /** stand = Änderungszähler beim Erstellen: was danach geändert wurde, zählt weiter als ungesichert. */
  backupGemerkt: (zeit, stand) => transaktion(["meta"], "readwrite", async (s) => {
    const n = (await warten(s.meta.get("aenderungen"))) || 0;
    s.meta.put(Math.max(0, n - stand), "aenderungen");
    s.meta.put(zeit, "backup");
  }),
};

#!/usr/bin/env python3
"""Durchlauf im echten Browser. Eigener Server, leere Datenbank je Lauf, keine echten Daten.
WebKit als iPhone und Mac-Fenster; Chromium als Android-Handy und Fenster (Offline nur dort: Playwright-WebKit kann keine Service Worker).

  test.py <ordner> [--voll]        alle vier Geräte gleichzeitig (je eigener Server, Port, Unterordner)
  test.py <ordner> --schnell       nur iPhone – für kleine, örtlich begrenzte Änderungen (README, „Tests“)
  test.py <ordner> --nacheinander  alle vier nacheinander (falls WebKit unter Last stockt)
  test.py <ordner> --seit <ref>    zusätzlich tools/uebergang.py <ref> (gleichzeitig)
  test.py <ordner> <gerät>         ein Gerät: iphone, android, mac, chrome
Vorher läuft immer tools/pruefen.py."""
import json
import os
import re
import struct
import subprocess
import sys
import time
import zipfile

from playwright.sync_api import sync_playwright

HIER = os.path.dirname(os.path.abspath(__file__))
AUS = sys.argv[1]
os.makedirs(AUS, exist_ok=True)
GERAETE = ("iphone", "android", "mac", "chrome")
PORT = int(os.environ.get("HERBERT_TEST_PORT", 8791))
LOG = f"{AUS}/ha-attrappe.json.log"
URL = f"http://localhost:{PORT}/"
alle = []


def pixel(png):
    """Farbe (R, G, B) des ersten Pixels eines PNG (Bildschirmfoto) – ohne Zusatzpakete."""
    import zlib
    teile, i = {}, 8
    while i < len(png):
        n = struct.unpack(">I", png[i:i + 4])[0]; art = png[i + 4:i + 8]
        teile[art] = teile.get(art, b"") + png[i + 8:i + 8 + n]; i += 12 + n
    breite, _, tiefe, farbart = struct.unpack(">IIBB", teile[b"IHDR"][:10])
    roh = zlib.decompress(teile[b"IDAT"])
    return tuple(roh[1:4])  # erste Zeile, Filter 0 oder 1 (Sub): beim ersten Pixel identisch


def exif_jpeg(roh, lat, lon, zeit):
    """JPEG um ein EXIF-Segment mit Aufnahmezeit und GPS ergänzen."""
    def gms(x):
        x = abs(x); g = int(x); m = int((x - g) * 60); return struct.pack("<6I", g, 1, m, 1, round(((x - g) * 60 - m) * 60 * 10000), 10000)
    e = lambda nr, typ, n, wert: struct.pack("<HHI", nr, typ, n) + wert
    kopf = b"II*\0" + struct.pack("<I", 8)
    o_exif = 8 + 2 + 2 * 12 + 4
    o_zeit = o_exif + 2 + 12 + 4
    o_gps = o_zeit + 20
    o_lat = o_gps + 2 + 4 * 12 + 4
    ifd0 = struct.pack("<H", 2) + e(0x8769, 4, 1, struct.pack("<I", o_exif)) + e(0x8825, 4, 1, struct.pack("<I", o_gps)) + b"\0" * 4
    exif = struct.pack("<H", 1) + e(0x9003, 2, 20, struct.pack("<I", o_zeit)) + b"\0" * 4
    gps = struct.pack("<H", 4) + e(1, 2, 2, (b"S" if lat < 0 else b"N") + b"\0\0\0") + e(2, 5, 3, struct.pack("<I", o_lat)) + e(3, 2, 2, (b"W" if lon < 0 else b"E") + b"\0\0\0") + e(4, 5, 3, struct.pack("<I", o_lat + 24)) + b"\0" * 4
    t = b"Exif\0\0" + kopf + ifd0 + exif + zeit.encode() + b"\0" + gps + gms(lat) + gms(lon)
    return roh[:2] + b"\xff\xe1" + struct.pack(">H", len(t) + 2) + t + roh[2:]


def lauf(p, name, motor, optionen):
    b = getattr(p, motor).launch()
    # RUHIG=1: ohne Animationen (prefers-reduced-motion). Nötig, wenn der Bildschirm des Macs aus/gesperrt ist: dann drosselt macOS
    # die Bildwiederholung, die Fenster-Animationen in WebKit enden nicht, und Klicks warten endlos
    c = b.new_context(**optionen, accept_downloads=True, locale="de-DE", timezone_id="Europe/Berlin",
                      reduced_motion="reduce" if os.environ.get("RUHIG") else "no-preference")
    c.grant_permissions(["geolocation"])
    c.set_geolocation({"latitude": 47.6553, "longitude": 11.3610, "accuracy": 12})
    # Die meisten Schritte brauchen „Besuche und Übernachtungen“ (Vorgabe ohne HA: aus); Schritt „Besuche aus“ schaltet eigens um
    c.add_init_script("try { if (localStorage.getItem('herbert-besuche') === null) localStorage.setItem('herbert-besuche', '1'); } catch (e) {}")
    if name == "android":
        # wie Chrome auf Android: canShare meldet Dateien als teilbar, share lehnt .zip/.kml aber ab
        c.add_init_script("""navigator.canShare = () => true; navigator.share = async (x) => {
          if (x.files?.some((f) => !/\\.(jpe?g|png|gif|webp|pdf|txt|mp3|mp4)$/i.test(f.name))) throw new DOMException('Permission denied', 'NotAllowedError'); };""")
    g = c.new_page()
    meldungen = []
    g.on("pageerror", lambda e: meldungen.append("pageerror " + str(e)[:200]))
    g.on("console", lambda m: meldungen.append("console " + m.text[:200]) if m.type == "error" and "Failed to load resource" not in m.text else None)
    js = g.evaluate

    def warte(ausdruck, sek=20):
        """Wie wait_for_function, aber ohne eval in der Seite (die CSP verbietet es)."""
        ende = time.time() + sek
        while time.time() < ende:
            if js(f"() => !!({ausdruck})"):
                return
            g.wait_for_timeout(150)
        raise AssertionError("wartete vergeblich auf " + ausdruck[:120])

    def schritt(titel, fn):
        try:
            info, ok = fn() or "", True
        except Exception as e:  # noqa: BLE001
            info, ok = (str(e) if os.environ.get("VOLL") else str(e).split("\n")[0])[:2000 if os.environ.get("VOLL") else 220], False
        alle.append(ok)
        print(("OK   " if ok else "FEHL ") + f"[{name}] {titel} {info}", flush=True)
        if not ok:
            g.screenshot(path=f"{AUS}/{name}-FEHLER-{len(alle)}.png")

    def muss(x, text):
        if not x:
            raise AssertionError(text)

    bild = lambda n: g.screenshot(path=f"{AUS}/{name}-{n}.png")
    mobil = optionen.get("is_mobile", False)
    ueberlauf = lambda: js("[...document.querySelectorAll('#blatt, dialog[open]')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.id)")
    offen = lambda pfad: (js(f"location.hash = {json.dumps(pfad)}"), g.wait_for_timeout(500))
    daten = lambda: js("import('./speicher.js?v=36').then(m => m.speicher.alles())")

    def start():
        g.goto(URL)
        g.wait_for_selector(".willkommen")
        muss(not ueberlauf(), ueberlauf())
        muss("Testversion" in g.inner_text(".willkommen"), "Hinweis Testversion fehlt")
        g.wait_for_timeout(2500)
        bild("1-start")
    schritt("Start leer", start)

    def rechnen():
        r = js("""async () => { const m = await import('./plaetze.js?v=36'); const k = (t) => { const x = m.koordinatenLesen(t); return x && [x.lat.toFixed(4), x.lon.toFixed(4)].join(); };
          const n = (a, b, j) => m.kalendernaechte({ ankunft: a, abfahrt: b, naechte: {} }, j && new Date(j)).length;
          return { k: ['47.6553, 11.3610', '47,6553 11,3610', 'https://www.google.com/maps/place/X/@47.1,11.1,15z/data=!3d47.6553!4d11.3610', 'https://www.google.com/maps/search/?api=1&query=47.6553%2C11.3610',
            'https://maps.apple.com/?ll=47.6553,11.3610&q=Hier', 'https://www.openstreetmap.org/?mlat=47.6553&mlon=11.3610#map=15/47.6/11.3', 'geo:47.6553,11.3610', `47°39'19.1"N 11°21'39.6"E`, '33.8568 S, 151.2153 E'].map(k),
            nichts: ['', 'Hallo', '99.5, 11.2', 'https://maps.app.goo.gl/abc', '12, 13'].map(k),
            n: [n('2026-10-01T18:00', '2026-10-03T09:00'), n('2026-10-01T10:00', '2026-10-01T18:00'), n('2026-03-28T12:00', '2026-03-30T12:00'), n('2026-10-24T12:00', '2026-10-26T12:00'), n('2026-10-01T18:00', null, '2026-10-02T08:00'), n('2026-10-01T18:00', null, '2026-10-02T10:00')] }; }""")
        muss(all(x == "47.6553,11.3610" for x in r["k"][:8]), r["k"])
        muss(r["k"][8] == "-33.8568,151.2153", r["k"][8])
        muss(not any(r["nichts"]), r["nichts"])
        muss(r["n"] == [2, 0, 2, 2, 0, 1], r["n"])
    schritt("Koordinaten lesen, Nächte (auch Zeitumstellung)", rechnen)

    def standort():
        g.click("[data-neu]")
        muss(not ueberlauf(), ueberlauf())
        g.wait_for_timeout(600)
        bild("2-anlegen")
        g.click('[data-weg="standort"]')
        g.wait_for_selector("form.formular #speichern, #speichern", state="attached")
        g.wait_for_timeout(1000)  # Blatt klappt auf: vorher treffen Druck und Loslassen verschiedene Elemente
        g.fill('input[name="name"]', "Seeufer <b>Test</b>")
        g.click('label.wahl:has(input[value="Stellplatz"])')
        g.click('.bewertung [data-n="4"]')
        g.fill("textarea", "Ruhig, \"hintere\" Reihe & <i>Ufer</i>")
        muss(not ueberlauf(), ueberlauf())
        bild("3-formular")
        g.click("#speichern")
        g.wait_for_selector("#detail .d-kopf h1")
        g.wait_for_timeout(700)
        muss(g.inner_text("#detail h1") == "Seeufer <b>Test</b>", g.inner_text("#detail h1"))
        d = daten()["plaetze"][0]
        muss(len(d["besuche"]) == 1 and d["gepflegt"] and d["bewertung"] == 4 and d["art"] == "Stellplatz", d)
        muss(g.locator("#detail .etikett.hier").count() == 1, "„Du bist hier“ fehlt")
        bild("4-detail")
    schritt("Platz am Standort anlegen", standort)

    def vormerken():
        offen("#/")
        g.click("#hierknopf")
        g.fill('[name="ort"]', "unsinn")
        g.click('[data-weg="text"]')
        muss("keine Koordinaten" in g.inner_text("#neu .fehlertext"), "Fehlertext")
        g.fill('[name="ort"]', "45.7520, 10.8020")
        g.click('[data-weg="text"]')
        g.wait_for_selector("#speichern")
        g.fill('input[name="name"]', "Limoneto")
        g.check('input[name="vorgemerkt"]')  # „Will ich hin“ von Hand
        rand = js("(() => { const z = document.querySelector('label.merkzeile'), s = getComputedStyle(z), r = z.getBoundingClientRect(), k = z.querySelector('small').getBoundingClientRect(); return [parseFloat(s.paddingLeft), k.left - r.left]; })()")
        muss(rand[0] >= 10 and rand[1] >= 10, rand)  # Zeile „Will ich hin“ mit Innenabstand (klebte am Rand)
        g.click("#speichern")
        g.wait_for_selector("#detail .d-kopf h1")
        muss("noch kein Besuch" in g.inner_text(".fakten") and "Will ich hin" in g.inner_text("#detail .d-meta")
             and "Nicht besucht" in g.inner_text("#detail .d-meta"), g.inner_text("#detail .d-kopf"))
        # Link für einen eigenen Siri-Kurzbefehl (ersetzt den Knopf der Pi-Webapp)
        js("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.kopiert = t; } } })")
        js("document.querySelector('[data-kurzbefehl]').click()")
        warte("window.kopiert")
        muss(js("window.kopiert") == "comgooglemaps://?daddr=45.75200,10.80200&directionsmode=driving", js("window.kopiert"))
        offen("#/")
        muss("Noch nicht besucht" in g.inner_text("#liste") and "will ich hin" in g.inner_text("#liste")
             and g.locator("#liste .platz .etikett.unbesucht").count() == 1, g.inner_text("#liste"))
        for s in ("entfernung", "bewertung", "preis", "naechte", "besuche", "name", "neu", "zuletzt"):
            g.select_option("#sortierung", s)
            muss(g.locator("#liste .platz").count() == 2, s)
        if mobil:
            js("document.querySelector('#griff').click()")
            g.wait_for_timeout(500)
        g.click('#schnellfilter [data-gruppe="vorgemerkt"]')
        muss(g.locator("#liste .platz:not(.jetzt)").count() == 1, "Filter vorgemerkt")  # der Platz „Hier“ bleibt oben, getrennt
        g.click('#schnellfilter [data-gruppe="vorgemerkt"]')
        bild("5-liste")
        if mobil:
            js("document.querySelector('#griff').click()")
            g.wait_for_timeout(500)
    schritt("Vormerken über Koordinaten, Sortierung, Filter", vormerken)

    def abbrechen():
        g.click("#hierknopf")
        g.fill('[name="ort"]', "50.1, 8.6")
        g.click('[data-weg="text"]')
        g.wait_for_selector("#speichern")
        g.click(".fussleiste [data-abbrechen]")
        g.wait_for_timeout(700)
        muss(len(daten()["plaetze"]) == 2 and g.locator("#detail").is_hidden(), "Rest geblieben")
        muss(not js("location.hash.includes('platz')"), js("location.hash"))
    schritt("Anlegen abbrechen lässt nichts zurück", abbrechen)

    def doppelt():
        g.click("#hierknopf")
        g.fill('[name="ort"]', "45.7521, 10.8021")
        g.click('[data-weg="text"]')
        g.wait_for_selector("#frage[open]")
        muss("Limoneto" in g.inner_text("#frage"), g.inner_text("#frage"))
        g.click('#frage [value="ja"]')
        g.wait_for_selector("#detail .d-kopf h1")
        muss(len(daten()["plaetze"]) == 2, "doppelt angelegt")
    schritt("Vorhandenen Platz erkennen", doppelt)

    def besuche():
        if mobil:
            js("document.querySelector('#griff').click()")
            g.wait_for_timeout(400)
        g.click('[data-klappe="besuche"] > summary')
        g.click("[data-besuch-neu]")
        g.fill('#besuch [name="an"]', "2026-10-10")
        g.fill('#besuch [name="ab"]', "2026-10-08")
        g.click("#bs-ok")
        muss("vor der Ankunft" in g.inner_text("#besuch .fehlertext"), "Prüfung")
        muss(not ueberlauf(), ueberlauf())
        bild("6-besuch")
        g.fill('#besuch [name="ab"]', "2026-10-13")
        g.click("#bs-ok")
        g.wait_for_selector("#besuch", state="hidden")
        t = g.inner_text('[data-klappe="besuche"]')
        muss("3 Übernachtungen" in t, t)
        g.click("[data-korrigieren]")
        g.click('[data-nacht="2026-10-11"]')
        g.wait_for_timeout(500)
        t = g.inner_text('[data-klappe="besuche"]')
        muss("2 Übernachtungen" in t and "1× über Nacht geparkt" in t, t)
        # Kachel und Kurzfassung zählen gleich: Übernachtungen und geparkte Nächte zusammen
        fakt = js("document.querySelectorAll('#detail .fakt')[1].innerText").replace("\n", " ")
        kurz = js("document.querySelector('[data-klappe=\"besuche\"] .kurz').textContent")
        muss(fakt == "3 Nächte" and "3 Nächte" in kurz, (fakt, kurz))
        bild("7-besuche")
        g.click("[data-besuch-bearbeiten]")
        g.click("#bs-weg")
        g.click('#frage [value="ja"]')
        g.wait_for_selector("#besuch", state="hidden")
        muss("Noch kein Besuch" in g.inner_text('[data-klappe="besuche"]'), "nach Löschen")
        g.click("[data-besuch-neu]")
        g.fill('#besuch [name="an"]', "2026-10-10")
        g.fill('#besuch [name="ab"]', "2026-10-13")
        g.click("#bs-ok")
        g.wait_for_selector("#besuch", state="hidden")
    schritt("Besuche eintragen, Nacht umschalten, löschen", besuche)

    def fotos():
        pfad = f"{AUS}/probe.png"
        if not os.path.exists(pfad):
            open(pfad, "wb").write(bytes(js("""async () => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1500; const x = c.getContext('2d');
              const v = x.createLinearGradient(0,0,2400,1500); v.addColorStop(0,'#6fb3da'); v.addColorStop(1,'#0f6b5c'); x.fillStyle = v; x.fillRect(0,0,2400,1500);
              const b = await new Promise(o => c.toBlob(o,'image/png')); return [...new Uint8Array(await b.arrayBuffer())]; }""")))
        kaputt = f"{AUS}/kaputt.jpg"
        open(kaputt, "wb").write(b"kein bild")
        g.set_input_files("#detail #upload", [pfad, pfad, kaputt])
        warte("document.querySelectorAll('#detail .foto img').length === 2 && [...document.querySelectorAll('#detail .foto img')][0].naturalWidth > 0")
        muss("kein lesbares Bild" in g.inner_text("#meldung"), g.inner_text("#meldung"))
        f = daten()["fotos"]
        muss(len(f) == 2 and f[0]["breite"] == 1600, f)
        g.wait_for_timeout(600)
        bild("8-fotos")
        g.click("#detail .foto >> nth=1")
        g.wait_for_selector("#gross[open] img")
        g.click('#gross [data-a="titel"]')
        g.wait_for_timeout(500)
        muss(next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["titelfoto"], "Titelbild")
        g.click("#detail .foto >> nth=0")
        g.click('#gross [data-a="loeschen"]')
        g.click('#frage [value="ja"]')
        g.wait_for_timeout(700)
        muss(len(daten()["fotos"]) == 1, "Foto nicht gelöscht")
    schritt("Fotos: speichern, kaputte Datei, Titelbild, löschen", fotos)

    def hochkant():
        """Hochkantfoto: im Fotoband so hoch wie ein Querbild, aber schmal (nicht oben und unten abgeschnitten); danach wieder weg."""
        pfad = f"{AUS}/hoch.png"
        if not os.path.exists(pfad):
            open(pfad, "wb").write(bytes(js("""async () => { const c = document.createElement('canvas'); c.width = 1500; c.height = 2400; const x = c.getContext('2d');
              x.fillStyle = '#c0703a'; x.fillRect(0,0,1500,2400); const b = await new Promise(o => c.toBlob(o,'image/png')); return [...new Uint8Array(await b.arrayBuffer())]; }""")))
        g.set_input_files("#detail #upload", [pfad])
        warte("document.querySelectorAll('#detail .foto').length === 2 && document.querySelector('#detail .foto.hoch img')?.naturalWidth > 0")
        quer, hoch = js("[...document.querySelectorAll('#detail .foto')].map(f => [f.classList.contains('hoch'), f.getBoundingClientRect().width, f.getBoundingClientRect().height])")
        if quer[0]: quer, hoch = hoch, quer
        muss(abs(quer[2] - hoch[2]) < 2 and abs(hoch[1] / hoch[2] - 0.75) < 0.02 and not quer[0], (quer, hoch))
        bild("8b-hochkant")
        # Zählung beim Wischen: verschieden breite Fotos, ans Ende gerollt = letztes Foto
        js("(() => { const b = document.querySelector('#detail .fotoband'); b.scrollLeft = b.scrollWidth; b.dispatchEvent(new Event('scroll')); })()")
        muss(g.inner_text("#detail .fotozahl") == "2 / 2", g.inner_text("#detail .fotozahl"))
        js("(() => { const b = document.querySelector('#detail .fotoband'); b.scrollLeft = 0; b.dispatchEvent(new Event('scroll')); })()")
        muss(g.inner_text("#detail .fotozahl") == "1 / 2", g.inner_text("#detail .fotozahl"))
        g.click("#detail .foto.hoch")
        g.click('#gross [data-a="loeschen"]')
        g.click('#frage [value="ja"]')
        warte("document.querySelectorAll('#detail .foto').length === 1")
    schritt("Hochkantfoto im Fotoband", hochkant)

    def park4night_liste():
        """park4night-Feld: Link wird zur Platznummer, Knopf öffnet die Platzseite, Unsinn wird abgelehnt; Liste: Art als Symbol, immer fünf Sterne."""
        pid = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
        offen(f"#/platz/{pid}/bearbeiten")
        g.wait_for_selector("#speichern")
        g.fill('input[name="park4night"]', "https://www.google.com/place/1")
        g.click("#speichern")
        warte("/park4night/.test(document.querySelector('#meldung')?.textContent || '')")
        muss(g.is_visible("#speichern"), "Formular trotz falschem Link geschlossen")
        g.fill('input[name="park4night"]', "https://park4night.com/en/place/731214?x=1")
        g.click("#speichern")
        g.wait_for_selector("#speichern", state="hidden")
        muss(next(x for x in daten()["plaetze"] if x["id"] == pid)["park4night"] == "731214", "park4night nicht gespeichert")
        warte("document.querySelector('#detail a[href=\"https://park4night.com/de/place/731214\"]')")
        offen("#/")
        z = g.locator(f'#liste .platz[data-id="{pid}"] .zeile1')
        muss(z.locator(".sterne .i").count() == 5 and all(t.strip() == "" for t in z.locator(".art").all_inner_texts()), z.inner_html())
    schritt("park4night-Link, kompakte Liste", park4night_liste)

    def ort_verschieben():
        """Ort im Formular: Unsinn wird abgelehnt, Verschiebung wird angezeigt und gespeichert; danach zurück."""
        pid = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
        offen(f"#/platz/{pid}/bearbeiten")
        g.wait_for_selector("#speichern")
        muss(g.input_value('[name="koordinaten"]') == "45.75200, 10.80200", g.input_value('[name="koordinaten"]'))
        g.fill('[name="koordinaten"]', "unsinn")
        muss("keine Koordinaten" in g.inner_text("#f-ort-text"), g.inner_text("#f-ort-text"))
        g.click("#speichern")
        warte("/Ort:/.test(document.querySelector('#meldung')?.textContent || '')")
        muss(g.is_visible("#speichern"), "Formular trotz falscher Koordinaten geschlossen")
        g.fill('[name="koordinaten"]', "45.7530, 10.8020")
        muss("111 m" in g.inner_text("#f-ort-text"), g.inner_text("#f-ort-text"))
        g.click("#speichern")
        g.wait_for_selector("#speichern", state="hidden")
        p = next(x for x in daten()["plaetze"] if x["id"] == pid)
        muss(p["lat"] == 45.753 and p["lon"] == 10.802, (p["lat"], p["lon"]))
        # Auf der Karte: das Kreuz steht auf dem Platz, „Übernehmen“ trägt die Stelle ins Feld ein (ohne zu speichern)
        offen(f"#/platz/{pid}/bearbeiten")
        g.wait_for_selector("#speichern")
        if js("!!document.querySelector('#f-ort-karte')"):
            g.click("#f-ort-karte")
            g.wait_for_selector('#waehlen [data-w="ja"]')
            g.wait_for_timeout(900)
            g.click('#waehlen [data-w="ja"]')
            t = g.inner_text("#f-ort-text"); m = re.search(r"um (\d+) m ", t + " ")
            muss("verschoben" not in t or (m and int(m.group(1)) < 5), t)
            muss(js("document.body.classList.contains('waehlt')") is False, "Auswahl nicht beendet")
        g.fill('[name="koordinaten"]', "45.7520, 10.8020")
        g.click("#speichern")
        g.wait_for_selector("#speichern", state="hidden")
        muss(next(x for x in daten()["plaetze"] if x["id"] == pid)["lat"] == 45.752, "nicht zurückgesetzt")
    schritt("Ort verschieben (Koordinaten, Karte)", ort_verschieben)

    def laender():
        """Land aus den Koordinaten (laender.js): Grenzorte, Enklaven, Kleinstaaten, Küste und Insel, offenes Meer; neue Plätze, Anzeige, Filter."""
        orte = {"IT": (45.752, 10.802), "DE": (48.137, 11.575), "AT": (47.800, 13.040), "CH": (47.556, 7.590), "FR": (48.573, 7.752),
                "VA": (41.9035, 12.4535), "SM": (43.9424, 12.4578), "MC": (43.7384, 7.4246), "LI": (47.141, 9.521), "PT": (38.72, -9.14),
                "ES": (39.57, 2.65), "HR": (43.508, 16.440), "NO": (59.913, 10.752), "GB": (51.507, -0.128), "": (45.0, -30.0)}
        erg = js("""async (orte) => { const m = await import('./laender.js?v=36'); await m.laenderLaden();
          return Object.fromEntries(Object.entries(orte).map(([k, [a, b]]) => [k, m.landVon(a, b)])); }""", orte)
        muss(all(erg[k] == k for k in orte), {k: v for k, v in erg.items() if v != k})
        # Kehl liegt am Rhein gegenüber von Straßburg; Sylt (Strand) knapp außerhalb des groben Umrisses → nächstes Land
        nah = js("""async () => { const m = await import('./laender.js?v=36'); return [m.landVon(48.5726, 7.8155), m.landVon(54.90, 8.29), m.landName('IT')]; }""")
        muss(nah == ["DE", "DE", "Italien"], nah)
        d = {x["name"]: x.get("land") for x in daten()["plaetze"]}
        muss(d.get("Limoneto") == "IT", d)
        pid = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
        offen(f"#/platz/{pid}")
        warte("document.querySelector('#detail .d-meta')?.textContent.includes('Italien')")
        offen("#/")
        g.click("#filterknopf")
        g.wait_for_selector('#filter [data-gruppe="laender"]')
        g.click('#filter [data-gruppe="laender"][data-wert="IT"]')
        muss("1 Platz anzeigen" in g.inner_text("#filter .f-fuss"), g.inner_text("#filter .f-fuss"))
        g.click('#filter [data-gruppe="laender"][data-wert="IT"]')
        g.click("#filter [data-zu]")
    schritt("Länder aus den Koordinaten, Anzeige, Filter", laender)

    def besuche_aus():
        """Besuche und Übernachtungen ausschalten (Erweitert): ausgeblendet, nicht gelöscht; bleibt nach dem Neuladen aus; wieder an → alles da."""
        pid = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
        vorher = len(next(x for x in daten()["plaetze"] if x["id"] == pid)["besuche"])
        muss(vorher >= 1, "Limoneto ohne Besuch")

        def schalten(an):
            offen("#/")
            js("document.querySelector('[data-menue]').click()")
            g.wait_for_selector("#menue[open]")
            if not js("document.querySelector('details[data-m=\"erweitert\"]').open"):
                g.click('details[data-m="erweitert"] > summary')
            (g.check if an else g.uncheck)("#m-besuche")
            js("document.querySelector('#menue').close()")

        schalten(False)
        g.reload()
        g.wait_for_selector("#liste .platz")
        werte = js("[...document.querySelectorAll('#sortierung option')].map(o => o.value)")
        muss("zuletzt" not in werte and "naechte" not in werte and "neu" in werte and js("document.querySelector('#sortierung').value") == "neu", werte)
        offen(f"#/platz/{pid}")
        g.wait_for_selector("#detail .fakten")
        muss(not g.locator('#detail [data-klappe="besuche"]').count() and "angelegt" in g.inner_text("#detail .fakten"), g.inner_text("#detail .fakten"))
        offen("#/")
        z2 = js("[...document.querySelectorAll('#liste .zeile2')].map(e => e.textContent.trim())")
        muss(not any(t.startswith("·") for t in z2), z2)  # kein verwaister Trennpunkt, wenn vorn nichts steht
        offen(f"#/platz/{pid}")
        muss(len(next(x for x in daten()["plaetze"] if x["id"] == pid)["besuche"]) == vorher, "Besuche gelöscht")
        offen("#/")
        g.click("#hierknopf")
        muss("Besuch" not in g.inner_text('#neu [data-weg="standort"]'), g.inner_text('#neu [data-weg="standort"]'))
        js("document.querySelector('#neu').close()")
        schalten(True)
        offen(f"#/platz/{pid}")
        g.wait_for_selector('#detail [data-klappe="besuche"]')
        muss("Besuch" in g.inner_text('#detail [data-klappe="besuche"]'), g.inner_text('#detail [data-klappe="besuche"]'))
        offen("#/")
    schritt("Besuche und Übernachtungen aus und wieder an", besuche_aus)

    def versorgung():
        """Art „Versorgung“ mit Waschmaschine 900 m neben Limoneto: Umgebung, Suche nach Ausstattung, Filter, Schnellfilter, Reihenfolge in Worten."""
        lim = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
        vid = js("""async () => { const m = await import('./daten.js?v=36'); const id = await m.quelle.anlegen({ lat: 45.760, lon: 10.802 });
          await m.quelle.speichern(id, { name: 'Waschsalon Test', art: 'Versorgung', waschmaschine: true, wasser: true }); return id; }""")
        try:
            p = next(x for x in daten()["plaetze"] if x["id"] == vid)
            muss(p["art"] == "Versorgung" and p["waschmaschine"] is True, (p["art"], p.get("waschmaschine")))
            g.reload()  # direkt in die Datenbank geschrieben: die App liest neu
            g.wait_for_selector("#liste .platz")
            offen(f"#/platz/{lim}")
            g.wait_for_selector('#detail [data-klappe="umgebung"]')
            g.click('#detail [data-klappe="umgebung"] > summary')
            t = g.inner_text('#detail [data-klappe="umgebung"]')
            muss("Waschsalon Test" in t and "Versorgung" in t and "0,9 km" in t, t)
            g.click('#detail .umgebung a')
            warte(f"location.hash.includes({json.dumps(vid)})")
            offen("#/")
            g.fill("#suche", "waschmaschine")
            warte("document.querySelectorAll('#liste .platz:not(.jetzt)').length === 1 && /Waschsalon/.test(document.querySelector('#liste').textContent)")
            g.fill("#suche", "")
            js("document.querySelector('#suche').dispatchEvent(new Event('input'))")
            muss(not g.locator('#schnellfilter [data-gruppe="arten"]').count(), "Arten im Schnellfilter")
            g.click("#filterknopf")
            muss(g.locator('#filter [data-gruppe="arten"][data-wert="Freizeit"]').count() == 1, "Art Freizeit im Filter")
            g.click('#filter [data-gruppe="arten"][data-wert="Versorgung"]')
            g.click("#filter .f-fuss [data-zu]")
            g.wait_for_selector('#schnellfilter [data-gruppe="arten"][data-wert="Versorgung"].an')  # gewählte Art bleibt als Chip
            g.click('#schnellfilter [data-gruppe="arten"][data-wert="Versorgung"]')
            muss(not g.locator('#schnellfilter [data-gruppe="arten"]').count(), "Chip nach Abwählen noch da")
            g.select_option("#sortierung", "name")
            vorher = g.inner_text("#sortrichtung")
            g.click("#sortrichtung")
            muss(vorher.strip() == "A–Z" and g.inner_text("#sortrichtung").strip() == "Z–A", (vorher, g.inner_text("#sortrichtung")))
            g.click("#sortrichtung")
            g.select_option("#sortierung", "zuletzt")
            muss(g.inner_text("#sortrichtung").strip() == "neueste zuerst", g.inner_text("#sortrichtung"))
        finally:
            js(f"import('./daten.js?v=36').then(m => m.quelle.entfernen({json.dumps(vid)}))")
            g.wait_for_timeout(400)
    schritt("Art Versorgung, Umgebung, Suche, Schnellfilter, Reihenfolge", versorgung)

    def umgebung_arten():
        """„In der Umgebung“ nach Art filtern: Chips je Art mit Anzahl, Wahl filtert die Liste, nochmal tippen zeigt wieder alle."""
        lim = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
        ids = js("""async () => { const m = await import('./daten.js?v=36');
          const a = await m.quelle.anlegen({ lat: 45.760, lon: 10.802 }); await m.quelle.speichern(a, { name: 'Wasserstelle Test', art: 'Versorgung' });
          const b = await m.quelle.anlegen({ lat: 45.770, lon: 10.810 }); await m.quelle.speichern(b, { name: 'Kletterhalle Test', art: 'Freizeit' });
          return [a, b]; }""")
        try:
            g.reload()
            g.wait_for_selector("#liste .platz")
            offen(f"#/platz/{lim}")
            g.wait_for_selector('#detail [data-klappe="umgebung"]')
            if not js("document.querySelector('#detail [data-klappe=\"umgebung\"]').open"):
                g.click('#detail [data-klappe="umgebung"] > summary')
            chip = '#detail [data-umgebung-art="Versorgung"]'
            g.wait_for_selector(chip)
            muss(g.locator('#detail [data-umgebung-art="Freizeit"]').count() == 1, "Chip Freizeit fehlt")
            g.click(chip)
            t = g.inner_text("#detail .umgebung")
            muss("Wasserstelle Test" in t and "Kletterhalle Test" not in t, t)
            muss(g.get_attribute(chip, "aria-pressed") == "true", "Chip nicht an")
            g.click(chip)
            t = g.inner_text("#detail .umgebung")
            muss("Wasserstelle Test" in t and "Kletterhalle Test" in t, t)
        finally:
            for i in ids:
                js(f"import('./daten.js?v=36').then(m => m.quelle.entfernen({json.dumps(i)}))")
            g.wait_for_timeout(400)
            offen("#/")
    schritt("In der Umgebung nach Art filtern", umgebung_arten)

    def aktivitaeten_aus():
        """Alle Aktivitäten ausgeblendet: keine leere Gruppe „Aktivitäten“ in Filter und Formular; danach wieder alle sichtbar."""
        alle = js("import('./plaetze.js?v=36').then(m => m.AKTIVITAET_KEYS)")
        js(f"localStorage.setItem('herbert-aktivitaeten-aus', {json.dumps(json.dumps(alle))})")
        try:
            js("location.hash = '#/'")  # sonst öffnet das Neuladen wieder die Details, die Liste bliebe unsichtbar
            g.reload()
            g.wait_for_selector("#liste .platz")
            g.click("#filterknopf")
            g.wait_for_selector("#filter[open]")
            muss("Aktivitäten" not in g.inner_text("#filter") and not g.locator('#filter [data-gruppe="aktivitaeten"]').count(), "leere Gruppe im Filter")
            g.click("#filter .f-fuss [data-zu]")
            pid = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
            offen(f"#/platz/{pid}/bearbeiten")
            g.wait_for_selector("#speichern")
            muss("Aktivitäten" not in g.inner_text("#detail form"), "leere Gruppe im Formular")
            g.click("[data-abbrechen]")
        finally:
            js("localStorage.removeItem('herbert-aktivitaeten-aus'); location.hash = '#/'")
            g.reload()
            g.wait_for_selector("#liste .platz")
    schritt("Alle Aktivitäten ausgeblendet: keine leeren Gruppen", aktivitaeten_aus)

    def tastatur():
        """iPhone: Tastatur (nachgestellt über visualViewport, 330 px hoch) darf kein Eingabefeld und keinen Knopf dazu verdecken –
        im Formular, beim Anlegen, beim Löschen und beim Verbinden mit Home Assistant."""
        if not mobil:
            return "nur iPhone"
        T = 330
        js("""(t) => { const f = new EventTarget(); Object.defineProperties(f, { height: { get: () => innerHeight - t }, offsetTop: { get: () => 0 },
          width: { get: () => innerWidth } }); Object.defineProperty(window, 'visualViewport', { value: f, configurable: true }); }""", T)
        fehlt = []

        def frei(feld, *knoepfe):
            g.focus(feld)
            g.wait_for_timeout(500)
            for sel in (feld, *knoepfe):
                r = js("(s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom]; }", sel)
                if r[0] < 0 or r[1] > js("innerHeight") - T + 1:
                    fehlt.append(f"{sel}: {round(r[0])}–{round(r[1])} von {js('innerHeight') - T}")
            js("document.activeElement.blur()")
            g.wait_for_timeout(300)

        try:
            pid = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")["id"]
            offen(f"#/platz/{pid}/bearbeiten")
            g.wait_for_selector("#speichern")
            for feld in ('input[name="name"]', 'textarea[name="notiz"]', '[name="koordinaten"]', 'input[name="park4night"]'):
                frei(feld)
            g.click("[data-abbrechen]")
            g.wait_for_selector("#speichern", state="hidden")
            offen("#/")
            g.click("#hierknopf")
            frei("#n-ort", '#neu [data-weg="text"]')
            js("document.querySelector('#neu').close()")
            g.click("#menueknopf") if g.is_visible("#menueknopf") else g.click('#kartenknoepfe [data-menue]')
            g.wait_for_selector("#menue[open]")
            if not js("document.querySelector('details[data-m=\"erweitert\"]').open"):
                g.click('details[data-m="erweitert"] > summary')
            g.click("#m-ha-verbinden")
            frei("#ha-adresse", '#frage [value="ja"]')
            g.click('#frage [value="nein"]')
            g.click("#m-loeschen")
            g.click('[data-l="weiter"]')
            frei("#l-wort", '[data-l="loeschen"]')
            g.click('[data-l="nein"]')
            js("document.querySelector('#menue').close()")
        finally:
            js("() => { delete window.visualViewport; }")
        muss(not fehlt, fehlt)
    schritt("Tastatur verdeckt keine Eingabe (iPhone)", tastatur)

    zipdatei = f"{AUS}/{name}.zip"

    def abholen(ziel):
        """Fertigen Export sichern: iPhone über das (ersetzte) Teilen-Menü, sonst Download."""
        g.wait_for_selector("#b-sichern")
        muss(name != "android" or "Herunterladen" in g.inner_text("#b-sichern"), "Android bietet das Teilen-Menü an (Chrome lehnt .zip ab)")
        if "Herunterladen" not in g.inner_text("#b-sichern"):
            js("() => { window.__t = null; navigator.share = async (x) => { window.__t = [...new Uint8Array(await x.files[0].arrayBuffer())]; }; }")
            g.click("#b-sichern")
            warte("window.__t")
            open(ziel, "wb").write(bytes(js("window.__t")))
        else:
            with g.expect_download() as d:
                g.click("#b-sichern")
            d.value.save_as(ziel)
        g.wait_for_selector("#backup", state="hidden")

    def exportOeffnen():
        offen("#/")
        js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        g.click("#m-backup")
        g.wait_for_selector("#b-erstellen")

    def backup():
        offen("#/")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        muss(not ueberlauf(), ueberlauf())
        g.wait_for_timeout(600)
        bild("9-einstellungen")
        g.click("#m-backup")
        g.wait_for_selector("#b-erstellen")
        muss("Alle Plätze" in g.inner_text("#backup") and g.locator("#e-fotos:checked").count() == 1, g.inner_text("#backup"))
        g.click("#b-erstellen")
        abholen(zipdatei)
        z = zipfile.ZipFile(zipdatei)
        muss(z.testzip() is None, "ZIP beschädigt")
        n = z.namelist()
        muss("daten.json" in n and len([x for x in n if x.startswith("fotos/")]) == 1, n)
        g.wait_for_timeout(500)
        muss(js("import('./speicher.js?v=36').then(m => m.speicher.meta('aenderungen'))") == 0, "Zähler")
        return f"{os.path.getsize(zipdatei) // 1024} KB"
    schritt("Backup erstellen (mit Python gegengeprüft)", backup)

    def einspielen(pfad, knopf):
        js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        g.click("#m-import")
        with g.expect_file_chooser() as fc:
            g.click("label:has(#i-datei)")
        fc.value.set_files(pfad)
        g.wait_for_selector("#import[open] #i-ok, #import[open] #i-zurueck")
        if not knopf:
            return g.inner_text("#import")
        if knopf == "dazu" and g.locator("#i-ok[disabled]").count():
            t = g.inner_text("#import")
            js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
            return t
        if knopf == "ersetzen" and g.locator("#i-ersetzen").count():
            g.click("#i-ersetzen")
            g.click('#frage [value="ja"]')
        else:
            g.click("#i-ok")
        warte("document.querySelector('#i-rueck') || !document.querySelector('#import').open", 30)
        if not g.locator("#i-rueck").count():
            g.wait_for_timeout(500)
            return g.inner_text("#meldung")
        t = g.inner_text("#import")
        js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
        g.wait_for_timeout(300)
        return t

    def zusammen():
        # Nach dem Backup ändern: die jüngere Änderung muss bleiben, der gelöschte Besuch auch
        js("""async () => { const m = await import('./daten.js?v=36'), s = await import('./speicher.js?v=36'); const p = (await s.speicher.alles()).plaetze.find(x => x.name === 'Limoneto'); await m.quelle.feld(p.id, { name: 'Limoneto neu' }); }""")
        einspielen(zipdatei, "dazu")
        d = daten()
        muss(len(d["plaetze"]) == 2 and len(d["fotos"]) == 1, (len(d["plaetze"]), len(d["fotos"])))
        muss(any(x["name"] == "Limoneto neu" for x in d["plaetze"]), [x["name"] for x in d["plaetze"]])
    schritt("Zusammenführen: jüngere Änderung bleibt", zusammen)

    def ersetzen():
        einspielen(zipdatei, "ersetzen")
        d = daten()
        muss(sorted(x["name"] for x in d["plaetze"]) == ["Limoneto", "Seeufer <b>Test</b>"], [x["name"] for x in d["plaetze"]])
        offen(f"#/platz/{next(x['id'] for x in d['plaetze'] if x['name'] == 'Limoneto')}")
        warte("[...document.querySelectorAll('#detail .foto img')].some(i => i.naturalWidth > 0)")
    schritt("Ersetzen: Stand des Backups samt Foto", ersetzen)

    def vermerke():
        d0 = daten()
        lim = next(x for x in d0["plaetze"] if x["name"] == "Limoneto")
        see = next(x for x in d0["plaetze"] if x["name"].startswith("Seeufer"))
        fid = next(f["id"] for f in d0["fotos"] if f["platz"] == lim["id"])
        hat = lambda d, pid=None, f=None: (any(x["id"] == pid for x in d["plaetze"]) if pid else any(x["id"] == f for x in d["fotos"]))
        # Foto löschen wie in der Galerie, Platz endgültig entfernen wie nach 30 Tagen Papierkorb
        js(f"""async () => {{ const m = await import('./daten.js?v=36'), s = await import('./speicher.js?v=36');
          await m.quelle.fotoEntfernen('{fid}');
          await s.speicher.platzAendern('{see["id"]}', (p) => {{ p.geloescht = new Date(Date.now() - 40 * 864e5).toISOString(); }});
          await m.quelle.daten(); }}""")
        v = js("import('./speicher.js?v=36').then(m => m.speicher.vermerke())")
        muss(see["id"] in v["plaetze"] and fid in v["fotos"], v)
        # Altes Backup zusammenführen: beides kommt nicht zurück
        t = einspielen(zipdatei, "dazu")
        d = daten()
        muss(not hat(d, see["id"]) and not hat(d, f=fid), (len(d["plaetze"]), len(d["fotos"])))
        muss("endgültig entfernt" in t and "nicht zurückholen" in t, t)  # nur Gelöschtes im alten Backup: nichts zu übernehmen
        # Neues Backup trägt die Vermerke
        roh = js("async () => { const b = await import('./backup.js?v=36'); const r = await b.backupErstellen('test'); return [...new Uint8Array(await r.dateien[0].arrayBuffer())]; }")
        neu = f"{AUS}/{name}-vermerke.zip"
        open(neu, "wb").write(bytes(roh))
        dj = json.loads(zipfile.ZipFile(neu).read("daten.json"))
        muss(dj.get("umfang") == "alle" and dj.get("mit_fotos") is True, {k: dj.get(k) for k in ("umfang", "mit_fotos")})
        muss(any(e["id"] == see["id"] for e in dj["entfernt"]) and any(f["id"] == fid and f.get("geloescht") for f in dj["fotos"]), dj.get("entfernt"))
        # Anderes Gerät mit altem Stand, dort Seeufer nachträglich geändert: der Platz bleibt, das Foto geht
        einspielen(zipdatei, "ersetzen")
        muss(hat(daten(), see["id"]) and hat(daten(), f=fid), "Altstand nicht hergestellt")
        js(f"import('./daten.js?v=36').then(m => m.quelle.feld('{see['id']}', {{ name: 'Seeufer geändert' }}))")
        t = einspielen(neu, "dazu")
        d = daten()
        muss(hat(d, see["id"]) and not hat(d, f=fid), (hat(d, see["id"]), hat(d, f=fid)))
        muss("behalten" in t, t)
        # Ohne Änderung: der Platz geht mit
        einspielen(zipdatei, "ersetzen")
        t = einspielen(neu, "dazu")
        muss(not hat(daten(), see["id"]) and "entfernt" in t, t)
        einspielen(zipdatei, "ersetzen")  # Ausgangsstand für die folgenden Schritte
        muss(hat(daten(), see["id"]) and hat(daten(), f=fid), "Ausgangsstand fehlt")
    schritt("Vermerke: Gelöschtes kommt aus alten Backups nicht zurück", vermerke)

    def vorschau():
        lim0 = next(x for x in daten()["plaetze"] if x["name"] == "Limoneto")
        js(f"import('./daten.js?v=36').then(m => m.quelle.feld('{lim0['id']}', {{ notiz: 'Notiz hier' }}))")
        d0 = daten()
        lim = next(x for x in d0["plaetze"] if x["name"] == "Limoneto")
        see = next(x for x in d0["plaetze"] if x["name"].startswith("Seeufer"))
        roh = zipfile.ZipFile(zipdatei)
        dj = json.loads(roh.read("daten.json"))
        L = next(p for p in dj["plaetze"] if p["id"] == lim["id"])
        L["preis"], L["zeiten"]["preis"] = 17, "2099-01-01T00:00:00.000Z"   # jünger: wird übernommen
        L["notiz"], L["zeiten"]["notiz"] = "Notiz aus der Datei", lim["zeiten"]["notiz"]  # gleiche Zeit, beide belegt: Frage
        besuch = next((b for b in L["besuche"] if not b.get("weg")), None)
        if besuch:  # gleicher Zeitraum, neue ID: Frage
            L["besuche"].append({**besuch, "id": "vorschau-besuch", "t": "2099-01-01T00:00:00.000Z"})
        dj["plaetze"] += [{"id": "vorschau-nah", "lat": see["lat"] + 0.0003, "lon": see["lon"], "name": "Anderer Name", "preis": 9},
                          {"id": "vorschau-neu", "lat": 10.0, "lon": 10.0, "name": "Ganz neu"}]
        pfad = f"{AUS}/{name}-vorschau.zip"
        with zipfile.ZipFile(pfad, "w") as z:
            z.writestr("daten.json", json.dumps(dj))
            for n in roh.namelist():
                if n != "daten.json":
                    z.writestr(n, roh.read(n))
        t = einspielen(pfad, None)
        muss("1 neuer Platz" in t and "2 Fragen" in t and "1 unverändert" in t, t)
        muss((not besuch) or "überschneidet sich" in t, "Besuchsfrage fehlt")
        bild("10-vorschau")
        g.click('#import .i-frage:has-text("Anderer Name") input[value="derselbe"]')
        warte("document.querySelector('#import').innerText.includes('Name: hier')")
        g.click('#import .i-frage:has-text("Limoneto") input[value="dort"]')
        g.click('#import .i-liste label:has-text("Ganz neu") input')
        muss("2 Plätze übernehmen" in g.inner_text("#i-ok"), g.inner_text("#i-ok"))
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck", timeout=15000)
        d = daten()
        L2, S2 = next(x for x in d["plaetze"] if x["id"] == lim["id"]), next(x for x in d["plaetze"] if x["id"] == see["id"])
        muss(L2["preis"] == 17 and L2["notiz"] == "Notiz aus der Datei", (L2["preis"], L2["notiz"]))
        muss(len(d["plaetze"]) == len(d0["plaetze"]) and S2["name"] == see["name"] and S2["preis"] in (see["preis"], 9), (len(d["plaetze"]), S2["name"], S2["preis"]))
        muss(see["preis"] is not None or S2["preis"] == 9, "leeres Feld nicht gefüllt")
        muss((not besuch) or len(L2["besuche"]) == len(lim["besuche"]) + 1, "beide Besuche behalten")
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        g.wait_for_timeout(300)
        norm = lambda x: sorted(json.dumps(p, sort_keys=True) for p in x["plaetze"])
        muss(norm(daten()) == norm(d0), "Rückgängig unvollständig")
    schritt("Vorschau: Fragen, Abwählen, Übernehmen, Rückgängig", vorschau)

    def export():
        d0 = daten()
        lim = next(x for x in d0["plaetze"] if x["name"] == "Limoneto")
        zaehler = lambda: js("import('./speicher.js?v=36').then(m => m.speicher.meta('aenderungen'))")
        vorher = zaehler()
        # Einzeln gewählt, ohne Fotos: nur dieser Platz, keine Vermerke „entfernt“, zählt nicht als Backup
        exportOeffnen()
        g.click('#backup input[name="umfang"][value="einzeln"]')
        g.click("#e-alle")
        muss("Nichts ausgewählt" in g.inner_text("#b-erstellen"), g.inner_text("#b-erstellen"))
        g.click(f'#backup [data-e="{lim["id"]}"]')
        g.click("#e-fotos")
        g.wait_for_timeout(300)
        bild("14-export")
        muss("1 Platz exportieren" in g.inner_text("#b-erstellen") and "Beim Einlesen anderswo" in g.inner_text("#backup"), g.inner_text("#backup"))
        g.click("#b-erstellen")
        pfad = f"{AUS}/{name}-auswahl.zip"
        abholen(pfad)
        z = zipfile.ZipFile(pfad)
        dj = json.loads(z.read("daten.json"))
        muss(dj["umfang"] == "auswahl" and dj["mit_fotos"] is False and [p["id"] for p in dj["plaetze"]] == [lim["id"]] and dj["entfernt"] == []
             and not any(n.startswith("fotos/") for n in z.namelist()), {k: dj[k] for k in ("umfang", "mit_fotos", "entfernt")})
        muss(zaehler() == vorher, "Auswahl als Backup gezählt")
        # KML: Name, Ort, Notiz; gültiges XML
        exportOeffnen()
        g.click('#backup input[name="format"][value="kml"]')
        muss(g.locator("#e-notiz").count() == 1 and g.locator("#e-fotos").count() == 0, "KML-Schalter")
        g.click("#b-erstellen")
        pfad = f"{AUS}/{name}.kml"
        abholen(pfad)
        import xml.etree.ElementTree as ET
        k = ET.parse(pfad).getroot()
        orte = k.findall(".//{http://www.opengis.net/kml/2.2}Placemark")
        muss(len(orte) == len(d0["plaetze"]) and any(o.findtext("{http://www.opengis.net/kml/2.2}name") == "Limoneto" for o in orte), len(orte))
        muss(any("<b>" in (o.findtext("{http://www.opengis.net/kml/2.2}name") or "") for o in orte), "Sonderzeichen im Namen verloren")
        # Teile: zweites Foto, Grenze 1 Byte → je Foto ein Teil, jeder Teil mit allen Plätzen
        fid = js(f"""async () => {{ const c = document.createElement('canvas'); c.width = 400; c.height = 300; c.getContext('2d').fillRect(0, 0, 400, 300);
          const b = await new Promise(o => c.toBlob(o, 'image/jpeg')); const m = await import('./daten.js?v=36');
          return m.quelle.fotoAnlegen('{lim["id"]}', new File([b], 'zwei.jpg', {{ type: 'image/jpeg' }})); }}""")
        teile = js("""async () => { const b = await import('./backup.js?v=36'); const r = await b.backupErstellen('test', { teilMax: 1 });
          return Promise.all(r.dateien.map(async d => [d.name, [...new Uint8Array(await d.arrayBuffer())]])); }""")
        muss(len(teile) == len(daten()["fotos"]) >= 2, len(teile))
        for i, (n, roh) in enumerate(teile):
            open(f"{AUS}/{n}", "wb").write(bytes(roh))
            zt = zipfile.ZipFile(f"{AUS}/{n}")
            dt = json.loads(zt.read("daten.json"))
            muss(f"teil-{i + 1}-von-{len(teile)}" in n and dt["teil"] == i + 1 and len(dt["plaetze"]) == len(d0["plaetze"])
                 and len([x for x in zt.namelist() if x.startswith("fotos/")]) == 1, (n, dt.get("teil")))
        js(f"import('./daten.js?v=36').then(m => m.quelle.fotoEntfernen('{fid}', {{ vermerken: false }}))")
        muss(len(daten()["fotos"]) == len(d0["fotos"]), "Zusatzfoto nicht entfernt")
        return f"{len(teile)} Teile"
    schritt("Export: Auswahl ohne Fotos, KML, Teile", export)

    def boese():
        roh = zipfile.ZipFile(zipdatei)
        d = json.loads(roh.read("daten.json"))
        fid = d["fotos"][0]["id"]
        def schreiben(n, dat, foto=None, deflate=False, unterordner=""):
            with zipfile.ZipFile(f"{AUS}/{n}", "w", zipfile.ZIP_DEFLATED if deflate else zipfile.ZIP_STORED) as z:
                z.writestr(unterordner + "daten.json", json.dumps(dat) if not isinstance(dat, str) else dat)
                z.writestr(f"{unterordner}fotos/{fid}.jpg", foto or roh.read(f"fotos/{fid}.jpg"))
                z.writestr(f"{unterordner}vorschau/{fid}.jpg", roh.read(f"vorschau/{fid}.jpg"))
            return f"{AUS}/{n}"
        vorher = daten()
        def abgelehnt(inhalt, erwartet):
            open(f"{AUS}/unsinn.zip", "wb").write(inhalt)
            js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
            js("document.querySelector('[data-menue]').click()")
            g.click("#m-import")
            with g.expect_file_chooser() as fc:
                g.click("label:has(#i-datei)")
            fc.value.set_files(f"{AUS}/unsinn.zip")
            g.wait_for_selector("#i-zurueck")
            muss(erwartet in g.inner_text("#import"), g.inner_text("#import"))
        abgelehnt(os.urandom(5000), "")
        abgelehnt(open(zipdatei, "rb").read()[:-200], "kein lesbares ZIP")
        muss(daten() == vorher, "Unsinn hat etwas geändert")
        einspielen(schreiben("fremd.zip", {"format": "anders"}), None)
        muss("kein Backup" in g.inner_text("#import"), g.inner_text("#import"))
        # Foto, das kein JPEG ist: nichts darf sich ändern
        pfad = schreiben("svg.zip", d, b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>")
        js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
        js("document.querySelector('[data-menue]').click()")
        g.click("#m-import")
        with g.expect_file_chooser() as fc:
            g.click("label:has(#i-datei)")
        fc.value.set_files(pfad)
        g.click("#i-ersetzen")
        g.click('#frage [value="ja"]')
        warte("document.querySelector('#import').innerText.includes('Nichts geändert')")
        muss(daten() == vorher, "trotz Fehler geändert")
        # Fremde Felder und falsche Typen: werden verworfen, am Mac neu gepackt (Deflate, Unterordner) geht
        x = json.loads(json.dumps(d))
        x["plaetze"][0].update(art="<img src=x onerror=alert(1)>", bewertung=99, boese="x", aktivitaeten="alles")
        x["plaetze"].append({"id": "\"><script>", "lat": 1, "lon": 2})
        x["plaetze"].append({"lat": 1, "lon": 2})
        x["plaetze"].append({"id": "ok-1", "lat": "47", "lon": 2})
        einspielen(schreiben("gemischt.zip", x, deflate=True, unterordner="Backup/"), "ersetzen")
        n = daten()["plaetze"]
        muss(len(n) == 2 and all(p["art"] in ("", "Stellplatz") and p["bewertung"] <= 5 and "boese" not in p for p in n), n)
        offen("#/")
        einspielen(zipdatei, "ersetzen")
    schritt("Kaputte und bösartige Backups", boese)

    def importe():
        def lege(n, inhalt):
            open(f"{AUS}/{n}", "wb").write(inhalt if isinstance(inhalt, bytes) else inhalt.encode())
            return f"{AUS}/{n}"
        def lies(pfad):
            js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
            js("document.querySelector('[data-menue]').click()")
            g.click("#m-import")
            with g.expect_file_chooser() as fc:
                g.click("label:has(#i-datei)")
            fc.value.set_files(pfad)
            for _ in range(60):
                t = g.inner_text("#import")
                if "wird gelesen" not in t and "Datei wählen" not in t:
                    break
                g.wait_for_timeout(100)
            return g.inner_text("#import")
        gpx = """<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="43.5" lon="3.9"><time>2025-06-01T10:00:00Z</time><name>Strand &amp; Meer</name><desc><![CDATA[<b>Schön</b><br>ruhig<script>alert(1)</script>]]></desc><type>Campground</type></wpt>
          <wpt lat="43.5" lon="3.9"><name>Strand &amp; Meer</name></wpt><wpt lat="45.7521" lon="10.8021"><name>Fast Limoneto</name></wpt><wpt lat="0" lon="0"><name>Nirgends</name></wpt><trk><trkseg><trkpt lat="1" lon="1"/></trkseg></trk></gpx>"""
        t = lies(lege("a.gpx", gpx))
        muss("1 neuer Platz" in t and "1 Frage" in t and "1 Eintrag war doppelt" in t and "1 Eintrag hat keine Koordinaten" in t, t)
        muss("von „Limoneto“" in t and g.locator('#import .i-frage:has-text("Fast Limoneto") input[value="ueberspringen"]:checked').count() == 1 and "1 Platz übernehmen" in g.inner_text("#i-ok"), t)
        muss(not ueberlauf(), ueberlauf())
        g.wait_for_timeout(400)
        bild("13-import")
        vorher = daten()
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck")
        x = next(p for p in daten()["plaetze"] if p["name"] == "Strand & Meer")
        muss(x["art"] == "Campingplatz" and x["notiz"] == "Schön\nruhig" and x["besuche"] == [], x)
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        muss(daten() == vorher, "Rückgängig unvollständig")
        # Ort-Treffer als „derselbe Platz“: füllt nur leere Felder, Name bleibt; Rückgängig stellt den Platz wieder her
        lies(f"{AUS}/a.gpx")
        g.click('#import .i-frage:has-text("Fast Limoneto") input[value="derselbe"]')
        muss("Name: hier „Limoneto“" in g.inner_text("#import") and "2 Plätze übernehmen" in g.inner_text("#i-ok"), g.inner_text("#import"))
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck")
        d = daten()
        muss(len(d["plaetze"]) == len(vorher["plaetze"]) + 1 and any(p["name"] == "Limoneto" for p in d["plaetze"]) and not any(p["name"] == "Fast Limoneto" for p in d["plaetze"]), [p["name"] for p in d["plaetze"]])
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        muss(daten() == vorher, "Rückgängig nach Zusammenführen unvollständig")
        lies(f"{AUS}/a.gpx")
        g.click("#i-besuche")
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck")
        x = next(p for p in daten()["plaetze"] if p["name"] == "Strand & Meer")
        muss(x["besuche"][0]["ankunft"] == "2025-06-01T12:00", x["besuche"])
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")

        kml = """<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Wild</name><Placemark><name>Pass</name><description>oben</description><Point><coordinates>8.407,46.574,2200</coordinates></Point></Placemark></Folder><Placemark><name>Linie</name><LineString><coordinates>1,2 3,4</coordinates></LineString></Placemark></Document></kml>"""
        t = lies(lege("b.kml", kml))
        muss("1 neuer Platz" in t and "Natur" in t and "46.5740, 8.4070" in t, t)
        with zipfile.ZipFile(f"{AUS}/b.kmz", "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("doc.kml", kml)
        muss("Aus KMZ" in lies(f"{AUS}/b.kmz"), "KMZ")
        # KMZ mit eingebetteten Bildern (KML im Unterordner, Pfade mit ../), dazu ein Link ins Netz und ein fehlendes Bild
        jpg = bytes(js("""async () => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; c.getContext('2d').fillRect(0, 0, 320, 240);
          return [...new Uint8Array(await (await new Promise(o => c.toBlob(o, 'image/jpeg'))).arrayBuffer())]; }"""))
        kml_bild = """<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Mit Bild</name>
          <description><![CDATA[<img src="../files/a.jpg" height="200"/><br><br>Text <img src="../files/fehlt.jpg">]]></description>
          <ExtendedData><Data name="gx_media_links"><value><![CDATA[../files/b.jpg https://example.org/x.jpg]]></value></Data></ExtendedData>
          <Point><coordinates>7.0,46.0,0</coordinates></Point></Placemark></Document></kml>"""
        with zipfile.ZipFile(f"{AUS}/bild.kmz", "w") as z:
            z.writestr("kml/doc.kml", kml_bild)
            z.writestr("files/a.jpg", jpg)
            z.writestr("files/b.jpg", jpg)
        vorher_bild = daten()
        t = lies(f"{AUS}/bild.kmz")
        muss("+2 Fotos" in t and "1 Fotolink ins Netz wird nicht geladen" in t and "1 Bild fehlt" in t, t)
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck", timeout=20000)
        muss("2 Fotos" in g.inner_text("#import"), g.inner_text("#import"))
        d = daten()
        x = next(p for p in d["plaetze"] if p["name"] == "Mit Bild")
        fb = [f for f in d["fotos"] if f["platz"] == x["id"]]
        muss(len(fb) == 2 and all(f["aufnahme"] is None for f in fb) and x["notiz"] == "Text", (len(fb), [f["aufnahme"] for f in fb], x["notiz"]))
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        muss(daten() == vorher_bild, "Rückgängig ließ Fotos zurück")
        google = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [7.357, 48.214]}, "properties": {"date": "2024-05-01T00:00:00Z", "google_maps_url": "http://maps.google.com/?cid=1", "location": {"name": "Aire des Vignes", "address": "Rue 1", "country_code": "FR"}}},
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [0, 0]}, "properties": {"google_maps_url": "http://maps.google.com/?q=48.5,7.5", "Comment": "Pin"}},
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [0, 0]}, "properties": {"google_maps_url": "http://maps.google.com/?cid=2", "location": {"name": "Ohne"}}}]}
        t = lies(lege("Saved Places.json", json.dumps(google)))
        muss("Aus Google Maps" in t and "2 neue Plätze" in t and "keine Koordinaten" in t and g.locator("#i-besuche").count() == 0, t)
        g.select_option("#i-art", "Stellplatz")
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck")
        x = next(p for p in daten()["plaetze"] if p["name"] == "Aire des Vignes")
        muss(x["land"] == "FR" and x["art"] == "Stellplatz" and "Rue 1" in x["notiz"], x)
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        # Excel: Semikolon, Komma, Windows-1252, Zeilenumbruch im Feld
        c = 'Name;Breite;Länge;Preis;Strom;Notiz;Ankunft;Abfahrt\r\n"Grün; schön";47,1;9,5;12,50 €;ja;"Zeile 1\nZeile 2";01.07.2025;03.07.2025\r\nOhne;;;;;;;\r\n'
        t = lies(lege("c.csv", c.encode("windows-1252")))
        muss("Grün; schön" in t and "1 neuer Platz" in t and "01.07.2025" in t, t)
        g.click("#i-besuche")
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck")
        x = next(p for p in daten()["plaetze"] if p["name"] == "Grün; schön")
        muss(x["preis"] == 13 and x["strom"] and x["notiz"] == "Zeile 1\nZeile 2" and x["besuche"][0]["abfahrt"] == "2025-07-03T12:00", x)
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        t = lies(lege("garmin.csv", '11.5,48.1,"Halle","nach 22 Uhr"\n11.6,48.2,"Zwei",""\n'))
        muss("48.1000, 11.5000" in t, t)
        g.click("#i-tausch")
        muss("11.5000, 48.1000" in g.inner_text("#import"), "tauschen")
        muss("Koordinaten" in lies(lege("liste.csv", "Titel,Notiz,URL\nA,,https://maps.google.com/?cid=5\n")), "Takeout-Liste")
        for n, inhalt, erwartet in (("x1.xml", "<html></html>", "kenne ich nicht"), ("x2.gpx", "<gpx><wpt", "beschädigt"), ("x3.json", "{kaputt", "beschädigt"), ("x4.json", '{"a":1}', "keine Orte"),
                                    ("x5.gpx", '<!DOCTYPE g [<!ENTITY a "b">]><gpx><wpt lat="1" lon="1"><name>&a;</name></wpt></gpx>', "nicht erlaubte"), ("x6.gpx", "<gpx><trk/></gpx>", "keine Wegpunkte"), ("x7.txt", "nur text", "Keine Spalten"), ("x8.bin", b"", "leer")):
            t = lies(lege(n, inhalt))
            muss(erwartet in t, f"{n}: {t}")
        # Backup über denselben Weg
        lies(zipdatei)
        g.wait_for_selector("#import[open] #i-ok")
        js("document.querySelectorAll('dialog[open]').forEach(d => d.close())")
        muss(daten() == vorher, "Daten verändert")
    schritt("Import: GPX, KML, KMZ, Google, CSV, Fehlerfälle, rückgängig", importe)

    def fotoimport():
        roh = bytes(js("""async () => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const x = c.getContext('2d'); x.fillStyle = '#c84'; x.fillRect(0, 0, 900, 600); return [...new Uint8Array(await (await new Promise(o => c.toBlob(o, 'image/jpeg'))).arrayBuffer())]; }"""))
        dateien = []
        for i, (lat, lon, zeit) in enumerate(((-33.8568, -70.5, "2025:02:03 10:00:00"), (-33.8569, -70.5001, "2025:02:03 18:00:00"), (-33.8568, -70.5, "2025:02:05 09:00:00"), (45.752, 10.802, "2025:08:01 12:00:00"))):
            open(f"{AUS}/f{i}.jpg", "wb").write(exif_jpeg(roh, lat, lon, zeit))
            dateien.append(f"{AUS}/f{i}.jpg")
        open(f"{AUS}/ohne.jpg", "wb").write(roh)
        vorher = daten()
        js("document.querySelector('[data-menue]').click()")
        g.click("#m-import")
        with g.expect_file_chooser() as fc:
            g.click("label:has(#i-fotos)")
        fc.value.set_files(dateien + [f"{AUS}/ohne.jpg"])
        g.wait_for_selector("#import #i-ok")
        t = g.inner_text("#import")
        muss("1 Foto enthält keinen Ort" in t and "zu „Limoneto“" in t and "3 Fotos" in t and "-33.8568, -70.5000" in t, t)
        g.wait_for_timeout(400)
        bild("14-fotoimport")
        g.click("#i-ok")
        g.wait_for_selector("#i-rueck", timeout=20000)
        d = daten()
        muss(len(d["fotos"]) == len(vorher["fotos"]) + 4 and len(d["plaetze"]) == len(vorher["plaetze"]) + 1, (len(d["fotos"]), len(d["plaetze"])))
        x = next(p for p in d["plaetze"] if p["lat"] < 0)
        muss(sorted(b["ankunft"] for b in x["besuche"]) == ["2025-02-03T12:00", "2025-02-05T12:00"], x["besuche"])
        muss(sorted(f["aufnahme"] for f in d["fotos"] if f["platz"] == x["id"])[1] == "2025-02-03T18:00:00", d["fotos"])
        # Gespeicherte Fotos tragen kein EXIF (GPS) mehr
        muss(not js("""async () => { const s = await import('./speicher.js?v=36'); for (const f of (await s.speicher.alles()).fotos) { const b = new Uint8Array(await (await s.speicher.bild(f.id + '|g')).arrayBuffer()); for (let i = 0; i < Math.min(b.length, 4000); i++) if (b[i] === 0x45 && b[i+1] === 0x78 && b[i+2] === 0x69 && b[i+3] === 0x66 && f.breite === 900 && b[i+6] === 0x49 ) return true; } return false; }"""), "GPS noch im Foto")
        g.click("#i-rueck")
        g.wait_for_selector("#import", state="hidden")
        n = daten()
        muss(len(n["fotos"]) == len(vorher["fotos"]) and len(n["plaetze"]) == len(vorher["plaetze"]), "Rückgängig")
        offen("#/")
    schritt("Import: Fotos mit GPS, neuer und vorhandener Platz, rückgängig", fotoimport)

    def papierkorb():
        d = daten()["plaetze"]
        offen(f"#/platz/{next(x['id'] for x in d if x['name'] == 'Limoneto')}/bearbeiten")
        g.click("#loeschen")
        g.click('#frage [value="ja"]')
        g.wait_for_timeout(700)
        muss(g.locator("#liste .platz").count() == 1, "noch in der Liste")
        js("document.querySelector('[data-menue]').click()")
        g.click("[data-wieder]")
        g.wait_for_selector("#detail .d-kopf h1")
        muss(g.inner_text("#detail h1") == "Limoneto", "nicht zurück")
        offen("#/")
    schritt("Papierkorb", papierkorb)

    def abfahrt():
        js("""import('./daten.js?v=36').then(async (m) => { const p = (await (await import('./speicher.js?v=36')).speicher.alles()).plaetze.find(x => x.name === 'Limoneto'); await m.quelle.besuchAnlegen(p.id, { ankunft: '2026-11-01T18:00' }); })""")
        g.reload()
        g.wait_for_selector("#hinweis [data-tun]")
        muss("Abfahrt ist noch offen" in g.inner_text("#hinweis"), g.inner_text("#hinweis"))
        g.click("#hinweis [data-tun]")
        g.fill('#besuch [name="ab"]', "2026-11-03")
        g.click("#bs-ok")
        g.wait_for_selector("#besuch", state="hidden")
        muss("Abfahrt ist noch offen" not in g.inner_text("#hinweis"), "Hinweis bleibt")
        b = [x for p in daten()["plaetze"] if p["name"] == "Limoneto" for x in p["besuche"] if x["ankunft"] == "2026-11-01T18:00"][0]
        muss(b["abfahrt"] == "2026-11-03T12:00", b)
    schritt("Offene Abfahrt: Hinweis und Nachtrag", abfahrt)

    def karte():
        if not g.evaluate("!!document.createElement('canvas').getContext('webgl2')"):
            return "ohne WebGL übersprungen"
        g.click("#hierknopf")
        g.click('[data-weg="karte"]')
        g.wait_for_timeout(1200)
        muss(g.locator("#waehlen .kreuz").is_visible(), "Fadenkreuz")
        bild("10-karte-waehlen")
        g.click('[data-w="nein"]')
        g.wait_for_timeout(500)
        muss(g.locator("#waehlen").is_hidden() and g.locator("#blatt").is_visible(), "Blatt fehlt")
        g.click("#hierknopf")
        g.click('[data-weg="karte"]')
        g.wait_for_timeout(700)
        g.click('[data-w="ja"]')
        g.wait_for_timeout(900)
        if g.locator("#frage[open]").count():
            g.click('#frage [value="nein"]')
            g.wait_for_timeout(300)
            g.click('#frage [value="ja"]')
        g.wait_for_selector("#speichern")
        g.click(".fussleiste [data-abbrechen]")
        g.wait_for_timeout(600)
        muss(len(daten()["plaetze"]) == 2, "Rest")
    schritt("Auf der Karte wählen", karte)

    def neustart():
        vorher = daten()
        g.reload()
        g.wait_for_selector("#liste .platz")
        muss(daten() == vorher, "Daten nach Neuladen anders")
        g.wait_for_timeout(2500)
        bild("11-ende")
        js("document.querySelector('[data-menue]').click()")
        g.click('[data-darstellung="dunkel"]')
        js("document.querySelector('#menue').close()")
        g.wait_for_timeout(1500)
        bild("12-dunkel")
    schritt("Neu laden behält alles, dunkel", neustart)

    def rechtliches():
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        # Eine Zeile in den Einstellungen; im Fenster oben zwischen Datenschutz und Lizenzen umschalten
        g.click('#menue [data-info="datenschutz"]')
        for art, muss_text in (("datenschutz", ["GitHub Pages", "service.pdok.nl", "nur auf diesem Gerät"]), ("lizenzen", ["MIT-Lizenz", "MapLibre", "Pictogrammers", "OpenTopoMap", "Natural Earth"])):
            g.click(f'#info [data-info="{art}"]')
            g.wait_for_selector("#info[open]")
            text = g.inner_text("#info")
            muss(all(t in text for t in muss_text), [t for t in muss_text if t not in text])
            muss(not ueberlauf(), ueberlauf())
            g.wait_for_timeout(600)
            bild(f"13-{art}")
        g.click("#info [data-zu]")
        g.wait_for_timeout(300)
        js("document.querySelector('#menue').close()")
    schritt("Datenschutz und Lizenzen", rechtliches)

    def ha_lesen():
        """HA-Bestand mit der Attrappe aus server.py: verbinden, nur lesen, Nächte mit Herkunft, Fotos, zurück zum lokalen Bestand."""
        vorher = daten()
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        js("document.querySelectorAll('#menue details[data-m]').forEach(x => x.open = true)")
        g.click("#m-ha-verbinden")
        g.fill("#ha-adresse", URL)
        g.click('#frage [value="ja"]')
        warte("document.documentElement.classList.contains('ha-bestand') && document.querySelectorAll('#liste .platz').length === 2")
        muss("code=" not in g.url, g.url)
        muss(g.is_visible("#hierknopf"), "Neu-Knopf fehlt im HA-Bestand (Stufe 2c)")
        # mit HA: Platz, an dem der Camper steht (Attrappe: Camper am Weiher), oben hervorgehoben
        warte("/Der Camper steht hier/.test(document.querySelector('#liste .platz.jetzt')?.textContent || '')")
        # bleibt oben, auch in anderer Sortierung und bei einer Suche, aus der er herausfällt; die Treffer stehen abgesetzt darunter
        g.select_option("#sortierung", "name")
        warte("document.querySelector('#liste > .platz')?.classList.contains('jetzt')")
        g.fill("#suche", "Pass")
        warte("document.querySelector('#liste .platz.jetzt') && /1 Treffer für deine Auswahl$/.test(document.querySelector('#liste .jahr.auswahl')?.textContent.trim() || '')"
              " && document.querySelectorAll('#liste .platz:not(.jetzt)').length === 1")
        js("document.activeElement?.blur()")
        g.wait_for_timeout(500)
        bild("13c-auswahl")
        g.fill("#suche", "Weiher")
        warte("/der Platz oben ist dabei/.test(document.querySelector('#liste .jahr.auswahl')?.textContent || '') && document.querySelectorAll('#liste .platz:not(.jetzt)').length === 0"
              " && !document.querySelector('#liste .leer')")
        g.fill("#suche", "")
        g.select_option("#sortierung", "zuletzt")
        warte("!document.querySelector('#liste .jahr.auswahl')")
        p = js("import('./daten.js?v=36').then(m => m.quelle.daten()).then(d => d.plaetze.find(p => p.id === '2026-08-01T18:00'))")
        muss((p["naechte"], p["geparkt"], p["fotos"]) == (2, 1, 1), (p["naechte"], p["geparkt"], p["fotos"]))
        offen("#/platz/" + "2026-08-01T18%3A00")
        warte("[...document.querySelectorAll('#detail .foto img')].some(i => i.naturalWidth > 0)")
        # Steckbrief aus HA („Gemessen“), wie in der Pi-Webapp
        warte("document.querySelector('#detail [data-klappe=\"steckbrief\"]')")
        js("document.querySelector('#detail [data-klappe=\"steckbrief\"]').open = true")
        t = g.inner_text("#steckbrief")
        muss(all(x in t for x in ("Solar-Ausbeute", "64 %", "Solar Sommer", "812 Wh", "350 Wh", "-0,5 °C", "kälteste -2,3 °C")), t)
        # Stufe 2a/2b/2d: Beschreibung, Besuche und Fotos bearbeitbar
        muss(js("[...document.querySelectorAll('#detail a[href$=\"/bearbeiten\"]')].some(e => e.offsetParent)"), "Bearbeiten fehlt")
        muss(js("[...document.querySelectorAll('#detail [data-besuch-neu]')].some(e => e.offsetParent)"), "Besuch eintragen fehlt")
        muss(js("[...document.querySelectorAll('#detail label.knopf input#upload')].some(e => e.parentElement.offsetParent)"), "Fotos hinzufügen fehlt (Stufe 2d)")
        # Fahrtenbuch (nur mit HA): Einstellungen → Fahrtenbuch; Fahrten neueste zuerst, dazwischen der Platz mit Nächten; Fahrt mit Route
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-fahrtenbuch")
        g.click("#m-fahrtenbuch")
        warte("location.hash === '#/fahrten' && document.querySelectorAll('#detail .fahrt').length === 2")
        t = g.inner_text("#detail")
        muss(all(x in t for x in ("Fahrtenbuch", "2 Fahrten", "Pass → Am Weiher", "121 km", "2 h 30 min", "Zuhause → Pass", "≈ 40 km", "jetzt hier", "ohne Übernachtung")), t)
        muss(js("document.querySelector('#detail .aufenthalt')?.getAttribute('href')") == "#/platz/2026-08-01T18%3A00", js("document.querySelector('#detail .aufenthalt')?.outerHTML"))
        muss(not ueberlauf(), ueberlauf())
        g.wait_for_timeout(700)
        bild("13d-fahrtenbuch")
        g.click("#detail .fahrt")
        warte("location.hash.startsWith('#/fahrten/2026-09-10') && /km\\/h im Schnitt/.test(document.querySelector('#detail').textContent)")
        t = g.inner_text("#detail")
        muss(all(x in t for x in ("121 km", "gemessen", "2 h 30 min", "49", "104 km/h", "820 Wh", "97 km", "Am Weiher")), t)
        muss(not ueberlauf(), ueberlauf())
        g.wait_for_timeout(700)
        bild("13e-fahrt")
        g.click('#detail .aktionen a[href="#/fahrten"]')
        warte("location.hash === '#/fahrten' && document.querySelectorAll('#detail .fahrt').length === 2")
        offen("#/")
        warte("!document.body.classList.contains('mit-detail')")
        ohne = js("""import('./daten.js?v=36').then(async m => { const id = await m.quelle.anlegen({ lat: 1, lon: 1 });
          const p = (await m.quelle.daten()).plaetze.find((x) => x.id === id); await m.quelle.entfernen(id); return [id, p.besuche]; })""")
        muss(ohne[1] == 0 and ":" not in ohne[0], ohne)  # „nicht besucht“: zufällige ID, kein Besuch
        # Stufe 1½: zweites Holen fragt nur nach Änderungen seit Stand 7 (Platz umbenannt, „Pass“ endgültig entfernt)
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-ha-holen")
        g.click("#m-ha-holen")
        warte("document.querySelectorAll('#liste .platz').length === 1")
        muss("geändert" in g.inner_text("#meldung"), g.inner_text("#meldung"))
        # Sichtbar über dem Fenster? (elementFromPoint hilft nicht: ein offener Dialog sperrt alles außerhalb für Klicks)
        r = js("(() => { const m = document.querySelector('#meldung'), r = m.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, getComputedStyle(m).backgroundColor]; })()")
        farbe = pixel(g.screenshot(clip={"x": r[0] + 4, "y": r[1] + r[3] / 2, "width": 1, "height": 1}))
        soll = tuple(int(x) for x in re.findall(r"\d+", r[4])[:3])
        muss(all(abs(a - b) <= 8 for a, b in zip(farbe, soll)), f"Meldung verdeckt: Pixel {farbe}, Meldung {soll}")
        js("document.querySelector('#menue').close()")
        p2 = js("import('./daten.js?v=36').then(m => m.quelle.daten()).then(d => d.plaetze[0])")
        muss(p2["name"] == "Am Weiher (neu)" and p2["fotos"] == 1 and p2["zeiten"]["name"] == "2026-11-28T12:00:00+01:00", (p2["name"], p2["fotos"], p2["zeiten"]["name"]))
        protokoll = open(LOG).read().split("\n")
        muss("stand aenderungen seit=7" in protokoll, protokoll)

        # Export im HA-Bestand (12.8.2): erst Stand holen; große Fotos, die nicht auf dem Gerät liegen, aus HA laden (nicht dauerhaft ablegen)
        js("""new Promise((ok, f) => { const a = indexedDB.open('frag-herbert-ha'); a.onsuccess = () => { const t = a.result.transaction('bilder', 'readwrite');
          const s = t.objectStore('bilder'); s.getAllKeys().onsuccess = (e) => e.target.result.filter(k => k.endsWith('|g')).forEach(k => s.delete(k)); t.oncomplete = () => { a.result.close(); ok(); }; }; a.onerror = f; })""")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-backup")
        g.click("#m-backup")
        warte("document.querySelector('#b-erstellen') && /Aktueller Stand aus Home Assistant/.test(document.querySelector('#backup').textContent)")
        muss("1 von 1 werden aus Home Assistant geladen" in g.inner_text("#backup"), g.inner_text("#backup"))
        g.click("#b-erstellen")
        abholen(f"{AUS}/ha-export.zip")
        z = zipfile.ZipFile(f"{AUS}/ha-export.zip")
        d = json.loads(z.read("daten.json"))
        muss(len([x for x in z.namelist() if x.startswith("fotos/")]) == 1 and len(d["plaetze"]) == 1 and not d.get("nur_vorschau"), z.namelist())
        schl = js("import('./speicher.js?v=36').then(m => m.speicher.bildSchluessel()).then(s => [...s])")
        muss(not any(k.endswith("|g") for k in schl), f"großes Bild beim Export abgelegt: {schl}")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-backup")
        g.click("#m-backup")
        g.wait_for_selector('#backup input[value="vorschau"]')
        g.check('#backup input[value="vorschau"]')
        g.click("#b-erstellen")
        abholen(f"{AUS}/ha-export-vorschau.zip")
        z = zipfile.ZipFile(f"{AUS}/ha-export-vorschau.zip")
        n = z.namelist()
        muss(json.loads(z.read("daten.json")).get("nur_vorschau") and not [x for x in n if x.startswith("fotos/")] and [x for x in n if x.startswith("vorschau/")], n)
        # Fotos offline: Vorschauen kommen von selbst, „in voller Größe“ holt die großen und nimmt sie beim Ausschalten wieder weg
        schl = lambda: js("import('./speicher.js?v=36').then(m => m.speicher.bildSchluessel()).then(s => [...s])")
        def bis(bedingung):
            ende = time.time() + 20
            while not bedingung(schl()):
                muss(time.time() < ende, schl())
                g.wait_for_timeout(200)
        bis(lambda k: "ha_eins|v" in k)
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-fotos-offline")
        muss("1 von 1 Vorschauen" in g.inner_text("#menue"), g.inner_text("#menue"))
        g.wait_for_timeout(500)
        bild("13b-einstellungen-ha")
        g.check("#m-fotos-offline")
        bis(lambda k: "ha_eins|g" in k)
        warte("/1 von 1 auf diesem Gerät/.test(document.querySelector('#menue').textContent)")
        g.uncheck("#m-fotos-offline")
        bis(lambda k: "ha_eins|g" not in k and "ha_eins|v" in k)
        js("document.querySelector('#menue').close()")

        # Stufe 2a: Notiz ändern und eine Nacht von Hand → Warteschlange → Änderungssatz an HA
        offen("#/platz/" + "2026-08-01T18%3A00/bearbeiten")
        g.wait_for_selector("#speichern")
        muss(g.is_visible("#loeschen"), "Löschen fehlt im HA-Bestand (Stufe 2b)")
        g.fill('textarea[name="notiz"]', "Aus Frag Herbert geändert")
        g.click("#speichern")
        warte("document.querySelector('.etikett.offen-ha')")
        js("import('./daten.js?v=36').then(m => m.quelle.nachtSetzen('2026-08-01T18:00', '2026-08-01T18:00', '2026-08-02', 'im'))")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-ha-holen")
        g.click("#m-ha-holen")
        warte("!document.querySelector('.etikett.offen-ha') && document.querySelector('#meldung:not([hidden])')")
        muss("übernommen" in g.inner_text("#meldung"), g.inner_text("#meldung"))
        js("document.querySelector('#menue').close()")
        saetze = [json.loads(z[12:]) for z in open(LOG).read().split("\n") if z.startswith("aenderungen ")]
        muss(saetze, "kein Änderungssatz")
        ziel = saetze[-1]["plaetze"][0]
        muss(ziel["id"] == "2026-08-01T18:00" and ziel["platz"]["notiz"] == "Aus Frag Herbert geändert" and saetze[-1]["vorgang"], ziel)
        muss(ziel["platz"]["besuche"][0]["naechte"] == {"2026-08-02": "im", "2026-08-03": "im"}, ziel["platz"]["besuche"][0]["naechte"])
        muss(not js("import('./speicher.js?v=36').then(m => m.speicher.meta('ha-warteschlange')).then(w => Object.keys(w || {}).length)"), "Warteschlange nicht leer")

        # Stufe 2b: Besuch anlegen (ID = Ankunftsminute), auch den letzten Besuch löschen (→ „nicht besucht“), Platz in den Papierkorb
        js("import('./daten.js?v=36').then(m => m.quelle.besuchAnlegen('2026-08-01T18:00', { ankunft: '2026-11-10T12:00', abfahrt: '2026-11-11T10:00' }))")
        zwei = js("import('./daten.js?v=36').then(m => m.quelle.daten()).then(d => d.plaetze[0].besuche_liste.map(b => b.id))")
        muss("2026-11-10T12:00" in zwei, zwei)
        letzter = js("import('./daten.js?v=36').then(async m => { await m.quelle.besuchAendern('2026-08-01T18:00', '2026-11-10T12:00', { weg: true }); return m.quelle.besuchAendern('2026-08-01T18:00', '2026-08-01T18:00', { weg: true }).then(() => 'gelöscht', e => e.message); })")
        muss(letzter == "gelöscht", letzter)
        js("document.dispatchEvent(new Event('visibilitychange'))")
        warte("document.querySelector('#liste .platz .etikett.unbesucht')")
        js("import('./daten.js?v=36').then(m => m.quelle.loeschen('2026-08-01T18:00'))")
        js("document.dispatchEvent(new Event('visibilitychange'))")  # an der App vorbei geändert: nachladen wie beim Zurückkehren
        warte("!document.querySelector('#liste .platz')")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-ha-holen")
        muss("Papierkorb" in g.inner_text("#menue"), "Papierkorb fehlt im HA-Bestand")
        saetze_vorher = open(LOG).read().count("\naenderungen ")
        g.click("#m-ha-holen")
        for _ in range(100):  # bis HA (die Attrappe) einen weiteren Änderungssatz bekommen hat
            if open(LOG).read().count("\naenderungen ") > saetze_vorher:
                break
            g.wait_for_timeout(200)
        g.wait_for_timeout(500)
        js("document.querySelector('#menue').close()")
        ziel = [json.loads(z[12:]) for z in open(LOG).read().split("\n") if z.startswith("aenderungen ")][-1]["plaetze"][0]["platz"]
        bs = {b["id"]: b for b in ziel["besuche"]}
        muss(ziel["geloescht"] and bs["2026-11-10T12:00"]["weg"] and bs["2026-08-01T18:00"]["weg"], (ziel["geloescht"], {k: v["weg"] for k, v in bs.items()}))

        # Stufe 2d: Foto hinzufügen → wird hochgeladen; Foto löschen → fotos_entfernen im Änderungssatz
        fid = js("""async () => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; c.getContext('2d').fillRect(0, 0, 640, 480);
          const b = await new Promise((o) => c.toBlob(o, 'image/jpeg', 0.8)); const m = await import('./daten.js?v=36');
          return m.quelle.fotoAnlegen('2026-08-01T18:00', new File([b], 'neu.jpg', { type: 'image/jpeg' })); }""")
        js("import('./daten.js?v=36').then(m => m.quelle.fotoEntfernen('ha_eins'))")
        js("document.dispatchEvent(new Event('visibilitychange'))")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#m-ha-holen")
        g.click("#m-ha-holen")
        for _ in range(100):
            if f"foto {fid} 2026-08-01T18:00" in open(LOG).read():
                break
            g.wait_for_timeout(200)
        js("document.querySelector('#menue').close()")
        log = open(LOG).read()
        muss(f"foto {fid} 2026-08-01T18:00" in log and " ffd8" in log, "Foto nicht hochgeladen")
        satz = [json.loads(z[12:]) for z in log.split("\n") if z.startswith("aenderungen ")][-1]
        muss(satz["fotos_entfernen"] == [{"id": "ha_eins", "platz": "2026-08-01T18:00"}], satz["fotos_entfernen"])
        muss(not js("import('./speicher.js?v=36').then(m => m.speicher.meta('ha-fotos')).then(q => (q?.hoch.length || 0) + (q?.weg.length || 0))"), "Foto-Warteschlange nicht leer")

        # Stufe 2c: neuer Platz über Koordinaten → Formular (ohne Besuch: „nicht besucht“, „Will ich hin“) → Änderungssatz mit „neu“
        offen("#/")
        if mobil:
            js("document.querySelector('#griff').click()")
            g.wait_for_timeout(400)
        saetze_vorher = open(LOG).read().count("\naenderungen ")
        g.click("#hierknopf")
        g.fill('[name="ort"]', "46.5, 8.0")
        g.click('[data-weg="text"]')
        g.wait_for_selector("#speichern")
        g.fill('input[name="name"]', "Neu im HA-Bestand")
        g.check('input[name="vorgemerkt"]')
        g.click("#speichern")
        for _ in range(150):  # automatischer Abgleich 5 s nach der Änderung
            if open(LOG).read().count("\naenderungen ") > saetze_vorher:
                break
            g.wait_for_timeout(200)
        neu = [x for x in [json.loads(z[12:]) for z in open(LOG).read().split("\n") if z.startswith("aenderungen ")][-1]["plaetze"] if x.get("neu")]
        muss(neu and neu[0]["platz"]["name"] == "Neu im HA-Bestand" and neu[0]["platz"]["besuche"] == [] and neu[0]["platz"]["vorgemerkt"] is True, neu)
        muss("Nicht besucht" in g.inner_text("#detail .d-meta") and "Will ich hin" in g.inner_text("#detail .d-meta"), g.inner_text("#detail .d-meta"))

        # Stufe 2e: Plätze dieses Geräts (lokaler Bestand, „vorher“) über die Import-Vorschau in den HA-Bestand
        lokal_mit_besuch = [p for p in vorher["plaetze"] if not p.get("geloescht")]  # seit 0.23 auch ohne Besuch
        saetze_vorher = open(LOG).read().count("\naenderungen ")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        js("document.querySelectorAll('#menue details[data-m]').forEach(x => x.open = true)")
        g.click("#m-ha-lokal")
        g.wait_for_selector("#import[open] #i-ok")
        muss(not g.is_visible("#i-ersetzen"), "„alles ersetzen“ im HA-Bestand")
        g.click("#i-ok")
        warte("/nächsten Abgleich/.test(document.querySelector('#import')?.textContent || '')")  # Abschlussmeldung (Schließen gibt es schon in der Vorschau)
        js("document.querySelector('#import [data-zu]').click()")
        for _ in range(150):
            if open(LOG).read().count("\naenderungen ") > saetze_vorher:
                break
            g.wait_for_timeout(200)
        neu = [x for x in [json.loads(z[12:]) for z in open(LOG).read().split("\n") if z.startswith("aenderungen ")][-1]["plaetze"] if x.get("neu")]
        muss(sorted(x["id"] for x in neu) == sorted(p["id"] for p in lokal_mit_besuch), (sorted(x["id"] for x in neu), sorted(p["id"] for p in lokal_mit_besuch)))

        # Import im HA-Bestand: Einträge mit Datum kommen mit Besuch nach HA, ohne Datum als „nicht besucht“
        pfad = f"{AUS}/ha-import.csv"
        open(pfad, "w").write("name,lat,lon,datum\nHA-Import mit Datum,47.2,11.1,2026-09-05\nHA-Import ohne Datum,47.3,11.2,\n")
        saetze_vorher = open(LOG).read().count("\naenderungen ")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open] #m-import")
        g.click("#m-import")
        g.set_input_files("#i-datei", pfad)
        g.wait_for_selector("#import #i-ok")
        t = g.inner_text("#import").replace("\n", " | ")
        muss("HA-Import mit Datum" in t and "HA-Import ohne Datum" in t and "Datum als Besuch" in t, t)
        g.click("#i-ok")
        warte("document.querySelector('#import h2')?.textContent === 'Importiert'")
        muss(not g.locator("#import #i-rueck").count() and "Home Assistant" in g.inner_text("#import"), g.inner_text("#import").replace("\n", " | "))
        js("document.querySelector('#import [data-zu]').click()")
        for _ in range(150):
            if open(LOG).read().count("\naenderungen ") > saetze_vorher:
                break
            g.wait_for_timeout(200)
        neu = [x for x in [json.loads(z[12:]) for z in open(LOG).read().split("\n") if z.startswith("aenderungen ")][-1]["plaetze"] if x.get("neu")]
        neu = {x["platz"]["name"]: x["platz"] for x in neu}
        muss(sorted(neu) == ["HA-Import mit Datum", "HA-Import ohne Datum"] and neu["HA-Import mit Datum"]["besuche"][0]["ankunft"].startswith("2026-09-05")
             and neu["HA-Import mit Datum"]["land"] == "AT" and neu["HA-Import ohne Datum"]["besuche"] == [], neu)

        # Entfernung vom Camper (nur mit HA): Gerät ~27 km entfernt, Camper steht am Platz
        js("document.querySelector('#filterknopf').click()")
        g.wait_for_selector("#filter[open]")
        # (der Bestand enthält hier auch schon übernommene Plätze dieses Geräts, Schritt 2e – daher gezielt auf „Am Weiher“ prüfen)
        # „Am Weiher“ ist der Platz des Campers und steht angeheftet oben: Treffer heißt dort „der Platz oben ist dabei“
        weiher = ("(/der Platz oben ist dabei/.test(document.querySelector('#liste .jahr.auswahl')?.textContent || '')"
                  " || [...document.querySelectorAll('#liste .platz:not(.jetzt)')].some(e => /Am Weiher/.test(e.textContent)))")
        muss(g.locator('#filter [data-gruppe="vorgemerkt"]').count() and g.locator('#filter [data-gruppe="unbesucht"]').count(), "Filter „will ich hin“/„nicht besucht“ im HA-Bestand")
        g.click('#filter [data-gruppe="km"][data-wert="10"]')
        warte(f"!{weiher}")
        g.click('#filter [data-gruppe="bezug"][data-wert="camper"]')
        warte(weiher)
        g.click('#filter [data-gruppe="bezug"][data-wert="geraet"]')
        g.click('#filter [data-gruppe="km"][data-wert="0"]')
        g.click("#filter .f-fuss [data-zu]")
        g.wait_for_timeout(400)
        bild("14-ha")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        muss("aus Home Assistant" in g.inner_text("#menue"), "Abschnitt fehlt")
        g.click('[data-bestand="lokal"]')
        warte("!document.documentElement.classList.contains('ha-bestand') && document.querySelector('#liste .platz')")
        muss(daten() == vorher, "lokale Daten verändert")
    schritt("Home Assistant: verbinden, nur lesen, zurück", ha_lesen)

    if motor == "chromium":
        def offline():
            warte("navigator.serviceWorker.controller")
            c.set_offline(True)
            g.reload()
            g.wait_for_selector("#liste .platz")
            g.click("#hierknopf")
            g.fill('[name="ort"]', "51.0, 9.0")
            g.click('[data-weg="text"]')
            g.wait_for_selector("#speichern")
            g.fill('input[name="name"]', "Offline angelegt")
            g.click("#speichern")
            g.wait_for_selector("#detail .d-kopf h1")
            c.set_offline(False)
            muss(any(x["name"] == "Offline angelegt" for x in daten()["plaetze"]), "fehlt")
        schritt("Ohne Netz starten und anlegen", offline)

        def zweites_fenster():
            h = c.new_page()
            h.goto(URL)
            h.wait_for_selector("#liste .platz")
            vorher = h.locator("#liste .platz").count()
            g.bring_to_front()
            js("import('./daten.js?v=36').then(m => m.quelle.anlegen({ lat: 52, lon: 10 }))")
            for _ in range(40):
                if h.locator("#liste .platz").count() == vorher + 1:
                    break
                h.wait_for_timeout(150)
            muss(h.locator("#liste .platz").count() == vorher + 1, "nicht nachgezogen")
            h.close()
        schritt("Zweites Fenster zieht nach", zweites_fenster)

    def sortieren_filtern():
        """Sortierung in beide Richtungen, Entfernung vom Gerät, ohne Notiz."""
        # Chromium: der Schritt davor legt einen Platz an der App vorbei an (direkt in der Datenbank) und lässt die Detailansicht offen
        offen("#/")
        g.reload()
        g.wait_for_selector("#liste .platz")
        # Namen der Treffer unter dem angehefteten Platz „Hier“; Trefferzahl aus dem Zähler (der zählt „Hier“ mit, wenn er passt)
        namen = lambda: js("[...document.querySelectorAll('#liste .platz:not(.jetzt) .name > span:first-child')].map(e => e.textContent)")
        treffer = lambda: int(re.match(r"\d+", js("document.querySelector('#zaehler').textContent")).group())
        alle = treffer()
        js("document.querySelector('#filterknopf').click()")
        g.wait_for_selector("#filter[open]")
        g.click('#filter [data-gruppe="km"][data-wert="250"]')
        g.click("#filter .f-fuss [data-zu]")
        g.select_option("#sortierung", "name")
        vor = namen()
        g.click("#sortrichtung")
        muss(namen() == vor[::-1] and len(vor) > 1, (vor, namen()))
        g.click("#sortrichtung")
        g.select_option("#sortierung", "zuletzt")
        js("document.querySelector('#filterknopf').click()")
        g.wait_for_selector("#filter[open]")
        g.click('#filter [data-gruppe="km"][data-wert="25"]')
        nah = treffer()
        muss(0 < nah < alle, (nah, alle))
        g.click('#filter [data-gruppe="km"][data-wert="0"]')
        g.click('#filter [data-gruppe="ohneNotiz"]')
        ohne = js("import('./daten.js?v=36').then(m => m.quelle.daten()).then(d => d.plaetze.filter(p => !(p.notiz || '').trim()).length)")
        muss(treffer() == ohne, (treffer(), ohne))
        g.click('#filter [data-gruppe="ohneNotiz"]')
        g.click("#filter .f-fuss [data-zu]")
        muss(treffer() == alle, "Filter nicht zurück")
    schritt("Sortieren in beide Richtungen, Entfernung, ohne Notiz", sortieren_filtern)

    def alles_loeschen():
        """Zwei Schritte: erst Übersicht mit Zahlen, dann nur mit eingetipptem LÖSCHEN; danach leer wie neu."""
        n = len([p for p in daten()["plaetze"] if not p.get("geloescht")])
        muss(n > 0, "nichts zum Löschen")
        if motor == "chromium":  # Merkeintrag unter den Offline-Karten: muss danach weg sein (neue Kacheln kommen gleich wieder dazu)
            js("caches.open('herbert-karte').then(c => c.put('https://tiles.openfreemap.org/merker', new Response('x')))")
        js("document.querySelector('[data-menue]').click()")
        g.wait_for_selector("#menue[open]")
        js("document.querySelectorAll('#menue details[data-m]').forEach(x => x.open = true)")
        g.click("#m-loeschen")
        g.wait_for_selector('#frage[open] [data-l="weiter"]')
        text = g.inner_text("#frage")
        muss(f"{n} Plätze" in text and "Home Assistant" in text, text[:200])
        bild("15-loeschen-1")
        g.click('#frage [data-l="nein"]')
        muss(len(daten()["plaetze"]) >= n, "Abbrechen hat gelöscht")
        js("document.querySelectorAll('#menue details[data-m]').forEach(x => x.open = true)")
        g.click("#m-loeschen")
        g.click('#frage [data-l="weiter"]')
        g.wait_for_selector("#l-wort")
        knopf = '#frage [data-l="loeschen"]'
        for falsch in ("", "loesch", "LÖSCHE", "ja"):
            g.fill("#l-wort", falsch)
            muss(g.is_disabled(knopf), f"Knopf aktiv bei „{falsch}“")
        g.fill("#l-wort", "löschen")
        muss(g.is_enabled(knopf), "Knopf bleibt aus")
        bild("15-loeschen-2")
        g.click(knopf)
        g.wait_for_selector(".willkommen")
        warte("localStorage.length === 0 || [...Array(localStorage.length).keys()].every(i => !localStorage.key(i).startsWith('herbert-ha'))")
        rest = js("import('./speicher.js?v=36').then(m => m.speicher.bestaende())")
        muss(not (rest["lokal"] or {}).get("plaetze") and not rest["ha"], rest)
        if motor == "chromium":
            muss(not js("caches.open('herbert-karte').then(c => c.match('https://tiles.openfreemap.org/merker')).then(Boolean)"), "Karten noch da")
    schritt("Alle Daten löschen (mit Bestätigung)", alles_loeschen)


    erlaubt = ("ERR_INTERNET_DISCONNECTED", "ERR_FAILED", "net::")
    schlimm = [m for m in meldungen if not any(e in m for e in erlaubt)]
    schritt("Keine Fehler in der Konsole", lambda: muss(not schlimm, " | ".join(schlimm[:4])))
    b.close()


def einzeln(geraet):
    # HA-Attrappe: zwei Plätze; Besuch mit Nächten aus Messung (naechte_auto) und einer Handkorrektur (naechte) → 2 Nächte, 1× geparkt
    subprocess.run(["sips", "-s", "format", "jpeg", os.path.join(HIER, "..", "icon-192.png"), "--out", f"{AUS}/ha-foto.jpg"], capture_output=True, check=True)
    json.dump({"bild": f"{AUS}/ha-foto.jpg", "stand": {"format": "frag-herbert", "fassung": 1, "quelle": "ha", "gelesen": "2026-11-28T12:00:00+01:00",
        "plaetze": [{"id": "2026-08-01T18:00", "angelegt": "2026-08-01T18:00:00+02:00", "name": "Am Weiher", "land": "DE", "lat": 47.9, "lon": 11.4, "art": "Natur", "gepflegt": True, "titelfoto": "ha_eins",
                     "besuche": [{"id": "2026-08-01T18:00", "ankunft": "2026-08-01T18:00:00+02:00", "abfahrt": "2026-08-04T10:00:00+02:00",
                                  "naechte": {"2026-08-03": "im"}, "naechte_auto": {"2026-08-01": "im", "2026-08-02": "aussen", "2026-08-03": "aussen"}}]},
                    {"id": "2026-09-10T12:00", "angelegt": "2026-09-10T12:00:00+02:00", "name": "Pass", "land": "AT", "lat": 47.2, "lon": 12.1, "besuche": [{"id": "2026-09-10T12:00", "ankunft": "2026-09-10T12:00:00+02:00", "abfahrt": "2026-09-10T15:00:00+02:00"}]}],
        "fotos": [{"id": "ha_eins", "platz": "2026-08-01T18:00", "aufnahme": "2026-08-02T09:00:00+02:00", "breite": 192, "hoehe": 192}],
        "kennung": "k1", "stand": 7, "art": "ganz", "entfernt": []},
      "camper": {"lat": 47.9001, "lon": 11.4001, "zeit": "2026-11-28T11:00:00+01:00"},
      # Fahrtenbuch: Pass → Am Weiher mit gemessener Route, davor eine ältere Fahrt ohne Route (nur Start und Ziel)
      "fahrtenbuch": {"fahrten": [
          {"start": "2026-09-10T15:00:00+02:00", "ende": "2026-09-10T17:30:00+02:00", "laufend": False, "von": "Pass", "nach": "Wolfratshausen", "km": 97.3, "min": 150,
           "wh": 820, "start_pos": [47.2, 12.1], "ziel_pos": [47.9, 11.4], "gemessen_km": 121.4,
           "punkte": [["2026-09-10T13:20:00+00:00", 47.4, 11.9, 88], ["2026-09-10T14:00:00+00:00", 47.7, 11.6, 104]]},
          {"start": "2026-08-01T10:00:00+02:00", "ende": "2026-08-01T12:00:00+02:00", "laufend": False, "von": "Zuhause", "nach": "Pass", "km": 40.2, "min": 120,
           "start_pos": [47.5, 11.0], "ziel_pos": [47.2, 12.1], "gemessen_km": 40.2, "punkte": []}]},
      "steckbrief": {"2026-08-01T18:00": {"naechte": 2, "tmin": -2.3, "tmin_summe": -1.0, "verbrauch_tage": 2, "verbrauch_wh": 700,
                                          "solar": {"ausbeute": 64, "stufe": "mittel", "messungen": 3, "jahreszeiten": {"Sommer": {"t": 3, "wh": 812}}}}},
      "aenderungen": {"format": "frag-herbert", "fassung": 1, "quelle": "ha", "gelesen": "2026-11-28T12:05:00+01:00", "kennung": "k1", "stand": 9, "art": "aenderungen",
        "plaetze": [{"id": "2026-08-01T18:00", "angelegt": "2026-08-01T18:00:00+02:00", "name": "Am Weiher (neu)", "land": "DE", "lat": 47.9, "lon": 11.4, "art": "Natur", "gepflegt": True, "titelfoto": "ha_eins",
                     "zeiten": {"name": "2026-11-28T12:00:00+01:00"},
                     "besuche": [{"id": "2026-08-01T18:00", "ankunft": "2026-08-01T18:00:00+02:00", "abfahrt": "2026-08-04T10:00:00+02:00",
                                  "naechte": {"2026-08-03": "im"}, "naechte_auto": {"2026-08-01": "im", "2026-08-02": "aussen", "2026-08-03": "aussen"}}]}],
        "fotos": [{"id": "ha_eins", "platz": "2026-08-01T18:00", "aufnahme": "2026-08-02T09:00:00+02:00", "breite": 192, "hoehe": 192}],
        "entfernt": [{"id": "2026-09-10T12:00", "zeit": "2026-11-28T12:04:00+01:00"}]}},
        open(f"{AUS}/ha-attrappe.json", "w"))
    srv = subprocess.Popen([sys.executable, os.path.join(HIER, "server.py"), str(PORT)], stdout=subprocess.DEVNULL,
                           env={**os.environ, "HERBERT_HA_ATTRAPPE": f"{AUS}/ha-attrappe.json"})
    time.sleep(1)
    try:
        with sync_playwright() as p:
            ip, px = p.devices["iPhone 15 Pro Max"], p.devices["Pixel 7"]
            px = {k: v for k, v in px.items() if k != "default_browser_type"}
            motor, opt = {"iphone": ("webkit", ip), "android": ("chromium", px), "mac": ("webkit", {"viewport": {"width": 1440, "height": 900}}),
                          "chrome": ("chromium", {"viewport": {"width": 1280, "height": 800}})}[geraet]
            lauf(p, geraet, motor, opt)
    finally:
        srv.terminate()
    print(f"{sum(alle)} von {len(alle)} ok")
    return all(alle)


def gemeinsam(auftraege, gleichzeitig):
    """Startet jeden Auftrag (name, befehl, umgebung) als eigenen Prozess, reicht die Ausgabe zeilenweise durch, zählt zusammen."""
    import threading
    sperre, zahlen, codes = threading.Lock(), {}, {}

    def lies(name, pr):
        for z in pr.stdout:
            z = z.rstrip("\n")
            if m := re.fullmatch(r"(\d+) von (\d+) ok.*", z):
                zahlen[name] = (int(m[1]), int(m[2]))
            with sperre:
                print(z if f"[{name}]" in z else f"[{name}] {z}", flush=True)
        codes[name] = pr.wait()

    faeden = []
    for name, befehl, umgebung in auftraege:
        pr = subprocess.Popen(befehl, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env={**os.environ, **umgebung})
        f = threading.Thread(target=lies, args=(name, pr))
        f.start()
        faeden.append(f)
        if not gleichzeitig:
            f.join()
    for f in faeden:
        f.join()
    for name, *_ in auftraege:
        ok, n = zahlen.get(name, (0, 0))
        print(f"{'OK  ' if codes[name] == 0 else 'FEHL'} {name}: {ok} von {n}" + ("" if n else " (abgebrochen)"))
    gesamt = [sum(zahlen.get(a[0], (0, 0))[i] for a in auftraege) for i in (0, 1)]
    print(f"{gesamt[0]} von {gesamt[1]} ok")
    return all(c == 0 for c in codes.values())


argumente = sys.argv[2:]
if argumente and argumente[0] in GERAETE:
    sys.exit(0 if einzeln(argumente[0]) else 1)
if subprocess.run([sys.executable, os.path.join(HIER, "pruefen.py")]).returncode:
    sys.exit("pruefen.py meldet Fehler – Test abgebrochen")
geraete = ["iphone"] if "--schnell" in argumente else list(GERAETE)
# je Gerät eigener Unterordner, Port und HA-Attrappe: gleichzeitige Läufe zählen sonst fremde Sätze im Protokoll mit
auftraege = [(g, [sys.executable, os.path.abspath(__file__), os.path.join(AUS, g), g], {"HERBERT_TEST_PORT": str(8801 + i)})
             for i, g in enumerate(geraete)]
if "--seit" in argumente:
    auftraege.append(("übergang", [sys.executable, os.path.join(HIER, "uebergang.py"), argumente[argumente.index("--seit") + 1],
                                   os.path.join(AUS, "uebergang")], {}))
print(("Schnell: " if "--schnell" in argumente else "Voll: ") + ", ".join(a[0] for a in auftraege), flush=True)
sys.exit(0 if gemeinsam(auftraege, "--nacheinander" not in argumente) else 1)

#!/usr/bin/env python3
"""Ländergrenzen für laender.js erzeugen: laender.py <ne_10m_admin_0_countries.geojson> <ausgabe.json>

Quelle: Natural Earth, Admin 0 – Countries 1:10m (gemeinfrei), https://www.naturalearthdata.com/
Vereinfacht mit Douglas-Peucker, je Abschnitt verschieden genau: Landgrenzen (Punkte, die sich zwei Länder teilen) in Europa auf
GRENZE_EUROPA, sonst auf GRENZE; Küsten auf KUESTE – liegt ein Platz am Ufer knapp außerhalb, nimmt laender.js das nächste Land.
Auf 0,001° gerundet, je Ring als Differenzen ganzer Zahlen: { "XX": [[x0, y0, dx1, dy1, …], …], … } mit x = Länge · 1000,
y = Breite · 1000. Nur Länder mit ISO-Code aus zwei Buchstaben, ohne Antarktis und ohne kleine Inseln (Kleinstaaten bleiben).
"""
import json
import re
import sys
from collections import defaultdict

Q = 1000
GRENZE_EUROPA, GRENZE, KUESTE = 0.004, 0.05, 0.08  # Grad (0,004° ≈ 400 m)
KLEIN = 0.01  # Grad²: Inseln mit kleinerem Umriss fallen weg (etwa 10 × 10 km), das größte Stück eines Landes bleibt immer
EUROPA = (-32, 26, 46, 72)  # West, Süd, Ost, Nord: Europa samt Kanaren, Island, Türkei, Maghreb


def in_europa(x, y):
    return EUROPA[0] <= x <= EUROPA[2] and EUROPA[1] <= y <= EUROPA[3]


def dp(punkte, tol):
    """Douglas-Peucker ohne Rekursion; erster und letzter Punkt bleiben."""
    if len(punkte) < 3:
        return punkte
    behalten = [False] * len(punkte)
    behalten[0] = behalten[-1] = True
    stapel = [(0, len(punkte) - 1)]
    while stapel:
        a, b = stapel.pop()
        (x1, y1), (x2, y2) = punkte[a], punkte[b]
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            x, y = punkte[i]
            t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / l2))
            d = (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2
            if d > best:
                best, bi = d, i
        if bi > 0 and best > tol * tol:
            behalten[bi] = True
            stapel += [(a, bi), (bi, b)]
    return [p for p, k in zip(punkte, behalten) if k]


def vereinfachen(ring, geteilt):
    """Ring in Abschnitte Grenze/Küste teilen und jeden mit seiner Toleranz vereinfachen; Wechselpunkte bleiben."""
    art = [((round(x, 6), round(y, 6)) in geteilt) for x, y in ring]
    aus, start = [], 0
    for i in range(1, len(ring) + 1):
        if i == len(ring) or art[i] != art[start]:
            stueck = ring[start:min(i + 1, len(ring))]  # bis einschließlich Wechselpunkt
            x, y = stueck[0]
            tol = (GRENZE_EUROPA if in_europa(x, y) else GRENZE) if art[start] else KUESTE
            v = dp(stueck, tol)
            aus += v[1:] if aus and aus[-1] == v[0] else v
            start = i
    return aus


def main():
    quelle, ziel = sys.argv[1], sys.argv[2]
    laender = []
    for f in json.load(open(quelle, encoding="utf-8"))["features"]:
        e = f["properties"]
        code = next((c for c in (e.get("ISO_A2_EH"), e.get("ISO_A2")) if c and re.fullmatch(r"[A-Z]{2}", c)), None)
        if not code or code == "AQ":  # Antarktis: kein Ziel für Stellplätze
            continue
        g = f["geometry"]
        ringe = [r for poly in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]) for r in poly]
        laender.append((code, ringe))
    # Grenzpunkte: kommen in mindestens zwei Ländern vor (Natural Earth teilt die Punkte an gemeinsamen Grenzen)
    wer = defaultdict(set)
    for code, ringe in laender:
        for r in ringe:
            for x, y in r:
                wer[(round(x, 6), round(y, 6))].add(code)
    geteilt = {p for p, c in wer.items() if len(c) > 1}
    aus = {}
    flaeche = lambda r: (max(x for x, _ in r) - min(x for x, _ in r)) * (max(y for _, y in r) - min(y for _, y in r))
    for code, ringe in laender:
        groesstes = max(ringe, key=flaeche)
        for ring in ringe:  # Außenring und Löcher: der Test „gerade/ungerade“ in laender.js wertet beide richtig aus
            if ring is not groesstes and flaeche(ring) < KLEIN:
                continue  # kleine Inseln: dort hilft die Suche nach dem nächsten Land in laender.js
            q = []
            for x, y in vereinfachen([(x, y) for x, y in ring], geteilt) if ring is not groesstes or flaeche(ring) > KLEIN else ring:
                p = (round(x * Q), round(y * Q))
                if not q or q[-1] != p:
                    q.append(p)
            if len(q) < 4:
                continue
            flach, vx, vy = [], 0, 0
            for x, y in q:
                flach += [x - vx, y - vy]
                vx, vy = x, y
            aus.setdefault(code, []).append(flach)
    json.dump(aus, open(ziel, "w"), separators=(",", ":"), sort_keys=True)
    print(f"{len(aus)} Länder, {sum(len(r) for v in aus.values() for r in v) // 2} Punkte, {len(geteilt)} Grenzpunkte")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Builds the street data served with the app, from an OpenStreetMap extract (.osm.pbf).

Keeps only what a walker can use (same filter as the app's live Overpass query), cut in
tiles of 0.04° lat x 0.06° lon (~4.4 km), one gzipped JSON per tile:
  {"v":1, "h":[highway types], "n":[names], "w":[[id, h, n, width, node_id_deltas, coord_deltas]]}
coords are integers in 1e-5 degrees (~1 m), lon/lat interleaved, delta-encoded inside each way.
Also writes stations.json.gz and manifest.json (date, tiles and their sizes).

No personal data here: this is public map data only.
"""
import collections, gzip, json, math, os, sys, time
import osmium

ROADS = set('primary primary_link secondary secondary_link tertiary tertiary_link unclassified residential living_street pedestrian road service'.split())
PATHS = set('footway path steps track cycleway bridleway'.split())
BAD_SERVICE = {'parking_aisle', 'driveway', 'drive-through', 'emergency_access'}
TL, TO = 0.04, 0.06
Q = 1e5


# Keep the polygons on the build server. Only indices of interior segments
# are shipped, as an optional extra field in the existing tile format.
def polygon(outer, holes):
    xs, ys = zip(*outer)
    return (min(xs), min(ys), max(xs), max(ys)), outer, holes


def inside_ring(x, y, ring):
    odd = False
    a, b = ring[-1]
    for c, d in ring:
        if (b > y) != (d > y) and x < a + (c-a)*(y-b)/(d-b):
            odd = not odd
        a, b = c, d
    return odd


def contains(shape, x, y):
    (l, b, r, t), outer, holes = shape
    return (l < x < r and b < y < t and inside_ring(x, y, outer)
            and not any(inside_ring(x, y, h) for h in holes))


class Areas(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.towns = []
        self.sites = []

    def area(self, a):
        tags = a.tags
        code = tags.get('ref:INSEE', '')
        town = (tags.get('admin_level') == '8' and len(code) == 5
                and (code[:2] in ('92','93','94') or code == '78646'))
        if not town and tags.get('landuse') != 'cemetery' and tags.get('amenity') != 'grave_yard':
            return
        def coords(ring):
            return [(n.lon, n.lat) for n in ring]
        for outer in a.outer_rings():
            shape = polygon(coords(outer), [coords(h) for h in a.inner_rings(outer)])
            if town:
                self.towns.append((code, shape))
            else:
                self.sites.append((tags.get('name',''), shape))

    def index(self):
        sites = collections.defaultdict(list)
        counts = collections.Counter()
        for name, shape in self.sites:
            (l,b,r,t), ring, _ = shape
            # Find a point internal to the site, even when concave.
            p = next(((x,y) for x,y in [((l+r)/2,(b+t)/2)] +
                      [(.99*x+.005*(l+r),.99*y+.005*(b+t)) for x,y in ring]
                      if contains(shape,x,y)), None)
            if not p:
                continue
            code = next((c for c, town in self.towns if contains(town,*p)), None)
            if not code:
                continue
            counts[code] += 1
            for i in range(math.floor(l*100), math.floor(r*100)+1):
                for j in range(math.floor(b*100), math.floor(t*100)+1):
                    sites[i,j].append((code,shape))
        print('Cemetery polygons:',len(self.towns),'town polygons',sum(counts.values()),'sites',dict(counts),flush=True)
        return sites


def interior(sites, pts, hw, name, totals):
    if hw not in PATHS and hw not in {'service','pedestrian','living_street','road'}:
        return []
    result = []
    for i, ((_,x,y),(_,u,v)) in enumerate(zip(pts,pts[1:])):
        for code, shape in sites.get((math.floor((x+u)*50),math.floor((y+v)*50)), ()):
            if not all(contains(shape,x+(u-x)*f,y+(v-y)*f) for f in (.1,.5,.9)):
                continue
            if code == '94073' and ('circulaire' in name.lower() or 'pourtour' in name.lower()):
                continue
            result.append(i)
            metres = math.hypot((u-x)*73300,(v-y)*111200)
            totals[code, 'paths' if hw in PATHS else 'roads'] += metres
            if code == '94073':
                totals['Thiais', hw+' '+name] += metres
            break
    return result


class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.tiles = collections.defaultdict(list)
        self.stations = []
        self.nways = 0

    def node(self, n):
        t = n.tags
        r = t.get('railway')
        name = t.get('name')
        if not name or r not in ('station', 'halt', 'tram_stop'):
            return
        st = t.get('station')
        kind = 'tram' if r == 'tram_stop' or st == 'light_rail' else 'métro' if st == 'subway' else 'train / RER'
        self.stations.append([name, round(n.location.lon, 5), round(n.location.lat, 5), kind])

    def way(self, w):
        t = w.tags
        hw = t.get('highway')
        if hw not in ROADS and hw not in PATHS:
            return
        if t.get('access') in ('private', 'no') or t.get('foot') in ('no', 'private'):
            return
        if t.get('service') in BAD_SERVICE or t.get('footway') in ('sidewalk', 'crossing') or t.get('area') == 'yes':
            return
        try:
            pts = [(n.ref, n.lon, n.lat) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(pts) < 2:
            return
        rec = (w.id, hw, t.get('name', ''), t.get('width', ''), pts)
        for k in {(math.floor(lon / TO), math.floor(lat / TL)) for _, lon, lat in pts}:
            self.tiles[k].append(rec)
        self.nways += 1


def encode(recs, sites, totals, seen):
    hs, ns, hi, ni, out = [], [], {}, {}, []
    for wid, hw, name, width, pts in recs:
        if hw not in hi: hi[hw] = len(hs); hs.append(hw)
        if name and name not in ni: ni[name] = len(ns); ns.append(name)
        ids, cs, pid, px, py = [], [], 0, 0, 0
        for ref, lon, lat in pts:
            x, y = round(lon * Q), round(lat * Q)
            ids.append(ref - pid); cs.append(x - px); cs.append(y - py)
            pid, px, py = ref, x, y
        row = [wid, hi[hw], ni[name] if name else -1, width, ids, cs]
        if hw != 'service' or name:
            indices = interior(sites, pts, hw, name, totals if wid not in seen else collections.Counter())
            if indices:
                seen.add(wid)
                row.append(indices)
        out.append(row)
    return {'v': 1, 'h': hs, 'n': ns, 'w': out}


def main(pbf, outdir):
    t0 = time.time()
    areas = Areas()
    areas.apply_file(pbf, locations=True, idx='flex_mem')
    sites = areas.index()
    h = H()
    h.apply_file(pbf, locations=True, idx='flex_mem')
    os.makedirs(os.path.join(outdir, 't'), exist_ok=True)
    tiles, total = {}, 0
    totals = collections.Counter()
    seen = set()
    for (x, y), recs in h.tiles.items():
        data = gzip.compress(json.dumps(encode(recs, sites, totals, seen), ensure_ascii=False, separators=(',', ':')).encode(), 9)
        key = f'{x}_{y}'
        with open(os.path.join(outdir, 't', key + '.json.gz'), 'wb') as f:
            f.write(data)
        tiles[key] = len(data); total += len(data)
    print('Cemetery metres:', [(k,round(v)) for k,v in totals.items() if k[0] in ('94041','94073','94028','78646','Thiais')])
    st = gzip.compress(json.dumps(h.stations, ensure_ascii=False, separators=(',', ':')).encode(), 9)
    with open(os.path.join(outdir, 'stations.json.gz'), 'wb') as f:
        f.write(st)
    manifest = {'v': 1, 'date': time.strftime('%Y-%m-%d'), 'tileLat': TL, 'tileLon': TO,
                'tiles': tiles, 'bytes': total + len(st), 'ways': h.nways, 'stations': len(h.stations)}
    with open(os.path.join(outdir, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, separators=(',', ':'))
    print(f'{h.nways} ways, {len(tiles)} tiles, {len(h.stations)} stations, {(total + len(st)) / 1e6:.1f} MB, {time.time() - t0:.0f}s')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])


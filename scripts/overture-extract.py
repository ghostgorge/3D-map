#!/usr/bin/env python3
"""
从 Overture Maps（AWS S3 上的 GeoParquet）抽取一个区县的数据，写成 Overpass 风格的 JSON，
供 scripts/build-city.js 使用（--source overture 时自动调用）。Overpass 不可用时的备用数据源。

Overture 的水系、用地、路网、行政区来自 OpenStreetMap（ODbL），POI 来自 Meta / Microsoft 等（CDLA）。
文件按空间排序、每个 row group 带 bbox 统计，所以只用 HTTP Range 读取与目标区县相交的部分，
一个区县通常下载几十到几百 MB，而不是整个 150 GB 的数据集。

  python3 scripts/overture-extract.py --name 西湖区 --parent 杭州市 --out cities/xihu/.cache

输出（与 build-city.js 的 Overpass 缓存同名同格式）：
  osm-boundary.json   行政区边界（relation + outer/inner 成员）
  osm-parents.json    上级行政区名称（admin_level 4 省 / 5 市）
  osm-features.json   水系、用地、道路、POI、变电站、街道名（way / relation / node，标签换成 OSM 写法）

依赖：pip install pyarrow requests
"""
import argparse
import io
import json
import os
import re
import struct
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import pyarrow.parquet as pq
import requests

BUCKET = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com"
S = requests.Session()
S.headers["user-agent"] = "3d-city-platform/overture-extract"
STATS = {"bytes": 0, "requests": 0}


def log(*a):
    print("·", *a, flush=True)


# ---------------------------------------------------------------- 远程文件
class RangeFile(io.RawIOBase):
    """只读、按需 Range 请求的远程文件（带块缓存），交给 pyarrow 当普通文件读"""

    def __init__(self, url, size, block=1 << 20):
        self.url, self.size, self.block, self.pos, self.cache = url, size, block, 0, {}

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def _get(self, a, b):
        last = None
        for t in range(5):
            try:
                r = S.get(self.url, headers={"Range": f"bytes={a}-{b - 1}"}, timeout=180)
                r.raise_for_status()
                STATS["bytes"] += len(r.content)
                STATS["requests"] += 1
                return r.content
            except Exception as e:  # noqa: BLE001 网络抖动重试
                last = e
                time.sleep(2 * (t + 1))
        raise last

    def read(self, n=-1):
        if n is None or n < 0:
            n = self.size - self.pos
        n = min(n, self.size - self.pos)
        if n <= 0:
            return b""
        if n > 4 * self.block:  # 大块（列数据）直接读，不进缓存
            d = self._get(self.pos, self.pos + n)
            self.pos += n
            return d
        out, p, end = bytearray(), self.pos, self.pos + n
        while p < end:
            bi = p // self.block
            if bi not in self.cache:
                a = bi * self.block
                self.cache[bi] = self._get(a, min(self.size, a + self.block))
            blk = self.cache[bi]
            o = p - bi * self.block
            take = min(end - p, len(blk) - o)
            out += blk[o : o + take]
            p += take
        self.pos = end
        return bytes(out)

    def readinto(self, b):
        d = self.read(len(b))
        b[: len(d)] = d
        return len(d)


def list_keys(prefix):
    keys, token = [], None
    while True:
        params = {"list-type": "2", "prefix": prefix}
        if token:
            params["continuation-token"] = token
        s = S.get(BUCKET + "/", params=params, timeout=60).text
        keys += [(k, int(z)) for k, z in re.findall(r"<Key>([^<]+)</Key>.*?<Size>(\d+)</Size>", s, re.S) if k.endswith(".parquet")]
        m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", s)
        if not m:
            return keys
        token = m.group(1)


def latest_release():
    s = S.get(BUCKET + "/", params={"list-type": "2", "prefix": "release/", "delimiter": "/"}, timeout=60).text
    rel = sorted(re.findall(r"<Prefix>release/([^<]+)/</Prefix>", s))
    return rel[-1]


def rg_bbox(md, i):
    rg = md.row_group(i)
    v = {}
    for c in range(rg.num_columns):
        col = rg.column(c)
        if col.path_in_schema.startswith("bbox.") and col.statistics and col.statistics.has_min_max:
            k = col.path_in_schema[5:]
            v[k] = (col.statistics.min, col.statistics.max)
    return v


def read_bbox(release, theme, typ, box, columns, where=None):
    """读取 bbox 与 box=(xmin,ymin,xmax,ymax) 相交的行（只取 columns）"""
    files = open_files(release, theme, typ)
    jobs = []
    for pf in files:
        md = pf.metadata
        for i in range(md.num_row_groups):
            b = rg_bbox(md, i)
            if not b:
                continue
            if b["xmin"][0] > box[2] or b["xmax"][1] < box[0] or b["ymin"][0] > box[3] or b["ymax"][1] < box[1]:
                continue
            jobs.append((pf, i))
    log(f"  {theme}/{typ}：{len(files)} 个文件，相交的 row group {len(jobs)} 个")

    def rd(job):
        pf, i = job
        # 每个任务用独立的文件对象，避免多线程共享读指针
        return pq.ParquetFile(RangeFile(pf._rf_url, pf._rf_size, block=1 << 16)).read_row_group(i, columns=columns).to_pylist()

    rows = []
    with ThreadPoolExecutor(6) as ex:
        for part in ex.map(rd, jobs):
            for r in part:
                bb = r["bbox"]
                if bb["xmin"] > box[2] or bb["xmax"] < box[0] or bb["ymin"] > box[3] or bb["ymax"] < box[1]:
                    continue
                if where and not where(r):
                    continue
                rows.append(r)
    return rows


def open_files(release, theme, typ):
    # pyarrow 的 ParquetFile 不暴露底层文件，顺手记下 url / size，并发读取时每个任务各开一个
    files = list_keys(f"release/{release}/theme={theme}/type={typ}/")

    def op(kz):
        k, z = kz
        pf = pq.ParquetFile(RangeFile(f"{BUCKET}/{k}", z, block=1 << 16))
        pf._rf_url, pf._rf_size = f"{BUCKET}/{k}", z
        return pf

    with ThreadPoolExecutor(8) as ex:
        return list(ex.map(op, files))


# ---------------------------------------------------------------- WKB
def parse_wkb(b):
    """最小 WKB 解析：Point / LineString / Polygon / Multi*，返回 (类型, 坐标)"""

    def rd(o):
        le = b[o] == 1
        e = "<" if le else ">"
        t = struct.unpack_from(e + "I", b, o + 1)[0] % 1000
        o += 5

        def pts(o):
            n = struct.unpack_from(e + "I", b, o)[0]
            o += 4
            v = struct.unpack_from(e + f"{2 * n}d", b, o)
            return [[v[2 * k], v[2 * k + 1]] for k in range(n)], o + 16 * n

        if t == 1:
            x, y = struct.unpack_from(e + "2d", b, o)
            return ("Point", [x, y]), o + 16
        if t == 2:
            p, o = pts(o)
            return ("LineString", p), o
        if t == 3:
            n = struct.unpack_from(e + "I", b, o)[0]
            o += 4
            rings = []
            for _ in range(n):
                p, o = pts(o)
                rings.append(p)
            return ("Polygon", rings), o
        if t in (4, 5, 6):
            n = struct.unpack_from(e + "I", b, o)[0]
            o += 4
            parts = []
            for _ in range(n):
                g, o = rd(o)
                parts.append(g[1])
            return ({4: "MultiPoint", 5: "MultiLineString", 6: "MultiPolygon"}[t], parts), o
        raise ValueError(f"不支持的 WKB 类型 {t}")

    return rd(0)[0]


# ---------------------------------------------------------------- 转成 Overpass 风格
class Out:
    def __init__(self):
        self.els, self.n = [], 1

    def _id(self):
        self.n += 1
        return self.n

    @staticmethod
    def geo(pts):
        return [{"lon": round(x, 7), "lat": round(y, 7)} for x, y in pts]

    def add(self, tags, geom):
        tags = {k: v for k, v in tags.items() if v not in (None, "")}
        kind, c = geom
        if kind == "Point":
            self.els.append({"type": "node", "id": self._id(), "tags": tags, "lon": c[0], "lat": c[1]})
        elif kind == "LineString":
            self.els.append({"type": "way", "id": self._id(), "tags": tags, "geometry": self.geo(c)})
        elif kind == "MultiLineString":
            for l in c:
                self.add(tags, ("LineString", l))
        elif kind in ("Polygon", "MultiPolygon"):
            polys = [c] if kind == "Polygon" else c
            if len(polys) == 1 and len(polys[0]) == 1:
                self.els.append({"type": "way", "id": self._id(), "tags": tags, "geometry": self.geo(polys[0][0])})
            else:
                members = []
                for rings in polys:
                    for k, r in enumerate(rings):
                        members.append({"type": "way", "ref": self._id(), "role": "outer" if k == 0 else "inner", "geometry": self.geo(r)})
                self.els.append({"type": "relation", "id": self._id(), "tags": {"type": "multipolygon", **tags}, "members": members})
        elif kind == "MultiPoint":
            for p in c:
                self.add(tags, ("Point", p))


WATER = {"lake": "natural", "reservoir": "landuse", "pond": "natural", "basin": "natural", "lagoon": "natural", "oxbow": "natural", "water": "natural", "river": "river", "canal": "canal", "moat": "natural"}
LANDUSE = {"residential": "residential", "commercial": "commercial", "retail": "retail", "industrial": "industrial"}
ROADS = {"motorway", "trunk", "primary", "secondary", "tertiary"}
# Overture 的 POI 分类 → OSM 标签（只取平台地标用得到的几类）
PLACE = {
    "tourist_attraction": {"tourism": "attraction"},
    "landmark_and_historical_building": {"tourism": "attraction", "historic": "building"},
    "monument": {"historic": "monument"},
    "museum": {"tourism": "museum"},
    "history_museum": {"tourism": "museum"},
    "art_museum": {"tourism": "museum"},
    "temple": {"historic": "temple"},
    "buddhist_temple": {"historic": "temple"},
    "buddhist_place_of_worship": {"historic": "temple"},
    "religious_organization": {"historic": "temple"},
    "science_museum": {"tourism": "museum"},
    "scenic_point": {"tourism": "attraction"},
    "nature_reserve": {"leisure": "park"},
    "amusement_park": {"tourism": "theme_park"},
    "zoo": {"tourism": "zoo"},
    "park": {"leisure": "park"},
    "national_park": {"leisure": "park"},
    "college_university": {"amenity": "university"},
    "hospital": {"amenity": "hospital"},
    "town_hall": {"amenity": "townhall"},
    "government_building": {"amenity": "townhall"},
    "city_hall": {"amenity": "townhall"},
    "shopping_mall": {"shop": "mall"},
    "train_station": {"railway": "station"},
    "railway_station": {"railway": "station"},
    "bus_station": {"amenity": "bus_station"},
}


# 子建筑、出入口、分店、地铁站这类 POI 不当地标
BAD_POI = re.compile(r"(宿舍|幢|号楼|停车|出入口|[东南西北]门|分店|分行|店$|地铁|Metro|[（(][^）)]*[门店][）)])")


def clean_cn(n):
    """中文 POI 名去掉夹带的英文：「浙江工业大学 Zhejiang University of Technology」→「浙江工业大学」，
    「TAC Tea Club（China National Tea Museum/中國茶葉博物館）」→「中國茶葉博物館」"""
    m = re.search(r"[（(]([^）)]*)[）)]", n)
    outside = re.sub(r"[（(][^）)]*[）)]", "", n)
    if m and not re.search(r"[\u4e00-\u9fff]", outside):
        n = m.group(1)
    n = re.sub(r"[A-Za-z][A-Za-z0-9 .,'&/-]*[A-Za-z.]", "", n)
    n = re.sub(r"[（(]\s*[）)]", "", n)
    n = re.sub(r"(?<=[\u4e00-\u9fff])\s*-\s*(?=[\u4e00-\u9fff])", "", n)
    return re.sub(r"\s*[-/·]\s*$", "", re.sub(r"^\s*[-/·]\s*", "", re.sub(r"\s+", " ", n))).strip(" -/").strip()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", required=True, help="行政区名称，如 西湖区")
    ap.add_argument("--parent", help="上级行政区（同名消歧），如 杭州市")
    ap.add_argument("--country", default="CN")
    ap.add_argument("--release", help="Overture 版本，默认最新")
    ap.add_argument("--out", required=True, help="输出目录（build-city.js 的 .cache）")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rel = a.release or latest_release()
    log(f"Overture 版本 {rel}")
    t0 = time.time()

    # ---------- 1. 行政区边界 ----------
    log(f"查找行政区「{a.name}」…")
    files = open_files(rel, "divisions", "division_area")
    cands = []

    def scan(pf):
        out = []
        md = pf.metadata
        ci = [i for i in range(md.num_columns) if md.schema.column(i).path == "country"][0]
        for i in range(md.num_row_groups):
            st = md.row_group(i).column(ci).statistics
            if st and st.has_min_max and not (st.min <= a.country <= st.max):
                continue
            t = pq.ParquetFile(RangeFile(pf._rf_url, pf._rf_size, block=1 << 16)).read_row_group(i, columns=["id", "country", "subtype", "names", "division_id", "bbox"]).to_pylist()
            out += [(pf, i, r) for r in t if r["country"] == a.country and (r["names"] or {}).get("primary") == a.name]
        return out

    with ThreadPoolExecutor(8) as ex:
        for part in ex.map(scan, files):
            cands += part
    if not cands:
        sys.exit(f"✗ Overture 里没有找到 {a.country} 的「{a.name}」")
    # 同名多个时：用上级名称消歧（division 表的 hierarchies 里有上级名称）
    parents = {}
    div_rows = []
    div_ids = {r["division_id"] for _, _, r in cands}
    dfiles = open_files(rel, "divisions", "division")
    for pf in dfiles:
        md = pf.metadata
        for i in range(md.num_row_groups):
            b = rg_bbox(md, i)
            if not any(not (b["xmin"][0] > r["bbox"]["xmax"] or b["xmax"][1] < r["bbox"]["xmin"] or b["ymin"][0] > r["bbox"]["ymax"] or b["ymax"][1] < r["bbox"]["ymin"]) for _, _, r in cands):
                continue
            t = pq.ParquetFile(RangeFile(pf._rf_url, pf._rf_size, block=1 << 16)).read_row_group(i, columns=["id", "subtype", "names", "hierarchies", "bbox"]).to_pylist()
            div_rows += [r for r in t if r["id"] in div_ids]
    for r in div_rows:
        names = [h.get("name") for hs in (r.get("hierarchies") or []) for h in hs]
        parents[r["id"]] = names
    if a.parent:
        hit = [c for c in cands if a.parent in parents.get(c[2]["division_id"], [])]
        cands = hit or cands
    cands.sort(key=lambda c: {"county": 0, "localadmin": 1}.get(c[2]["subtype"], 2))
    pf, i, row = cands[0]
    full = pq.ParquetFile(RangeFile(pf._rf_url, pf._rf_size)).read_row_group(i, columns=["id", "geometry"]).to_pylist()
    geom = parse_wkb(next(r["geometry"] for r in full if r["id"] == row["id"]))
    hier = parents.get(row["division_id"], [])
    log(f"  找到：{a.name}（{row['subtype']}），上级：{' / '.join(hier[:-1]) or '未知'}")

    bo = Out()
    polys = [geom[1]] if geom[0] == "Polygon" else geom[1]
    members = []
    for rings in polys:
        for k, r in enumerate(rings):
            members.append({"type": "way", "ref": bo._id(), "role": "outer" if k == 0 else "inner", "geometry": Out.geo(r)})
    bb = row["bbox"]
    boundary = {"elements": [{"type": "relation", "id": 1, "tags": {"boundary": "administrative", "admin_level": "6", "name": a.name, "source": "Overture Maps divisions"}, "members": members}]}
    json.dump(boundary, open(os.path.join(a.out, "osm-boundary.json"), "w"), ensure_ascii=False)
    # 上级名称：hierarchies 自上而下（国家 → 省 → 市 → 区县）
    par = [h for h in hier if h != a.name]
    pe = []
    if len(par) >= 2:
        pe.append({"type": "relation", "id": 2, "tags": {"admin_level": "4", "name": par[1]}})
    if len(par) >= 3:
        pe.append({"type": "relation", "id": 3, "tags": {"admin_level": "5", "name": par[2]}})
    json.dump({"elements": pe}, open(os.path.join(a.out, "osm-parents.json"), "w"), ensure_ascii=False)

    # ---------- 2. 要素 ----------
    pad = 0.01
    box = (bb["xmin"] - pad, bb["ymin"] - pad, bb["xmax"] + pad, bb["ymax"] + pad)
    out = Out()
    name = lambda r: (r.get("names") or {}).get("primary")  # noqa: E731

    log("水系…")
    for r in read_bbox(rel, "base", "water", box, ["id", "geometry", "subtype", "class", "names", "bbox"]):
        g = parse_wkb(r["geometry"])
        cls = r["class"] or r["subtype"]
        if g[0] in ("LineString", "MultiLineString"):
            if cls in ("river", "canal"):
                out.add({"waterway": cls, "name": name(r)}, g)
        elif g[0] in ("Polygon", "MultiPolygon"):
            k = WATER.get(cls) or ("natural" if r["subtype"] in ("lake", "pond", "reservoir", "water", "river", "canal") else None)
            if k == "landuse":
                out.add({"landuse": "reservoir", "name": name(r)}, g)
            elif k in ("river", "canal"):
                out.add({"natural": "water", "water": k, "name": name(r)}, g)
            elif k:
                out.add({"natural": "water", "name": name(r)}, g)

    log("用地…")
    for r in read_bbox(rel, "base", "land_use", box, ["id", "geometry", "subtype", "class", "bbox"], lambda r: r["class"] in LANDUSE):
        out.add({"landuse": LANDUSE[r["class"]]}, parse_wkb(r["geometry"]))

    log("道路…")
    for r in read_bbox(rel, "transportation", "segment", box, ["id", "geometry", "subtype", "class", "names", "bbox"], lambda r: r["subtype"] == "road" and r["class"] in ROADS):
        out.add({"highway": r["class"], "name": name(r)}, parse_wkb(r["geometry"]))

    log("变电站…")
    for r in read_bbox(rel, "base", "infrastructure", box, ["id", "geometry", "subtype", "class", "names", "bbox"], lambda r: r["class"] == "substation"):
        n = name(r) or ""
        kv = re.search(r"(\d{2,4})\s*[kK][vV]", n)
        g = parse_wkb(r["geometry"])
        if g[0] != "Point":
            ring = (g[1] if g[0] == "Polygon" else g[1][0])[0]
            g = ("Point", [sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)])
        out.add({"power": "substation", "name": n, "voltage": str(int(kv.group(1)) * 1000) if kv else ""}, g)

    log("POI…")
    # 分类字段：新版本叫 taxonomy.primary，旧版本叫 categories.primary
    pcols = {f.name for f in open_files(rel, "places", "place")[0].schema_arrow}
    catcol = "taxonomy" if "taxonomy" in pcols else "categories"
    cjk = re.compile(r"[\u4e00-\u9fff]")
    for r in read_bbox(rel, "places", "place", box, ["id", "geometry", "names", catcol, "confidence", "bbox"]):
        cat = (r.get(catcol) or {}).get("primary")
        n = name(r) or ""
        if cat not in PLACE or (r.get("confidence") or 0) < 0.7 or BAD_POI.search(n):
            continue
        if a.country == "CN":
            if not cjk.search(n):
                continue
            n = clean_cn(n)
        tags = PLACE[cat]
        # Overture 的 train_station 也包含地铁站：中国只收名称像铁路客运站的
        if a.country == "CN" and tags.get("railway") and not re.search(r"(火车|铁路|高铁|[东西南北]站|城站)", n):
            continue
        if cat in ("religious_organization", "buddhist_place_of_worship") and not re.search("[寺庙观祠庵塔]", n):
            continue
        out.add({"name": n, **tags}, parse_wkb(r["geometry"]))

    log("街道 / 乡镇名…")
    for r in read_bbox(rel, "divisions", "division", box, ["id", "geometry", "subtype", "names", "bbox"], lambda r: r["subtype"] in ("locality", "localadmin", "macrohood", "neighborhood")):
        if name(r):
            out.add({"place": "suburb" if r["subtype"] in ("macrohood", "neighborhood") else "town", "name": name(r)}, parse_wkb(r["geometry"]))

    json.dump({"generator": f"Overture Maps {rel}", "elements": out.els}, open(os.path.join(a.out, "osm-features.json"), "w"), ensure_ascii=False)
    log(f"完成：{len(out.els)} 个要素，下载 {STATS['bytes'] / 1e6:.0f} MB / {STATS['requests']} 次请求，{time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()

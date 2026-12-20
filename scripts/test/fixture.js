/**
 * 合成的 Overpass `out geom` 响应：一个 30km 见方的「示例县」。
 * 结构与真实响应一致（elements / type / tags / geometry / members），用来离线测试整条生成流水线。
 *
 *   主城区：中心 (116.00, 36.40) 附近 8km × 6km 的居住 / 商业用地，东侧一块工业用地
 *   卫星镇：西南 9km 外一小片居住用地
 *   湖：主城西侧，带一个湖心岛（multipolygon 关系）
 *   河：自北向南穿过主城东侧
 *   路网：一条外环（trunk）、横纵主干道（primary）、次干道（secondary）、支路（tertiary）
 *   POI：带 wikidata 的古塔（应成为 hero 与原点）、博物馆、大学、火车站、医院、政府、商场、变电站、街道名
 */
let nid = 1
const g = (lng, lat) => ({ lon: +lng.toFixed(6), lat: +lat.toFixed(6) })
const rect = (w, s, e, n) => [g(w, s), g(e, s), g(e, n), g(w, n), g(w, s)]

export function exampleCountyOsm() {
  const els = []
  const way = (tags, geometry) => els.push({ type: 'way', id: nid++, tags, geometry })
  const node = (tags, lng, lat) => els.push({ type: 'node', id: nid++, tags, lon: lng, lat })

  // 用地：主城区 4×3 个街区（居住 + 中心商业），东侧工业
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) {
      const w = 115.96 + i * 0.02
      const s = 36.375 + j * 0.018
      way({ landuse: i === 1 && j === 1 ? 'commercial' : 'residential' }, rect(w, s, w + 0.019, s + 0.017))
    }
  }
  way({ landuse: 'industrial' }, rect(116.045, 36.37, 116.08, 36.43))
  // 卫星镇
  way({ landuse: 'residential' }, rect(115.89, 36.33, 115.915, 36.35))
  // 远郊零星村庄（太小，应被忽略）
  way({ landuse: 'residential' }, rect(116.1, 36.5, 116.102, 36.502))

  // 湖 + 湖心岛（multipolygon 关系，外环拆成两段 way，考验串链）
  const lake = [g(115.93, 36.39), g(115.95, 36.388), g(115.955, 36.4), g(115.95, 36.415), g(115.932, 36.414), g(115.925, 36.402)]
  els.push({
    type: 'relation', id: nid++, tags: { type: 'multipolygon', natural: 'water', name: '示例湖' },
    members: [
      { type: 'way', ref: 1, role: 'outer', geometry: lake.slice(0, 4) },
      { type: 'way', ref: 2, role: 'outer', geometry: [...lake.slice(3), lake[0]] },
      { type: 'way', ref: 3, role: 'inner', geometry: rect(115.938, 36.398, 115.944, 36.404) },
    ],
  })
  // 一小块池塘（太小，应被忽略）
  way({ natural: 'water' }, rect(116.0, 36.45, 116.0005, 36.4505))

  // 河：两段首尾相接
  way({ waterway: 'river', name: '示例河' }, [g(116.03, 36.5), g(116.035, 36.45), g(116.04, 36.41)])
  way({ waterway: 'river', name: '示例河' }, [g(116.04, 36.41), g(116.042, 36.36), g(116.05, 36.3)])

  // 外环
  way({ highway: 'trunk', name: '环城快速路' }, [g(115.94, 36.36), g(116.06, 36.36), g(116.06, 36.44), g(115.94, 36.44), g(115.94, 36.36)])
  // 双向分幅的主干道（两条平行 way 同名，应只保留一条）
  way({ highway: 'primary', name: '人民路', oneway: 'yes' }, [g(115.94, 36.4), g(116.06, 36.4)])
  way({ highway: 'primary', name: '人民路', oneway: 'yes' }, [g(116.06, 36.40015), g(115.94, 36.40015)])
  way({ highway: 'primary', name: '建设路' }, [g(116.0, 36.36), g(116.0, 36.44)])
  way({ highway: 'secondary', name: '文化路' }, [g(115.96, 36.38), g(116.04, 36.38)])
  way({ highway: 'secondary', name: '光明街' }, [g(116.02, 36.36), g(116.02, 36.43)])
  for (let k = 0; k < 6; k++) way({ highway: 'tertiary', name: `支路${k + 1}` }, [g(115.96 + k * 0.015, 36.37), g(115.96 + k * 0.015, 36.43)])
  way({ highway: 'primary', name: '镇区大道' }, [g(115.88, 36.34), g(115.93, 36.34)])

  // POI
  node({ tourism: 'attraction', historic: 'tower', name: '示例古塔', 'name:en': 'Example Pagoda', wikidata: 'Q1' }, 115.995, 36.402)
  node({ tourism: 'museum', name: '示例博物馆' }, 115.985, 36.39)
  way({ amenity: 'university', name: '示例大学' }, rect(115.965, 36.413, 115.975, 36.42))
  node({ railway: 'station', name: '示例站' }, 116.012, 36.43)
  node({ amenity: 'hospital', name: '示例人民医院' }, 116.008, 36.385)
  node({ amenity: 'townhall', name: '示例县人民政府' }, 116.003, 36.397)
  node({ shop: 'mall', name: '示例万达广场' }, 116.015, 36.395)
  node({ leisure: 'park', name: '湖滨公园' }, 115.957, 36.396)
  node({ power: 'substation', voltage: '220000;110000', name: '示例 220kV 变电站' }, 116.05, 36.39)
  node({ power: 'substation', voltage: '10000' }, 116.01, 36.41) // 10kV 太小，忽略
  node({ place: 'suburb', name: '城关街道' }, 115.99, 36.4)
  node({ place: 'suburb', name: '东城街道' }, 116.03, 36.4)
  node({ place: 'town', name: '西山镇' }, 115.9, 36.34)
  return { version: 0.6, elements: els }
}

/** 区界关系（OSM 风格，含 admin_centre 节点） */
export function exampleBoundaryOsm() {
  const ring = [g(115.85, 36.28), g(116.15, 36.28), g(116.15, 36.55), g(115.85, 36.55)]
  return {
    elements: [
      {
        type: 'relation', id: 9001, tags: { boundary: 'administrative', admin_level: '6', name: '示例区', type: 'boundary' },
        members: [
          { type: 'way', ref: 11, role: 'outer', geometry: ring.slice(0, 3) },
          { type: 'way', ref: 12, role: 'outer', geometry: [...ring.slice(2), ring[0]] },
          { type: 'node', ref: 13, role: 'admin_centre', lon: 116.0, lat: 36.4 },
        ],
      },
    ],
  }
}

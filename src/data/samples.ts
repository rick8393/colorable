export interface SampleAsset {
  id: 'metro' | 'floorplan' | 'chart'
  name: string
  shortName: string
  category: string
  svgUrl: string
  pngUrl: string
  designNote: string
}

/** Works from a domain root, a GitHub Pages sub-path, or a sub-folder */
const BASE = import.meta.env.BASE_URL

export const BUILTIN_SAMPLES: SampleAsset[] = [
  {
    id: 'metro',
    name: '城市地铁线路图',
    shortName: '地铁线路图',
    category: '交通导视',
    svgUrl: `${BASE}samples/metro-map.svg`,
    pngUrl: `${BASE}samples/metro-map.png`,
    designNote: '含红/绿/橙/蓝/紫 6 条轨交线路，易在红绿与蓝黄色觉下混淆',
  },
  {
    id: 'floorplan',
    name: '办公园区楼层导览图',
    shortName: '楼层导览图',
    category: '空间导览',
    svgUrl: `${BASE}samples/floor-plan.svg`,
    pngUrl: `${BASE}samples/floor-plan.png`,
    designNote: '用红/绿/橙/蓝/紫/青色块区分办公区、休闲区与安全出口',
  },
  {
    id: 'chart',
    name: '商务 PPT 数据图表',
    shortName: 'PPT 数据图表',
    category: '数据可视化',
    svgUrl: `${BASE}samples/business-chart.svg`,
    pngUrl: `${BASE}samples/business-chart.png`,
    designNote: '多产品线柱状图与占比环图，典型红绿并置业务对比场景',
  },
]

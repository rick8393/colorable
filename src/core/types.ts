export type CVDType = 'normal' | 'protan' | 'deutan' | 'tritan'

export type SeverityCVDType = Exclude<CVDType, 'normal'>

export interface RGB {
  r: number // 0..255
  g: number // 0..255
  b: number // 0..255
}

export interface LinearRGB {
  r: number // 0..1
  g: number // 0..1
  b: number // 0..1
}

export interface Lab {
  L: number // 0..100
  a: number
  b: number
}

export interface LCh {
  L: number
  C: number
  h: number // degrees 0..360
}

export type Matrix3x3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
]

export interface DeltaE2000Result {
  deltaE: number
  deltaL: number
  deltaC: number
  deltaH: number
}

export type RiskLevel = 'high' | 'medium' | 'low'

export interface PaletteColor {
  id: string
  /** Current color: the original, or the optimized color when a scheme is applied */
  hex: string
  rgb: RGB
  /** Original extracted color. Stable identity used for highlight / recolor matching */
  sourceHex: string
  sourceRgb: RGB
  /** Share of the image (bitmaps) or visual weight (SVG) */
  coverage: number
  count: number
  /** Achromatic (background, text, grid lines). Never auto-optimized */
  isNeutral: boolean
  label: string
  /** Lossless images only: near-identical colors that were merged into this one */
  nearIdentical?: {
    count: number
    maxDeltaE: number
    hexes: string[]
  }
}

export interface ConflictPair {
  id: string
  colorA: PaletteColor
  colorB: PaletteColor
  normalDeltaE: number
  simulatedDeltaE: Record<SeverityCVDType, number>
  worstCvd: SeverityCVDType
  worstSimulatedDeltaE: number
  /** Fraction of normal-vision difference lost under the worst CVD (0..1) */
  contrastDrop: number
  risk: RiskLevel
}

export type OptimizationStrategyId = 'balanced' | 'high-contrast' | 'style-preserving'

export interface OptimizedColorMapping {
  fromHex: string
  toHex: string
  fromRgb: RGB
  toRgb: RGB
  /** Not changed by the optimizer (user-locked or neutral) */
  locked: boolean
  deltaEChange: number
}

export interface OptimizationScheme {
  id: OptimizationStrategyId
  name: string
  subtitle: string
  description: string
  mappings: OptimizedColorMapping[]
  /** Minimum pairwise ΔE00 across color pairs that are distinct in normal vision */
  minDeltaEByCvd: Record<CVDType, number>
  minMultiCvdDeltaE: number
  /** Average perceptual shift (ΔE00) from the original colors, over optimized colors */
  avgFidelityShift: number
}

export interface ValidationPairDelta {
  fromA: string
  fromB: string
  toA: string
  toB: string
  before: Record<CVDType, number>
  after: Record<CVDType, number>
  /** Color vs neutral (background/text): a visibility concern, excluded from the minima */
  relaxed: boolean
  riskBefore: RiskLevel
  riskAfter: RiskLevel
}

export interface OptimizationValidationReport {
  pairs: ValidationPairDelta[]
  beforeMin: Record<CVDType, number>
  afterMin: Record<CVDType, number>
  resolvedConflictCount: number
  newConflictCount: number
  totalOriginalConflictCount: number
}

export interface NormalizedRect {
  x: number
  y: number
  width: number
  height: number
}

export interface RegionMask {
  mode: 'rect'
  rects: NormalizedRect[]
}

export interface EyedropperComparison {
  colorA: RGB
  colorB: RGB
  pointA?: { x: number; y: number }
  pointB?: { x: number; y: number }
}

export type ViewMode = 'simulation' | 'split' | 'matrix' | 'compare'

export type CanvasTool = 'highlight' | 'eyedropper' | 'region-rect'

export interface CvdMeta {
  type: CVDType
  label: string
  shortLabel: string
  description: string
}

export const CVD_METADATA: Record<CVDType, CvdMeta> = {
  normal: {
    type: 'normal',
    label: '常规色觉',
    shortLabel: '常规',
    description: '标准三色视觉（基准对照）',
  },
  protan: {
    type: 'protan',
    label: '红色觉障碍',
    shortLabel: '红障',
    description: 'L-视锥细胞缺失或敏感度偏移',
  },
  deutan: {
    type: 'deutan',
    label: '绿色觉障碍',
    shortLabel: '绿障',
    description: 'M-视锥细胞缺失或敏感度偏移（最常见）',
  },
  tritan: {
    type: 'tritan',
    label: '蓝黄色觉障碍',
    shortLabel: '蓝黄',
    description: 'S-视锥细胞缺失或敏感度偏移',
  },
}

/**
 * Auxiliary detection thresholds (CIEDE2000 ΔE00).
 * These are design-review heuristics, NOT an accessibility certification standard.
 */
export const AUXILIARY_THRESHOLDS = {
  /** Below this under a CVD simulation: high confusion risk */
  highRiskDeltaE: 10,
  /** Below this under a CVD simulation: attention needed */
  mediumRiskDeltaE: 15,
  /** Pairs closer than this in normal vision are treated as the same color role */
  minNormalDistinctDeltaE: 12,
} as const

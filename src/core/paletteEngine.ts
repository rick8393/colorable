import type {
  CVDType,
  ConflictPair,
  Lab,
  LCh,
  OptimizationScheme,
  OptimizationStrategyId,
  OptimizedColorMapping,
  OptimizationValidationReport,
  PaletteColor,
  RGB,
  RegionMask,
  RiskLevel,
  ValidationPairDelta,
  SeverityCVDType,
} from './types'
import { AUXILIARY_THRESHOLDS } from './types'
import {
  clamp,
  clampLabToSrgbGamut,
  describeColorZh,
  hexToRgb,
  hueDeltaDeg,
  labToLCh,
  labToRgb,
  lchToLab,
  normalizeHex,
  rgbToHex,
  rgbToLab,
} from './colorSpace'
import { ciede2000FromLab, ciede2000FromRgb } from './ciede2000'
import { ALL_SEVERITY_CVD_TYPES, simulateRgb } from './machado2009'

const CVD_ALL: CVDType[] = ['normal', 'protan', 'deutan', 'tritan']
const CVD_WEIGHTS: Record<CVDType, number> = { normal: 1, protan: 1.2, deutan: 1.3, tritan: 0.9 }

/**
 * A color is "neutral" (background, text, lines; never a category) when it is essentially
 * achromatic, a dark desaturated ink, or a low-chroma color covering most of the image
 * (a tinted page background). Light tints that are not the page background (pale pink,
 * pale green, ...) frequently code categories, so they stay chromatic.
 */
export const NEUTRAL_CHROMA = 14
export const NEUTRAL_LIGHTNESS = 50
const NEUTRAL_ABSOLUTE_CHROMA = 6
const BACKGROUND_COVERAGE = 0.5

/** 5-bit per channel quantization key, used for fast per-color memoization */
export function quantKey(r: number, g: number, b: number): number {
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
}

/* ------------------------------------------------------------------ */
/* Palette extraction                                                  */
/* ------------------------------------------------------------------ */

interface WeightedColor {
  rgb: RGB
  weight: number
}

interface ColorCluster extends WeightedColor {
  lab: Lab
  /** Original quantized bins merged into this cluster */
  members: Array<{ rgb: RGB; weight: number }>
}

/** Colors closer than this are merged into a single palette color during extraction */
export const MERGE_DELTA_E = 5.5
/** Clusters below this share of the image are candidates for being shades of a bigger color */
const TINY_CLUSTER_SHARE = 0.012
/** Maximum CIEDE2000 distance between a tiny cluster and the color it is a shade of */
const SHADE_DELTA_E = 18

function finalizePalette(
  items: WeightedColor[],
  maxColors: number,
  idPrefix: string,
  decorate?: (item: WeightedColor) => Partial<PaletteColor>,
): PaletteColor[] {
  const totalWeight = enrichedTotal(items)
  const isNeutralColor = (lch: LCh, weight: number) =>
    lch.C < NEUTRAL_ABSOLUTE_CHROMA || (lch.C < NEUTRAL_CHROMA && (lch.L < NEUTRAL_LIGHTNESS || weight / totalWeight >= BACKGROUND_COVERAGE))
  const enriched = items
    .map((it) => ({ ...it, lch: labToLCh(rgbToLab(it.rgb)), neutral: isNeutralColor(labToLCh(rgbToLab(it.rgb)), it.weight) }))
    .sort((a, b) => b.weight - a.weight)
  const chromatic = enriched.filter((c) => !c.neutral)
  const neutral = enriched.filter((c) => c.neutral)

  // Information is usually carried by chromatic colors: pick them first,
  // then keep the most prominent neutrals (background, text) as comparison anchors.
  const neutralSlots = Math.min(neutral.length, 2)
  const selected = [...chromatic.slice(0, Math.max(1, maxColors - neutralSlots)), ...neutral.slice(0, neutralSlots)]
  selected.sort((a, b) => b.weight - a.weight)

  return selected.map((c, idx) => {
    const hex = rgbToHex(c.rgb)
    return {
      id: `${idPrefix}${idx + 1}`,
      hex,
      rgb: c.rgb,
      sourceHex: hex,
      sourceRgb: c.rgb,
      coverage: c.weight / totalWeight,
      count: Math.round(c.weight),
      isNeutral: c.neutral,
      label: describeColorZh(c.rgb),
      ...(decorate ? decorate(c) : {}),
    }
  })
}

function enrichedTotal(items: WeightedColor[]): number {
  return items.reduce((sum, c) => sum + c.weight, 0) || 1
}

/**
 * Tiny colors (shadows, outlines, label text, JPEG ringing) that sit close to a much larger
 * color are tints or shades of that color, not categories: fold them so they neither use a
 * palette slot nor stay behind in the old color when the parent is recolored.
 * The host keeps its own center: folding must not drag it toward the shade.
 */
function foldTinyColors<T extends WeightedColor>(
  colors: T[],
  total: number,
  labOf: (color: T) => Lab,
  absorb: (host: T, tiny: T) => void,
): T[] {
  const sorted = colors.slice().sort((a, b) => b.weight - a.weight)
  const kept: T[] = []
  for (const color of sorted) {
    if (color.weight / total < TINY_CLUSTER_SHARE) {
      const host = kept.find((h) => h.weight >= color.weight * 6 && ciede2000FromLab(labOf(color), labOf(h)).deltaE < SHADE_DELTA_E)
      if (host) {
        absorb(host, color)
        continue
      }
    }
    kept.push(color)
  }
  return kept
}

function foldTinyShades(clusters: ColorCluster[]): ColorCluster[] {
  const total = clusters.reduce((sum, c) => sum + c.weight, 0) || 1
  return foldTinyColors(
    clusters,
    total,
    (c) => c.lab,
    (host, tiny) => {
      host.weight += tiny.weight
      host.members.push(...tiny.members)
    },
  )
}

/** True when p lies on the blend segment between a and c (anti-aliasing or shading) */
function isBlendBetween(p: Lab, a: Lab, c: Lab): boolean {
  const sx = c.a - a.a
  const sy = c.b - a.b
  const sz = c.L - a.L
  const len2 = sx * sx + sy * sy + sz * sz
  if (len2 < 1) return false
  const t = ((p.a - a.a) * sx + (p.b - a.b) * sy + (p.L - a.L) * sz) / len2
  if (t < 0.08 || t > 0.95) return false
  const dx = a.a + t * sx - p.a
  const dy = a.b + t * sy - p.b
  const dz = a.L + t * sz - p.L
  return dx * dx + dy * dy + dz * dz <= 2.5 * 2.5
}

/**
 * In a lossless image every exact color is deliberate. Two substantial colors that
 * ended up in one cluster, and are not anti-aliasing blends of each other, are
 * near-identical design colors the user should know were not evaluated separately.
 */
function nearIdenticalColors(cluster: ColorCluster, all: ColorCluster[]): PaletteColor['nearIdentical'] {
  const sorted = cluster.members.slice().sort((a, b) => b.weight - a.weight)
  const top = sorted[0]
  if (!top || top.weight < cluster.weight * 0.4) return undefined
  const topLab = rgbToLab(top.rgb)
  const distinct = sorted.slice(1).filter((m) => {
    if (m.weight < top.weight * 0.2) return false
    const lab = rgbToLab(m.rgb)
    return !all.some(
      (c) => c !== cluster && (isBlendBetween(lab, topLab, c.lab) || isBlendBetween(topLab, lab, c.lab)),
    )
  })
  if (distinct.length === 0) return undefined
  const maxDeltaE = Math.max(...distinct.map((m) => ciede2000FromLab(rgbToLab(m.rgb), topLab).deltaE))
  return { count: distinct.length + 1, maxDeltaE, hexes: [rgbToHex(top.rgb), ...distinct.map((m) => rgbToHex(m.rgb))] }
}

/**
 * Extract prominent colors from an RGBA bitmap: 5-bit quantization, then perceptual
 * merging of near-identical bins (ΔE00 < MERGE_DELTA_E).
 * With `lossless` (PNG / SVG renders), near-identical colors merged into one palette
 * color are reported instead of silently disappearing.
 */
export function extractPaletteFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  maxColors = 8,
  options: { lossless?: boolean } = {},
): PaletteColor[] {
  // Lossless images: bucket by exact color, otherwise colors a few code values apart
  // (e.g. two near-identical reds) collapse before they can be reported
  const exact = options.lossless === true
  const bins = new Map<number, WeightedColor>()
  const step = Math.max(1, Math.round(Math.sqrt((width * height) / 120000)))

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const idx = (y * width + x) * 4
      if (data[idx + 3] < 128) continue
      const key = exact
        ? (data[idx] << 16) | (data[idx + 1] << 8) | data[idx + 2]
        : quantKey(data[idx], data[idx + 1], data[idx + 2])
      let bin = bins.get(key)
      if (!bin) {
        bin = { rgb: { r: 0, g: 0, b: 0 }, weight: 0 }
        bins.set(key, bin)
      }
      bin.rgb.r += data[idx]
      bin.rgb.g += data[idx + 1]
      bin.rgb.b += data[idx + 2]
      bin.weight += 1
    }
  }
  if (bins.size === 0) return []

  const samples = Array.from(bins.values()).map((bin) => ({
    rgb: {
      r: Math.round(bin.rgb.r / bin.weight),
      g: Math.round(bin.rgb.g / bin.weight),
      b: Math.round(bin.rgb.b / bin.weight),
    },
    weight: bin.weight,
  }))

  const totalSampled = samples.reduce((sum, s) => sum + s.weight, 0)
  samples.sort((a, b) => b.weight - a.weight)

  const merged: ColorCluster[] = []
  for (const item of samples.slice(0, 200)) {
    const lab = rgbToLab(item.rgb)
    const near = merged.find((m) => ciede2000FromLab(lab, m.lab).deltaE < MERGE_DELTA_E)
    if (near) {
      const weight = near.weight + item.weight
      near.rgb = {
        r: Math.round((near.rgb.r * near.weight + item.rgb.r * item.weight) / weight),
        g: Math.round((near.rgb.g * near.weight + item.rgb.g * item.weight) / weight),
        b: Math.round((near.rgb.b * near.weight + item.rgb.b * item.weight) / weight),
      }
      near.lab = rgbToLab(near.rgb)
      near.weight = weight
      near.members.push({ rgb: item.rgb, weight: item.weight })
    } else {
      merged.push({ rgb: item.rgb, weight: item.weight, lab, members: [{ rgb: item.rgb, weight: item.weight }] })
    }
  }

  // Drop anti-aliasing noise below 0.4% of sampled pixels
  const significant = merged.filter((m) => m.weight / totalSampled >= 0.004)
  const pool = significant.length >= 2 ? foldTinyShades(significant) : merged
  const decorate = options.lossless
    ? (item: WeightedColor) => {
        const info = nearIdenticalColors(item as ColorCluster, merged)
        return info ? { nearIdentical: info } : {}
      }
    : undefined
  return finalizePalette(pool, maxColors, 'c', decorate)
}

/**
 * Extract the palette of an SVG from per-color visual weights (see svgProcessor).
 */
export function extractPaletteFromColorWeights(
  colorWeights: Map<string, number>,
  maxColors = 8,
): PaletteColor[] {
  const merged = new Map<string, WeightedColor>()
  for (const [rawHex, weight] of colorWeights.entries()) {
    const hex = normalizeHex(rawHex)
    if (!hex || weight <= 0) continue
    const rgb = hexToRgb(hex)
    const existing = merged.get(hex)
    if (existing) existing.weight += weight
    else merged.set(hex, { rgb, weight })
  }
  const items = Array.from(merged.values())
  const total = items.reduce((sum, c) => sum + c.weight, 0) || 1
  // Label text and small accents often use a near-white tint or a shade of a zone color.
  // Fold them exactly like the bitmap path, or two label tints get compared as if they were categories.
  const labs = new Map(items.map((item) => [item, rgbToLab(item.rgb)]))
  const pool = foldTinyColors(
    items,
    total,
    (item) => labs.get(item)!,
    (host, tiny) => {
      host.weight += tiny.weight
    },
  )
  return finalizePalette(pool, maxColors, 's')
}

/* ------------------------------------------------------------------ */
/* Conflict detection                                                  */
/* ------------------------------------------------------------------ */

/**
 * A categorical color vs a neutral (background, text) is a visibility concern rather
 * than a confusable pair, and CIEDE2000 compresses lightness differences near white.
 * Such "relaxed" pairs are only flagged when the color would merge with the neutral.
 */
function classifyRisk(normalDeltaE: number, worstDeltaE: number, relaxed = false): RiskLevel {
  const drop = clamp((normalDeltaE - worstDeltaE) / Math.max(normalDeltaE, 1), 0, 1)
  if (worstDeltaE < AUXILIARY_THRESHOLDS.highRiskDeltaE && drop >= 0.25) return 'high'
  if (relaxed) return 'low'
  if (worstDeltaE < AUXILIARY_THRESHOLDS.mediumRiskDeltaE && drop >= 0.18) return 'medium'
  return 'low'
}

/**
 * Compare every pair of colors under Normal / Protan / Deutan / Tritan (Machado 2009,
 * severity 1.0) using CIEDE2000. Pairs that are already near-identical in normal
 * vision are treated as the same color role and skipped.
 */
export function detectColorConflicts(palette: PaletteColor[]): ConflictPair[] {
  const labCache = new Map<string, Record<CVDType, Lab>>()
  const labsOf = (rgb: RGB): Record<CVDType, Lab> => {
    const key = rgbToHex(rgb)
    let labs = labCache.get(key)
    if (!labs) {
      labs = { normal: rgbToLab(rgb), protan: rgbToLab(simulateRgb(rgb, 'protan', 1)), deutan: rgbToLab(simulateRgb(rgb, 'deutan', 1)), tritan: rgbToLab(simulateRgb(rgb, 'tritan', 1)) }
      labCache.set(key, labs)
    }
    return labs
  }

  const pairs: ConflictPair[] = []
  for (let i = 0; i < palette.length; i++) {
    for (let j = i + 1; j < palette.length; j++) {
      const a = palette[i]
      const b = palette[j]
      const labsA = labsOf(a.rgb)
      const labsB = labsOf(b.rgb)
      const normalDeltaE = ciede2000FromLab(labsA.normal, labsB.normal).deltaE
      if (normalDeltaE < AUXILIARY_THRESHOLDS.minNormalDistinctDeltaE) continue

      const simulatedDeltaE = {
        protan: ciede2000FromLab(labsA.protan, labsB.protan).deltaE,
        deutan: ciede2000FromLab(labsA.deutan, labsB.deutan).deltaE,
        tritan: ciede2000FromLab(labsA.tritan, labsB.tritan).deltaE,
      }
      let worstCvd: SeverityCVDType = 'deutan'
      let worst = simulatedDeltaE.deutan
      for (const cvd of ALL_SEVERITY_CVD_TYPES) {
        if (simulatedDeltaE[cvd] < worst) {
          worst = simulatedDeltaE[cvd]
          worstCvd = cvd
        }
      }
      const risk = classifyRisk(normalDeltaE, worst, a.isNeutral !== b.isNeutral)
      if (risk === 'low') continue
      pairs.push({
        id: `${a.id}-${b.id}`,
        colorA: a,
        colorB: b,
        normalDeltaE,
        simulatedDeltaE,
        worstCvd,
        worstSimulatedDeltaE: worst,
        contrastDrop: clamp((normalDeltaE - worst) / Math.max(normalDeltaE, 1), 0, 1),
        risk,
      })
    }
  }
  return pairs.sort((x, y) => x.worstSimulatedDeltaE - y.worstSimulatedDeltaE)
}

/** Pairs of categorical colors that are already hard to tell apart in normal vision */
export function findSameRolePairs(
  palette: PaletteColor[],
): Array<{ a: PaletteColor; b: PaletteColor; deltaE: number }> {
  const chromatic = palette.filter((c) => !c.isNeutral)
  const pairs: Array<{ a: PaletteColor; b: PaletteColor; deltaE: number }> = []
  for (let i = 0; i < chromatic.length; i++) {
    for (let j = i + 1; j < chromatic.length; j++) {
      const deltaE = ciede2000FromRgb(chromatic[i].rgb, chromatic[j].rgb).deltaE
      if (deltaE < AUXILIARY_THRESHOLDS.minNormalDistinctDeltaE) pairs.push({ a: chromatic[i], b: chromatic[j], deltaE })
    }
  }
  return pairs.sort((x, y) => x.deltaE - y.deltaE)
}

/** Number of categorical color pairs that actually take part in the confusion evaluation */
export function countEvaluablePairs(palette: PaletteColor[]): number {
  const n = palette.filter((c) => !c.isNeutral).length
  return (n * (n - 1)) / 2 - findSameRolePairs(palette).length
}

/**
 * Palette of the image as actually rendered after (possibly region-limited) recoloring.
 * This is what gets exported, so it is what a re-check must look at. Each color keeps
 * the original palette color it came from as its identity (for highlighting).
 */
export function extractPaletteFromRenderedImage(
  image: { rgba: Uint8ClampedArray; width: number; height: number },
  palette: PaletteColor[],
  mappings: OptimizedColorMapping[],
): PaletteColor[] {
  const origins = new Map<string, string>()
  for (const c of palette) origins.set(c.sourceHex.toUpperCase(), c.sourceHex.toUpperCase())
  for (const m of mappings) origins.set(m.toHex.toUpperCase(), m.fromHex.toUpperCase())
  const candidates = Array.from(origins, ([hex, sourceHex]) => ({ lab: rgbToLab(hexToRgb(hex)), sourceHex }))

  return extractPaletteFromRgba(image.rgba, image.width, image.height, 16).map((c, idx) => {
    const lab = rgbToLab(c.rgb)
    let best = candidates[0]
    let bestD = Infinity
    for (const cand of candidates) {
      const d = labDistSq(lab, cand.lab)
      if (d < bestD) {
        bestD = d
        best = cand
      }
    }
    const sourceHex = best ? best.sourceHex : c.hex
    return { ...c, id: `a${idx + 1}`, sourceHex, sourceRgb: hexToRgb(sourceHex) }
  })
}

function labDistSq(a: Lab, b: Lab): number {
  const dL = a.L - b.L
  const da = a.a - b.a
  const db = a.b - b.b
  return dL * dL + da * da + db * db
}

/* ------------------------------------------------------------------ */
/* Palette optimization                                                */
/* ------------------------------------------------------------------ */

interface Strategy {
  id: OptimizationStrategyId
  name: string
  subtitle: string
  description: string
  /** Every categorical pair is pushed up to this ΔE00 under every CVD type */
  targetDeltaE: number
  /** Hard-ish floor: pairs below it are penalized linearly, so the descent keeps pushing */
  floorDeltaE: number
  fidelityWeight: number
  hueAllowanceDeg: number
}

const STRATEGIES: Strategy[] = [
  {
    id: 'balanced',
    name: '平衡优化',
    subtitle: '拉开明度差并微调色相，兼顾辨识度与原风格',
    description: '在红、绿、蓝黄三类色觉下同步拉开色差，同时尽量保持色相家族、明暗顺序和与背景的对比。',
    targetDeltaE: 22,
    floorDeltaE: AUXILIARY_THRESHOLDS.mediumRiskDeltaE,
    fidelityWeight: 0.5,
    hueAllowanceDeg: 30,
  },
  {
    id: 'high-contrast',
    name: '高对比清晰',
    subtitle: '辨识度优先，允许更大幅度的调整',
    description: '以各类色觉下的区分度为第一目标，允许更大的明度与色相变化，适合线路图、图表等信息编码场景。',
    targetDeltaE: 27,
    floorDeltaE: AUXILIARY_THRESHOLDS.mediumRiskDeltaE,
    fidelityWeight: 0.22,
    hueAllowanceDeg: 55,
  },
  {
    id: 'style-preserving',
    name: '最小改动',
    subtitle: '在脱离高混淆区的前提下尽量贴近原配色',
    description: '在让各颜色组合脱离高混淆区（ΔE00 ≥ 10）的前提下尽量贴近原配色；部分组合可能仍处于「需关注」范围。',
    targetDeltaE: 16,
    floorDeltaE: AUXILIARY_THRESHOLDS.highRiskDeltaE,
    fidelityWeight: 1.5,
    hueAllowanceDeg: 15,
  },
]

interface ColorState {
  lab: Lab
  lch: LCh
  sim: Record<CVDType, Lab>
}

const COARSE_HUE = [0, 12, -12, 24, -24, 40, -40, 60, -60, 90, -90, 130, -130, 180]
const COARSE_LIGHT = [0, 8, -8, 16, -16, 24, -24, 32, -32, 40, -40]
const FINE_HUE = [0, 6, -6, 14, -14, 26, -26]
const FINE_LIGHT = [0, 4, -4, 10, -10, 18, -18]

function buildCandidates(base: LCh, pass: number): Lab[] {
  const hueSteps = pass === 0 ? COARSE_HUE : FINE_HUE
  const lightSteps = pass === 0 ? COARSE_LIGHT : FINE_LIGHT
  const chromaScales = pass === 0 ? [1, 0.7] : [1, 0.85]
  const out: Lab[] = []
  const seen = new Set<string>()
  for (const dH of hueSteps) {
    for (const dL of lightSteps) {
      for (const cs of chromaScales) {
        const lch: LCh = {
          L: clamp(base.L + dL, 22, 88),
          C: clamp(base.C * cs, 0, 95),
          h: (base.h + dH + 360) % 360,
        }
        const lab = lchToLab(lch)
        const key = `${Math.round(lab.L)},${Math.round(lab.a)},${Math.round(lab.b)}`
        if (seen.has(key)) continue
        seen.add(key)
        out.push(clampLabToSrgbGamut(lab).lab)
      }
    }
  }
  return out
}

/**
 * Deterministic multi-CVD palette optimizer (global coordinate descent in CIE LCh).
 *
 * Only colors that are distinct in normal vision are pushed apart, and the separation
 * is required simultaneously under Protan, Deutan and Tritan (and preserved for normal
 * vision). Locked and neutral colors never move. Style is preserved by penalizing the
 * perceptual shift, hue-family changes, lightness-order inversions and reduced
 * contrast against the background.
 */
export function generateOptimizationSchemes(
  palette: PaletteColor[],
  lockedHexes: Set<string>,
): OptimizationScheme[] {
  if (palette.length < 2) return []

  const n = palette.length
  const origLab = palette.map((c) => rgbToLab(c.rgb))
  const origLch = origLab.map((lab) => labToLCh(lab))
  const fixed = palette.map((c) => c.isNeutral || lockedHexes.has(c.sourceHex.toUpperCase()))
  const movable = palette.map((_, i) => i).filter((i) => !fixed[i])
  const simCache = new Map<string, Record<CVDType, Lab>>()

  const makeState = (lab: Lab): ColorState => {
    const rgb = labToRgb(lab)
    const key = rgbToHex(rgb)
    let sim = simCache.get(key)
    if (!sim) {
      sim = {
        normal: rgbToLab(rgb),
        protan: rgbToLab(simulateRgb(rgb, 'protan', 1)),
        deutan: rgbToLab(simulateRgb(rgb, 'deutan', 1)),
        tritan: rgbToLab(simulateRgb(rgb, 'tritan', 1)),
      }
      simCache.set(key, sim)
    }
    return { lab: sim.normal, lch: labToLCh(sim.normal), sim }
  }

  const origState = origLab.map((lab) => makeState(lab))

  // Pairs that are distinct in normal vision. `relaxed` marks color-vs-neutral pairs,
  // which only need to stay away from merging into the neutral.
  const sepPairs: Array<[number, number, boolean]> = []
  // Near-identical pairs should stay together (same role)
  const cohPairs: Array<[number, number]> = []
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (fixed[i] && fixed[j]) continue
      const dE = ciede2000FromLab(origLab[i], origLab[j]).deltaE
      if (dE >= AUXILIARY_THRESHOLDS.minNormalDistinctDeltaE) sepPairs.push([i, j, palette[i].isNeutral !== palette[j].isNeutral])
      else cohPairs.push([i, j])
    }
  }
  const cohLimit = cohPairs.map(([i, j]) => Math.max(ciede2000FromLab(origLab[i], origLab[j]).deltaE, 8) + 4)

  // The page background: optimized colors must stay legible against it. Smaller neutral
  // elements (station dots, labels) are foreground, not something colors must contrast with.
  const backgroundIdx = palette
    .map((c, i) => (c.isNeutral && c.coverage >= 0.15 ? i : -1))
    .filter((i) => i >= 0)
    .sort((a, b) => palette[b].coverage - palette[a].coverage)
    .slice(0, 1)
  const anchorBase = backgroundIdx.map((k) => palette.map((_, i) => ciede2000FromLab(origLab[i], origLab[k]).deltaE))

  const pairPenalty = (strategy: Strategy, a: ColorState, b: ColorState, oa: Lab, ob: Lab, relaxed: boolean): number => {
    let pen = 0
    for (const mode of CVD_ALL) {
      const dE = ciede2000FromLab(a.sim[mode], b.sim[mode]).deltaE
      const w = CVD_WEIGHTS[mode]
      if (!relaxed && dE < strategy.targetDeltaE) pen += (strategy.targetDeltaE - dE) ** 2 * w
      if (mode === 'normal') continue
      // Linear terms keep pushing past the risk zones; a squared hinge alone stalls just
      // below a threshold where its marginal cost is smaller than the fidelity cost.
      if (!relaxed && dE < strategy.floorDeltaE) pen += (strategy.floorDeltaE - dE) * w * 60
      if (dE < AUXILIARY_THRESHOLDS.highRiskDeltaE) {
        const gap = AUXILIARY_THRESHOLDS.highRiskDeltaE - dE
        pen += (gap * 160 + gap * gap * 3) * w
      }
    }
    // Keep the original lightness order (the darker color stays darker)
    const oSign = oa.L - ob.L
    if (Math.abs(oSign) > 8 && oSign * (a.lab.L - b.lab.L) < 0) pen += 500
    return pen
  }

  const colorPenalty = (strategy: Strategy, i: number, c: ColorState): number => {
    const o = origLch[i]
    const shift = ciede2000FromLab(origLab[i], c.lab).deltaE
    let pen = strategy.fidelityWeight * shift * shift
    if (o.C >= 12 && c.lch.C >= 8) {
      const ex = Math.abs(hueDeltaDeg(o.h, c.lch.h)) - strategy.hueAllowanceDeg
      if (ex > 0) pen += ex * ex * 0.6
    }
    if (o.C > 18 && c.lch.C < 10) pen += (10 - c.lch.C) * 40
    for (let k = 0; k < backgroundIdx.length; k++) {
      const now = ciede2000FromLab(c.lab, origLab[backgroundIdx[k]]).deltaE
      const ratio = now / Math.max(anchorBase[k][i], 1)
      if (ratio < 0.8) pen += (0.8 - ratio) ** 2 * 8000
    }
    return pen
  }

  const evaluate = (strategy: Strategy, i: number, state: ColorState[], cand: ColorState): number => {
    let total = colorPenalty(strategy, i, cand)
    for (const [a, b, relaxed] of sepPairs) {
      if (a !== i && b !== i) continue
      total += pairPenalty(strategy, a === i ? cand : state[a], b === i ? cand : state[b], origLab[a], origLab[b], relaxed)
    }
    for (let k = 0; k < cohPairs.length; k++) {
      const [a, b] = cohPairs[k]
      if (a !== i && b !== i) continue
      const other = a === i ? state[b] : state[a]
      const dE = ciede2000FromLab(cand.lab, other.lab).deltaE
      const ex = dE - cohLimit[k]
      if (ex > 0) total += ex * ex * 0.6
    }
    return total
  }

  const totalObjective = (strategy: Strategy, state: ColorState[]): number => {
    let total = 0
    for (const [a, b, relaxed] of sepPairs) {
      total += pairPenalty(strategy, state[a], state[b], origLab[a], origLab[b], relaxed)
    }
    for (let k = 0; k < cohPairs.length; k++) {
      const [a, b] = cohPairs[k]
      const ex = ciede2000FromLab(state[a].lab, state[b].lab).deltaE - cohLimit[k]
      if (ex > 0) total += ex * ex * 0.6
    }
    for (const i of movable) total += colorPenalty(strategy, i, state[i])
    return total
  }

  const descend = (strategy: Strategy, start: ColorState[]): ColorState[] => {
    const state = start.map((s) => ({ ...s }))
    for (let pass = 0; pass < 2; pass++) {
      for (const i of movable) {
        const base = pass === 0 ? origLch[i] : state[i].lch
        let best = state[i]
        let bestPen = evaluate(strategy, i, state, state[i])
        for (const lab of buildCandidates(base, pass)) {
          const cand = makeState(lab)
          const pen = evaluate(strategy, i, state, cand)
          if (pen < bestPen - 1e-9) {
            bestPen = pen
            best = cand
          }
        }
        state[i] = best
      }
    }
    return state
  }

  // Alternative start: spread the colors over a range of lightness, keeping hue and order.
  // Lightness survives red-green CVD, so this start lands near a robust separation and
  // lets the descent escape local optima around the original palette.
  const spreadStart = origState.map((s) => ({ ...s }))
  if (movable.length >= 3) {
    const byLightness = [...movable].sort((a, b) => origLch[a].L - origLch[b].L)
    byLightness.forEach((i, k) => {
      const targetL = 32 + (k * 50) / (byLightness.length - 1)
      const lab = lchToLab({ L: origLch[i].L * 0.5 + targetL * 0.5, C: origLch[i].C, h: origLch[i].h })
      spreadStart[i] = makeState(clampLabToSrgbGamut(lab).lab)
    })
  }

  return STRATEGIES.map((strategy) => {
    const state = [origState, spreadStart]
      .map((start) => descend(strategy, start))
      .reduce((best, s) => (totalObjective(strategy, s) < totalObjective(strategy, best) ? s : best))

    const minDeltaEByCvd: Record<CVDType, number> = { normal: 100, protan: 100, deutan: 100, tritan: 100 }
    // Separability of the categorical colors: color-vs-neutral pairs are not counted
    for (const [a, b, relaxed] of sepPairs) {
      if (relaxed) continue
      for (const mode of CVD_ALL) {
        const dE = ciede2000FromLab(state[a].sim[mode], state[b].sim[mode]).deltaE
        if (dE < minDeltaEByCvd[mode]) minDeltaEByCvd[mode] = dE
      }
    }

    const mappings: OptimizedColorMapping[] = palette.map((c, idx) => {
      const toRgb = fixed[idx] ? { ...c.rgb } : labToRgb(state[idx].lab)
      return {
        fromHex: c.hex,
        toHex: rgbToHex(toRgb),
        fromRgb: { ...c.rgb },
        toRgb,
        locked: fixed[idx] || lockedHexes.has(c.sourceHex.toUpperCase()),
        deltaEChange: ciede2000FromRgb(c.rgb, toRgb).deltaE,
      }
    })
    const moved = mappings.filter((m) => !m.locked)
    return {
      id: strategy.id,
      name: strategy.name,
      subtitle: strategy.subtitle,
      description: strategy.description,
      mappings,
      minDeltaEByCvd,
      minMultiCvdDeltaE: Math.min(minDeltaEByCvd.protan, minDeltaEByCvd.deutan, minDeltaEByCvd.tritan),
      avgFidelityShift: moved.length ? moved.reduce((sum, m) => sum + m.deltaEChange, 0) / moved.length : 0,
    }
  })
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

/**
 * Exact before/after CIEDE2000 comparison for every pair of colors that is
 * distinct in normal vision, across Normal / Protan / Deutan / Tritan.
 */
export function buildValidationReport(
  mappings: OptimizedColorMapping[],
  conflictsBefore: ConflictPair[],
  neutralHexes: string[] = [],
): OptimizationValidationReport {
  const neutral = new Set(neutralHexes.map((h) => h.toUpperCase()))
  const beforeMin: Record<CVDType, number> = { normal: 100, protan: 100, deutan: 100, tritan: 100 }
  const afterMin: Record<CVDType, number> = { normal: 100, protan: 100, deutan: 100, tritan: 100 }
  const pairs: ValidationPairDelta[] = []

  for (let i = 0; i < mappings.length; i++) {
    for (let j = i + 1; j < mappings.length; j++) {
      const a = mappings[i]
      const b = mappings[j]
      const normalBefore = ciede2000FromRgb(a.fromRgb, b.fromRgb).deltaE
      if (normalBefore < AUXILIARY_THRESHOLDS.minNormalDistinctDeltaE) continue

      const measure = (x: RGB, y: RGB): Record<CVDType, number> => ({
        normal: ciede2000FromRgb(x, y).deltaE,
        protan: ciede2000FromRgb(simulateRgb(x, 'protan', 1), simulateRgb(y, 'protan', 1)).deltaE,
        deutan: ciede2000FromRgb(simulateRgb(x, 'deutan', 1), simulateRgb(y, 'deutan', 1)).deltaE,
        tritan: ciede2000FromRgb(simulateRgb(x, 'tritan', 1), simulateRgb(y, 'tritan', 1)).deltaE,
      })
      const before = measure(a.fromRgb, b.fromRgb)
      const after = measure(a.toRgb, b.toRgb)
      // Color-vs-neutral pairs are visibility concerns: reported per pair, excluded from the minima
      const relaxed = neutral.has(a.fromHex.toUpperCase()) !== neutral.has(b.fromHex.toUpperCase())
      if (!relaxed) {
        for (const mode of CVD_ALL) {
          if (before[mode] < beforeMin[mode]) beforeMin[mode] = before[mode]
          if (after[mode] < afterMin[mode]) afterMin[mode] = after[mode]
        }
      }
      pairs.push({
        fromA: a.fromHex,
        fromB: b.fromHex,
        toA: a.toHex,
        toB: b.toHex,
        before,
        after,
        relaxed,
        riskBefore: classifyRisk(before.normal, Math.min(before.protan, before.deutan, before.tritan), relaxed),
        riskAfter: classifyRisk(after.normal, Math.min(after.protan, after.deutan, after.tritan), relaxed),
      })
    }
  }

  let resolvedConflictCount = 0
  let newConflictCount = 0
  for (const p of pairs) {
    const wasListed = conflictsBefore.some(
      (c) =>
        (c.colorA.hex === p.fromA && c.colorB.hex === p.fromB) || (c.colorA.hex === p.fromB && c.colorB.hex === p.fromA),
    )
    if (wasListed && p.riskAfter === 'low') resolvedConflictCount++
    if (!wasListed && p.riskAfter !== 'low') newConflictCount++
  }

  return {
    pairs,
    beforeMin,
    afterMin,
    resolvedConflictCount,
    newConflictCount,
    totalOriginalConflictCount: conflictsBefore.length,
  }
}

/** Apply a mapping list to a palette, producing the palette as currently displayed */
export function applyMappingsToPalette(
  palette: PaletteColor[],
  mappings: OptimizedColorMapping[],
): PaletteColor[] {
  const bySource = new Map(mappings.map((m) => [m.fromHex.toUpperCase(), m]))
  return palette.map((c) => {
    const m = bySource.get(c.sourceHex.toUpperCase())
    if (!m) return c
    return { ...c, hex: m.toHex, rgb: { ...m.toRgb } }
  })
}

/* ------------------------------------------------------------------ */
/* Bitmap recoloring                                                   */
/* ------------------------------------------------------------------ */

function buildPixelMask(width: number, height: number, mask: RegionMask | null | undefined): Uint8Array | null {
  if (!mask || mask.rects.length === 0) return null
  const out = new Uint8Array(width * height)
  for (const r of mask.rects) {
    const x0 = Math.max(0, Math.floor(r.x * width))
    const y0 = Math.max(0, Math.floor(r.y * height))
    const x1 = Math.min(width, Math.ceil((r.x + r.width) * width))
    const y1 = Math.min(height, Math.ceil((r.y + r.height) * height))
    for (let y = y0; y < y1; y++) {
      out.fill(1, y * width + x0, y * width + x1)
    }
  }
  return out
}

interface RecolorAnchor {
  lab: Lab
  ruleIdx: number
}

/**
 * Recolor an RGBA buffer by mapping each palette source color to its new color.
 *
 * - Membership is decided against ALL palette colors (nearest in Lab), so pixels of
 *   unmapped colors (background, text) are never touched.
 * - Anti-aliased pixels lying between two palette colors are recognized and mapped by
 *   Lab offset transfer, which keeps edges and soft shading clean.
 * - A RegionMask restricts replacement to the selected area.
 */
export function recolorRgbaBuffer(
  source: Uint8ClampedArray,
  target: Uint8ClampedArray,
  width: number,
  height: number,
  mappings: OptimizedColorMapping[],
  paletteSourceHexes: string[],
  options: { toleranceDeltaE?: number; mask?: RegionMask | null } = {},
): void {
  target.set(source)
  const rules = mappings.filter((m) => !m.locked && m.fromHex.toUpperCase() !== m.toHex.toUpperCase())
  // Shades of a palette color (shadows, outlines, compression halos) lie within this
  // distance; recoloring them with their parent avoids old-color fringes in the result
  const tolerance = options.toleranceDeltaE ?? 18
  const corridor = 8
  if (rules.length === 0) return

  const anchors: RecolorAnchor[] = []
  const seen = new Set<string>()
  rules.forEach((m, k) => {
    const hex = m.fromHex.toUpperCase()
    anchors.push({ lab: rgbToLab(m.fromRgb), ruleIdx: k })
    seen.add(hex)
  })
  for (const hex of paletteSourceHexes) {
    if (seen.has(hex.toUpperCase())) continue
    seen.add(hex.toUpperCase())
    anchors.push({ lab: rgbToLab(hexToRgb(hex)), ruleIdx: -1 })
  }

  const ruleLabs = rules.map((m) => ({ from: rgbToLab(m.fromRgb), to: rgbToLab(m.toRgb) }))
  const pixelMask = buildPixelMask(width, height, options.mask)
  // Per quantized color: which rule applies (-1 = none, -2 = not computed yet) and,
  // for pixels blended between two palette colors, the blend parameter along that segment
  const decision = new Int16Array(32768).fill(-2)
  const blendAt = new Float32Array(32768)
  const blendPeer = new Int16Array(32768)
  const outCache = new Map<number, number>()

  /** Blend parameter of p along the segment from -> to, or -1 when p is not on it */
  const blendOnSegment = (p: Lab, from: Lab, to: Lab): number => {
    const sx = to.a - from.a
    const sy = to.b - from.b
    const sz = to.L - from.L
    const len2 = sx * sx + sy * sy + sz * sz
    if (len2 < 1) return -1
    const t = ((p.a - from.a) * sx + (p.b - from.b) * sy + (p.L - from.L) * sz) / len2
    if (t <= 0.02 || t >= 0.97) return -1
    const qx = from.a + t * sx - p.a
    const qy = from.b + t * sy - p.b
    const qz = from.L + t * sz - p.L
    return qx * qx + qy * qy + qz * qz <= corridor * corridor ? t : -1
  }

  const decide = (r: number, g: number, b: number): number => {
    const p = rgbToLab({ r, g, b })
    let i1 = -1
    let i2 = -1
    let d1 = Infinity
    let d2 = Infinity
    for (let k = 0; k < anchors.length; k++) {
      const dL = p.L - anchors[k].lab.L
      const da = p.a - anchors[k].lab.a
      const db = p.b - anchors[k].lab.b
      const d = dL * dL + da * da + db * db
      if (d < d1) {
        i2 = i1
        d2 = d1
        i1 = k
        d1 = d
      } else if (d < d2) {
        i2 = k
        d2 = d
      }
    }
    if (i1 === -1) return -1
    const first = anchors[i1]
    if (first.ruleIdx >= 0 && ciede2000FromLab(p, ruleLabs[first.ruleIdx].from).deltaE <= tolerance) {
      return first.ruleIdx
    }
    if (i2 === -1) return -1
    const second = anchors[i2]
    let t = first.ruleIdx >= 0 ? blendOnSegment(p, first.lab, second.lab) : -1
    let ruleIdx = first.ruleIdx
    let peer = i2
    if (t < 0 && second.ruleIdx >= 0) {
      t = blendOnSegment(p, second.lab, first.lab)
      ruleIdx = second.ruleIdx
      peer = i1
    }
    if (t < 0) return -1
    blendAt[quantKey(r, g, b)] = t
    blendPeer[quantKey(r, g, b)] = peer
    return ruleIdx
  }

  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const p = row + x
      if (pixelMask && pixelMask[p] === 0) continue
      const i = p * 4
      if (source[i + 3] === 0) continue
      const r = source[i]
      const g = source[i + 1]
      const b = source[i + 2]
      const q = quantKey(r, g, b)
      let ruleIdx = decision[q]
      if (ruleIdx === -2) {
        ruleIdx = decide(r, g, b)
        decision[q] = ruleIdx
      }
      if (ruleIdx < 0) continue

      const key24 = (r << 16) | (g << 8) | b
      let out = outCache.get(key24)
      if (out === undefined) {
        const rule = ruleLabs[ruleIdx]
        const pLab = rgbToLab({ r, g, b })
        let outLab: Lab
        const t = blendAt[q]
        if (t > 0) {
          // Blend between two palette colors: reproduce the same blend between their targets
          const peerAnchor = anchors[blendPeer[q]]
          const peerTarget = peerAnchor.ruleIdx >= 0 ? ruleLabs[peerAnchor.ruleIdx].to : peerAnchor.lab
          outLab = {
            L: rule.to.L + (peerTarget.L - rule.to.L) * t,
            a: rule.to.a + (peerTarget.a - rule.to.a) * t,
            b: rule.to.b + (peerTarget.b - rule.to.b) * t,
          }
        } else {
          // Flat color with subtle shading: transfer the small offset from the source color
          outLab = {
            L: clamp(rule.to.L + (pLab.L - rule.from.L), 0, 100),
            a: rule.to.a + (pLab.a - rule.from.a),
            b: rule.to.b + (pLab.b - rule.from.b),
          }
        }
        const outRgb = labToRgb(outLab)
        out = (outRgb.r << 16) | (outRgb.g << 8) | outRgb.b
        if (outCache.size < 400000) outCache.set(key24, out)
      }
      target[i] = (out >> 16) & 255
      target[i + 1] = (out >> 8) & 255
      target[i + 2] = out & 255
    }
  }
}

/**
 * Lookup table (indexed by 5-bit quantized RGB) mapping each color present in the
 * image to the index of its nearest palette source color, or 255 when the pixel is
 * not close enough to any palette color (anti-aliasing, noise).
 */
export function buildColorIndexLut(
  source: Uint8ClampedArray,
  sourceRgbs: RGB[],
  toleranceDeltaE = 14,
): Uint8Array {
  const lut = new Uint8Array(32768).fill(255)
  if (sourceRgbs.length === 0) return lut
  const present = new Uint8Array(32768)
  for (let i = 0; i < source.length; i += 4) {
    if (source[i + 3] < 32) continue
    present[quantKey(source[i], source[i + 1], source[i + 2])] = 1
  }
  const labs = sourceRgbs.map((c) => rgbToLab(c))
  for (let key = 0; key < 32768; key++) {
    if (!present[key]) continue
    const center = rgbToLab({
      r: ((key >> 10) & 31) * 8 + 4,
      g: ((key >> 5) & 31) * 8 + 4,
      b: (key & 31) * 8 + 4,
    })
    let best = 0
    let bestD = Infinity
    for (let k = 0; k < labs.length; k++) {
      const dL = center.L - labs[k].L
      const da = center.a - labs[k].a
      const db = center.b - labs[k].b
      const d = dL * dL + da * da + db * db
      if (d < bestD) {
        bestD = d
        best = k
      }
    }
    lut[key] = ciede2000FromLab(center, labs[best]).deltaE <= toleranceDeltaE ? best : 255
  }
  return lut
}

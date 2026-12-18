import { describe, expect, it } from 'vitest'
import { AUXILIARY_THRESHOLDS } from '../types'
import type { OptimizedColorMapping, PaletteColor } from '../types'
import { describeColorZh, hexToRgb, labToRgb, linearToRgb, rgbToHex, rgbToLab, rgbToLinear } from '../colorSpace'
import { ciede2000FromLab, ciede2000FromRgb } from '../ciede2000'
import { getMachadoMatrix, simulateRgb } from '../machado2009'
import {
  applyMappingsToPalette,
  buildColorIndexLut,
  buildValidationReport,
  countEvaluablePairs,
  extractPaletteFromRenderedImage,
  findSameRolePairs,
  detectColorConflicts,
  extractPaletteFromColorWeights,
  extractPaletteFromRgba,
  generateOptimizationSchemes,
  quantKey,
  recolorRgbaBuffer,
} from '../paletteEngine'

type Mode = 'normal' | 'protan' | 'deutan' | 'tritan'

function fillRect(
  buf: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgb: { r: number; g: number; b: number },
) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * width + x) * 4
      buf[i] = rgb.r
      buf[i + 1] = rgb.g
      buf[i + 2] = rgb.b
      buf[i + 3] = 255
    }
  }
}

function minCvdDeltaE(palette: PaletteColor[], mappings: OptimizedColorMapping[]): Record<Mode, number> {
  const report = buildValidationReport(
    palette.map((c) => {
      const m = mappings.find((x) => x.fromHex === c.hex)
      return { fromHex: c.hex, toHex: m?.toHex ?? c.hex, fromRgb: c.rgb, toRgb: m ? hexToRgb(m.toHex) : c.rgb, locked: false, deltaEChange: 0 }
    }),
    [],
    palette.filter((c) => c.isNeutral).map((c) => c.hex),
  )
  return report.afterMin
}

describe('sRGB <-> Linear RGB <-> CIE Lab', () => {
  it('round-trips sRGB <-> Linear RGB across the full range', () => {
    for (let v = 0; v <= 255; v += 5) {
      const rgb = { r: v, g: (v * 3) % 256, b: 255 - v }
      const back = linearToRgb(rgbToLinear(rgb))
      expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(1)
      expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(1)
      expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(1)
    }
  })

  it('matches D65 white, black and a saturated primary', () => {
    const white = rgbToLab({ r: 255, g: 255, b: 255 })
    expect(white.L).toBeCloseTo(100, 1)
    expect(Math.abs(white.a)).toBeLessThan(0.05)
    expect(Math.abs(white.b)).toBeLessThan(0.05)
    expect(rgbToLab({ r: 0, g: 0, b: 0 }).L).toBeCloseTo(0, 2)
    const back = labToRgb(rgbToLab({ r: 202, g: 66, b: 72 }))
    expect(Math.abs(back.r - 202)).toBeLessThanOrEqual(1)
    expect(Math.abs(back.g - 66)).toBeLessThanOrEqual(1)
    expect(Math.abs(back.b - 72)).toBeLessThanOrEqual(1)
  })
})

describe('Machado et al. (2009) simulation', () => {
  it('is the identity at severity 0, preserves the white point, and matches the published severity 1.0 matrices', () => {
    for (const type of ['protan', 'deutan', 'tritan'] as const) {
      const id = getMachadoMatrix(type, 0)
      expect(id[0][0]).toBeCloseTo(1, 6)
      expect(id[1][1]).toBeCloseTo(1, 6)
      expect(id[2][2]).toBeCloseTo(1, 6)
      for (const s of [0.3, 0.6, 1.0]) {
        const m = getMachadoMatrix(type, s)
        for (const row of m) expect(row[0] + row[1] + row[2]).toBeCloseTo(1.0, 4)
        const white = simulateRgb({ r: 255, g: 255, b: 255 }, type, s)
        expect(Math.min(white.r, white.g, white.b)).toBeGreaterThanOrEqual(254)
      }
    }
    const protan = getMachadoMatrix('protan', 1.0)
    expect(protan[0][0]).toBeCloseTo(0.152286, 5)
    expect(protan[0][1]).toBeCloseTo(1.052583, 5)
    expect(protan[0][2]).toBeCloseTo(-0.204868, 5)
    const deutan = getMachadoMatrix('deutan', 1.0)
    expect(deutan[0][0]).toBeCloseTo(0.367322, 5)
    expect(deutan[1][1]).toBeCloseTo(0.672501, 5)
    const tritan = getMachadoMatrix('tritan', 1.0)
    expect(tritan[0][0]).toBeCloseTo(1.255528, 5)
    expect(tritan[2][2]).toBeCloseTo(0.3039, 5)
  })

  it('matches every entry of the authors\'s published Table 1 (3 CVD types x 11 severities)', () => {
    // https://www.inf.ufrgs.br/~oliveira/pubs_files/CVD_Simulation/CVD_Simulation.html
    // Order: severity 0.0 .. 1.0, then Protanomaly, Deuteranomaly, Tritanomaly (9 entries each)
    const published: number[] = [1.0, 0.0, -0.0, 0.0, 1.0, 0.0, -0.0, -0.0, 1.0, 1.0, 0.0, -0.0, 0.0, 1.0, 0.0, -0.0, -0.0, 1.0, 1.0, 0.0, -0.0, 0.0, 1.0, 0.0, -0.0, -0.0, 1.0, 0.856167, 0.182038, -0.038205, 0.029342, 0.955115, 0.015544, -0.00288, -0.001563, 1.004443, 0.866435, 0.177704, -0.044139, 0.049567, 0.939063, 0.01137, -0.003453, 0.007233, 0.99622, 0.92667, 0.092514, -0.019184, 0.021191, 0.964503, 0.014306, 0.008437, 0.054813, 0.93675, 0.734766, 0.334872, -0.069637, 0.05184, 0.919198, 0.028963, -0.004928, -0.004209, 1.009137, 0.760729, 0.319078, -0.079807, 0.090568, 0.889315, 0.020117, -0.006027, 0.013325, 0.992702, 0.89572, 0.13333, -0.02905, 0.029997, 0.9454, 0.024603, 0.013027, 0.104707, 0.882266, 0.630323, 0.465641, -0.095964, 0.069181, 0.890046, 0.040773, -0.006308, -0.007724, 1.014032, 0.675425, 0.43385, -0.109275, 0.125303, 0.847755, 0.026942, -0.00795, 0.018572, 0.989378, 0.905871, 0.127791, -0.033662, 0.026856, 0.941251, 0.031893, 0.01341, 0.148296, 0.838294, 0.539009, 0.579343, -0.118352, 0.082546, 0.866121, 0.051332, -0.007136, -0.011959, 1.019095, 0.605511, 0.52856, -0.134071, 0.155318, 0.812366, 0.032316, -0.009376, 0.023176, 0.9862, 0.948035, 0.08949, -0.037526, 0.014364, 0.946792, 0.038844, 0.010853, 0.193991, 0.795156, 0.458064, 0.679578, -0.137642, 0.092785, 0.846313, 0.060902, -0.007494, -0.016807, 1.024301, 0.547494, 0.607765, -0.155259, 0.181692, 0.781742, 0.036566, -0.01041, 0.027275, 0.983136, 1.017277, 0.027029, -0.044306, -0.006113, 0.958479, 0.047634, 0.006379, 0.248708, 0.744913, 0.38545, 0.769005, -0.154455, 0.100526, 0.829802, 0.069673, -0.007442, -0.02219, 1.029632, 0.498864, 0.674741, -0.173604, 0.205199, 0.754872, 0.039929, -0.011131, 0.030969, 0.980162, 1.104996, -0.046633, -0.058363, -0.032137, 0.971635, 0.060503, 0.001336, 0.317922, 0.680742, 0.319627, 0.849633, -0.169261, 0.106241, 0.815969, 0.07779, -0.007025, -0.028051, 1.035076, 0.457771, 0.731899, -0.18967, 0.226409, 0.731012, 0.042579, -0.011595, 0.034333, 0.977261, 1.193214, -0.109812, -0.083402, -0.058496, 0.97941, 0.079086, -0.002346, 0.403492, 0.598854, 0.259411, 0.923008, -0.18242, 0.110296, 0.80434, 0.085364, -0.006276, -0.034346, 1.040622, 0.422823, 0.781057, -0.203881, 0.245752, 0.709602, 0.044646, -0.011843, 0.037423, 0.974421, 1.257728, -0.139648, -0.118081, -0.078003, 0.975409, 0.102594, -0.003316, 0.501214, 0.502102, 0.203876, 0.990338, -0.194214, 0.112975, 0.794542, 0.092483, -0.005222, -0.041043, 1.046265, 0.392952, 0.82361, -0.216562, 0.263559, 0.69021, 0.046232, -0.01191, 0.040281, 0.97163, 1.278864, -0.125333, -0.153531, -0.084748, 0.957674, 0.127074, -0.000989, 0.601151, 0.399838, 0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998, 0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881, 1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039]
    const types = ['protan', 'deutan', 'tritan'] as const
    let k = 0
    for (let s = 0; s <= 10; s++) {
      for (const type of types) {
        const m = getMachadoMatrix(type, s / 10)
        const flat = [m[0][0], m[0][1], m[0][2], m[1][0], m[1][1], m[1][2], m[2][0], m[2][1], m[2][2]]
        flat.forEach((value, i) => expect(value, `${type} ${s / 10}: [${i}]`).toBeCloseTo(published[k++], 6))
      }
    }
    expect(k).toBe(published.length)
  })

  it('interpolates smoothly between tabulated severities', () => {
    const mid = getMachadoMatrix('deutan', 0.85)
    const a = getMachadoMatrix('deutan', 0.8)
    const b = getMachadoMatrix('deutan', 0.9)
    expect(mid[0][0]).toBeCloseTo((a[0][0] + b[0][0]) / 2, 8)
    const loss = (severity: number) =>
      ciede2000FromRgb(simulateRgb(hexToRgb('#C84B4B'), 'deutan', severity), simulateRgb(hexToRgb('#3B7A44'), 'deutan', severity)).deltaE
    expect(loss(0.25)).toBeGreaterThan(loss(0.5))
    expect(loss(0.5)).toBeGreaterThan(loss(0.75))
    expect(loss(0.75)).toBeGreaterThan(loss(1))
  })

  it('collapses a red/green pair under Protanopia and Deuteranopia but not under normal vision', () => {
    const red = hexToRgb('#C84B4B')
    const green = hexToRgb('#3B7A44')
    const de = (mode: Mode) => ciede2000FromRgb(simulateRgb(red, mode, 1), simulateRgb(green, mode, 1)).deltaE
    expect(de('normal')).toBeGreaterThan(25)
    expect(de('protan')).toBeLessThan(10)
    expect(de('deutan')).toBeLessThan(10)
  })
})

describe('CIEDE2000 against the Sharma et al. (2005) test data', () => {
  // All 34 pairs of Table 1, Sharma, Wu & Dalal (2005), as listed by the Color.js test suite
  // [L1, a1, b1, L2, a2, b2, expected ΔE00]
  const pairs: number[][] = [
    [50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425],
    [50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615],
    [50, 2.8361, -74.0200, 50, 0, -82.7485, 3.4412],
    [50, -1.3802, -84.2814, 50, 0, -82.7485, 1.0000],
    [50, -1.1848, -84.8006, 50, 0, -82.7485, 1.0000],
    [50, -0.9009, -85.5211, 50, 0, -82.7485, 1.0000],
    [50, 0, 0, 50, -1, 2, 2.3669],
    [50, -1, 2, 50, 0, 0, 2.3669],
    [50, 2.4900, -0.0010, 50, -2.4900, 0.0009, 7.1792],
    [50, 2.4900, -0.0010, 50, -2.4900, 0.0010, 7.1792],
    [50, 2.4900, -0.0010, 50, -2.4900, 0.0011, 7.2195],
    [50, 2.4900, -0.0010, 50, -2.4900, 0.0012, 7.2195],
    [50, -0.0010, 2.4900, 50, 0.0009, -2.4900, 4.8045],
    [50, -0.0010, 2.4900, 50, 0.0010, -2.4900, 4.8045],
    [50, -0.0010, 2.4900, 50, 0.0011, -2.4900, 4.7461],
    [50, 2.5, 0, 50, 0, -2.5, 4.3065],
    [50, 2.5, 0, 73, 25, -18, 27.1492],
    [50, 2.5, 0, 61, -5, 29, 22.8977],
    [50, 2.5, 0, 56, -27, -3, 31.9030],
    [50, 2.5, 0, 58, 24, 15, 19.4535],
    [50, 2.5, 0, 50, 3.1736, 0.5854, 1.0000],
    [50, 2.5, 0, 50, 3.2972, 0, 1.0000],
    [50, 2.5, 0, 50, 1.8634, 0.5757, 1.0000],
    [50, 2.5, 0, 50, 3.2592, 0.3350, 1.0000],
    [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
    [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.2630],
    [61.2901, 3.7196, -5.3901, 61.4292, 2.2480, -4.9620, 1.8731],
    [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
    [22.7233, 20.0904, -46.6940, 23.0331, 14.9730, -42.5619, 2.0373],
    [36.4612, 47.8580, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
    [90.8027, -2.0831, 1.4410, 91.1528, -1.6435, 0.0447, 1.4441],
    [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
    [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
    [2.0776, 0.0795, -1.1350, 0.9033, -0.0636, -0.5514, 0.9082],
  ]
  it.each(pairs)('Lab(%s,%s,%s) vs Lab(%s,%s,%s) = %s', (L1, a1, b1, L2, a2, b2, expected) => {
    expect(ciede2000FromLab({ L: L1, a: a1, b: b1 }, { L: L2, a: a2, b: b2 }).deltaE).toBeCloseTo(expected, 4)
  })

  it('is symmetric', () => {
    const a = { L: 50, a: 2.5, b: 0 }
    const b = { L: 73, a: 25, b: -18 }
    expect(ciede2000FromLab(a, b).deltaE).toBeCloseTo(ciede2000FromLab(b, a).deltaE, 10)
  })
})

describe('Palette extraction', () => {
  it('extracts the dominant colors of a flat-color bitmap', () => {
    const w = 120
    const h = 80
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, hexToRgb('#F8F9FA'))
    fillRect(buf, w, 0, 0, 50, 50, hexToRgb('#D64545'))
    fillRect(buf, w, 50, 0, 40, 50, hexToRgb('#4EA854'))
    fillRect(buf, w, 90, 0, 30, 50, hexToRgb('#2B6CB0'))
    const palette = extractPaletteFromRgba(buf, w, h)
    const hexes = palette.map((c) => c.hex)
    expect(hexes).toEqual(expect.arrayContaining(['#D64545', '#4EA854', '#2B6CB0', '#F8F9FA']))
    expect(palette.find((c) => c.hex === '#F8F9FA')!.isNeutral).toBe(true)
    expect(palette.find((c) => c.hex === '#D64545')!.isNeutral).toBe(false)
  })

  it('ranks SVG colors by visual weight and keeps low-element-count lines over text', () => {
    const weights = new Map<string, number>([
      ['#F7F8FA', 240], // background rect
      ['#1E2430', 24], // station dots
      ['#D24B4B', 2], // line
      ['#4D984B', 2], // line
      ['#347EC4', 2], // line
      ['#E4893B', 2], // line
      ['#7D58C2', 2], // line
      ['#3BA19B', 2], // line (only 2 elements, still a line)
      ['#141820', 3], // label text
      ['#E6E9EF', 7], // grid lines
    ])
    const palette = extractPaletteFromColorWeights(weights, 8)
    const hexes = palette.map((c) => c.hex)
    for (const line of ['#D24B4B', '#4D984B', '#347EC4', '#E4893B', '#7D58C2', '#3BA19B']) {
      expect(hexes).toContain(line)
    }
    expect(hexes[0]).toBe('#F7F8FA')
    expect(hexes).toContain('#1E2430')
    expect(hexes).not.toContain('#E6E9EF')
    expect(palette.every((c) => c.sourceHex === c.hex)).toBe(true)
  })
})

describe('Conflict detection', () => {
  const palette = extractPaletteFromColorWeights(
    new Map([
      ['#F7F8FA', 200],
      ['#D24B4B', 10],
      ['#4D984B', 10],
      ['#347EC4', 10],
      ['#7D58C2', 10],
      ['#141820', 4],
      ['#1E2430', 6],
    ]),
  )

  it('flags red/green and blue/purple, and skips near-identical text colors', () => {
    const conflicts = detectColorConflicts(palette)
    const has = (a: string, b: string) =>
      conflicts.some((c) => (c.colorA.hex === a && c.colorB.hex === b) || (c.colorA.hex === b && c.colorB.hex === a))
    expect(has('#D24B4B', '#4D984B')).toBe(true)
    expect(has('#347EC4', '#7D58C2')).toBe(true)
    expect(has('#141820', '#1E2430')).toBe(false)
    const rg = conflicts.find((c) => c.colorA.hex === '#D24B4B' || c.colorB.hex === '#D24B4B')!
    expect(rg.worstSimulatedDeltaE).toBeLessThan(AUXILIARY_THRESHOLDS.highRiskDeltaE)
    expect(rg.risk).toBe('high')
  })

  it('is stable regardless of the preview mode', () => {
    expect(detectColorConflicts(palette)).toEqual(detectColorConflicts(palette))
  })
})


describe('Multi-CVD palette optimization', () => {
  // The six metro lines plus background and station color
  const palette = extractPaletteFromColorWeights(
    new Map([
      ['#F7F8FA', 240],
      ['#1E2430', 24],
      ['#D24B4B', 2],
      ['#4D984B', 2],
      ['#347EC4', 2],
      ['#E4893B', 2],
      ['#7D58C2', 2],
      ['#3BA19B', 2],
    ]),
  )

  it('substantially raises the minimum color difference of every scheme', () => {
    const started = performance.now()
    const schemes = generateOptimizationSchemes(palette, new Set())
    const elapsed = performance.now() - started
    const before = minCvdDeltaE(palette, [])
    const byId = Object.fromEntries(schemes.map((s) => [s.id, s]))
    for (const id of ['balanced', 'high-contrast'] as const) {
      const after = minCvdDeltaE(palette, byId[id].mappings)
      for (const mode of ['protan', 'deutan', 'tritan'] as const) {
        expect(after[mode], `${id} ${mode}`).toBeGreaterThan(before[mode] + 8)
        expect(after[mode], `${id} ${mode}`).toBeGreaterThan(14)
      }
      // Normal-vision distinctness must not degrade
      expect(after.normal).toBeGreaterThan(before.normal - 2)
    }
    // The minimal-change scheme still lifts every pair out of the high-confusion zone
    const minimal = minCvdDeltaE(palette, byId['style-preserving'].mappings)
    for (const mode of ['protan', 'deutan', 'tritan'] as const) {
      expect(minimal[mode], `style-preserving ${mode}`).toBeGreaterThan(before[mode])
      expect(minimal[mode], `style-preserving ${mode}`).toBeGreaterThanOrEqual(AUXILIARY_THRESHOLDS.highRiskDeltaE)
    }
    // Strategy trade-off: less change buys less separation
    expect(byId['style-preserving'].avgFidelityShift).toBeLessThan(byId.balanced.avgFidelityShift)
    expect(byId.balanced.avgFidelityShift).toBeLessThan(byId['high-contrast'].avgFidelityShift)
    expect(byId['high-contrast'].minMultiCvdDeltaE).toBeGreaterThanOrEqual(byId.balanced.minMultiCvdDeltaE - 1)
    // Interactive latency
    expect(elapsed).toBeLessThan(1500)
  })

  it('never moves neutral colors (background, text) or locked colors', () => {
    const locked = new Set(['#347EC4'])
    for (const scheme of generateOptimizationSchemes(palette, locked)) {
      for (const m of scheme.mappings) {
        if (m.fromHex === '#F7F8FA' || m.fromHex === '#1E2430' || m.fromHex === '#347EC4') {
          expect(m.toHex).toBe(m.fromHex)
        }
      }
    }
  })

  it('keeps the hue family and lightness order of optimized colors', () => {
    const scheme = generateOptimizationSchemes(palette, new Set())[0]
    const byFrom = new Map(scheme.mappings.map((m) => [m.fromHex, m.toHex]))
    // Darker lines stay darker than lighter lines
    const lOf = (hex: string) => rgbToLab(hexToRgb(hex)).L
    for (const [a, b] of [
      ['#D24B4B', '#4D984B'],
      ['#347EC4', '#3BA19B'],
    ]) {
      const beforeDiff = lOf(a) - lOf(b)
      const afterDiff = lOf(byFrom.get(a)!) - lOf(byFrom.get(b)!)
      if (Math.abs(beforeDiff) > 8) expect(Math.sign(afterDiff)).toBe(Math.sign(beforeDiff))
    }
    // Red stays reddish (hue within 30 degrees of the original family)
    const hue = (hex: string) => {
      const lab = rgbToLab(hexToRgb(hex))
      return ((Math.atan2(lab.b, lab.a) * 180) / Math.PI + 360) % 360
    }
    expect(Math.abs(((hue(byFrom.get('#D24B4B')!) - hue('#D24B4B') + 540) % 360) - 180)).toBeLessThanOrEqual(30)
  })

  it('produces a validation report with resolved conflicts and applied palette re-detection', () => {
    const before = detectColorConflicts(palette)
    const scheme = generateOptimizationSchemes(palette, new Set())[1]
    const report = buildValidationReport(scheme.mappings, before, palette.filter((c) => c.isNeutral).map((c) => c.hex))
    expect(report.totalOriginalConflictCount).toBe(before.length)
    expect(report.resolvedConflictCount).toBe(before.length)
    expect(report.newConflictCount).toBe(0)
    expect(report.pairs.every((p) => p.riskAfter === 'low')).toBe(true)
    const after = detectColorConflicts(applyMappingsToPalette(palette, scheme.mappings))
    expect(after.length).toBeLessThan(before.length)
  })
})

describe('Bitmap recoloring', () => {
  const w = 40
  const h = 20
  const red = hexToRgb('#D64545')
  const blue = { r: 25, g: 118, b: 210 }

  function makeSource() {
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    fillRect(buf, w, 8, 4, 24, 12, red)
    // Anti-aliased edge: halfway between red and white
    fillRect(buf, w, 8, 16, 24, 1, { r: 235, g: 173, b: 173 })
    fillRect(buf, w, 32, 18, 8, 2, red) // a second red element (other role)
    return buf
  }

  const mapping = {
    fromHex: '#D64545',
    toHex: rgbToHex(blue),
    fromRgb: red,
    toRgb: blue,
    locked: false,
    deltaEChange: 30,
  }

  it('replaces the target color, keeps white untouched and recolors anti-aliased edges', () => {
    const source = makeSource()
    const target = new Uint8ClampedArray(source.length)
    recolorRgbaBuffer(source, target, w, h, [mapping], ['#FFFFFF', '#D64545'])
    const px = (x: number, y: number) => Array.from(target.slice((y * w + x) * 4, (y * w + x) * 4 + 3))
    expect(px(12, 8)).toEqual([25, 118, 210])
    expect(px(2, 2)).toEqual([255, 255, 255])
    const edge0 = px(20, 16)
    const edge = rgbToLab({ r: edge0[0], g: edge0[1], b: edge0[2] })
    const blue = rgbToLab({ r: 25, g: 118, b: 210 })
    // The half-red/half-white edge pixel becomes the same blend between blue and white
    expect(edge.L).toBeGreaterThan(blue.L + 15)
    expect(edge.L).toBeLessThan(88)
    expect(Math.abs(edge.a - 0)).toBeLessThan(20)
    expect(edge.b).toBeLessThan(0)
  })

  it('leaves everything outside a region mask untouched', () => {
    const source = makeSource()
    const target = new Uint8ClampedArray(source.length)
    recolorRgbaBuffer(source, target, w, h, [mapping], ['#FFFFFF', '#D64545'], {
      mask: { mode: 'rect', rects: [{ x: 0, y: 0, width: 0.5, height: 1 }] },
    })
    const px = (x: number, y: number) => Array.from(target.slice((y * w + x) * 4, (y * w + x) * 4 + 3))
    expect(px(12, 8)).toEqual([25, 118, 210])
    expect(px(35, 18)).toEqual([214, 69, 69])
    expect(px(36, 2)).toEqual([255, 255, 255])
  })

  it('builds a highlight index that maps pixels to their palette color', () => {
    const source = makeSource()
    const lut = buildColorIndexLut(source, [red, { r: 255, g: 255, b: 255 }])
    expect(lut[quantKey(214, 69, 69)]).toBe(0)
    expect(lut[quantKey(255, 255, 255)]).toBe(1)
    expect(lut[quantKey(235, 173, 173)]).toBe(255)
  })
})

describe('Re-check after region-limited recoloring (regression: false "0 conflicts")', () => {
  const w = 120
  const h = 80
  const red = hexToRgb('#D24B4B')
  const green = hexToRgb('#4D984B')
  const blue = { r: 25, g: 118, b: 210 }
  const sage = { r: 118, g: 144, b: 93 }

  function source() {
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    fillRect(buf, w, 20, 20, 80, 10, red)
    fillRect(buf, w, 20, 50, 80, 10, green)
    return buf
  }
  const mappings = [
    { fromHex: '#D24B4B', toHex: rgbToHex(blue), fromRgb: red, toRgb: blue, locked: false, deltaEChange: 30 },
    { fromHex: '#4D984B', toHex: rgbToHex(sage), fromRgb: green, toRgb: sage, locked: false, deltaEChange: 20 },
  ]

  it('reports the conflict that is still in the image when the region avoids the lines', () => {
    const src = source()
    const palette = extractPaletteFromRgba(src, w, h)
    const out = new Uint8ClampedArray(src.length)
    // Region covers only the white background on the right
    recolorRgbaBuffer(src, out, w, h, mappings, palette.map((c) => c.sourceHex), {
      mask: { mode: 'rect', rects: [{ x: 0.85, y: 0, width: 0.15, height: 1 }] },
    })
    const rendered = extractPaletteFromRenderedImage({ rgba: out, width: w, height: h }, palette, mappings)
    const conflicts = detectColorConflicts(rendered)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].risk).toBe('high')
    expect(rendered.map((c) => c.sourceHex)).toEqual(expect.arrayContaining(['#D24B4B', '#4D984B']))
  })

  it('reports a clean result when the region does cover the lines', () => {
    const src = source()
    const palette = extractPaletteFromRgba(src, w, h)
    const out = new Uint8ClampedArray(src.length)
    recolorRgbaBuffer(src, out, w, h, mappings, palette.map((c) => c.sourceHex), {
      mask: { mode: 'rect', rects: [{ x: 0, y: 0.2, width: 1, height: 0.6 }] },
    })
    const rendered = extractPaletteFromRenderedImage({ rgba: out, width: w, height: h }, palette, mappings)
    expect(detectColorConflicts(rendered)).toHaveLength(0)
    expect(rendered.map((c) => c.sourceHex)).toEqual(expect.arrayContaining(['#D24B4B', '#4D984B']))
  })
})

describe('Color names shown in the conflict list', () => {
  it('uses the everyday name for reference colors', () => {
    const cases: Array<[string, string]> = [
      ['#FF0000', '红'],
      ['#C8102E', '红'],
      ['#FF6347', '红'],
      ['#FFA500', '浅橙'], // L* 75
      ['#FFFF00', '浅黄'], // L* 97
      ['#FFD700', '浅黄'],
      ['#008000', '绿'],
      ['#00FFFF', '浅青'],
      ['#347EC4', '蓝'],
      ['#007FFF', '蓝'],
      ['#7D58C2', '紫'],
      ['#B57EDC', '紫'],
      ['#FF00FF', '品红'],
      ['#800080', '深紫'], // same hue angle as magenta, far less chromatic
      ['#C2388A', '品红'],
      ['#FFC0CB', '浅红'],
      ['#FFFFFF', '纯白/浅背景'],
      ['#808080', '中灰'],
    ]
    for (const [hex, name] of cases) expect(describeColorZh(hexToRgb(hex)), hex).toBe(name)
  })
})

describe('Palette extraction on real-world graphics (regression checks from the self-audit)', () => {
  const w = 200
  const h = 150

  it('keeps pale tints categorical so their confusion is detected', () => {
    // Pale pink and pale green zones differ clearly in normal vision but collapse under deutan
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    fillRect(buf, w, 10, 10, 90, 130, hexToRgb('#FBE3E3'))
    fillRect(buf, w, 110, 10, 80, 130, hexToRgb('#E3F1E4'))
    const palette = extractPaletteFromRgba(buf, w, h, 14)
    expect(palette.filter((c) => c.isNeutral).map((c) => c.hex)).toEqual(['#FFFFFF'])
    const conflicts = detectColorConflicts(palette)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].risk).toBe('high')
    expect(conflicts[0].worstSimulatedDeltaE).toBeLessThan(2)
  })

  it('treats a tinted page background as neutral but never a dominant saturated category', () => {
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, hexToRgb('#FDF1E7')) // cream background, 70% of the image
    fillRect(buf, w, 10, 10, 60, 100, hexToRgb('#D24B4B'))
    fillRect(buf, w, 120, 10, 50, 100, hexToRgb('#4D984B'))
    const palette = extractPaletteFromRgba(buf, w, h, 14)
    expect(palette.find((c) => c.hex === '#FDF1E7')?.isNeutral).toBe(true)
    expect(palette.find((c) => c.hex === '#D24B4B')?.isNeutral).toBe(false)

    // The user's case: two near-identical reds covering most of a white image
    const reds = new Uint8ClampedArray(w * h * 4)
    fillRect(reds, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    fillRect(reds, w, 10, 10, 90, 130, hexToRgb('#D24B4B'))
    fillRect(reds, w, 110, 10, 80, 130, hexToRgb('#D44E4E'))
    expect(extractPaletteFromRgba(reds, w, h, 14, { lossless: true }).filter((c) => !c.isNeutral)).toHaveLength(1)
  })

  it('folds tiny shade clusters into the color they belong to instead of using palette slots', () => {
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    fillRect(buf, w, 20, 20, 60, 110, hexToRgb('#54B464')) // green bars
    fillRect(buf, w, 20, 20, 60, 4, hexToRgb('#73A467')) // darker top edge (shade)
    fillRect(buf, w, 120, 20, 60, 110, hexToRgb('#D02D42')) // red bars
    const palette = extractPaletteFromRgba(buf, w, h, 14)
    const chromatic = palette.filter((c) => !c.isNeutral).map((c) => c.hex)
    expect(chromatic).toEqual(expect.arrayContaining(['#54B464', '#D02D42']))
    expect(chromatic.filter((h) => Math.abs(parseInt(h.slice(3, 5), 16) - 0xa4) < 3)).toHaveLength(0)
    expect(countEvaluablePairs(palette)).toBe(1)
  })

  it('folds tiny label tints in the SVG weight path instead of comparing them as categories', () => {
    // Two label colors that are near-white tints (0.3% of the design each) are not categories
    const weights = new Map<string, number>([
      ['#F7F8FA', 200],
      ['#262C38', 120],
      ['#51994E', 22],
      ['#D44C4C', 20],
      ['#F2FFF2', 1],
      ['#F6F0FF', 1],
    ])
    const palette = extractPaletteFromColorWeights(weights, 14)
    expect(palette.map((c) => c.hex)).toEqual(['#F7F8FA', '#262C38', '#51994E', '#D44C4C'])
    expect(detectColorConflicts(palette)).toHaveLength(1)

    // A category color that only appears in labels still counts when nothing larger is close to it
    const textOnly = new Map<string, number>([
      ['#F7F8FA', 200],
      ['#262C38', 100],
      ['#D24B4B', 2],
      ['#4D984B', 2],
    ])
    expect(extractPaletteFromColorWeights(textOnly, 14).map((c) => c.hex)).toEqual(['#F7F8FA', '#262C38', '#D24B4B', '#4D984B'])
  })

  it('keeps more than six categorical colors in the palette', () => {
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    const ten = ['#D24B4B', '#4D984B', '#347EC4', '#E4893B', '#7D58C2', '#3BA19B', '#C2388A', '#8B9A2B', '#5B3A8E', '#B5651D']
    ten.forEach((hex, i) => fillRect(buf, w, 5 + (i % 5) * 38, 10 + Math.floor(i / 5) * 65, 30, 55, hexToRgb(hex)))
    const palette = extractPaletteFromRgba(buf, w, h, 14)
    expect(palette.filter((c) => !c.isNeutral)).toHaveLength(ten.length)
  })
})

describe('Near-identical colors must not produce a misleading clean result', () => {
  const w = 200
  const h = 150

  function twoReds(blendRow: boolean) {
    const buf = new Uint8ClampedArray(w * h * 4)
    fillRect(buf, w, 0, 0, w, h, { r: 255, g: 255, b: 255 })
    fillRect(buf, w, 10, 10, 90, 130, hexToRgb('#D24B4B'))
    fillRect(buf, w, 110, 10, 80, 130, hexToRgb('#D44E4E'))
    if (blendRow) fillRect(buf, w, 10, 140, 90, 4, { r: 233, g: 173, b: 173 }) // anti-aliasing-like blend toward white
    return buf
  }

  it('reports two almost identical reds as merged and leaves nothing to evaluate', () => {
    const palette = extractPaletteFromRgba(twoReds(false), w, h, 8, { lossless: true })
    const chromatic = palette.filter((c) => !c.isNeutral)
    expect(chromatic).toHaveLength(1)
    expect(chromatic[0].nearIdentical?.count).toBe(2)
    expect(chromatic[0].nearIdentical?.hexes).toEqual(['#D24B4B', '#D44E4E'])
    expect(chromatic[0].nearIdentical?.maxDeltaE).toBeLessThan(1.5)
    expect(countEvaluablePairs(palette)).toBe(0)
    expect(detectColorConflicts(palette)).toHaveLength(0)
    expect(generateOptimizationSchemes(palette, new Set())[0].minMultiCvdDeltaE).toBe(100)
  })

  it('does not mistake anti-aliasing blends for near-identical design colors', () => {
    const palette = extractPaletteFromRgba(twoReds(true), w, h, 8, { lossless: true })
    expect(palette.find((c) => c.hex === '#D44E4E')?.nearIdentical).toBeUndefined()
  })

  it('keeps compression noise out of the report for lossy images', () => {
    const palette = extractPaletteFromRgba(twoReds(false), w, h, 8, { lossless: false })
    expect(palette.every((c) => c.nearIdentical === undefined)).toBe(true)
  })

  it('lists palette colors that are already close in normal vision as not evaluated', () => {
    const palette = extractPaletteFromColorWeights(new Map([['#FFFFFF', 200], ['#D24B4B', 10], ['#DE6A6A', 10], ['#347EC4', 10]]))
    const same = findSameRolePairs(palette)
    expect(same.map((p) => [p.a.hex, p.b.hex])).toEqual([['#D24B4B', '#DE6A6A']])
    expect(countEvaluablePairs(palette)).toBe(2)
  })
})

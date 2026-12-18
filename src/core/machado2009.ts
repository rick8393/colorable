import type { CVDType, Matrix3x3, RGB, SeverityCVDType } from './types'
import { clamp01, linearChannelToSrgb, rgbToLinear, srgbChannelToLinear } from './colorSpace'

/**
 * Pre-computed 3×3 linear-RGB transformation matrices from:
 * Machado, G. M., Oliveira, M. M., & Fernandes, L. A. F. (2009).
 * "A Physiologically-based Model for Simulation of Color Vision Deficiency."
 * IEEE Transactions on Visualization and Computer Graphics, 15(6), 1291–1298.
 * DOI: 10.1109/TVCG.2009.113
 *
 * Source: Table 1 on the authors' project page (UFRGS), which also recommends linear
 * interpolation between tabulated severities for intermediate values.
 * Each matrix operates in Linear RGB space (NOT gamma-encoded sRGB).
 */
const IDENTITY_MATRIX: Matrix3x3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]

export const MACHADO_2009_MATRICES: Record<SeverityCVDType, Record<number, Matrix3x3>> = {
  protan: {
    0: IDENTITY_MATRIX,
    0.1: [
      [0.856167, 0.182038, -0.038205],
      [0.029342, 0.955115, 0.015544],
      [-0.00288, -0.001563, 1.004443],
    ],
    0.2: [
      [0.734766, 0.334872, -0.069637],
      [0.05184, 0.919198, 0.028963],
      [-0.004928, -0.004209, 1.009137],
    ],
    0.3: [
      [0.630323, 0.465641, -0.095964],
      [0.069181, 0.890046, 0.040773],
      [-0.006308, -0.007724, 1.014032],
    ],
    0.4: [
      [0.539009, 0.579343, -0.118352],
      [0.082546, 0.866121, 0.051332],
      [-0.007136, -0.011959, 1.019095],
    ],
    0.5: [
      [0.458064, 0.679578, -0.137642],
      [0.092785, 0.846313, 0.060902],
      [-0.007494, -0.016807, 1.024301],
    ],
    0.6: [
      [0.38545, 0.769005, -0.154455],
      [0.100526, 0.829802, 0.069673],
      [-0.007442, -0.02219, 1.029632],
    ],
    0.7: [
      [0.319627, 0.849633, -0.169261],
      [0.106241, 0.815969, 0.07779],
      [-0.007025, -0.028051, 1.035076],
    ],
    0.8: [
      [0.259411, 0.923008, -0.18242],
      [0.110296, 0.80434, 0.085364],
      [-0.006276, -0.034346, 1.040622],
    ],
    0.9: [
      [0.203876, 0.990338, -0.194214],
      [0.112975, 0.794542, 0.092483],
      [-0.005222, -0.041043, 1.046265],
    ],
    1: [
      [0.152286, 1.052583, -0.204868],
      [0.114503, 0.786281, 0.099216],
      [-0.003882, -0.048116, 1.051998],
    ],
  },
  deutan: {
    0: IDENTITY_MATRIX,
    0.1: [
      [0.866435, 0.177704, -0.044139],
      [0.049567, 0.939063, 0.01137],
      [-0.003453, 0.007233, 0.99622],
    ],
    0.2: [
      [0.760729, 0.319078, -0.079807],
      [0.090568, 0.889315, 0.020117],
      [-0.006027, 0.013325, 0.992702],
    ],
    0.3: [
      [0.675425, 0.43385, -0.109275],
      [0.125303, 0.847755, 0.026942],
      [-0.00795, 0.018572, 0.989378],
    ],
    0.4: [
      [0.605511, 0.52856, -0.134071],
      [0.155318, 0.812366, 0.032316],
      [-0.009376, 0.023176, 0.9862],
    ],
    0.5: [
      [0.547494, 0.607765, -0.155259],
      [0.181692, 0.781742, 0.036566],
      [-0.01041, 0.027275, 0.983136],
    ],
    0.6: [
      [0.498864, 0.674741, -0.173604],
      [0.205199, 0.754872, 0.039929],
      [-0.011131, 0.030969, 0.980162],
    ],
    0.7: [
      [0.457771, 0.731899, -0.18967],
      [0.226409, 0.731012, 0.042579],
      [-0.011595, 0.034333, 0.977261],
    ],
    0.8: [
      [0.422823, 0.781057, -0.203881],
      [0.245752, 0.709602, 0.044646],
      [-0.011843, 0.037423, 0.974421],
    ],
    0.9: [
      [0.392952, 0.82361, -0.216562],
      [0.263559, 0.69021, 0.046232],
      [-0.01191, 0.040281, 0.97163],
    ],
    1: [
      [0.367322, 0.860646, -0.227968],
      [0.280085, 0.672501, 0.047413],
      [-0.01182, 0.04294, 0.968881],
    ],
  },
  tritan: {
    0: IDENTITY_MATRIX,
    0.1: [
      [0.92667, 0.092514, -0.019184],
      [0.021191, 0.964503, 0.014306],
      [0.008437, 0.054813, 0.93675],
    ],
    0.2: [
      [0.89572, 0.13333, -0.02905],
      [0.029997, 0.9454, 0.024603],
      [0.013027, 0.104707, 0.882266],
    ],
    0.3: [
      [0.905871, 0.127791, -0.033662],
      [0.026856, 0.941251, 0.031893],
      [0.01341, 0.148296, 0.838294],
    ],
    0.4: [
      [0.948035, 0.08949, -0.037526],
      [0.014364, 0.946792, 0.038844],
      [0.010853, 0.193991, 0.795156],
    ],
    0.5: [
      [1.017277, 0.027029, -0.044306],
      [-0.006113, 0.958479, 0.047634],
      [0.006379, 0.248708, 0.744913],
    ],
    0.6: [
      [1.104996, -0.046633, -0.058363],
      [-0.032137, 0.971635, 0.060503],
      [0.001336, 0.317922, 0.680742],
    ],
    0.7: [
      [1.193214, -0.109812, -0.083402],
      [-0.058496, 0.97941, 0.079086],
      [-0.002346, 0.403492, 0.598854],
    ],
    0.8: [
      [1.257728, -0.139648, -0.118081],
      [-0.078003, 0.975409, 0.102594],
      [-0.003316, 0.501214, 0.502102],
    ],
    0.9: [
      [1.278864, -0.125333, -0.153531],
      [-0.084748, 0.957674, 0.127074],
      [-0.000989, 0.601151, 0.399838],
    ],
    1: [
      [1.255528, -0.076749, -0.178779],
      [-0.078411, 0.930809, 0.147602],
      [0.004733, 0.691367, 0.3039],
    ],
  },
}

/** Tabulated severities published by the authors; intermediate values are interpolated */
const ANCHOR_SEVERITIES = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0] as const

/**
 * Interpolate the Machado et al. (2009) 3×3 linear RGB matrix for any severity in [0, 1].
 */
export function getMachadoMatrix(type: CVDType, severity: number): Matrix3x3 {
  if (type === 'normal') {
    return IDENTITY_MATRIX
  }
  const s = clamp01(severity)
  if (s <= 0) {
    return IDENTITY_MATRIX
  }

  const table = MACHADO_2009_MATRICES[type]
  if (table[s]) {
    return table[s]
  }

  // Find bracketing anchor severities
  let lowerIdx = 0
  for (let i = 0; i < ANCHOR_SEVERITIES.length - 1; i++) {
    if (s >= ANCHOR_SEVERITIES[i] && s <= ANCHOR_SEVERITIES[i + 1]) {
      lowerIdx = i
      break
    }
  }

  const s0 = ANCHOR_SEVERITIES[lowerIdx]
  const s1 = ANCHOR_SEVERITIES[lowerIdx + 1]
  const t = (s - s0) / (s1 - s0)
  const m0 = table[s0]
  const m1 = table[s1]

  return [
    [
      m0[0][0] + (m1[0][0] - m0[0][0]) * t,
      m0[0][1] + (m1[0][1] - m0[0][1]) * t,
      m0[0][2] + (m1[0][2] - m0[0][2]) * t,
    ],
    [
      m0[1][0] + (m1[1][0] - m0[1][0]) * t,
      m0[1][1] + (m1[1][1] - m0[1][1]) * t,
      m0[1][2] + (m1[1][2] - m0[1][2]) * t,
    ],
    [
      m0[2][0] + (m1[2][0] - m0[2][0]) * t,
      m0[2][1] + (m1[2][1] - m0[2][1]) * t,
      m0[2][2] + (m1[2][2] - m0[2][2]) * t,
    ],
  ]
}

/**
 * Simulate a single Linear RGB triplet using a pre-fetched Machado 3×3 matrix.
 */
export function simulateLinearRgb(
  rLin: number,
  gLin: number,
  bLin: number,
  matrix: Matrix3x3,
): [number, number, number] {
  const outR = matrix[0][0] * rLin + matrix[0][1] * gLin + matrix[0][2] * bLin
  const outG = matrix[1][0] * rLin + matrix[1][1] * gLin + matrix[1][2] * bLin
  const outB = matrix[2][0] * rLin + matrix[2][1] * gLin + matrix[2][2] * bLin
  return [clamp01(outR), clamp01(outG), clamp01(outB)]
}

/**
 * Simulate a single sRGB [0..255] color under Machado et al. (2009) with proper
 * sRGB -> Linear RGB -> Matrix -> sRGB conversion.
 */
export function simulateRgb(rgb: RGB, type: CVDType, severity = 1.0): RGB {
  if (type === 'normal' || severity <= 0) {
    return { r: rgb.r, g: rgb.g, b: rgb.b }
  }
  const matrix = getMachadoMatrix(type, severity)
  const lin = rgbToLinear(rgb)
  const [sr, sg, sb] = simulateLinearRgb(lin.r, lin.g, lin.b, matrix)
  return {
    r: Math.round(linearChannelToSrgb(sr) * 255),
    g: Math.round(linearChannelToSrgb(sg) * 255),
    b: Math.round(linearChannelToSrgb(sb) * 255),
  }
}

/**
 * High-speed in-place pixel buffer simulation on RGBA Uint8ClampedArray
 * using a precomputed 256-entry sRGB->Linear LUT and 4096-entry Linear->sRGB LUT.
 * Strictly implements IEC 61966-2-1 transfer + Machado et al. (2009) 3×3 linear matrix.
 */
const SRGB_TO_LIN_LUT = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  SRGB_TO_LIN_LUT[i] = srgbChannelToLinear(i / 255)
}

const LIN_TO_SRGB_LUT_SIZE = 4096
const LIN_TO_SRGB_LUT = new Uint8Array(LIN_TO_SRGB_LUT_SIZE + 1)
for (let i = 0; i <= LIN_TO_SRGB_LUT_SIZE; i++) {
  LIN_TO_SRGB_LUT[i] = Math.round(linearChannelToSrgb(i / LIN_TO_SRGB_LUT_SIZE) * 255)
}

export function simulateRgbaBuffer(
  source: Uint8ClampedArray,
  target: Uint8ClampedArray,
  type: CVDType,
  severity = 1.0,
): void {
  const len = source.length
  if (type === 'normal' || severity <= 0) {
    target.set(source)
    return
  }

  const m = getMachadoMatrix(type, severity)
  const m00 = m[0][0]
  const m01 = m[0][1]
  const m02 = m[0][2]
  const m10 = m[1][0]
  const m11 = m[1][1]
  const m12 = m[1][2]
  const m20 = m[2][0]
  const m21 = m[2][1]
  const m22 = m[2][2]

  const maxIdx = LIN_TO_SRGB_LUT_SIZE

  for (let i = 0; i < len; i += 4) {
    const rLin = SRGB_TO_LIN_LUT[source[i]]
    const gLin = SRGB_TO_LIN_LUT[source[i + 1]]
    const bLin = SRGB_TO_LIN_LUT[source[i + 2]]

    let or = m00 * rLin + m01 * gLin + m02 * bLin
    let og = m10 * rLin + m11 * gLin + m12 * bLin
    let ob = m20 * rLin + m21 * gLin + m22 * bLin

    if (or < 0) or = 0
    else if (or > 1) or = 1
    if (og < 0) og = 0
    else if (og > 1) og = 1
    if (ob < 0) ob = 0
    else if (ob > 1) ob = 1

    target[i] = LIN_TO_SRGB_LUT[(or * maxIdx + 0.5) | 0]
    target[i + 1] = LIN_TO_SRGB_LUT[(og * maxIdx + 0.5) | 0]
    target[i + 2] = LIN_TO_SRGB_LUT[(ob * maxIdx + 0.5) | 0]
    target[i + 3] = source[i + 3]
  }
}

export const ALL_SEVERITY_CVD_TYPES: readonly SeverityCVDType[] = [
  'protan',
  'deutan',
  'tritan',
] as const

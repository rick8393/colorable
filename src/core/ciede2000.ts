import type { DeltaE2000Result, Lab, RGB } from './types'
import { rgbToLab } from './colorSpace'

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/**
 * Exact CIEDE2000 perceptual color difference (ΔE00) per:
 * Sharma, G., Wu, W., & Dalal, E. N. (2005).
 * "The CIEDE2000 color-difference formula: Implementation notes, supplementary test data, and mathematical observations."
 * Color Research & Application, 30(1), 21–30.
 *
 * Default parametric factors: kL = kC = kH = 1.
 */
export function ciede2000FromLab(
  lab1: Lab,
  lab2: Lab,
  kL = 1,
  kC = 1,
  kH = 1,
): DeltaE2000Result {
  const { L: L1, a: a1, b: b1 } = lab1
  const { L: L2, a: a2, b: b2 } = lab2

  const C1 = Math.hypot(a1, b1)
  const C2 = Math.hypot(a2, b2)
  const Cbar = (C1 + C2) * 0.5

  const Cbar7 = Math.pow(Cbar, 7)
  const pow25_7 = 6103515625 // 25^7 = 6103515625
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + pow25_7)))

  const a1p = (1 + G) * a1
  const a2p = (1 + G) * a2

  const C1p = Math.hypot(a1p, b1)
  const C2p = Math.hypot(a2p, b2)

  // Hue angles h1', h2' in degrees [0, 360)
  const h1p =
    C1p === 0 || (b1 === 0 && a1p === 0)
      ? 0
      : ((Math.atan2(b1, a1p) * RAD_TO_DEG) + 360) % 360
  const h2p =
    C2p === 0 || (b2 === 0 && a2p === 0)
      ? 0
      : ((Math.atan2(b2, a2p) * RAD_TO_DEG) + 360) % 360

  // Step 1 deltas
  const dLp = L2 - L1
  const dCp = C2p - C1p

  // Δh'
  const C1pC2p = C1p * C2p
  let dhp = 0
  if (C1pC2p !== 0) {
    const diff = h2p - h1p
    if (Math.abs(diff) <= 180) {
      dhp = diff
    } else if (diff > 180) {
      dhp = diff - 360
    } else {
      dhp = diff + 360
    }
  }

  // ΔH'
  const dHp = 2 * Math.sqrt(C1pC2p) * Math.sin((dhp * 0.5) * DEG_TO_RAD)

  // Step 2: CIEDE2000 weighting functions
  const Lbarp = (L1 + L2) * 0.5
  const Cbarp = (C1p + C2p) * 0.5

  let hbarp: number
  if (C1pC2p === 0) {
    hbarp = h1p + h2p
  } else if (Math.abs(h1p - h2p) <= 180) {
    hbarp = (h1p + h2p) * 0.5
  } else if (h1p + h2p < 360) {
    hbarp = (h1p + h2p + 360) * 0.5
  } else {
    hbarp = (h1p + h2p - 360) * 0.5
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * DEG_TO_RAD) +
    0.24 * Math.cos(2 * hbarp * DEG_TO_RAD) +
    0.32 * Math.cos((3 * hbarp + 6) * DEG_TO_RAD) -
    0.2 * Math.cos((4 * hbarp - 63) * DEG_TO_RAD)

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2))
  const Cbarp7 = Math.pow(Cbarp, 7)
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + pow25_7))

  const LbarpMinus50Sq = (Lbarp - 50) * (Lbarp - 50)
  const SL = 1 + (0.015 * LbarpMinus50Sq) / Math.sqrt(20 + LbarpMinus50Sq)
  const SC = 1 + 0.045 * Cbarp
  const SH = 1 + 0.015 * Cbarp * T
  const RT = -Math.sin(2 * dTheta * DEG_TO_RAD) * RC

  const termL = dLp / (kL * SL)
  const termC = dCp / (kC * SC)
  const termH = dHp / (kH * SH)

  const deltaESq = termL * termL + termC * termC + termH * termH + RT * termC * termH
  const deltaE = Math.sqrt(Math.max(0, deltaESq))

  return {
    deltaE,
    deltaL: termL,
    deltaC: termC,
    deltaH: termH,
  }
}

export function ciede2000FromRgb(rgb1: RGB, rgb2: RGB): DeltaE2000Result {
  return ciede2000FromLab(rgbToLab(rgb1), rgbToLab(rgb2))
}

/**
 * Fast squared Euclidean distance in Lab space for inner clustering loops.
 */
export function labDistanceSq(lab1: Lab, lab2: Lab): number {
  const dL = lab1.L - lab2.L
  const da = lab1.a - lab2.a
  const db = lab1.b - lab2.b
  return dL * dL + da * da + db * db
}

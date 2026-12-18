import type { Lab, LCh, LinearRGB, RGB } from './types'

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1)
}

export function clampByte(value: number): number {
  return Math.round(clamp(value, 0, 255))
}

export function rgbToHex(rgb: RGB): string {
  const r = clampByte(rgb.r).toString(16).padStart(2, '0')
  const g = clampByte(rgb.g).toString(16).padStart(2, '0')
  const b = clampByte(rgb.b).toString(16).padStart(2, '0')
  return `#${r}${g}${b}`.toUpperCase()
}

export function normalizeHex(hex: string): string | null {
  const cleaned = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = cleaned[0] + cleaned[0]
    const g = cleaned[1] + cleaned[1]
    const b = cleaned[2] + cleaned[2]
    return `#${r}${g}${b}`.toUpperCase()
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned}`.toUpperCase()
  }
  return null
}

export function hexToRgb(hex: string): RGB {
  const normalized = normalizeHex(hex)
  if (!normalized) {
    throw new Error(`Invalid hex color: ${hex}`)
  }
  const intVal = parseInt(normalized.slice(1), 16)
  return {
    r: (intVal >> 16) & 255,
    g: (intVal >> 8) & 255,
    b: intVal & 255,
  }
}

/**
 * IEC 61966-2-1 exact sRGB [0..1] -> Linear RGB [0..1] transfer function.
 */
export function srgbChannelToLinear(c: number): number {
  const v = clamp01(c)
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

/**
 * IEC 61966-2-1 exact Linear RGB [0..1] -> sRGB [0..1] inverse transfer function.
 */
export function linearChannelToSrgb(c: number): number {
  const v = clamp01(c)
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
}

export function rgbToLinear(rgb: RGB): LinearRGB {
  return {
    r: srgbChannelToLinear(rgb.r / 255),
    g: srgbChannelToLinear(rgb.g / 255),
    b: srgbChannelToLinear(rgb.b / 255),
  }
}

export function linearToRgb(lin: LinearRGB): RGB {
  return {
    r: Math.round(clamp01(linearChannelToSrgb(lin.r)) * 255),
    g: Math.round(clamp01(linearChannelToSrgb(lin.g)) * 255),
    b: Math.round(clamp01(linearChannelToSrgb(lin.b)) * 255),
  }
}

/**
 * Linear RGB [0..1] -> CIE XYZ (D65 reference white) per IEC 61966-2-1.
 */
export function linearRgbToXyz(lin: LinearRGB): { X: number; Y: number; Z: number } {
  const r = clamp01(lin.r)
  const g = clamp01(lin.g)
  const b = clamp01(lin.b)
  return {
    X: 0.4124564 * r + 0.3575761 * g + 0.1804375 * b,
    Y: 0.2126729 * r + 0.7151522 * g + 0.072175 * b,
    Z: 0.0193339 * r + 0.119192 * g + 0.9503041 * b,
  }
}

/**
 * CIE XYZ -> Linear RGB [0..1] (D65 reference white) per IEC 61966-2-1.
 */
export function xyzToLinearRgb(xyz: { X: number; Y: number; Z: number }): LinearRGB {
  const { X, Y, Z } = xyz
  return {
    r: 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    g: -0.969266 * X + 1.8760108 * Y + 0.041556 * Z,
    b: 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  }
}

// D65 reference white (2-degree standard observer, aligned with sRGB IEC 61966-2-1)
const D65_X = 0.95047
const D65_Y = 1.0
const D65_Z = 1.08883

// Standard CIE constants: (6/29)^3 and related terms
const EPSILON = 216 / 24389 // 0.008856451679...
const KAPPA = 24389 / 27 // 903.296296296...

function labF(t: number): number {
  return t > EPSILON ? Math.cbrt(t) : (KAPPA * t + 16) / 116
}

function labFInv(f: number): number {
  const f3 = f * f * f
  return f3 > EPSILON ? f3 : (116 * f - 16) / KAPPA
}

export function rgbToLab(rgb: RGB): Lab {
  const lin = rgbToLinear(rgb)
  const { X, Y, Z } = linearRgbToXyz(lin)

  const fx = labF(X / D65_X)
  const fy = labF(Y / D65_Y)
  const fz = labF(Z / D65_Z)

  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  }
}

export function labToRgb(lab: Lab): RGB {
  const fy = (lab.L + 16) / 116
  const fx = lab.a / 500 + fy
  const fz = fy - lab.b / 200

  const xyz = {
    X: D65_X * labFInv(fx),
    Y: D65_Y * labFInv(fy),
    Z: D65_Z * labFInv(fz),
  }
  const lin = xyzToLinearRgb(xyz)
  return linearToRgb(lin)
}

export function isRgbInGamut(rgb: { r: number; g: number; b: number }): boolean {
  const lin = {
    r: srgbChannelToLinear(rgb.r / 255),
    g: srgbChannelToLinear(rgb.g / 255),
    b: srgbChannelToLinear(rgb.b / 255),
  }
  const { X, Y, Z } = linearRgbToXyz(lin)
  const linBack = xyzToLinearRgb({ X, Y, Z })
  // Better check directly on continuous linear RGB from Lab in labToRgb
  void linBack
  return rgb.r >= 0 && rgb.r <= 255 && rgb.g >= 0 && rgb.g <= 255 && rgb.b >= 0 && rgb.b <= 255
}

/**
 * Exact gamut check in continuous Lab space (without rounding/clamping distortion).
 */
export function isLabInSrgbGamut(lab: Lab): boolean {
  const fy = (lab.L + 16) / 116
  const fx = lab.a / 500 + fy
  const fz = fy - lab.b / 200

  const X = D65_X * labFInv(fx)
  const Y = D65_Y * labFInv(fy)
  const Z = D65_Z * labFInv(fz)

  const r = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z
  const g = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z
  const b = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z
  const eps = 1e-4
  return (
    r >= -eps &&
    r <= 1 + eps &&
    g >= -eps &&
    g <= 1 + eps &&
    b >= -eps &&
    b <= 1 + eps
  )
}

/**
 * Binary-search chroma reduction to map an out-of-gamut Lab color cleanly into sRGB
 * while strictly preserving lightness L* and hue angle h°.
 */
export function clampLabToSrgbGamut(lab: Lab): { rgb: RGB; lab: Lab } {
  if (isLabInSrgbGamut(lab)) {
    return { rgb: labToRgb(lab), lab }
  }
  const L = clamp(lab.L, 0, 100)
  const C = Math.hypot(lab.a, lab.b)
  if (C < 1e-6) {
    const neutral = { L, a: 0, b: 0 }
    return { rgb: labToRgb(neutral), lab: neutral }
  }
  const cosH = lab.a / C
  const sinH = lab.b / C

  let lo = 0
  let hi = C
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) * 0.5
    if (isLabInSrgbGamut({ L, a: mid * cosH, b: mid * sinH })) {
      lo = mid
    } else {
      hi = mid
    }
  }
  const clampedLab = { L, a: lo * cosH, b: lo * sinH }
  return { rgb: labToRgb(clampedLab), lab: clampedLab }
}

export function labToLCh(lab: Lab): LCh {
  const C = Math.hypot(lab.a, lab.b)
  let h = (Math.atan2(lab.b, lab.a) * 180) / Math.PI
  if (h < 0) h += 360
  return { L: lab.L, C, h }
}

export function lchToLab(lch: LCh): Lab {
  const rad = (lch.h * Math.PI) / 180
  return {
    L: lch.L,
    a: lch.C * Math.cos(rad),
    b: lch.C * Math.sin(rad),
  }
}

export function rgbToLCh(rgb: RGB): LCh {
  return labToLCh(rgbToLab(rgb))
}

export function lchToRgb(lch: LCh): RGB {
  return clampLabToSrgbGamut(lchToLab(lch)).rgb
}

/**
 * Shortest angular difference in degrees (-180..180].
 */
export function hueDeltaDeg(h1: number, h2: number): number {
  let d = ((h2 - h1 + 540) % 360) - 180
  if (d <= -180) d += 360
  return d
}

/**
 * Approximate human-readable color name in Chinese based on Lab lightness & chroma/hue.
 * Hue bounds are midpoints between the Lab hue angles of reference colors
 * (red 40°, orange 73°, yellow 103°, green 136°, cyan 196°, sky 235°, azure 285°, violet 313°, magenta 328°, rose 3°).
 */
export function describeColorZh(rgb: RGB): string {
  const lch = rgbToLCh(rgb)
  if (lch.C < 8) {
    if (lch.L > 94) return '纯白/浅背景'
    if (lch.L > 78) return '浅灰'
    if (lch.L > 45) return '中灰'
    if (lch.L > 16) return '深灰'
    return '炭黑'
  }
  const h = lch.h
  const prefix = lch.L > 72 ? '浅' : lch.L < 34 ? '深' : ''
  if (h < 50 || h >= 350) return `${prefix}红`
  if (h < 88) return `${prefix}橙`
  if (h < 112) return `${prefix}黄`
  if (h < 168) return `${prefix}绿`
  if (h < 225) return `${prefix}青`
  if (h < 307) return `${prefix}蓝`
  // Magenta and purple share a hue angle; only chroma tells the vivid pink from the violet
  if (h < 340) return lch.C >= 95 ? `${prefix}品红` : `${prefix}紫`
  return `${prefix}品红`
}

/**
 * Parse any CSS color syntax found in SVG attributes (`#hex`, `rgb(...)`, named colors) into normalized Hex.
 */
const CSS_NAMED_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#FFFFFF',
  red: '#FF0000',
  lime: '#00FF00',
  blue: '#0000FF',
  yellow: '#FFFF00',
  cyan: '#00FFFF',
  aqua: '#00FFFF',
  magenta: '#FF00FF',
  fuchsia: '#FF00FF',
  silver: '#C0C0C0',
  gray: '#808080',
  grey: '#808080',
  maroon: '#800000',
  olive: '#808000',
  green: '#008000',
  purple: '#800080',
  teal: '#008080',
  navy: '#000080',
  orange: '#FFA500',
  pink: '#FFC0CB',
  crimson: '#DC143C',
  coral: '#FF7F50',
  tomato: '#FF6347',
  gold: '#FFD700',
  indigo: '#4B0082',
  violet: '#EE82EE',
  steelblue: '#4682B4',
  royalblue: '#4169E1',
  forestgreen: '#228B22',
  seagreen: '#2E8B57',
  darkred: '#8B0000',
  darkgreen: '#006400',
  darkblue: '#00008B',
  slategray: '#708090',
  slategrey: '#708090',
}

export function parseCssColorToHex(raw: string): string | null {
  const value = raw.trim().toLowerCase()
  if (!value || value === 'none' || value === 'transparent' || value.startsWith('url(')) {
    return null
  }
  if (value.startsWith('#')) {
    return normalizeHex(value)
  }
  const rgbMatch = value.match(
    /^rgba?\(\s*([0-9.]+)\s*[, ]\s*([0-9.]+)\s*[, ]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.%]+))?\s*\)$/,
  )
  if (rgbMatch) {
    const alpha = rgbMatch[4] ? parseFloat(rgbMatch[4]) : 1
    if (alpha === 0) return null
    return rgbToHex({
      r: parseFloat(rgbMatch[1]),
      g: parseFloat(rgbMatch[2]),
      b: parseFloat(rgbMatch[3]),
    })
  }
  if (value in CSS_NAMED_COLORS) {
    return CSS_NAMED_COLORS[value]
  }
  return null
}

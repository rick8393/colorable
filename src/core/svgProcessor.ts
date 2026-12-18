import { normalizeHex, parseCssColorToHex } from './colorSpace'
import type { OptimizedColorMapping } from './types'

const PAINT_ATTRS = ['fill', 'stroke', 'stop-color'] as const
/**
 * A paint declaration starts at the beginning of a block or after `;`,
 * so it never matches inside `stroke-width` or a custom property such as `--fill`.
 * Group 1 keeps the leading boundary, property and spacing exactly as written.
 */
const CSS_PAINT_DECL = /((?:^|[;{])\s*(fill|stroke|stop-color)\s*:\s*)([^;}]+)/gi

export interface ParsedSvgInfo {
  width: number
  height: number
  /** hex -> visual weight (element count plus covered area, including inherited paint) */
  colorWeights: Map<string, number>
}

export interface StyleRule {
  /** Selector text as written, e.g. `.a, .b` */
  selector: string
  /** `(property, value)` pairs; the value keeps `!important` */
  declarations: Array<[string, string]>
}

function ownPaintColors(el: Element): Set<string> {
  const colors = new Set<string>()
  for (const attr of PAINT_ATTRS) {
    const hex = parseCssColorToHex(el.getAttribute(attr) ?? '')
    if (hex) colors.add(hex)
  }
  const style = el.getAttribute('style')
  if (style) {
    for (const [, value] of paintDeclarations(style)) {
      const hex = parseCssColorToHex(value)
      if (hex) colors.add(hex)
    }
  }
  return colors
}

/** `(fill|stroke|stop-color): value` pairs found in a CSS declaration block */
function paintDeclarations(declarations: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  declarations.replace(CSS_PAINT_DECL, (_all, _lead: string, prop: string, value: string) => {
    pairs.push([prop.toLowerCase(), value.trim()])
    return ''
  })
  return pairs
}

/**
 * Every top-level stylesheet rule that sets a paint property, as `{ selector, declarations }`.
 * Conditional containers such as `@media` / `@supports` are skipped: whether they apply
 * depends on the viewing condition, so their colors must not count as part of the design.
 */
export function parseStyleRules(css: string): StyleRule[] {
  const rules: StyleRule[] = []
  let pos = 0
  while (pos < css.length) {
    const open = css.indexOf('{', pos)
    if (open < 0) break
    const close = matchingBrace(css, open)
    if (close < 0) break
    const selector = css.slice(pos, open).trim()
    const isPlainRule = css.indexOf('}', open) === close && !selector.startsWith('@')
    if (isPlainRule) {
      const declarations = paintDeclarations(css.slice(open + 1, close))
      if (declarations.length > 0) rules.push({ selector, declarations })
    }
    pos = close + 1
  }
  return rules
}

/** Index of the `}` that closes the `{` at `open`, or -1 when the stylesheet is truncated */
function matchingBrace(css: string, open: number): number {
  let depth = 0
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return i
  }
  return -1
}

/** Apply `fn` to every element matched by a `<style>` rule that sets a paint property */
function forEachCssPaint(doc: Document, fn: (el: Element, prop: string, value: string) => void) {
  doc.querySelectorAll('style').forEach((styleEl) => {
    for (const rule of parseStyleRules(styleEl.textContent ?? '')) {
      for (const rawSelector of rule.selector.split(',')) {
        const selector = rawSelector.trim()
        if (!selector || selector.startsWith('@')) continue
        let matched: NodeListOf<Element>
        try {
          matched = doc.querySelectorAll(selector)
        } catch {
          continue // unsupported or invalid selector
        }
        matched.forEach((el) => rule.declarations.forEach(([prop, value]) => fn(el, prop, value)))
      }
    }
  })
}

/** Filled area of simple shapes in user units (0 when it cannot be determined) */
function shapeArea(el: Element): number {
  const num = (name: string) => parseFloat(el.getAttribute(name) ?? '')
  switch (el.tagName.toLowerCase()) {
    case 'rect': {
      const w = num('width')
      const h = num('height')
      return Number.isFinite(w) && Number.isFinite(h) ? w * h : 0
    }
    case 'circle': {
      const r = num('r')
      return Number.isFinite(r) ? Math.PI * r * r : 0
    }
    case 'ellipse': {
      const rx = num('rx')
      const ry = num('ry')
      return Number.isFinite(rx) && Number.isFinite(ry) ? Math.PI * rx * ry : 0
    }
    default:
      return 0
  }
}

/**
 * Parse an SVG document: dimensions and the visual weight of every paint color,
 * whether set as an attribute, an inline style or a CSS rule in `<style>`.
 * The vector structure itself is left untouched.
 */
export function parseSvgDocument(svgText: string): ParsedSvgInfo {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  const svgEl = doc.querySelector('svg')

  let width = 800
  let height = 600
  if (svgEl) {
    const parts = (svgEl.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
    const wAttr = parseFloat(svgEl.getAttribute('width') ?? '')
    const hAttr = parseFloat(svgEl.getAttribute('height') ?? '')
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = parts[2]
      height = parts[3]
    } else if (Number.isFinite(wAttr) && Number.isFinite(hAttr) && wAttr > 0 && hAttr > 0) {
      width = wAttr
      height = hAttr
    }
  }
  // A shape covering 0.5% of the canvas weighs as much as one stroked element
  const unitArea = width * height * 0.005

  // Colors assigned through CSS classes or element selectors
  const cssColors = new Map<Element, Set<string>>()
  forEachCssPaint(doc, (el, prop, value) => {
    // An inline declaration of the same property wins over the stylesheet rule
    if (paintDeclarations(el.getAttribute('style') ?? '').some(([name]) => name === prop)) return
    const hex = parseCssColorToHex(value)
    if (!hex) return
    let set = cssColors.get(el)
    if (!set) {
      set = new Set<string>()
      cssColors.set(el, set)
    }
    set.add(hex)
  })
  const paintColors = (el: Element) => {
    const own = ownPaintColors(el)
    cssColors.get(el)?.forEach((hex) => own.add(hex))
    return own
  }

  const colorWeights = new Map<string, number>()
  const addWeight = (colors: Set<string>, weight: number) => {
    for (const hex of colors) colorWeights.set(hex, (colorWeights.get(hex) ?? 0) + weight)
  }

  doc.querySelectorAll('*').forEach((el) => {
    if (el.tagName.toLowerCase() === 'svg') return
    const weight = 1 + shapeArea(el) / unitArea
    const own = paintColors(el)
    if (own.size > 0) {
      addWeight(own, weight)
      return
    }
    // Inherited paint: attribute the element's weight to the nearest ancestor's fill / stroke
    let ancestor = el.parentElement
    while (ancestor && ancestor.tagName.toLowerCase() !== 'svg') {
      const inherited = paintColors(ancestor)
      if (inherited.size > 0) {
        addWeight(inherited, weight)
        return
      }
      ancestor = ancestor.parentElement
    }
  })

  return { width, height, colorWeights }
}

/** Normalized source hex -> replacement hex, for the mappings that actually change a color */
export function buildReplacementMap(mappings: OptimizedColorMapping[]): Map<string, string> {
  const activeMap = new Map<string, string>()
  for (const m of mappings) {
    const from = normalizeHex(m.fromHex)
    const to = normalizeHex(m.toHex)
    if (from && to && from !== to) activeMap.set(from, to)
  }
  return activeMap
}

/** Replace one paint value (`#aabbcc`, `rgb()`, a named color) when it is mapped; anything else is returned as written */
function remapPaintValue(raw: string, activeMap: Map<string, string>): string {
  const value = raw.trim()
  const important = /!important\s*$/i.test(value)
  const hex = parseCssColorToHex(value.replace(/\s*!important\s*$/i, ''))
  const replacement = hex ? activeMap.get(hex) : undefined
  if (!replacement) return raw
  return `${replacement}${important ? ' !important' : ''}${raw.match(/\s*$/)?.[0] ?? ''}`
}

/** Rewrite paint declarations in place, leaving selectors, other properties and spacing untouched */
export function remapPaintDeclarations(css: string, activeMap: Map<string, string>): string {
  return css.replace(CSS_PAINT_DECL, (_all, lead: string, _prop: string, value: string) => `${lead}${remapPaintValue(value, activeMap)}`)
}

/**
 * Replace paint colors (attributes, inline styles, `<style>` rules, gradient stops)
 * in an SVG while preserving all vector geometry, groups, text and editability.
 */
export function replaceColorsInSvg(svgText: string, mappings: OptimizedColorMapping[]): string {
  const activeMap = buildReplacementMap(mappings)
  if (activeMap.size === 0) return svgText

  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  const remap = (raw: string) => remapPaintValue(raw, activeMap)

  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of PAINT_ATTRS) {
      const val = el.getAttribute(attr)
      if (val) el.setAttribute(attr, remap(val))
    }
    const style = el.getAttribute('style')
    if (style) el.setAttribute('style', remapPaintDeclarations(style, activeMap))
  })
  doc.querySelectorAll('style').forEach((styleEl) => {
    if (styleEl.textContent) styleEl.textContent = remapPaintDeclarations(styleEl.textContent, activeMap)
  })

  // Serializing the root element drops the XML declaration that editors expect
  const prolog = svgText.match(/^\s*<\?xml[^>]*\?>/)?.[0] ?? ''
  return prolog + new XMLSerializer().serializeToString(doc.documentElement)
}

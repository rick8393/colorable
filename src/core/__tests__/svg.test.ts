import { describe, expect, it } from 'vitest'
import { buildReplacementMap, parseStyleRules, remapPaintDeclarations } from '../svgProcessor'
import type { OptimizedColorMapping } from '../types'

// Typical of what Illustrator, Figma and Inkscape write into <style>
const CSS = `
  .a { fill: #d24b4b; }
  .b, g > rect.b { fill: #4d984b; stroke: #347ec4; stroke-width: 2; }
  #t { fill: rgb(52, 126, 196); }
  text { stroke : none ; fill:#E4893B !important }
  .c { --fill: #123456; stroke-dasharray: 4 2 }
  @media (min-width: 100px) { .a { fill: #111111 } }
`

const mapping = (fromHex: string, toHex: string) => ({ fromHex, toHex }) as OptimizedColorMapping

describe('SVG <style> rules', () => {
  it('finds the paint of every rule, including the first declaration of a block', () => {
    const rules = parseStyleRules(CSS).map((r) => [r.selector.trim(), r.declarations])
    expect(rules).toEqual([
      ['.a', [['fill', '#d24b4b']]],
      ['.b, g > rect.b', [['fill', '#4d984b'], ['stroke', '#347ec4']]],
      ['#t', [['fill', 'rgb(52, 126, 196)']]],
      ['text', [['stroke', 'none'], ['fill', '#E4893B !important']]],
    ])
  })

  it('ignores rules inside conditional containers and truncated stylesheets', () => {
    expect(parseStyleRules(CSS).some((r) => r.declarations.some(([, v]) => v === '#111111'))).toBe(false)
    expect(parseStyleRules('@font-face { fill: #abc } .x { fill:#123456 }').map((r) => r.selector)).toEqual(['.x'])
    expect(parseStyleRules('@media print { .x { fill: #123456 }')).toEqual([])
  })

  it('rewrites only paint values and leaves selectors, spacing and other properties as written', () => {
    const map = buildReplacementMap([
      mapping('#D24B4B', '#A11A27'),
      mapping('#4D984B', '#76905D'),
      mapping('#347EC4', '#2C4F63'),
      mapping('#E4893B', '#FAB065'),
    ])
    const out = remapPaintDeclarations(CSS, map)
    expect(out).toContain('.a { fill: #A11A27; }')
    expect(out).toContain('.b, g > rect.b { fill: #76905D; stroke: #2C4F63; stroke-width: 2; }')
    expect(out).toContain('#t { fill: #2C4F63; }')
    expect(out).toContain('stroke : none ; fill:#FAB065 !important }')
    expect(out).toContain('.c { --fill: #123456; stroke-dasharray: 4 2 }')
    expect(out).toContain('.a { fill: #111111 }') // color is not mapped
    expect(out).not.toMatch(/#d24b4b|#4d984b|#347ec4|rgb\(52/)
  })

  it('handles inline styles and leaves non-color paints and unchanged mappings alone', () => {
    const map = buildReplacementMap([mapping('#7D58C2', '#8862CD')])
    expect(remapPaintDeclarations('fill:#7d58c2;stroke:url(#grad)', map)).toBe('fill:#8862CD;stroke:url(#grad)')
    expect(buildReplacementMap([mapping('#FFFFFF', '#FFFFFF'), mapping('n/a', '#123456')])).toHaveProperty('size', 0)
  })
})

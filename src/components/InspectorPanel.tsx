import { useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Eye, Info, Lock, Pipette, RotateCcw, SlidersHorizontal, Unlock, X } from 'lucide-react'
import type {
  ConflictPair,
  CVDType,
  EyedropperComparison,
  OptimizationScheme,
  OptimizationStrategyId,
  OptimizedColorMapping,
  OptimizationValidationReport,
  PaletteColor,
} from '../core/types'
import { AUXILIARY_THRESHOLDS, CVD_METADATA } from '../core/types'
import { rgbToHex } from '../core/colorSpace'
import { ciede2000FromRgb } from '../core/ciede2000'
import { simulateRgb } from '../core/machado2009'
import { countEvaluablePairs, findSameRolePairs } from '../core/paletteEngine'

interface InspectorPanelProps {
  /** Original palette: identity of the colors shown in the color list */
  palette: PaletteColor[]
  /** Palette the re-check runs on: the image as actually rendered after applying */
  checkedPalette: PaletteColor[]
  hasRegionMask: boolean
  /** Categorical colors not included because the design has more than the palette can hold */
  omittedColorCount: number
  mappings: OptimizedColorMapping[]
  conflicts: ConflictPair[]
  isApplied: boolean
  appliedSchemeName: string | null
  isCustomized: boolean
  highlightHexes: string[]
  onHighlight: (hexes: string[]) => void
  onRedetect: () => void
  detectFeedback: string | null
  schemes: OptimizationScheme[]
  selectedSchemeId: OptimizationStrategyId
  onSelectScheme: (id: OptimizationStrategyId) => void
  lockedHexes: Set<string>
  onToggleLock: (hex: string) => void
  onCustomColorChange: (fromHex: string, newToHex: string) => void
  onResetColor: (fromHex: string) => void
  onApply: () => void
  onRevert: () => void
  eyedropper: EyedropperComparison | null
  onClearEyedropper: () => void
  onActivateEyedropper: () => void
  activeTool: string
  severity: number
  validationReport: OptimizationValidationReport | null
  /** Phone layout: the panel takes turns with the picture behind a tab bar */
  phoneHidden?: boolean
}

const ALL_MODES: CVDType[] = ['normal', 'protan', 'deutan', 'tritan']

function Swatch({ hex, className = '' }: { hex: string; className?: string }) {
  return <span className={`inline-block border border-white/15 ${className}`} style={{ backgroundColor: hex }} />
}

function RiskTag({ risk }: { risk: 'high' | 'medium' | 'low' }) {
  if (risk === 'low') {
    return <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-300">已改善</span>
  }
  return (
    <span
      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
        risk === 'high' ? 'bg-amber-500/20 text-amber-300' : 'bg-white/[0.08] text-white/65'
      }`}
    >
      {risk === 'high' ? '高混淆' : '需关注'}
    </span>
  )
}

export function InspectorPanel({
  palette,
  checkedPalette,
  hasRegionMask,
  omittedColorCount,
  mappings,
  conflicts,
  isApplied,
  appliedSchemeName,
  isCustomized,
  highlightHexes,
  onHighlight,
  onRedetect,
  detectFeedback,
  schemes,
  selectedSchemeId,
  onSelectScheme,
  lockedHexes,
  onToggleLock,
  onCustomColorChange,
  onResetColor,
  onApply,
  onRevert,
  eyedropper,
  onClearEyedropper,
  onActivateEyedropper,
  activeTool,
  severity,
  phoneHidden = false,
  validationReport,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<'detect' | 'verify'>('detect')
  const [showTip, setShowTip] = useState(true)

  // Colors that are close in normal vision are the same "role" and are not evaluated
  // for CVD confusion; the panel must say so instead of implying a clean result
  const sameRole = useMemo(() => findSameRolePairs(checkedPalette), [checkedPalette])
  const evaluablePairs = useMemo(() => countEvaluablePairs(checkedPalette), [checkedPalette])
  const nearIdentical = checkedPalette.filter((c) => c.nearIdentical)

  const eyedropperMetrics = useMemo(() => {
    if (!eyedropper || !eyedropper.pointB) return null
    const { colorA, colorB } = eyedropper
    const normal = ciede2000FromRgb(colorA, colorB).deltaE
    const sim = (mode: 'protan' | 'deutan' | 'tritan') =>
      ciede2000FromRgb(simulateRgb(colorA, mode, severity), simulateRgb(colorB, mode, severity)).deltaE
    return { hexA: rgbToHex(colorA), hexB: rgbToHex(colorB), normal, protan: sim('protan'), deutan: sim('deutan'), tritan: sim('tritan') }
  }, [eyedropper, severity])

  const hasProposal = schemes.some((s) => s.mappings.some((m) => !m.locked && m.fromHex !== m.toHex))
  const selectedScheme = schemes.find((s) => s.id === selectedSchemeId) ?? schemes[0] ?? null
  const canVerify = isApplied && validationReport !== null
  // Without a report there is nothing to show on the compare tab (e.g. right after undo)
  const showVerify = canVerify && tab === 'verify'

  // Re-extracted colors differ from the originals by rounding; only name colors that really moved
  const hasChanged = (c: PaletteColor) =>
    ciede2000FromRgb(c.sourceRgb, c.rgb).deltaE > 2 && c.sourceHex.toUpperCase() !== c.hex.toUpperCase()

  const toggleHighlight = (hex: string) => {
    const key = hex.toUpperCase()
    onHighlight(highlightHexes.some((h) => h.toUpperCase() === key) ? [] : [hex])
  }

  const renderVerify = () => {
    if (!validationReport) return null
    const report = validationReport
    if (!report.pairs.some((p) => !p.relaxed)) {
      return (
        <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3.5 text-[12.5px] leading-relaxed text-white/70">
          没有可评估的类别色组合，无法进行优化前后的色差对比。
        </div>
      )
    }
    const focusPairs = report.pairs.filter((p) => p.riskBefore !== 'low' || p.riskAfter !== 'low')
    const stillHigh = report.pairs.filter((p) => p.riskBefore !== 'low' && p.riskAfter === 'high').length
    const remaining = report.pairs.filter((p) => p.riskBefore !== 'low' && p.riskAfter !== 'low').length
    return (
      <div className="space-y-4">
        {conflicts.length > 0 && (
          <div className="rounded-xl bg-amber-500/[0.08] border border-amber-400/20 p-3 text-[12px] leading-relaxed text-amber-200">
            复检仍发现 {conflicts.length} 组冲突。下面的数值是配色方案的对比，不代表已经应用到图片上
            {hasRegionMask ? '（已限定替换区域，区域外的颜色保持原样）' : ''}，请到「冲突」标签查看。
          </div>
        )}
        <div
          className={`rounded-xl border p-3.5 ${
            report.newConflictCount > 0 || stillHigh > 0 ? 'bg-amber-500/[0.08] border-amber-400/20' : 'bg-emerald-500/[0.08] border-emerald-400/20'
          }`}
        >
          <div className={`flex items-center gap-2 text-[13px] font-semibold ${report.newConflictCount > 0 || stillHigh > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>
            {report.newConflictCount > 0 || stillHigh > 0 ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 shrink-0" />}
            原有 {report.totalOriginalConflictCount} 组冲突，{report.resolvedConflictCount} 组已脱离风险区
          </div>
          {remaining > 0 && (
            <p className="text-[12px] text-white/70 mt-1 leading-relaxed">
              其余 {remaining} 组已降为「需关注」{stillHigh > 0 ? `，其中 ${stillHigh} 组仍为高混淆，` : ''}可换用其他方案或手动调整对应颜色。
            </p>
          )}
          {report.newConflictCount > 0 && (
            <p className="text-[12px] text-white/70 mt-1 leading-relaxed">有 {report.newConflictCount} 组原本可区分的颜色在优化后落入风险区，建议调整方案或锁定相关颜色。</p>
          )}
        </div>

        <div className="space-y-2">
          <div className="text-[12px] font-medium text-white/70">各色觉下类别色的最低色差（CIEDE2000 ΔE00）</div>
          <div className="grid grid-cols-2 gap-2">
            {ALL_MODES.map((mode) => {
              const before = report.beforeMin[mode]
              const after = report.afterMin[mode]
              return (
                <div key={mode} className="rounded-xl bg-white/[0.035] border border-white/[0.06] p-2.5">
                  <div className="text-[11.5px] text-white/55">{CVD_METADATA[mode].label}</div>
                  <div className="flex items-baseline gap-1.5 mt-1">
                    <span className="text-[12px] text-white/40 line-through">{before.toFixed(1)}</span>
                    <span className="text-white/35">→</span>
                    <span className={`text-[15px] font-semibold ${after < AUXILIARY_THRESHOLDS.mediumRiskDeltaE && mode !== 'normal' ? 'text-amber-300' : 'text-white'}`}>
                      {after.toFixed(1)}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {focusPairs.length > 0 && (
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-white/70">逐组对比（优化前 → 优化后）</div>
            {focusPairs.map((p) => (
              <div key={`${p.fromA}-${p.fromB}`} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Swatch hex={p.fromA} className="w-4 h-4 rounded" />
                    <Swatch hex={p.fromB} className="w-4 h-4 rounded" />
                    <span className="text-white/40 text-[11px]">→</span>
                    <Swatch hex={p.toA} className="w-4 h-4 rounded" />
                    <Swatch hex={p.toB} className="w-4 h-4 rounded" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <RiskTag risk={p.riskBefore} />
                    <RiskTag risk={p.riskAfter} />
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1.5 text-[10.5px]">
                  {ALL_MODES.map((mode) => (
                    <div key={mode} className="rounded-lg bg-black/25 py-1 text-center">
                      <div className="text-white/45">{CVD_METADATA[mode].shortLabel}</div>
                      <div className={`font-mono ${p.after[mode] < AUXILIARY_THRESHOLDS.mediumRiskDeltaE && mode !== 'normal' ? 'text-amber-300' : 'text-white/85'}`}>
                        {p.before[mode].toFixed(0)} → {p.after[mode].toFixed(0)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <p className="text-[11px] text-white/45 leading-relaxed bg-white/[0.025] rounded-xl p-3 border border-white/[0.05]">
          色差阈值（ΔE00 &lt; {AUXILIARY_THRESHOLDS.highRiskDeltaE} 高混淆风险、&lt; {AUXILIARY_THRESHOLDS.mediumRiskDeltaE} 需关注）仅为辅助检测参考，不构成无障碍认证标准。模拟基于 Machado et al. (2009) 严重程度 100%。
        </p>
      </div>
    )
  }

  const renderDetect = () => (
    <>
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-semibold text-[#E2A857]">
            {evaluablePairs === 0
              ? '配色冲突检测 · 没有可评估的颜色组合'
              : `${isApplied ? '优化后复检' : '潜在配色冲突'} · ${conflicts.length} 组`}
          </span>
          {highlightHexes.length > 0 && (
            <button onClick={() => onHighlight([])} className="text-[11px] text-white/55 hover:text-white transition">
              取消高亮
            </button>
          )}
        </div>
        <p className="text-[11px] text-white/45 leading-snug">
          依据 CIEDE2000：模拟后 ΔE00 &lt; {AUXILIARY_THRESHOLDS.highRiskDeltaE} 为高混淆、&lt; {AUXILIARY_THRESHOLDS.mediumRiskDeltaE} 需关注（辅助参考）。点击色卡高亮图中区域。
        </p>
        <p className="text-[11px] text-white/45 leading-snug">
          自动检测固定按<strong className="text-white/75 font-medium">模拟程度 100%</strong>（最严重情形）计算，不随底部滑块变化。
          {isApplied && hasRegionMask && ' 复检基于实际图像：限定替换区域之外的颜色保持原样。'}
        </p>

        {omittedColorCount > 0 && (
          <p className="text-[11px] leading-snug rounded-lg bg-amber-500/10 border border-amber-400/20 px-2.5 py-1.5 text-amber-200">
            这张图共有 {palette.filter((c) => !c.isNeutral).length + omittedColorCount} 种类别色。工具按占图面积保留了最主要的 {palette.filter((c) => !c.isNeutral).length} 种，另有 {omittedColorCount} 种未纳入检测与优化。
          </p>
        )}

        {conflicts.length === 0 ? (
          evaluablePairs === 0 ? (
            <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3.5 text-[12.5px] leading-relaxed text-white/70 flex items-start gap-2">
              <Info className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
              <span>没有可评估的颜色组合：类别色不足 2 种，或它们在常规色觉下已经相近，因此不给出「无冲突」的结论。</span>
            </div>
          ) : (
          <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3.5 text-[12.5px] text-white/65 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            {isApplied ? '复检通过：三类色觉模拟下，未发现难以区分的颜色组合' : '当前配色未检测到色觉混淆冲突'}
          </div>
          )
        ) : (
          <div className="space-y-2 md:max-h-[230px] md:overflow-y-auto pr-0.5">
            {conflicts.map((pair) => {
              const selectedPair =
                highlightHexes.length === 2 &&
                pair.colorA.sourceHex.toUpperCase() === highlightHexes[0].toUpperCase() &&
                pair.colorB.sourceHex.toUpperCase() === highlightHexes[1].toUpperCase()
              return (
                <div
                  key={pair.id}
                  className={`rounded-xl p-2 border transition ${
                    selectedPair ? 'bg-white/[0.08] border-[#E2A857]/70' : 'bg-white/[0.02] border-transparent hover:bg-white/[0.045]'
                  }`}
                >
                  <div className="grid grid-cols-2 gap-2">
                    {[pair.colorA, pair.colorB].map((color) => {
                      const active = highlightHexes.some((h) => h.toUpperCase() === color.sourceHex.toUpperCase())
                      return (
                        <button
                          key={color.id}
                          onClick={() => toggleHighlight(color.sourceHex)}
                          title="高亮图中使用该颜色的区域"
                          className={`text-left rounded-lg border transition ${active ? 'border-white/70' : 'border-white/10 hover:border-white/35'}`}
                        >
                          <span className="block h-9 rounded-t-md" style={{ backgroundColor: color.hex }} />
                          <span className="flex items-center justify-between px-1.5 py-1 bg-black/25 rounded-b-md">
                            <span className="text-[11px] font-mono text-white/75">{color.hex}</span>
                            <span className="text-[10px] text-white/40">{color.label}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <button
                    onClick={() => onHighlight([pair.colorA.sourceHex, pair.colorB.sourceHex])}
                    className="w-full flex items-center justify-between mt-1.5 px-0.5 text-left"
                  >
                    <span className="text-[11px] text-white/55">
                      常规 ΔE {pair.normalDeltaE.toFixed(1)} →{' '}
                      <span className={pair.risk === 'high' ? 'text-amber-300 font-medium' : 'text-white/85'}>
                        {CVD_METADATA[pair.worstCvd].shortLabel} {pair.worstSimulatedDeltaE.toFixed(1)}
                      </span>
                    </span>
                    <RiskTag risk={pair.risk} />
                  </button>
                  {isApplied && (hasChanged(pair.colorA) || hasChanged(pair.colorB)) && (
                      <div className="mt-1 px-0.5 text-[10.5px] text-white/40">
                        原色 {pair.colorA.sourceHex} / {pair.colorB.sourceHex}
                      </div>
                    )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {(sameRole.length > 0 || nearIdentical.length > 0) && (
        <section className="rounded-xl bg-white/[0.03] border border-white/[0.07] p-3 space-y-2">
          <div className="text-[12px] font-medium text-white/85">常规色觉下已相近，未参与混淆评估</div>
          <p className="text-[11px] text-white/45 leading-snug">
            这些颜色在常规色觉下已经很难区分，不属于色觉差异带来的问题，因此不计入上方的冲突。
          </p>
          {sameRole.map((pair) => (
            <div key={`${pair.a.id}-${pair.b.id}`} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="flex items-center gap-1.5 font-mono text-white/80">
                <Swatch hex={pair.a.hex} className="w-4 h-4 rounded" />
                {pair.a.hex}
                <Swatch hex={pair.b.hex} className="w-4 h-4 rounded ml-2" />
                {pair.b.hex}
              </span>
              <span className="text-white/50 shrink-0">ΔE00 {pair.deltaE.toFixed(1)}</span>
            </div>
          ))}
          {nearIdentical.map((c) => (
            <div key={c.id} className="text-[11px] leading-relaxed">
              <span className="text-white/75">
                主色 {c.hex} 实际由 {c.nearIdentical!.count} 种几乎相同的颜色组成（最大差异 ΔE00{' '}
                {c.nearIdentical!.maxDeltaE.toFixed(1)}），已合并为一个颜色处理：
              </span>
              <span className="font-mono text-white/50"> {c.nearIdentical!.hexes.join(' ')}</span>
            </div>
          ))}
        </section>
      )}

      <section className="rounded-xl bg-white/[0.03] border border-white/[0.07] p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-white/85">
            <Pipette className="w-3.5 h-3.5 text-white/55" />
            手动吸取对比
            <span className="text-[10.5px] font-normal text-white/45">随模拟程度 {Math.round(severity * 100)}%</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onActivateEyedropper}
              className={`text-[11px] px-2 py-0.5 rounded-md transition ${
                activeTool === 'eyedropper' ? 'bg-sky-500/25 text-sky-300' : 'bg-white/[0.07] text-white/70 hover:text-white'
              }`}
            >
              {activeTool === 'eyedropper' ? '取色中…' : '开始取色'}
            </button>
            {eyedropper && (
              <button onClick={onClearEyedropper} className="text-white/45 hover:text-white/85" title="清除取色">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
        {eyedropperMetrics ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="flex items-center gap-1.5">
                <Swatch hex={eyedropperMetrics.hexA} className="w-4 h-4 rounded" />
                <span className="font-mono text-white/80">{eyedropperMetrics.hexA}</span>
              </span>
              <span className="text-white/35">vs</span>
              <span className="flex items-center gap-1.5">
                <Swatch hex={eyedropperMetrics.hexB} className="w-4 h-4 rounded" />
                <span className="font-mono text-white/80">{eyedropperMetrics.hexB}</span>
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1 text-center">
              {(
                [
                  ['常规', eyedropperMetrics.normal],
                  ['红障', eyedropperMetrics.protan],
                  ['绿障', eyedropperMetrics.deutan],
                  ['蓝黄', eyedropperMetrics.tritan],
                ] as const
              ).map(([label, val]) => (
                <div key={label} className="rounded-lg bg-black/25 py-1">
                  <div className="text-[10px] text-white/45">{label}</div>
                  <div className={`text-[11.5px] font-semibold ${val < AUXILIARY_THRESHOLDS.highRiskDeltaE ? 'text-amber-400' : 'text-white/90'}`}>
                    {val.toFixed(1)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-white/45">{eyedropper ? '已在 A 处取色，请再点选 B 位置。' : '点「开始取色」，在原始设计上依次点选 A、B 两个位置，实测各色觉下的色差。'}</div>
        )}
      </section>

      <section className="space-y-2 pt-1 border-t border-white/[0.06]">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-medium text-white/85">主色 · 锁定与自定义 ({mappings.length})</span>
          <span className="text-[10.5px] text-white/40 flex items-center gap-1">
            <Lock className="w-3 h-3" />
            锁定后不参与优化
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {mappings.map((m) => {
            const key = m.fromHex.toUpperCase()
            const isLocked = lockedHexes.has(key)
            const isNeutral = palette.find((p) => p.sourceHex.toUpperCase() === key)?.isNeutral ?? false
            const changed = m.toHex.toUpperCase() !== key
            const highlighted = highlightHexes.some((h) => h.toUpperCase() === key)
            return (
              <div
                key={key}
                className={`flex items-center gap-2 px-2 py-1.5 rounded-xl border transition ${
                  isLocked ? 'bg-white/[0.08] border-white/20' : 'bg-white/[0.03] border-white/[0.06]'
                }`}
              >
                <button
                  onClick={() => toggleHighlight(m.fromHex)}
                  title="高亮图中使用该颜色的区域"
                  className={`w-6 h-6 md:w-5 md:h-5 rounded-md border shrink-0 ${highlighted ? 'border-white/80 ring-1 ring-white/60' : 'border-white/20 hover:border-white/60'}`}
                  style={{ backgroundColor: m.fromHex }}
                />
                <label
                  className="relative w-6 h-6 md:w-5 md:h-5 rounded-md border border-white/25 shrink-0 cursor-pointer overflow-hidden"
                  title="自定义该颜色的替换色"
                >
                  <input
                    type="color"
                    value={m.toHex.toLowerCase()}
                    onChange={(e) => onCustomColorChange(m.fromHex, e.target.value.toUpperCase())}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <span className="block w-full h-full pointer-events-none" style={{ backgroundColor: m.toHex }} />
                </label>

                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-mono text-white/85 truncate">{m.toHex}</div>
                  {isNeutral ? (
                    <div className="text-[10px] text-white/40 whitespace-nowrap">中性 · 保留</div>
                  ) : changed ? (
                    <button onClick={() => onResetColor(m.fromHex)} className="text-[10px] text-sky-400 hover:underline flex items-center gap-0.5">
                      <RotateCcw className="w-2.5 h-2.5" />
                      还原 {m.fromHex.slice(1)}
                    </button>
                  ) : (
                    <div className="text-[10px] text-white/35 whitespace-nowrap">{isLocked ? '已锁定' : '可优化'}</div>
                  )}
                </div>

                <button
                  onClick={() => onToggleLock(m.fromHex)}
                  disabled={isNeutral}
                  title={isNeutral ? '中性色（背景/文字）不参与自动优化' : isLocked ? '解锁颜色' : '锁定该颜色，不参与优化'}
                  className={`p-1.5 md:p-1 rounded-md transition disabled:cursor-default ${
                    isLocked ? 'text-amber-300 bg-amber-400/15' : 'text-white/40 hover:text-white/80 hover:bg-white/[0.07]'
                  }`}
                >
                  {isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                </button>
              </div>
            )
          })}
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[13.5px] font-medium text-white/90">推荐配色</span>
          <span className="text-[11px] text-white/45">同时兼顾三类色觉</span>
        </div>
        <div className="space-y-2">
          {schemes.map((scheme) => {
            const active = scheme.id === selectedSchemeId
            const movable = scheme.mappings.filter((m) => !m.locked)
            return (
              <button
                key={scheme.id}
                onClick={() => onSelectScheme(scheme.id)}
                title={scheme.description}
                className={`w-full text-left rounded-xl p-2.5 transition border ${
                  active ? 'bg-white/[0.06] border-white/60' : 'bg-white/[0.025] hover:bg-white/[0.045] border-white/[0.07]'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <div className="flex-1 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(movable.length, 6)}, minmax(0,1fr))` }}>
                    {movable.slice(0, 6).map((m) => (
                      <div key={m.fromHex} className="h-6 rounded-md border border-white/10" style={{ backgroundColor: m.toHex }} title={`${m.fromHex} → ${m.toHex}`} />
                    ))}
                  </div>
                  <span className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${active ? 'border-white/80' : 'border-white/30'}`}>
                    {active && <span className="w-2 h-2 rounded-full bg-white" />}
                  </span>
                </div>
                <div className="flex items-center justify-between mt-2 px-0.5 gap-2">
                  <span className="text-[11.5px] font-medium text-white/85 truncate">
                    {scheme.name}
                    {scheme.id === 'balanced' && (
                      <span className="ml-1.5 text-[10px] px-1.5 py-px rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
                        推荐
                      </span>
                    )}
                  </span>
                  <span className="text-[10.5px] text-white/50 shrink-0">
                    {scheme.minMultiCvdDeltaE >= 100 ? '无类别色组合可评估' : `最低色差 ${scheme.minMultiCvdDeltaE.toFixed(1)}`} · 改动{' '}
                    {scheme.avgFidelityShift.toFixed(0)}
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      </section>

      {showTip && conflicts.length > 0 && (
        <div className="relative rounded-xl bg-amber-500/[0.07] border border-amber-400/20 p-3 text-[11.5px] text-white/70 leading-relaxed">
          <button onClick={() => setShowTip(false)} className="absolute top-2 right-2 text-white/40 hover:text-white/75" aria-label="关闭提示">
            <X className="w-3.5 h-3.5" />
          </button>
          <div className="flex items-center gap-1.5 text-amber-300 font-medium mb-1">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            设计建议（参考 WCAG 1.4.1 使用颜色）
          </div>
          线路图、图表和导览图的关键信息，建议在配色之外同时使用<strong className="text-white/95 font-medium">编号、文字标注、纹理或不同线型</strong>，不要只靠颜色传递信息。
        </div>
      )}
    </>
  )

  return (
    <aside
      className={`${phoneHidden ? 'hidden md:flex' : 'flex'} w-full md:w-[348px] xl:w-[372px] flex-1 md:flex-none md:shrink-0 min-h-0 bg-[#14161B] md:border-l border-white/[0.07] flex-col md:h-full`}
    >
      <div className="px-3 pt-2.5 pb-2 md:px-5 md:pt-4 md:pb-3 border-b border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-[16px] font-semibold text-white tracking-tight shrink-0">配色检测</h2>
          {isApplied && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/25 font-medium truncate">
              已应用{appliedSchemeName ? ` · ${appliedSchemeName}` : ''}
              {isCustomized ? '（已自定义）' : ''}
            </span>
          )}
        </div>
        {canVerify && (
          <div className="inline-flex p-0.5 rounded-lg bg-[#1C1F26] border border-white/[0.06] shrink-0">
            <button
              onClick={() => setTab('detect')}
              className={`px-2 py-1 rounded-md text-[11.5px] font-medium transition ${tab === 'detect' ? 'bg-white/[0.12] text-white' : 'text-white/55 hover:text-white/90'}`}
            >
              冲突
            </button>
            <button
              onClick={() => setTab('verify')}
              className={`px-2 py-1 rounded-md text-[11.5px] font-medium transition ${tab === 'verify' ? 'bg-white/[0.12] text-white' : 'text-white/55 hover:text-white/90'}`}
            >
              前后对比
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-3 py-3 md:block md:px-5 md:py-4 md:space-y-5">
        <div className="space-y-1.5 order-last md:order-none">
          <button
            onClick={onRedetect}
            className="w-full py-2.5 rounded-xl bg-[#343A46] hover:bg-[#3E4554] active:scale-[0.99] text-[13.5px] font-semibold text-white/95 transition"
          >
            重新检测
          </button>
          <p className={`text-[11.5px] text-center transition-opacity ${detectFeedback ? 'text-white/75' : 'text-white/40 opacity-0'}`} aria-live="polite">
            {detectFeedback ?? '基于当前画布配色重新计算'}
          </p>
        </div>

        {showVerify ? renderVerify() : renderDetect()}
      </div>

      <div className="p-3 md:p-4 border-t border-white/[0.06] bg-[#121419] space-y-2 shrink-0">
        {isApplied ? (
          <>
            <button
              onClick={onRevert}
              className="w-full py-3 rounded-xl bg-[#2C323E] hover:bg-[#353C4A] text-[13.5px] font-semibold text-white border border-white/12 transition flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              恢复原始配色
            </button>
            {canVerify && (
              <button
                onClick={() => setTab(tab === 'verify' ? 'detect' : 'verify')}
                className="w-full py-2 rounded-xl bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-400/25 text-[12px] font-medium text-emerald-300 transition flex items-center justify-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" />
                {showVerify ? '返回冲突列表' : '查看优化前后色差对比'}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              onClick={onApply}
              disabled={!hasProposal}
              className="w-full py-3 rounded-xl bg-[#ECEFF4] hover:bg-white text-[#12151B] text-[13.5px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center justify-center gap-2"
            >
              <SlidersHorizontal className="w-4 h-4" />
              {selectedScheme ? `应用「${selectedScheme.name}」` : '应用优化方案'}
            </button>
            <p className="text-[11px] text-white/40 text-center">
              {hasRegionMask
                ? '已限定替换区域：只会替换框选区域内的颜色，区域外保持原样'
                : hasProposal
                  ? '应用后可在主色列表中继续微调、锁定或撤销'
                  : '当前没有可优化的颜色组合'}
            </p>
          </>
        )}
      </div>
    </aside>
  )
}

import { useState } from 'react'
import { AlertTriangle, Check, Copy, Download, Eye, FileCode2, FileImage, FileText, X } from 'lucide-react'
import type { CVDType, OptimizationValidationReport, OptimizedColorMapping } from '../core/types'
import { CVD_METADATA } from '../core/types'

interface ExportModalProps {
  open: boolean
  onClose: () => void
  fileName: string
  isSvgSource: boolean
  activeCvd: CVDType
  severity: number
  isApplied: boolean
  schemeName: string | null
  /** Conflicts still found when re-checking the image as it will be exported */
  remainingConflicts: number
  /** Pixel size of the exported image (original resolution, not the preview copy) */
  exportSize: { width: number; height: number } | null
  /** Color values to export (original colors when no scheme is applied) */
  mappings: OptimizedColorMapping[]
  validationReport: OptimizationValidationReport | null
  onExportPng: (kind: 'normal' | 'cvd') => void
  onExportSvg: () => void
}

const ALL_MODES: CVDType[] = ['normal', 'protan', 'deutan', 'tritan']

export function ExportModal({
  open,
  onClose,
  fileName,
  isSvgSource,
  activeCvd,
  severity,
  isApplied,
  schemeName,
  remainingConflicts,
  exportSize,
  mappings,
  validationReport,
  onExportPng,
  onExportSvg,
}: ExportModalProps) {
  const [copied, setCopied] = useState(false)
  if (!open) return null

  const baseName = fileName.replace(/\.[^.]+$/, '')
  const scope = isApplied ? '优化后' : '原始'

  const buildCss = () =>
    [
      `/* ColorAble 色觉友好配色 · ${scope}${schemeName ? ` · ${schemeName}` : ''} */`,
      ':root {',
      ...mappings.map((m, i) => `  --color-${i + 1}: ${m.toHex}; /* ${m.fromHex === m.toHex ? '保留原色' : `原 ${m.fromHex}`} */`),
      '}',
    ].join('\n')

  const buildJson = () =>
    JSON.stringify(
      {
        tool: 'ColorAble · 色觉友好设计助手',
        source: fileName,
        scope,
        scheme: isApplied ? (schemeName ?? '自定义') : null,
        model: 'Machado et al. (2009) linear RGB simulation; CIEDE2000 (Sharma et al. 2005)',
        note: '色差阈值为辅助检测参考，不构成无障碍认证标准',
        colors: mappings.map((m) => ({
          original: m.fromHex,
          value: m.toHex,
          locked: m.locked,
          deltaE00Shift: Number(m.deltaEChange.toFixed(2)),
        })),
        validation: validationReport
          ? {
              minPairwiseDeltaE00Before: validationReport.beforeMin,
              minPairwiseDeltaE00After: validationReport.afterMin,
              resolvedConflicts: validationReport.resolvedConflictCount,
              newConflicts: validationReport.newConflictCount,
            }
          : null,
      },
      null,
      2,
    )

  const buildReport = () => {
    const lines = [
      'ColorAble · 色觉友好设计检测报告',
      `文件：${fileName}`,
      `配色范围：${scope}${schemeName ? `（${schemeName}）` : ''}`,
      `当前模拟视图：${CVD_METADATA[activeCvd].label}（${Math.round(severity * 100)}%）`,
      '算法依据：Machado et al. (2009) 色觉模拟 + CIEDE2000 感知色差',
      '说明：色差阈值仅为辅助检测参考，不构成无障碍认证标准。',
      '',
      '配色色值：',
      ...mappings.map((m, i) => `  ${i + 1}. ${m.fromHex}${m.fromHex === m.toHex ? '' : ` -> ${m.toHex}`}（ΔE00 变化 ${m.deltaEChange.toFixed(1)}）${m.locked ? ' [保留]' : ''}`),
    ]
    if (validationReport) {
      lines.push('', '各色觉下最低两两色差 ΔE00（优化前 -> 优化后）：')
      for (const mode of ALL_MODES) {
        lines.push(`  - ${CVD_METADATA[mode].label}: ${validationReport.beforeMin[mode].toFixed(1)} -> ${validationReport.afterMin[mode].toFixed(1)}`)
      }
      lines.push(
        '',
        `原有冲突 ${validationReport.totalOriginalConflictCount} 组，已改善 ${validationReport.resolvedConflictCount} 组，新增风险 ${validationReport.newConflictCount} 组。`,
      )
    }
    return lines.join('\n')
  }

  const downloadText = (content: string, ext: string, mime: string) => {
    const url = URL.createObjectURL(new Blob([content], { type: mime }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${baseName}-colorable.${ext}`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(buildCss())
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-2xl border border-white/10 bg-[#1B1E25] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <div>
            <h2 className="text-[15px] font-semibold text-white">导出设计</h2>
            <p className="text-[12px] text-white/50 mt-0.5">{isApplied ? `包含「${schemeName ?? '自定义'}」优化结果与色差报告` : '当前尚未应用优化，将导出原始配色与模拟视图'}</p>
          </div>
          <button onClick={onClose} className="w-7 h-7 rounded-lg flex items-center justify-center text-white/50 hover:text-white hover:bg-white/[0.08] transition" aria-label="关闭">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {isApplied && remainingConflicts > 0 && (
            <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 border border-amber-400/25 px-3 py-2.5 text-[12px] leading-relaxed text-amber-200">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>导出的图像复检仍有 {remainingConflicts} 组冲突（限定替换区域之外的颜色保持原样），请先在「冲突」标签确认。</span>
            </div>
          )}
          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-white/45">图像</div>
            <div className="grid grid-cols-2 gap-2.5">
              {/* The deliverable never depends on which preview is selected below the canvas */}
              <button
                onClick={() => onExportPng('normal')}
                className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-left transition"
              >
                <div className="w-9 h-9 rounded-lg bg-[#2A303C] flex items-center justify-center shrink-0">
                  <FileImage className="w-4 h-4 text-white/85" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-white">导出成品 PNG{exportSize ? ` · ${exportSize.width}×${exportSize.height}` : ''}</div>
                  <div className="text-[11px] text-white/45 truncate">{scope} · 不带色觉模拟，可直接使用</div>
                </div>
              </button>
              {activeCvd !== 'normal' && (
                <button
                  onClick={() => onExportPng('cvd')}
                  className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-left transition"
                >
                  <div className="w-9 h-9 rounded-lg bg-[#2A303C] flex items-center justify-center shrink-0">
                    <Eye className="w-4 h-4 text-white/85" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-white">导出模拟图 PNG</div>
                    <div className="text-[11px] text-white/45 truncate">
                      {scope} · {CVD_METADATA[activeCvd].label} {Math.round(severity * 100)}%，仅供说明效果
                    </div>
                  </div>
                </button>
              )}
              <button
                onClick={onExportSvg}
                disabled={!isSvgSource}
                className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-40 disabled:cursor-not-allowed border border-white/[0.08] text-left transition"
              >
                <div className="w-9 h-9 rounded-lg bg-[#2A303C] flex items-center justify-center shrink-0">
                  <FileCode2 className="w-4 h-4 text-white/85" />
                </div>
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-white">导出可编辑 SVG</div>
                  <div className="text-[11px] text-white/45 truncate">{isSvgSource ? '保留矢量结构与文字' : '仅 SVG 原文件支持'}</div>
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-white/45">配色色值与报告</div>
            <div className="flex flex-wrap gap-3 px-1">
              {mappings.map((m) => (
                <span key={m.fromHex} className="flex items-center gap-1.5 text-[11px] font-mono text-white/70" title={`${m.fromHex} -> ${m.toHex}`}>
                  <span className="w-4 h-4 rounded border border-white/15" style={{ backgroundColor: m.toHex }} />
                  {m.toHex}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button onClick={() => downloadText(buildCss(), 'css', 'text/css;charset=utf-8')} className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-[12px] font-medium text-white/85 transition">
                <Download className="w-3.5 h-3.5" />
                CSS 变量
              </button>
              <button onClick={() => downloadText(buildJson(), 'json', 'application/json;charset=utf-8')} className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-[12px] font-medium text-white/85 transition">
                <Download className="w-3.5 h-3.5" />
                JSON 色值
              </button>
              <button onClick={() => downloadText(buildReport(), 'txt', 'text/plain;charset=utf-8')} className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-[12px] font-medium text-white/85 transition">
                <FileText className="w-3.5 h-3.5" />
                检测报告
              </button>
            </div>
            <button
              onClick={handleCopy}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-[#ECEFF4] hover:bg-white text-[#12151B] text-[13px] font-semibold transition"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? '已复制 CSS 配色变量' : '复制配色色值（CSS 变量）'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

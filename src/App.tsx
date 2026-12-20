import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Eye, ImagePlus, ListChecks, Redo2, Undo2, Upload, X } from 'lucide-react'
import type {
  CanvasTool,
  CVDType,
  EyedropperComparison,
  OptimizationStrategyId,
  OptimizedColorMapping,
  PaletteColor,
  RegionMask,
  RGB,
  ViewMode,
} from './core/types'
import { AUXILIARY_THRESHOLDS, CVD_METADATA } from './core/types'
import { rgbToHex } from './core/colorSpace'
import { simulateRgbaBuffer } from './core/machado2009'
import {
  applyMappingsToPalette,
  buildValidationReport,
  detectColorConflicts,
  extractPaletteFromColorWeights,
  extractPaletteFromRgba,
  extractPaletteFromRenderedImage,
  generateOptimizationSchemes,
  recolorRgbaBuffer,
} from './core/paletteEngine'
import { parseSvgDocument, replaceColorsInSvg } from './core/svgProcessor'
import type { PickedPoint, StageImage } from './components/CanvasStage'
import { CanvasStage } from './components/CanvasStage'
import { InspectorPanel } from './components/InspectorPanel'
import { ExportModal } from './components/ExportModal'
import { BUILTIN_SAMPLES, type SampleAsset } from './data/samples'

interface HistoryEntry {
  mappings: OptimizedColorMapping[]
  isApplied: boolean
  appliedSchemeId: OptimizationStrategyId | null
  selectedSchemeId: OptimizationStrategyId
  lockedHexes: Set<string>
}

const CVD_MODES: CVDType[] = ['normal', 'protan', 'deutan', 'tritan']
/** Below this width the layout switches to the phone layout with a tab bar at the bottom */
const PHONE_MEDIA = '(max-width: 767px)'
/** The working copy keeps the preview fluid; exports are rendered from a full-resolution copy */
const WORK_MAX_DIM = 1280
const EXPORT_MAX_DIM_BITMAP = 4096
const EXPORT_MAX_DIM_SVG = 2048
/** Palette size: up to 12 categorical colors plus the 2 most prominent neutrals */
const PALETTE_SIZE = 14
const PALETTE_PROBE_SIZE = 40

function fitSize(size: { width: number; height: number }, maxDim: number, allowUpscale: boolean) {
  const scale = allowUpscale ? maxDim / Math.max(size.width, size.height) : Math.min(1, maxDim / Math.max(size.width, size.height))
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
}

async function drawPixels(img: HTMLImageElement, size: { width: number; height: number }): Promise<StageImage> {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas 2D 不可用')
  ctx.drawImage(img, 0, 0, size.width, size.height)
  return { width: size.width, height: size.height, rgba: ctx.getImageData(0, 0, size.width, size.height).data }
}

/**
 * Rasterize a document at working resolution (for the preview) and, when it pays off,
 * at export resolution: bitmaps at their original size, SVG at high resolution.
 */
async function rasterize(url: string, intrinsic: { width: number; height: number } | null) {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('无法解码图片'))
    el.src = url
  })
  const natural =
    img.naturalWidth > 0 && img.naturalHeight > 0
      ? { width: img.naturalWidth, height: img.naturalHeight }
      : intrinsic ?? { width: 800, height: 600 }
  const isVector = intrinsic !== null
  const workingSize = fitSize(natural, WORK_MAX_DIM, isVector)
  const exportSize = fitSize(natural, isVector ? EXPORT_MAX_DIM_SVG : EXPORT_MAX_DIM_BITMAP, isVector)
  const working = await drawPixels(img, workingSize)
  const forExport =
    exportSize.width > workingSize.width || exportSize.height > workingSize.height ? await drawPixels(img, exportSize) : null
  return { working, forExport }
}

function samePalette(a: PaletteColor[], b: PaletteColor[]): boolean {
  return a.length === b.length && a.every((c, i) => c.sourceHex === b[i].sourceHex && c.isNeutral === b[i].isNeutral)
}

export function App() {
  // Document
  const [activeSample, setActiveSample] = useState<SampleAsset>(BUILTIN_SAMPLES[0])
  const [usingSample, setUsingSample] = useState(true)
  const [sampleFormat, setSampleFormat] = useState<'svg' | 'png'>('svg')
  const [docName, setDocName] = useState('metro-map.svg')
  const [isSvgSource, setIsSvgSource] = useState(true)
  const [rawSvg, setRawSvg] = useState<string | null>(null)
  const [svgWeights, setSvgWeights] = useState<Map<string, number> | null>(null)
  const [sourceImage, setSourceImage] = useState<StageImage | null>(null)
  const [exportImage, setExportImage] = useState<StageImage | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  // View
  const [activeCvd, setActiveCvd] = useState<CVDType>('deutan')
  const [severity, setSeverity] = useState(1)
  // On a phone the curtain comparison gives the picture the whole width
  const [viewMode, setViewMode] = useState<ViewMode>(() => (window.matchMedia(PHONE_MEDIA).matches ? 'split' : 'simulation'))
  // Phones show either the picture or the findings; a tab bar at the bottom switches between them
  const [mobilePane, setMobilePane] = useState<'preview' | 'detect'>('preview')
  const [tool, setTool] = useState<CanvasTool>('highlight')
  const [isDraggingFile, setIsDraggingFile] = useState(false)

  // Palette & optimization
  const [palette, setPalette] = useState<PaletteColor[]>([])
  const [lockedHexes, setLockedHexes] = useState<Set<string>>(new Set())
  const [selectedSchemeId, setSelectedSchemeId] = useState<OptimizationStrategyId>('balanced')
  const [mappings, setMappings] = useState<OptimizedColorMapping[]>([])
  const [isApplied, setIsApplied] = useState(false)
  const [appliedSchemeId, setAppliedSchemeId] = useState<OptimizationStrategyId | null>(null)
  const [highlightHexes, setHighlightHexes] = useState<string[]>([])
  const [eyedropper, setEyedropper] = useState<EyedropperComparison | null>(null)
  const [regionMask, setRegionMask] = useState<RegionMask | null>(null)
  const [detectTick, setDetectTick] = useState(0)
  const [detectFeedback, setDetectFeedback] = useState<string | null>(null)

  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [future, setFuture] = useState<HistoryEntry[]>([])
  const [exportOpen, setExportOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const resetAnalysis = useCallback(() => {
    setLockedHexes(new Set())
    setMappings([])
    setIsApplied(false)
    setAppliedSchemeId(null)
    setHighlightHexes([])
    setEyedropper(null)
    setRegionMask(null)
    setHistory([])
    setFuture([])
    setSelectedSchemeId('balanced')
    setTool('highlight')
  }, [])

  const showDocument = useCallback(
    async (params: { name: string; svgText: string | null; imageUrl: string }) => {
      setLoadError(null)
      resetAnalysis()
      setDocName(params.name)
      setIsSvgSource(params.svgText !== null)
      setSourceImage(null)
      setExportImage(null)
      try {
        const parsed = params.svgText !== null ? parseSvgDocument(params.svgText) : null
        if (parsed) {
          setRawSvg(params.svgText)
          setSvgWeights(parsed.colorWeights)
        } else {
          setRawSvg(null)
          setSvgWeights(null)
        }
        const { working, forExport } = await rasterize(params.imageUrl, parsed ? { width: parsed.width, height: parsed.height } : null)
        setSourceImage(working)
        setExportImage(forExport)
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : '图片载入失败')
      }
    },
    [resetAnalysis],
  )

  // Built-in samples
  useEffect(() => {
    let cancelled = false
    const url = sampleFormat === 'svg' ? activeSample.svgUrl : activeSample.pngUrl
    const name = url.split('/').pop() ?? activeSample.name

    if (sampleFormat === 'svg') {
      fetch(url)
        .then((res) => res.text())
        .then((svgText) => {
          if (!cancelled) {
            setUsingSample(true)
            void showDocument({ name, svgText, imageUrl: url })
          }
        })
        .catch((err) => setLoadError(String(err)))
    } else {
      setUsingSample(true)
      void showDocument({ name, svgText: null, imageUrl: url })
    }
    return () => {
      cancelled = true
    }
  }, [activeSample, sampleFormat, showDocument])

  const handleFileUpload = useCallback(
    async (file: File) => {
      setUsingSample(false)
      const isSvg = file.name.toLowerCase().endsWith('.svg') || file.type === 'image/svg+xml'
      const url = URL.createObjectURL(file)
      try {
        const svgText = isSvg ? await file.text() : null
        await showDocument({ name: file.name, svgText, imageUrl: url })
      } finally {
        URL.revokeObjectURL(url)
      }
    },
    [showDocument],
  )

  // Only in lossless images (PNG) is every exact color deliberate enough to tell
  // near-identical design colors apart from compression noise
  const losslessSource = isSvgSource || /\.png$/i.test(docName)

  // Palette extraction (runs whenever the document changes)
  useEffect(() => {
    let next: PaletteColor[]
    if (isSvgSource) {
      if (!svgWeights) return
      next = extractPaletteFromColorWeights(svgWeights, PALETTE_SIZE)
    } else {
      if (!sourceImage) return
      next = extractPaletteFromRgba(sourceImage.rgba, sourceImage.width, sourceImage.height, PALETTE_SIZE, { lossless: losslessSource })
    }
    setPalette((prev) => (samePalette(prev, next) ? prev : next))
  }, [isSvgSource, svgWeights, sourceImage, losslessSource])

  // Categories left out when a design has more colors than the palette can hold
  const omittedColorCount = useMemo(() => {
    const present = palette.filter((c) => !c.isNeutral).length
    if (present < PALETTE_SIZE - 2) return 0
    const all = isSvgSource
      ? svgWeights
        ? extractPaletteFromColorWeights(svgWeights, PALETTE_PROBE_SIZE)
        : []
      : sourceImage
        ? extractPaletteFromRgba(sourceImage.rgba, sourceImage.width, sourceImage.height, PALETTE_PROBE_SIZE, { lossless: losslessSource })
        : []
    return Math.max(0, all.filter((c) => !c.isNeutral).length - present)
  }, [palette, isSvgSource, svgWeights, sourceImage, losslessSource])

  const schemes = useMemo(() => generateOptimizationSchemes(palette, lockedHexes), [palette, lockedHexes])

  // The selected scheme (recomputed for the current locks) is the proposal / live mapping.
  // Undo/redo restores the mappings exactly, so that commit must not be overwritten here.
  const skipSchemeSyncRef = useRef(false)
  useEffect(() => {
    if (skipSchemeSyncRef.current) return
    const chosen = schemes.find((s) => s.id === selectedSchemeId) ?? schemes[0]
    setMappings(chosen ? chosen.mappings : [])
  }, [schemes, selectedSchemeId])
  useEffect(() => {
    skipSchemeSyncRef.current = false
  })

  // The image as it will be exported: recoloring only takes effect inside a region mask
  const maskInUse = isSvgSource ? null : regionMask
  const recoloredImage = useMemo<StageImage | null>(() => {
    if (!sourceImage) return null
    const active = isApplied && mappings.some((m) => !m.locked && m.fromHex.toUpperCase() !== m.toHex.toUpperCase())
    if (!active) return sourceImage
    const out = new Uint8ClampedArray(new ArrayBuffer(sourceImage.rgba.length))
    recolorRgbaBuffer(sourceImage.rgba, out, sourceImage.width, sourceImage.height, mappings, palette.map((p) => p.sourceHex), {
      mask: maskInUse,
    })
    return { width: sourceImage.width, height: sourceImage.height, rgba: out }
  }, [sourceImage, isApplied, mappings, palette, maskInUse])

  // A re-check after applying must look at what is actually in the image. For bitmaps that
  // is the rendered image (colors outside a region mask stay as they were); SVG sources
  // are replaced as a whole, so the planned mapping is exact.
  const displayPalette = useMemo(() => {
    if (!isApplied) return palette
    if (isSvgSource || !recoloredImage) return applyMappingsToPalette(palette, mappings)
    return extractPaletteFromRenderedImage(recoloredImage, palette, mappings)
  }, [isApplied, isSvgSource, palette, mappings, recoloredImage])
  const conflicts = useMemo(() => detectColorConflicts(displayPalette), [displayPalette])
  const originalConflicts = useMemo(() => detectColorConflicts(palette), [palette])
  const validationReport = useMemo(
    () => (isApplied ? buildValidationReport(mappings, originalConflicts, palette.filter((c) => c.isNeutral).map((c) => c.sourceHex)) : null),
    [isApplied, mappings, originalConflicts, palette],
  )

  useEffect(() => {
    if (detectTick === 0) return
    const scope = isApplied ? (isSvgSource ? '优化后配色' : '优化后图像') : ''
    setDetectFeedback(
      conflicts.length > 0
        ? `已${scope}重新检测：发现 ${conflicts.length} 组潜在冲突`
        : `已${scope}重新检测：未发现潜在冲突`,
    )
    const timer = window.setTimeout(() => setDetectFeedback(null), 3200)
    return () => window.clearTimeout(timer)
  }, [detectTick]) // eslint-disable-line react-hooks/exhaustive-deps

  const snapshot = useCallback(
    () => ({ mappings, isApplied, appliedSchemeId, selectedSchemeId, lockedHexes }),
    [mappings, isApplied, appliedSchemeId, selectedSchemeId, lockedHexes],
  )

  // Event handlers read the current state directly: updater functions stay pure
  const pushHistory = useCallback(() => {
    setHistory([...history.slice(-29), snapshot()])
    setFuture([])
  }, [history, snapshot])

  const restore = useCallback((entry: HistoryEntry) => {
    skipSchemeSyncRef.current = true
    setLockedHexes(entry.lockedHexes)
    setMappings(entry.mappings)
    setIsApplied(entry.isApplied)
    setAppliedSchemeId(entry.appliedSchemeId)
    setSelectedSchemeId(entry.selectedSchemeId)
  }, [])

  const handleUndo = useCallback(() => {
    if (history.length === 0) return
    setFuture([...future, snapshot()])
    restore(history[history.length - 1])
    setHistory(history.slice(0, -1))
  }, [history, future, snapshot, restore])

  const handleRedo = useCallback(() => {
    if (future.length === 0) return
    setHistory([...history, snapshot()])
    restore(future[future.length - 1])
    setFuture(future.slice(0, -1))
  }, [history, future, snapshot, restore])

  const isCustomized = useMemo(
    () => isApplied && !schemes.some((s) => s.mappings.every((m, i) => m.toHex === mappings[i]?.toHex)),
    [isApplied, schemes, mappings],
  )

  const handleToggleLock = (hex: string) => {
    pushHistory()
    const key = hex.toUpperCase()
    setLockedHexes((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleCustomColor = (fromHex: string, newToHex: string) => {
    pushHistory()
    const r = parseInt(newToHex.slice(1, 3), 16)
    const g = parseInt(newToHex.slice(3, 5), 16)
    const b = parseInt(newToHex.slice(5, 7), 16)
    setMappings((prev) =>
      prev.map((m) =>
        m.fromHex.toUpperCase() === fromHex.toUpperCase()
          ? { ...m, toHex: newToHex.toUpperCase(), toRgb: { r, g, b } }
          : m,
      ),
    )
  }

  const handleResetColor = (fromHex: string) => {
    pushHistory()
    setMappings((prev) =>
      prev.map((m) => (m.fromHex.toUpperCase() === fromHex.toUpperCase() ? { ...m, toHex: m.fromHex, toRgb: { ...m.fromRgb } } : m)),
    )
  }

  const handleApply = () => {
    pushHistory()
    setIsApplied(true)
    setAppliedSchemeId(selectedSchemeId)
    // On a phone the result is shown right away; a highlight left on would keep most of it dimmed
    if (window.matchMedia(PHONE_MEDIA).matches) {
      setHighlightHexes([])
      setMobilePane('preview')
    }
  }

  const handleRevert = () => {
    pushHistory()
    setIsApplied(false)
    setAppliedSchemeId(null)
  }

  const handleChangeTool = (next: CanvasTool) => {
    setTool(next)
    if (next !== 'highlight' && viewMode !== 'simulation') setViewMode('simulation')
    if (next === 'eyedropper') setEyedropper(null)
  }

  const handlePickColor = (rgb: RGB, point: { x: number; y: number }) => {
    setEyedropper((prev) => {
      if (!prev || prev.pointB) return { colorA: rgb, colorB: rgb, pointA: point, pointB: undefined }
      return { ...prev, colorB: rgb, pointB: point }
    })
  }

  // Both points picked: on a phone the measured difference lives in the other pane
  useEffect(() => {
    if (eyedropper?.pointB) setMobilePane('detect')
  }, [eyedropper])

  const pickedPoints = useMemo<PickedPoint[]>(() => {
    if (!eyedropper) return []
    const pts: PickedPoint[] = []
    if (eyedropper.pointA) pts.push({ hex: rgbToHex(eyedropper.colorA), ...eyedropper.pointA })
    if (eyedropper.pointB) pts.push({ hex: rgbToHex(eyedropper.colorB), ...eyedropper.pointB })
    return pts
  }, [eyedropper])

  const exportPng = (kind: 'normal' | 'cvd') => {
    // Exports are rendered from the full-resolution copy, not from the downsized preview
    const full = exportImage ?? sourceImage
    if (!full) return
    const active = mappings.some((m) => !m.locked && m.fromHex !== m.toHex)
    let working: Uint8ClampedArray = full.rgba
    if (isApplied && active) {
      working = new Uint8ClampedArray(new ArrayBuffer(working.length))
      recolorRgbaBuffer(full.rgba, working, full.width, full.height, mappings, palette.map((p) => p.sourceHex), {
        mask: isSvgSource ? null : regionMask,
      })
    }
    const out = new Uint8ClampedArray(new ArrayBuffer(working.length))
    const mode = kind === 'cvd' ? activeCvd : 'normal'
    simulateRgbaBuffer(working, out, mode, mode === 'normal' ? 0 : severity)

    const canvas = document.createElement('canvas')
    canvas.width = full.width
    canvas.height = full.height
    canvas.getContext('2d')?.putImageData(new ImageData(out, full.width, full.height), 0, 0)
    const base = docName.replace(/\.[^.]+$/, '')
    const suffix = `${isApplied ? '-optimized' : ''}${kind === 'cvd' && mode !== 'normal' ? `-${mode}` : ''}`
    downloadUrl(canvas.toDataURL('image/png'), `${base}-colorable${suffix}.png`)
  }

  const handleExportSvg = () => {
    if (!rawSvg) return
    const base = docName.replace(/\.[^.]+$/, '')
    const updated = isApplied ? replaceColorsInSvg(rawSvg, mappings) : rawSvg
    const url = URL.createObjectURL(new Blob([updated], { type: 'image/svg+xml;charset=utf-8' }))
    downloadUrl(url, `${base}-colorable${isApplied ? '-optimized' : ''}.svg`)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const schemeName = appliedSchemeId ? schemes.find((s) => s.id === appliedSchemeId)?.name ?? null : null
  const allowRegion = !isSvgSource

  // Tapping a conflict should show where those colors are, so a phone jumps to the picture
  const handleHighlight = (hexes: string[]) => {
    setHighlightHexes(hexes)
    if (hexes.length > 0) setMobilePane('preview')
  }
  // Built-in samples sit in the top bar on desktop and in a scrollable row under it on phones
  const sampleSwitcher = (className: string) => (
    <div className={className}>
      {BUILTIN_SAMPLES.map((sample) => (
        <button
          key={sample.id}
          onClick={() => setActiveSample(sample)}
          title={sample.designNote}
          className={`px-3 py-1.5 md:px-2.5 md:py-1 rounded-lg text-[12px] font-medium transition whitespace-nowrap ${
            usingSample && activeSample.id === sample.id ? 'bg-white/[0.12] text-white' : 'text-white/55 hover:text-white/90'
          }`}
        >
          {sample.shortName}
        </button>
      ))}
      <div className="h-3.5 w-px bg-white/10 mx-0.5" />
      <button
        onClick={() => setSampleFormat(sampleFormat === 'svg' ? 'png' : 'svg')}
        title="切换内置示例的 SVG / PNG 版本"
        className="px-2 py-1.5 rounded-lg text-[11px] font-mono font-semibold text-white/70 hover:text-white bg-white/[0.05] hover:bg-white/[0.1] transition"
      >
        {sampleFormat.toUpperCase()}
      </button>
    </div>
  )
  const severityInput = (className: string) => (
    <input
      type="range"
      min={0}
      max={100}
      step={1}
      value={Math.round(severity * 100)}
      onChange={(e) => setSeverity(Number(e.target.value) / 100)}
      aria-label="色觉模拟程度"
      className={`apple-slider ${className}`}
    />
  )

  return (
    <div
      className="h-dvh md:h-screen w-screen flex flex-col bg-[#16181D] text-[#EEF1F6] overflow-hidden select-none"
      onDragOver={(e) => {
        e.preventDefault()
        setIsDraggingFile(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        setIsDraggingFile(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setIsDraggingFile(false)
        const file = e.dataTransfer.files?.[0]
        if (file) handleFileUpload(file).catch((err) => setLoadError(String(err)))
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) handleFileUpload(file).catch((err) => setLoadError(String(err)))
          e.target.value = ''
        }}
      />

      {/* Top bar */}
      <header className="h-12 md:h-[54px] shrink-0 px-3 md:px-4 bg-[#14161B] border-b border-white/[0.07] flex items-center justify-between gap-2 md:gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[16px] font-bold tracking-tight text-white">ColorAble</span>
            <span className="text-[12px] text-white/45 hidden lg:inline">色觉友好设计助手</span>
          </div>
          <div className="h-4 w-px bg-white/10 hidden md:block" />
          {sampleSwitcher('hidden md:flex items-center gap-1 bg-[#1C1F26] p-1 rounded-xl border border-white/[0.06]')}
        </div>

        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          <button
            onClick={handleUndo}
            disabled={history.length === 0}
            title="撤销"
            aria-label="撤销"
            className="w-9 h-9 md:w-8 md:h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.07] disabled:opacity-25 disabled:cursor-not-allowed transition"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            onClick={handleRedo}
            disabled={future.length === 0}
            title="恢复"
            aria-label="恢复"
            className="w-9 h-9 md:w-8 md:h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.07] disabled:opacity-25 disabled:cursor-not-allowed transition"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-2 md:px-3.5 md:py-1.5 rounded-xl bg-[#2A2F3A] hover:bg-[#343B48] border border-white/[0.08] text-[13px] font-medium text-white/90 transition flex items-center gap-1.5"
          >
            <ImagePlus className="w-3.5 h-3.5 text-white/75" />
            导入<span className="hidden sm:inline">图片</span>
          </button>
          <button
            onClick={() => setExportOpen(true)}
            className="px-3 py-2 md:px-4 md:py-1.5 rounded-xl bg-[#ECEFF4] hover:bg-white text-[#12151B] text-[13px] font-semibold transition flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            导出<span className="hidden sm:inline">设计</span>
          </button>
        </div>
      </header>

      {/* Built-in samples on phones */}
      <div className="md:hidden shrink-0 px-3 pb-2 bg-[#14161B] border-b border-white/[0.07] flex min-w-0">
        {sampleSwitcher('flex items-center gap-1 bg-[#1C1F26] p-1 rounded-xl border border-white/[0.06] max-w-full overflow-x-auto')}
      </div>

      {loadError && (
        <div className="shrink-0 px-4 py-2 bg-red-500/15 border-b border-red-400/25 text-[12.5px] text-red-200 flex items-center justify-between gap-3">
          <span>导入失败：{loadError}（支持 PNG / JPG / SVG）</span>
          <button onClick={() => setLoadError(null)} className="p-1 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex md:flex-row overflow-hidden">
        <main className={`${mobilePane === 'detect' ? 'hidden' : 'flex'} md:flex flex-1 min-w-0 flex-col bg-[#1B1E25]`}>
          <CanvasStage
            sourceImage={sourceImage}
            activeCvd={activeCvd}
            severity={severity}
            recoloredImage={recoloredImage}
            palette={palette}
            highlightSourceHexes={highlightHexes}
            isApplied={isApplied}
            remainingConflicts={isApplied ? conflicts.length : 0}
            viewMode={viewMode}
            onChangeViewMode={setViewMode}
            tool={tool}
            onChangeTool={handleChangeTool}
            allowRegion={allowRegion}
            onPickColor={handlePickColor}
            pickedPoints={pickedPoints}
            regionMask={regionMask}
            onUpdateRegionMask={(next) => {
              setRegionMask(next)
              if (next && tool !== 'region-rect') setTool('region-rect')
            }}
          />

          {/* Bottom simulation controls */}
          <section className="shrink-0 px-3 pt-2 pb-2.5 md:px-5 md:pt-2.5 md:pb-4 bg-[#171A20] border-t border-white/[0.06]">
            <div className="flex items-center justify-between mb-1.5 md:mb-2">
              <span className="hidden md:inline text-[12px] text-white/55 font-medium">预览视角 · 模拟不同色觉看到的画面</span>
              <span className="md:hidden text-[11px] text-white/50 truncate">预览视角 · 只切换预览，不生成多个版本</span>
              <span className="hidden md:inline text-[11.5px] text-white/40 truncate ml-4">
                只切换预览，不会生成多个版本 · {docName}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5 md:gap-2.5 mb-2 md:mb-3">
              {CVD_MODES.map((mode) => {
                const active = activeCvd === mode
                const riskCount =
                  mode === 'normal' ? 0 : conflicts.filter((c) => c.simulatedDeltaE[mode] < AUXILIARY_THRESHOLDS.mediumRiskDeltaE).length
                return (
                  <button
                    key={mode}
                    onClick={() => setActiveCvd(mode)}
                    className={`relative py-2 px-1 md:py-2.5 md:px-3 rounded-lg md:rounded-xl text-[12px] md:text-[13px] font-medium transition flex items-center justify-center gap-1 md:gap-2 border whitespace-nowrap ${
                      active ? 'bg-[#444C5C] text-white border-white/20' : 'bg-[#1E2129] hover:bg-[#252933] text-white/70 border-white/[0.05]'
                    }`}
                  >
                    <span className="md:hidden">{CVD_METADATA[mode].shortLabel}</span>
                    <span className="hidden md:inline">{CVD_METADATA[mode].label}</span>
                    {riskCount > 0 && (
                      <span
                        className={`text-[10px] min-w-[18px] px-1.5 rounded-full leading-[18px] text-center ${
                          active ? 'bg-amber-400/30 text-amber-100' : 'bg-amber-500/15 text-amber-300/90'
                        }`}
                        title={`该色觉下有 ${riskCount} 组颜色色差低于 ${AUXILIARY_THRESHOLDS.mediumRiskDeltaE}`}
                      >
                        {riskCount}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
            <div className="hidden md:block space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-white/55">模拟程度</span>
                <span className="font-mono text-white/80">{Math.round(severity * 100)}%</span>
              </div>
              {severityInput('')}
            </div>
            <div className="flex md:hidden items-center gap-3 text-[12px]">
              <span className="text-white/55 shrink-0">模拟程度</span>
              {severityInput('flex-1 min-w-0')}
              <span className="font-mono text-white/80 shrink-0">{Math.round(severity * 100)}%</span>
            </div>
          </section>
        </main>

        <InspectorPanel
          palette={palette}
          checkedPalette={displayPalette}
          omittedColorCount={omittedColorCount}
          hasRegionMask={Boolean(regionMask && regionMask.rects.length > 0) && !isSvgSource}
          mappings={mappings}
          conflicts={conflicts}
          isApplied={isApplied}
          appliedSchemeName={schemeName}
          isCustomized={isCustomized}
          highlightHexes={highlightHexes}
          onHighlight={handleHighlight}
          phoneHidden={mobilePane === 'preview'}
          onRedetect={() => setDetectTick((v) => v + 1)}
          detectFeedback={detectFeedback}
          schemes={schemes}
          selectedSchemeId={selectedSchemeId}
          onSelectScheme={setSelectedSchemeId}
          lockedHexes={lockedHexes}
          onToggleLock={handleToggleLock}
          onCustomColorChange={handleCustomColor}
          onResetColor={handleResetColor}
          onApply={handleApply}
          onRevert={handleRevert}
          eyedropper={eyedropper}
          onClearEyedropper={() => setEyedropper(null)}
          onActivateEyedropper={() => handleChangeTool(tool === 'eyedropper' ? 'highlight' : 'eyedropper')}
          activeTool={tool}
          severity={severity}
          validationReport={validationReport}
        />
      </div>

      {/* Phones: one pane at a time, switched from a tab bar within reach of the thumb */}
      <nav className="md:hidden shrink-0 flex border-t border-white/[0.08] bg-[#121419] pb-[env(safe-area-inset-bottom)]">
        {(
          [
            { id: 'preview', label: '图片预览', Icon: Eye },
            { id: 'detect', label: '检测与方案', Icon: ListChecks },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = mobilePane === id
          return (
            <button
              key={id}
              onClick={() => setMobilePane(id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex-1 flex items-center justify-center gap-2 h-14 text-[13px] font-medium transition ${
                active ? 'text-white' : 'text-white/50'
              }`}
            >
              {active && <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-full bg-white" />}
              <Icon className="w-[18px] h-[18px]" />
              {label}
              {id === 'detect' && !isApplied && conflicts.length > 0 && (
                <span className="min-w-[18px] px-1.5 rounded-full leading-[18px] text-center text-[10px] bg-amber-500/25 text-amber-200">
                  {conflicts.length}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      {isDraggingFile && (
        <div className="fixed inset-0 z-50 bg-[#12151B]/85 backdrop-blur-sm flex items-center justify-center pointer-events-none">
          <div className="rounded-2xl border-2 border-dashed border-white/30 px-10 py-8 text-center space-y-2">
            <Upload className="w-8 h-8 text-white/80 mx-auto" />
            <div className="text-[15px] font-semibold text-white">松手导入图片进行色觉检测</div>
            <div className="text-[12px] text-white/55">支持 PNG、JPG、SVG，全程本地运算</div>
          </div>
        </div>
      )}

      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        fileName={docName}
        remainingConflicts={isApplied ? conflicts.length : 0}
        exportSize={exportImage ? { width: exportImage.width, height: exportImage.height } : sourceImage ? { width: sourceImage.width, height: sourceImage.height } : null}
        isSvgSource={isSvgSource}
        activeCvd={activeCvd}
        severity={severity}
        isApplied={isApplied}
        schemeName={schemeName}
        mappings={isApplied ? mappings : mappings.map((m) => ({ ...m, toHex: m.fromHex, toRgb: m.fromRgb }))}
        validationReport={validationReport}
        onExportPng={exportPng}
        onExportSvg={handleExportSvg}
      />
    </div>
  )
}

function downloadUrl(url: string, fileName: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export default App

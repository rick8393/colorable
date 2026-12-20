import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MousePointerClick, Pipette, SquareDashedMousePointer, Trash2 } from 'lucide-react'
import type { CanvasTool, CVDType, NormalizedRect, PaletteColor, RegionMask, RGB, ViewMode } from '../core/types'
import { CVD_METADATA } from '../core/types'
import { simulateRgbaBuffer } from '../core/machado2009'
import { buildColorIndexLut, quantKey } from '../core/paletteEngine'

export interface StageImage {
  width: number
  height: number
  rgba: Uint8ClampedArray
}

export interface PickedPoint {
  hex: string
  x: number
  y: number
}

interface StageProps {
  sourceImage: StageImage | null
  activeCvd: CVDType
  severity: number
  /** The image after recoloring (region-limited for bitmaps); the source itself when unchanged */
  recoloredImage: StageImage | null
  palette: PaletteColor[]
  highlightSourceHexes: string[]
  isApplied: boolean
  /** Conflicts still found when re-checking the image as actually rendered */
  remainingConflicts: number
  viewMode: ViewMode
  onChangeViewMode: (mode: ViewMode) => void
  tool: CanvasTool
  onChangeTool: (tool: CanvasTool) => void
  allowRegion: boolean
  onPickColor: (rgb: RGB, point: { x: number; y: number }) => void
  pickedPoints: PickedPoint[]
  regionMask: RegionMask | null
  onUpdateRegionMask: (mask: RegionMask | null) => void
}

const CVD_ORDER: CVDType[] = ['normal', 'protan', 'deutan', 'tritan']

/** Canvas that renders an image under a Machado 2009 simulation, with optional highlight */
function SimCanvas({
  image,
  cvd,
  severity,
  lut,
  selected,
  highlightOn,
  className,
}: {
  image: StageImage
  cvd: CVDType
  severity: number
  lut: Uint8Array
  selected: Uint8Array
  highlightOn: boolean
  className?: string
}) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const bufferRef = useRef<Uint8ClampedArray<ArrayBuffer> | null>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    if (canvas.width !== image.width || canvas.height !== image.height) {
      canvas.width = image.width
      canvas.height = image.height
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let buf = bufferRef.current
    if (!buf || buf.length !== image.rgba.length) {
      buf = new Uint8ClampedArray(new ArrayBuffer(image.rgba.length))
      bufferRef.current = buf
    }
    simulateRgbaBuffer(image.rgba, buf, cvd, severity)

    if (highlightOn) {
      // Dim everything that does not belong to a highlighted palette color
      const src = image.rgba
      for (let i = 0; i < buf.length; i += 4) {
        if (src[i + 3] < 32) continue
        const idx = lut[quantKey(src[i], src[i + 1], src[i + 2])]
        if (idx === 255 || selected[idx] === 0) {
          buf[i] = (buf[i] * 0.2 + 16 * 0.8) | 0
          buf[i + 1] = (buf[i + 1] * 0.2 + 18 * 0.8) | 0
          buf[i + 2] = (buf[i + 2] * 0.2 + 24 * 0.8) | 0
        }
      }
    }
    ctx.putImageData(new ImageData(buf, image.width, image.height), 0, 0)
  }, [image, cvd, severity, lut, selected, highlightOn])

  return <canvas ref={ref} className={className ?? 'block w-full h-full'} />
}

/** Rectangular frame that fits the image aspect ratio inside its parent */
function useFitFrame(image: StageImage) {
  const outerRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  useEffect(() => {
    const el = outerRef.current
    if (!el) return
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const scale = size.w > 0 && size.h > 0 ? Math.min(size.w / image.width, size.h / image.height) : 0
  return { outerRef, frameWidth: Math.floor(image.width * scale), frameHeight: Math.floor(image.height * scale) }
}

interface PaneProps {
  title: string
  badge?: string
  badgeTone?: 'neutral' | 'ok' | 'warn'
  image: StageImage
  cvd: CVDType
  severity: number
  lut: Uint8Array
  selected: Uint8Array
  highlightOn: boolean
  tool?: CanvasTool
  onPickColor?: (rgb: RGB, point: { x: number; y: number }) => void
  onCommitRect?: (rect: NormalizedRect) => void
  overlays?: ReactNode
  children?: ReactNode
}

function Pane({
  title,
  badge,
  badgeTone = 'neutral',
  image,
  cvd,
  severity,
  lut,
  selected,
  highlightOn,
  tool,
  onPickColor,
  onCommitRect,
  overlays,
  children,
}: PaneProps) {
  const { outerRef, frameWidth, frameHeight } = useFitFrame(image)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const interactive = Boolean(tool && (onPickColor || onCommitRect))

  const toNormalized = (e: React.PointerEvent) => {
    const rect = frameRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 }
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    }
  }

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!interactive || !tool) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = toNormalized(e)
    if (tool === 'eyedropper') {
      const px = Math.min(image.width - 1, Math.floor(pt.x * image.width))
      const py = Math.min(image.height - 1, Math.floor(pt.y * image.height))
      const i = (py * image.width + px) * 4
      onPickColor?.({ r: image.rgba[i], g: image.rgba[i + 1], b: image.rgba[i + 2] }, pt)
    } else if (tool === 'region-rect') {
      setDrag({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y })
    }
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drag) return
    const pt = toNormalized(e)
    setDrag({ ...drag, x1: pt.x, y1: pt.y })
  }

  const handlePointerUp = () => {
    if (!drag) return
    const rect = normalizeDrag(drag)
    if (rect.width > 0.02 && rect.height > 0.02) onCommitRect?.(rect)
    setDrag(null)
  }

  const toneClass =
    badgeTone === 'ok'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/25'
      : badgeTone === 'warn'
        ? 'bg-amber-500/15 text-amber-300 border-amber-400/25'
        : 'bg-white/[0.07] text-white/75 border-white/10'

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0">
      <div className="flex items-center justify-between mb-1.5 md:mb-2 px-0.5 shrink-0">
        <span className="text-[12px] md:text-[13px] font-medium text-white/70 tracking-tight truncate">{title}</span>
        {badge && (
          <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border shrink-0 ${toneClass}`}>
            {badge}
          </span>
        )}
      </div>

      <div
        ref={outerRef}
        className="relative flex-1 min-h-0 rounded-2xl bg-[#101216] border border-white/[0.07] overflow-hidden"
      >
        {frameWidth > 0 && frameHeight > 0 && (
          <div
            ref={frameRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => setDrag(null)}
            className={`absolute left-1/2 top-1/2 overflow-hidden rounded-md shadow-[0_12px_36px_rgba(0,0,0,0.5)] checkerboard-bg ${
              interactive ? 'cursor-crosshair touch-none select-none' : ''
            }`}
            style={{
              width: frameWidth,
              height: frameHeight,
              transform: 'translate(-50%, -50%)',
            }}
          >
            <SimCanvas image={image} cvd={cvd} severity={severity} lut={lut} selected={selected} highlightOn={highlightOn} />
            {overlays}
            {drag && (
              <svg className="pointer-events-none absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
                <MaskRect rect={normalizeDrag(drag)} color="#93C5FD" fill="rgba(147,197,253,0.2)" />
              </svg>
            )}
            {children}
          </div>
        )}
      </div>
    </div>
  )
}

function MaskRect({ rect, color, fill }: { rect: NormalizedRect; color: string; fill: string }) {
  return (
    <rect
      x={rect.x * 100}
      y={rect.y * 100}
      width={rect.width * 100}
      height={rect.height * 100}
      fill={fill}
      stroke={color}
      strokeWidth={1.5}
      strokeDasharray="6 4"
      vectorEffect="non-scaling-stroke"
    />
  )
}

function MaskOverlay({ mask }: { mask: RegionMask | null }) {
  const rects = mask?.mode === 'rect' ? mask.rects : []
  if (rects.length === 0) return null
  return (
    <svg className="pointer-events-none absolute inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
      {rects.map((r, i) => (
        <MaskRect key={i} rect={r} color="#60A5FA" fill="rgba(96,165,250,0.12)" />
      ))}
    </svg>
  )
}

function normalizeDrag(drag: { x0: number; y0: number; x1: number; y1: number }): NormalizedRect {
  return {
    x: Math.min(drag.x0, drag.x1),
    y: Math.min(drag.y0, drag.y1),
    width: Math.abs(drag.x1 - drag.x0),
    height: Math.abs(drag.y1 - drag.y0),
  }
}

function PickedPointMarkers({ points }: { points: PickedPoint[] }) {
  if (points.length === 0) return null
  return (
    <>
      {points.map((pt, idx) => (
        <div
          key={`${pt.x}-${pt.y}-${idx}`}
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center w-6 h-6 rounded-full border-2 border-white shadow-md text-[11px] font-bold"
          style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%`, backgroundColor: pt.hex, color: '#fff', textShadow: '0 1px 3px rgba(0,0,0,0.9)' }}
        >
          {idx === 0 ? 'A' : 'B'}
          <span className="absolute -bottom-5 text-[10px] font-mono font-medium text-white bg-black/70 rounded px-1 whitespace-nowrap">
            {pt.hex}
          </span>
        </div>
      ))}
    </>
  )
}

const VIEW_MODES: Array<{ id: ViewMode; label: string }> = [
  { id: 'simulation', label: '双栏模拟' },
  { id: 'split', label: '卷帘对比' },
  { id: 'matrix', label: '四色觉全览' },
  { id: 'compare', label: '优化前后' },
]

export function CanvasStage({
  sourceImage,
  activeCvd,
  severity,
  recoloredImage,
  palette,
  highlightSourceHexes,
  isApplied,
  remainingConflicts,
  viewMode,
  onChangeViewMode,
  tool,
  onChangeTool,
  allowRegion,
  onPickColor,
  pickedPoints,
  regionMask,
  onUpdateRegionMask,
}: StageProps) {
  const lut = useMemo(
    () => (sourceImage ? buildColorIndexLut(sourceImage.rgba, palette.map((p) => p.sourceRgb)) : new Uint8Array(0)),
    [sourceImage, palette],
  )

  const selected = useMemo(() => {
    const out = new Uint8Array(palette.length)
    const wanted = new Set(highlightSourceHexes.map((h) => h.toUpperCase()))
    palette.forEach((p, i) => {
      if (wanted.has(p.sourceHex.toUpperCase())) out[i] = 1
    })
    return out
  }, [palette, highlightSourceHexes])
  const highlightOn = highlightSourceHexes.length > 0

  const cvdLabel = CVD_METADATA[activeCvd].label
  const pct = `${Math.round(severity * 100)}%`
  const hasMask = Boolean(regionMask && regionMask.rects.length > 0)
  const commitRect = (rect: NormalizedRect) =>
    onUpdateRegionMask({ mode: 'rect', rects: [...(regionMask?.rects ?? []), rect] })
  const interactiveTools =
    tool === 'eyedropper' ? { tool, onPickColor } : tool === 'region-rect' && allowRegion ? { tool, onCommitRect: commitRect } : {}
  const originalOverlays = (
    <>
      {tool === 'eyedropper' && <PickedPointMarkers points={pickedPoints} />}
      {allowRegion && <MaskOverlay mask={regionMask} />}
    </>
  )

  if (!sourceImage) {
    return (
      <div className="flex-1 flex items-center justify-center text-white/40 text-sm">正在载入图像…</div>
    )
  }

  const rightImage = recoloredImage ?? sourceImage
  const rightTitle = isApplied ? `优化后 · ${cvdLabel}模拟` : `${cvdLabel}模拟`
  // The canvas badge must not claim success when a re-check of the rendered image disagrees
  const rightBadge = isApplied
    ? remainingConflicts > 0
      ? `复检仍有 ${remainingConflicts} 组`
      : '已优化'
    : activeCvd === 'normal'
      ? '基准视图'
      : pct

  const toolButton = (id: CanvasTool, icon: ReactNode, label: string, title: string, accent = false) => (
    <button
      onClick={() => onChangeTool(id)}
      title={title}
      aria-label={label}
      className={`flex items-center gap-1.5 px-1.5 md:px-2.5 py-2 md:py-1.5 rounded-lg text-[12px] font-medium transition whitespace-nowrap ${
        tool === id
          ? accent
            ? 'bg-sky-500/25 text-sky-300'
            : 'bg-white/[0.12] text-white'
          : 'text-white/55 hover:text-white/90'
      }`}
    >
      {icon}
      <span className="hidden md:inline">{label}</span>
    </button>
  )

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 px-3 pt-2 pb-2 md:px-5 md:pt-3 md:pb-3">
      <div className="flex items-center justify-between gap-1.5 md:gap-2 mb-2 md:mb-3 shrink-0 overflow-x-auto md:flex-wrap md:overflow-visible">
        <div className="inline-flex items-center p-0.5 rounded-xl bg-[#121419] border border-white/[0.07]">
          {VIEW_MODES.map((item) => (
            <button
              key={item.id}
              onClick={() => onChangeViewMode(item.id)}
              className={`px-2 md:px-3 py-2 md:py-1.5 rounded-lg text-[12px] font-medium transition whitespace-nowrap ${
                viewMode === item.id ? 'bg-white/[0.12] text-white' : 'text-white/55 hover:text-white/90'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center p-0.5 rounded-xl bg-[#121419] border border-white/[0.07]">
            {toolButton('highlight', <MousePointerClick className="w-3.5 h-3.5" />, '点选高亮', '在右侧点击色卡，高亮图中对应区域')}
            {toolButton('eyedropper', <Pipette className="w-3.5 h-3.5" />, '吸取颜色', '在原始设计上依次点选两个位置，对比各色觉下的色差')}
            {allowRegion &&
              toolButton(
                'region-rect',
                <SquareDashedMousePointer className="w-3.5 h-3.5" />,
                '限定替换区域',
                '框选区域后，颜色替换只在该区域内生效',
                true,
              )}
          </div>
          {hasMask && (
            <button
              onClick={() => onUpdateRegionMask(null)}
              className="flex items-center gap-1 px-2 md:px-2.5 py-2 md:py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/30 text-[11.5px] font-medium text-amber-300 transition whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清除限定区
            </button>
          )}
        </div>
      </div>

      {viewMode === 'simulation' && (
        <div className="flex-1 min-h-0 flex gap-2 md:gap-4">
          <Pane
            title="原始设计"
            badge={hasMask ? `限定替换区 · ${regionMask!.rects.length} 处` : undefined}
            badgeTone={hasMask ? 'warn' : 'neutral'}
            image={sourceImage}
            cvd="normal"
            severity={0}
            lut={lut}
            selected={selected}
            highlightOn={highlightOn}
            overlays={originalOverlays}
            {...interactiveTools}
          />
          <Pane
            title={rightTitle}
            badge={rightBadge}
            badgeTone={isApplied ? (remainingConflicts > 0 ? 'warn' : 'ok') : 'neutral'}
            image={rightImage}
            cvd={activeCvd}
            severity={severity}
            lut={lut}
            selected={selected}
            highlightOn={highlightOn}
          >
            {highlightOn && (
              <div className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 rounded-md bg-[#14171F]/90 border border-amber-400/35 text-[11px] font-medium text-amber-300">
                高亮定位中
              </div>
            )}
          </Pane>
        </div>
      )}

      {viewMode === 'split' && (
        <SplitCurtain
          title={isApplied ? `优化前 / 优化后 · ${cvdLabel}` : `原始设计 / ${cvdLabel}模拟`}
          badge={pct}
          before={sourceImage}
          after={rightImage}
          beforeCvd={isApplied ? activeCvd : 'normal'}
          afterCvd={activeCvd}
          severity={severity}
          leftLabel={isApplied ? '优化前' : '原始设计'}
          rightLabel={isApplied ? '优化后' : `${cvdLabel}模拟`}
          lut={lut}
          selected={selected}
          highlightOn={highlightOn}
        />
      )}

      {viewMode === 'matrix' && (
        <div className="flex-1 min-h-0 grid grid-cols-2 grid-rows-2 gap-1.5 md:gap-3">
          {CVD_ORDER.map((mode) => (
            <Pane
              key={mode}
              title={`${CVD_METADATA[mode].label}${isApplied ? ' · 优化后' : ''}`}
              badge={mode === 'normal' ? '基准' : pct}
              image={rightImage}
              cvd={mode}
              severity={severity}
              lut={lut}
              selected={selected}
              highlightOn={false}
            />
          ))}
        </div>
      )}

      {viewMode === 'compare' && (
        <div className="flex-1 min-h-0 flex gap-2 md:gap-4">
          <Pane
            title={`优化前 · ${cvdLabel}`}
            badge="Before"
            image={sourceImage}
            cvd={activeCvd}
            severity={severity}
            lut={lut}
            selected={selected}
            highlightOn={highlightOn}
          />
          <Pane
            title={`优化后 · ${cvdLabel}`}
            badge={isApplied ? (remainingConflicts > 0 ? `复检仍有 ${remainingConflicts} 组` : 'After') : '尚未应用优化'}
            badgeTone={isApplied && remainingConflicts === 0 ? 'ok' : 'warn'}
            image={rightImage}
            cvd={activeCvd}
            severity={severity}
            lut={lut}
            selected={selected}
            highlightOn={highlightOn}
          />
        </div>
      )}

      {tool === 'region-rect' && allowRegion && (
        <div className="mt-1.5 md:mt-2 shrink-0 text-[11px] md:text-[11.5px] leading-snug text-sky-300/90 bg-sky-500/10 border border-sky-400/20 rounded-xl px-2.5 py-1.5">
          在左侧「原始设计」上拖动框选，可叠加多个区域；颜色替换只在框选区域内生效，避免影响复杂位图中其他同色元素。
        </div>
      )}
      {tool === 'eyedropper' && (
        <div className="mt-1.5 md:mt-2 shrink-0 text-[11px] md:text-[11.5px] leading-snug text-white/55 bg-white/[0.04] border border-white/[0.08] rounded-xl px-2.5 py-1.5">
          在左侧「原始设计」上依次点选 A、B 两个位置，右侧面板会实测它们在各色觉下的色差。
        </div>
      )}
    </div>
  )
}

function SplitCurtain(props: {
  title: string
  badge: string
  before: StageImage
  after: StageImage
  beforeCvd: CVDType
  afterCvd: CVDType
  severity: number
  leftLabel: string
  rightLabel: string
  /** Colour index and highlighted palette entries, so a selected conflict stands out here too */
  lut: Uint8Array
  selected: Uint8Array
  highlightOn: boolean
}) {
  const { before, after } = props
  const { outerRef, frameWidth, frameHeight } = useFitFrame(before)
  const [splitPct, setSplitPct] = useState(50)

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0">
      <div className="flex items-center justify-between mb-1.5 md:mb-2 px-0.5 shrink-0">
        <span className="text-[12px] md:text-[13px] font-medium text-white/70 truncate">{props.title}</span>
        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-white/[0.07] text-white/75 border border-white/10">
          {props.badge}
        </span>
      </div>
      <div ref={outerRef} className="relative flex-1 min-h-0 rounded-2xl bg-[#101216] border border-white/[0.07] overflow-hidden">
        {frameWidth > 0 && frameHeight > 0 && (
          <div
            className="absolute left-1/2 top-1/2 overflow-hidden rounded-md shadow-[0_12px_36px_rgba(0,0,0,0.5)] checkerboard-bg select-none"
            style={{ width: frameWidth, height: frameHeight, transform: 'translate(-50%, -50%)' }}
          >
            <SimCanvas image={before} cvd={props.beforeCvd} severity={props.severity} lut={props.lut} selected={props.selected} highlightOn={props.highlightOn} />
            <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}>
              <SimCanvas image={after} cvd={props.afterCvd} severity={props.severity} lut={props.lut} selected={props.selected} highlightOn={props.highlightOn} />
            </div>
            <div className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.6)]" style={{ left: `${splitPct}%` }}>
              <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-white text-[#14171F] shadow-lg flex items-center justify-center text-[11px] font-bold">
                ↔
              </div>
            </div>
            <span className="absolute left-2 top-2 px-1.5 py-0.5 rounded bg-black/55 text-[11px] font-medium text-white/90">{props.leftLabel}</span>
            <span className="absolute right-2 top-2 px-1.5 py-0.5 rounded bg-black/55 text-[11px] font-medium text-white/90">{props.rightLabel}</span>
            {props.highlightOn && (
              <div className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md bg-[#14171F]/90 border border-amber-400/35 text-[11px] font-medium text-amber-300 whitespace-nowrap">
                高亮定位中
              </div>
            )}
            <input
              type="range"
              min={4}
              max={96}
              value={splitPct}
              onChange={(e) => setSplitPct(Number(e.target.value))}
              aria-label="拖动对比分割线"
              className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
            />
          </div>
        )}
      </div>
    </div>
  )
}

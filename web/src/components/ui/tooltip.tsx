import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { createTouchHint } from "@/lib/touch-hint"

type TouchHintContextValue = {
  setOpen: (open: boolean) => void
  openTouch: () => void
  closeTouch: () => void
  registerTrigger: (node: HTMLElement | null) => void
  isTriggerTarget: (target: Node) => boolean
}
const TouchHintContext = React.createContext<TouchHintContextValue | null>(null)

// TooltipProvider 统一配置应用内 Tooltip 的打开延迟。
function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

// 鼠标 hover / 键盘 focus 仍交给 Radix；触屏长按只看说明，不执行按钮动作。
function Tooltip({
  children,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const triggerRef = React.useRef<HTMLElement | null>(null)
  const touchOpenRef = React.useRef(false)
  const setOpen = React.useCallback((next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    if (!next) touchOpenRef.current = false
    onOpenChange?.(next)
  }, [controlledOpen, onOpenChange])
  const openTouch = React.useCallback(() => {
    touchOpenRef.current = true
    setOpen(true)
  }, [setOpen])
  const closeTouch = React.useCallback(() => {
    if (!touchOpenRef.current) return
    touchOpenRef.current = false
    setOpen(false)
  }, [setOpen])
  const registerTrigger = React.useCallback((node: HTMLElement | null) => {
    triggerRef.current = node
  }, [])
  const isTriggerTarget = React.useCallback((target: Node) => triggerRef.current?.contains(target) ?? false, [])

  // 触屏固定显示后，点原触发器会关闭；点其他位置或滚动也会关闭。
  React.useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!touchOpenRef.current) return
      const target = event.target
      if (!(target instanceof Node)) return closeTouch()
      const inTooltipContent = target instanceof Element && target.closest('[data-slot="tooltip-content"]')
      if (isTriggerTarget(target) || inTooltipContent) return
      closeTouch()
    }
    const onScroll = () => closeTouch()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [closeTouch, isTriggerTarget])

  const context = React.useMemo<TouchHintContextValue>(() => ({
    setOpen,
    openTouch,
    closeTouch,
    registerTrigger,
    isTriggerTarget,
  }), [setOpen, openTouch, closeTouch, registerTrigger, isTriggerTarget])

  return (
    <TouchHintContext.Provider value={context}>
      <TooltipPrimitive.Root data-slot="tooltip" open={controlledOpen ?? uncontrolledOpen} onOpenChange={setOpen} {...props}>
        {children}
      </TooltipPrimitive.Root>
    </TouchHintContext.Provider>
  )
}

// 只在本次 pointer 是 touch 时计时，不通过设备类型猜测；也不阻止正常滚动。
function TooltipTrigger({
  onPointerDownCapture,
  onClickCapture,
  onContextMenu,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const context = React.useContext(TouchHintContext)
  const registerTrigger = context?.registerTrigger
  const openTouch = context?.openTouch
  const closeTouch = context?.closeTouch
  const triggerElementRef = React.useRef<HTMLElement | null>(null)
  const suppressionCleanupRef = React.useRef<(() => void) | null>(null)
  const gestureRef = React.useRef<ReturnType<typeof createTouchHint> | null>(null)
  const setTriggerRef = React.useCallback((node: HTMLElement | null) => {
    triggerElementRef.current = node
    registerTrigger?.(node)
  }, [registerTrigger])
  const suppressCompatibilityClick = React.useCallback(() => {
    const target = triggerElementRef.current
    if (!target) return
    suppressionCleanupRef.current?.()
    const cleanup = () => {
      document.removeEventListener('click', suppress, true)
      window.clearTimeout(timeoutId)
      if (suppressionCleanupRef.current === cleanup) suppressionCleanupRef.current = null
    }
    const suppress = (event: MouseEvent) => {
      if (event.detail === 0 || !(event.target instanceof Node) || !target.contains(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      cleanup()
    }
    document.addEventListener('click', suppress, true)
    const timeoutId = window.setTimeout(cleanup, 1000)
    suppressionCleanupRef.current = cleanup
  }, [])
  const getGesture = React.useCallback(() => {
    if (!gestureRef.current) {
      gestureRef.current = createTouchHint({
        open: () => openTouch?.(),
        suppressClick: suppressCompatibilityClick,
        listen: (cancel, move, end) => {
          const onMove = (event: PointerEvent) => move(event)
          const onEnd = (event: PointerEvent) => end(event.pointerId)
          window.addEventListener('pointermove', onMove, { passive: true })
          window.addEventListener('pointerup', onEnd)
          window.addEventListener('pointercancel', onEnd)
          window.addEventListener('scroll', cancel, true)
          window.addEventListener('blur', cancel)
          return () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onEnd)
            window.removeEventListener('pointercancel', onEnd)
            window.removeEventListener('scroll', cancel, true)
            window.removeEventListener('blur', cancel)
          }
        },
      })
    }
    return gestureRef.current
  }, [openTouch, suppressCompatibilityClick])
  React.useEffect(() => () => {
    gestureRef.current?.dispose()
    gestureRef.current = null
    suppressionCleanupRef.current?.()
  }, [props.disabled])

  return <TooltipPrimitive.Trigger
    data-slot="tooltip-trigger"
    {...props}
    ref={setTriggerRef}
    className={cn('select-none [-webkit-touch-callout:none]', props.className)}
    onPointerDownCapture={(event) => {
      onPointerDownCapture?.(event)
      if (event.defaultPrevented || props.disabled) return
      if (event.pointerType === 'touch') {
        suppressionCleanupRef.current?.()
        closeTouch?.()
      }
      getGesture().pointerDown(event)
    }}
    onClickCapture={(event) => {
      gestureRef.current?.clickCapture(event)
      if (!event.defaultPrevented) onClickCapture?.(event)
    }}
    onContextMenu={(event) => {
      onContextMenu?.(event)
      if (!event.defaultPrevented) gestureRef.current?.contextMenu(event)
    }}
  />
}

// TooltipContent 在 Portal 中渲染带箭头的提示浮层。
function TooltipContent({
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-[100] w-fit max-w-[calc(100vw-2rem)] max-h-[var(--radix-tooltip-content-available-height)] overflow-y-auto whitespace-pre-line wrap-anywhere origin-(--radix-tooltip-content-transform-origin) animate-in rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background fade-in-0 zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=top]:slide-in-from-bottom-2 data-[side=right]:slide-in-from-left-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }

const surface = document.querySelector<HTMLDivElement>('#drawing-surface')
const strokes = document.querySelector<SVGGElement>('#drawing-strokes')
const cursor = document.querySelector<SVGCircleElement>('#drawing-cursor')
const toggle = document.querySelector<HTMLButtonElement>('#drawing-toggle')
const clear = document.querySelector<HTMLButtonElement>('#drawing-clear')
const controls = document.querySelector<HTMLElement>('.drawing-controls')

if (surface && strokes && cursor && toggle && clear && controls) {
  const width = 640
  const height = 360
  const moves: Record<string, readonly [number, number]> = {
    ArrowLeft: [-9, 0],
    ArrowRight: [9, 0],
    ArrowUp: [0, -9],
    ArrowDown: [0, 9],
  }

  let activePointer: number | null = null
  let stroke: SVGPathElement | null = null
  let keyboardPoint = { x: width / 2, y: height / 2 }

  const point = (x: number, y: number) => ({
    x: Math.round(Math.max(0, Math.min(width, x))),
    y: Math.round(Math.max(0, Math.min(height, y))),
  })

  const pointerPoint = (event: PointerEvent) => {
    const bounds = surface.getBoundingClientRect()
    return point((event.clientX - bounds.left) * width / bounds.width, (event.clientY - bounds.top) * height / bounds.height)
  }

  const newStroke = ({ x, y }: ReturnType<typeof point>) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', `M ${x},${y} L ${x},${y}`)
    strokes.append(path)
    clear.disabled = false
    return path
  }

  const extendStroke = (path: SVGPathElement, { x, y }: ReturnType<typeof point>) => {
    path.setAttribute('d', `${path.getAttribute('d')} L ${x},${y}`)
  }

  const showCursor = () => {
    cursor.setAttribute('cx', String(keyboardPoint.x))
    cursor.setAttribute('cy', String(keyboardPoint.y))
    cursor.setAttribute('visibility', 'visible')
  }

  const setDrawing = (active: boolean, moveFocus: boolean) => {
    toggle.setAttribute('aria-pressed', String(active))
    surface.toggleAttribute('data-active', active)
    surface.tabIndex = active ? 0 : -1
    stroke = null
    if (active && moveFocus) {
      showCursor()
      surface.focus({ preventScroll: true })
    } else {
      cursor.setAttribute('visibility', 'hidden')
      if (moveFocus) toggle.focus()
    }
  }

  controls.hidden = false
  toggle.addEventListener('click', (event) => {
    setDrawing(toggle.getAttribute('aria-pressed') !== 'true', event.detail === 0)
  })

  clear.addEventListener('click', () => {
    strokes.replaceChildren()
    stroke = null
    clear.disabled = true
    toggle.focus()
  })

  surface.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return
    cursor.setAttribute('visibility', 'hidden')
    activePointer = event.pointerId
    surface.setPointerCapture(event.pointerId)
    stroke = newStroke(pointerPoint(event))
  })

  surface.addEventListener('pointermove', (event) => {
    if (event.pointerId === activePointer && stroke) extendStroke(stroke, pointerPoint(event))
  })

  surface.addEventListener('lostpointercapture', () => {
    activePointer = null
    stroke = null
  })

  surface.addEventListener('blur', () => {
    cursor.setAttribute('visibility', 'hidden')
    stroke = null
  })

  surface.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      setDrawing(false, true)
      return
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    stroke ??= newStroke(keyboardPoint)
    keyboardPoint = point(keyboardPoint.x + move[0], keyboardPoint.y + move[1])
    extendStroke(stroke, keyboardPoint)
    showCursor()
  })
}

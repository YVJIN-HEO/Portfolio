export type Rgb = { r: number; g: number; b: number }
export type KeyColor = Rgb & { hex: string; frequency: number }
export type GradientColorStop = { id: string; color: string; position: number }
export type GradientScaleSample = Rgb & { hex: string; position: number }

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value))
}

export function normalizeHex(value: string) {
  const match = value.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!match?.[1]) throw new Error("HEX 색상을 #RRGGBB 형식으로 입력하세요.")
  const source = match[1].length === 3
    ? match[1].split("").map((character) => character + character).join("")
    : match[1]
  return `#${source.toUpperCase()}`
}

export function hexToRgb(hex: string): Rgb {
  const value = normalizeHex(hex).slice(1)
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  }
}

export function rgbToHex({ r, g, b }: Rgb) {
  return `#${[r, g, b]
    .map((value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`
}

export function rgbToHsl({ r, g, b }: Rgb) {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const maximum = Math.max(red, green, blue)
  const minimum = Math.min(red, green, blue)
  let h = 0
  let s = 0
  const l = (maximum + minimum) / 2
  if (maximum !== minimum) {
    const delta = maximum - minimum
    s = l > 0.5 ? delta / (2 - maximum - minimum) : delta / (maximum + minimum)
    if (maximum === red) h = (green - blue) / delta + (green < blue ? 6 : 0)
    else if (maximum === green) h = (blue - red) / delta + 2
    else h = (red - green) / delta + 4
    h /= 6
  }
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) }
}

export function hslToRgb({ h, s, l }: { h: number; s: number; l: number }): Rgb {
  const hue = (((h % 360) + 360) % 360) / 360
  const saturation = clamp(s, 0, 100) / 100
  const lightness = clamp(l, 0, 100) / 100
  if (saturation === 0) {
    const channel = Math.round(lightness * 255)
    return { r: channel, g: channel, b: channel }
  }
  const q = lightness < 0.5
    ? lightness * (1 + saturation)
    : lightness + saturation - lightness * saturation
  const p = 2 * lightness - q
  const channel = (offset: number) => {
    let value = hue + offset
    if (value < 0) value += 1
    if (value > 1) value -= 1
    if (value < 1 / 6) return p + (q - p) * 6 * value
    if (value < 1 / 2) return q
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6
    return p
  }
  return {
    r: Math.round(channel(1 / 3) * 255),
    g: Math.round(channel(0) * 255),
    b: Math.round(channel(-1 / 3) * 255),
  }
}

export function rgbToLab({ r, g, b }: Rgb) {
  const linear = (value: number) => {
    const normalized = value / 255
    return normalized > 0.04045 ? ((normalized + 0.055) / 1.055) ** 2.4 : normalized / 12.92
  }
  const red = linear(r)
  const green = linear(g)
  const blue = linear(b)
  let x = (red * 0.4124 + green * 0.3576 + blue * 0.1805) / 0.95047
  let y = red * 0.2126 + green * 0.7152 + blue * 0.0722
  let z = (red * 0.0193 + green * 0.1192 + blue * 0.9505) / 1.08883
  const transform = (value: number) => value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116
  x = transform(x)
  y = transform(y)
  z = transform(z)
  return {
    l: Math.round((116 * y - 16) * 10) / 10,
    a: Math.round(500 * (x - y) * 10) / 10,
    b: Math.round(200 * (y - z) * 10) / 10,
  }
}

export function labToRgb({ l, a, b }: { l: number; a: number; b: number }): Rgb {
  let y = (clamp(l, 0, 100) + 16) / 116
  let x = clamp(a, -128, 127) / 500 + y
  let z = y - clamp(b, -128, 127) / 200
  const inverse = (value: number) => value ** 3 > 0.008856 ? value ** 3 : (value - 16 / 116) / 7.787
  x = 0.95047 * inverse(x)
  y = inverse(y)
  z = 1.08883 * inverse(z)
  const encode = (value: number) => {
    const channel = value > 0.0031308 ? 1.055 * value ** (1 / 2.4) - 0.055 : 12.92 * value
    return Math.round(clamp(channel, 0, 1) * 255)
  }
  return {
    r: encode(x * 3.2406 + y * -1.5372 + z * -0.4986),
    g: encode(x * -0.9689 + y * 1.8758 + z * 0.0415),
    b: encode(x * 0.0557 + y * -0.204 + z * 1.057),
  }
}

export function evenlyDistributeGradientStops(colors: readonly string[]): GradientColorStop[] {
  if (colors.length < 2) throw new Error("그라디언트 기준색은 두 개 이상 필요합니다.")
  return colors.map((color, index) => ({
    id: `stop-${index}-${normalizeHex(color).slice(1)}`,
    color: normalizeHex(color),
    position: index === colors.length - 1 ? 100 : Math.floor(index * 100 / (colors.length - 1)),
  }))
}

export function constrainGradientStopPosition(stops: readonly GradientColorStop[], index: number, nextPosition: number) {
  if (index <= 0) return 0
  if (index >= stops.length - 1) return 100
  return clamp(Math.round(nextPosition), 1, 99)
}

export function interpolateGradientColor(stops: readonly GradientColorStop[], position: number): GradientScaleSample {
  if (stops.length < 2) throw new Error("그라디언트 기준색은 두 개 이상 필요합니다.")
  const target = clamp(position, 0, 100)
  const followingIndex = stops.findIndex((stop) => stop.position >= target)
  const rightIndex = followingIndex <= 0 ? 1 : followingIndex
  const left = stops[rightIndex - 1] ?? stops[0]!
  const right = stops[rightIndex] ?? stops.at(-1)!
  const distance = Math.max(1, right.position - left.position)
  const amount = clamp((target - left.position) / distance, 0, 1)
  const leftRgb = hexToRgb(left.color)
  const rightRgb = hexToRgb(right.color)
  const rgb = {
    r: Math.round(leftRgb.r + (rightRgb.r - leftRgb.r) * amount),
    g: Math.round(leftRgb.g + (rightRgb.g - leftRgb.g) * amount),
    b: Math.round(leftRgb.b + (rightRgb.b - leftRgb.b) * amount),
  }
  return { ...rgb, hex: rgbToHex(rgb), position: target }
}

export function sampleGradientScale(stops: readonly GradientColorStop[], count: number): GradientScaleSample[] {
  const sampleCount = clamp(Math.round(count), 2, 50)
  return Array.from({ length: sampleCount }, (_, index) => {
    const position = index === sampleCount - 1 ? 100 : index * 100 / (sampleCount - 1)
    return interpolateGradientColor(stops, position)
  })
}

export function clusterKeyColors(pixels: Rgb[], count: number): KeyColor[] {
  if (!pixels.length) return []
  const k = Math.max(1, Math.min(20, Math.round(count), pixels.length))
  const centroids: Rgb[] = Array.from({ length: k }, (_, index) => ({
    ...pixels[Math.floor(index * (pixels.length - 1) / Math.max(1, k - 1))]!,
  }))
  let assignments = new Array<number>(pixels.length).fill(0)

  for (let iteration = 0; iteration < 10; iteration += 1) {
    assignments = pixels.map((pixel) => {
      let best = 0
      let distance = Infinity
      centroids.forEach((centroid, index) => {
        const next = (pixel.r - centroid.r) ** 2 + (pixel.g - centroid.g) ** 2 + (pixel.b - centroid.b) ** 2
        if (next < distance) { distance = next; best = index }
      })
      return best
    })
    centroids.forEach((centroid, index) => {
      const group = pixels.filter((_, pixelIndex) => assignments[pixelIndex] === index)
      if (!group.length) return
      centroid.r = group.reduce((sum, pixel) => sum + pixel.r, 0) / group.length
      centroid.g = group.reduce((sum, pixel) => sum + pixel.g, 0) / group.length
      centroid.b = group.reduce((sum, pixel) => sum + pixel.b, 0) / group.length
    })
  }

  const merged = new Map<string, KeyColor>()
  centroids.forEach((centroid, index) => {
    const population = assignments.filter((value) => value === index).length
    if (!population) return
    const hex = rgbToHex(centroid)
    const existing = merged.get(hex)
    if (existing) existing.frequency += population / pixels.length
    else merged.set(hex, { ...centroid, hex, frequency: population / pixels.length })
  })
  return [...merged.values()].sort((left, right) => right.frequency - left.frequency)
}

export async function extractKeyColors(file: File, count: number) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) throw new Error("이미지 색상을 읽지 못했습니다.")
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data
    const pixels: Rgb[] = []
    for (let index = 0; index < data.length; index += 16) {
      if ((data[index + 3] ?? 0) > 64) pixels.push({ r: data[index] ?? 0, g: data[index + 1] ?? 0, b: data[index + 2] ?? 0 })
    }
    return clusterKeyColors(pixels, count)
  } finally {
    bitmap.close()
  }
}

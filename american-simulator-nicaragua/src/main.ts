import { Engine } from '@babylonjs/core/Engines/engine'
import { Scene } from '@babylonjs/core/scene'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { TransformNode } from '@babylonjs/core/Meshes/transformNode'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
// @ts-ignore vendor js
import { VectorTile } from './vendor/vector-tile.js'
// @ts-ignore vendor js
import { PbfReader } from './vendor/pbf.js'
import rawPlaces from './places.json'

const $ = (id: string) => document.getElementById(id)!
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const LAT0 = 12.138, LON0 = -86.279
const MX = 108840, MZ = 110600
const toLocal = (lat: number, lon: number): [number, number] => [(lon - LON0) * MX, -(lat - LAT0) * MZ]
const toLatLon = (x: number, z: number): [number, number] => [LAT0 - z / MZ, LON0 + x / MX]
const tileLatLon = (tx: number, ty: number): [number, number] => [
  Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / 16384))) * 180 / Math.PI,
  tx / 16384 * 360 - 180,
]
interface Place { name: string; cat: string; lat: number; lon: number; x: number; z: number }
const PLACES: Place[] = (rawPlaces as any[]).map(([name, cat, lat, lon]) => {
  const [x, z] = toLocal(+lat, +lon)
  return { name: String(name), cat: String(cat), lat: +lat, lon: +lon, x, z }
})
const CITIES = PLACES.filter(p => p.cat === 'Ciudades')
const isGH = location.hostname.endsWith('github.io')
const ASSETS = isGH ? 'nicaragua-3d/assets/' : 'assets/'
const TRUCK_URL = isGH ? 'american-simulator/camiones.glb.b64.txt' : 'american-simulator/camiones.glb.b64.txt'

async function assetBytes(path: string): Promise<ArrayBuffer> {
  const r = await fetch(path)
  if (!r.ok) throw new Error(path + ' ' + r.status)
  const bin = atob((await r.text()).trim())
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}
async function assetImage(path: string): Promise<HTMLImageElement> {
  const buf = await assetBytes(ASSETS + path + '.b64.txt')
  const url = URL.createObjectURL(new Blob([buf]))
  const img = new Image()
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url })
  return img
}

// ---------- terreno real de todo Nicaragua (atlas + DEM del mapa grande) ----------
let demData: Uint8ClampedArray | null = null, demW = 0, demH = 0
const ATLAS = { tx: 4128, ty: 7392, w: 448, h: 352 }
function heightAt(x: number, z: number): number {
  if (!demData) return 0
  const [lat, lon] = toLatLon(x, z)
  const tx = (lon + 180) / 360 * 16384
  const ty = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 8192
  const u = clamp((tx - ATLAS.tx) / ATLAS.w, 0, 1) * (demW - 1)
  const v = clamp((ty - ATLAS.ty) / ATLAS.h, 0, 1) * (demH - 1)
  const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j
  const h = (ii: number, jj: number) => {
    const k = (clamp(jj, 0, demH - 1) * demW + clamp(ii, 0, demW - 1)) * 4
    return demData![k] * 256 + demData![k + 1]
  }
  const wet = demData[(j * demW + i) * 4 + 2] / 255
  const raw = lerp(lerp(h(i, j), h(i + 1, j), fu), lerp(h(i, j + 1), h(i + 1, j + 1), fu), fv)
  return wet > 0.55 ? Math.min(raw, 1) : raw
}
function wetAt(x: number, z: number): number {
  if (!demData) return 0
  const [lat, lon] = toLatLon(x, z)
  const tx = (lon + 180) / 360 * 16384
  const ty = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 8192
  const i = Math.floor(clamp((tx - ATLAS.tx) / ATLAS.w, 0, 1) * (demW - 1))
  const j = Math.floor(clamp((ty - ATLAS.ty) / ATLAS.h, 0, 1) * (demH - 1))
  return demData[(j * demW + i) * 4 + 2] / 255
}

// ---------- mallas fusionadas con color por vértice ----------
class Builder {
  pos: number[] = []; norm: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = []
  tri(a: number[], b: number[], c: number[], color: number[], uv?: number[][]) {
    const base = this.pos.length / 3
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l
    for (const [k, p] of [a, b, c].entries()) {
      this.pos.push(p[0], p[1], p[2]); this.norm.push(nx, ny, nz)
      this.col.push(color[0], color[1], color[2], 1)
      const t = uv ? uv[k] : [0, 0]; this.uv.push(t[0], t[1])
    }
    this.idx.push(base, base + 1, base + 2)
  }
  quad(a: number[], b: number[], c: number[], d: number[], color: number[], uv?: number[][]) {
    // a-b-c-d en orden
    this.tri(a, b, c, color, uv ? [uv[0], uv[1], uv[2]] : undefined)
    this.tri(a, c, d, color, uv ? [uv[0], uv[2], uv[3]] : undefined)
  }
  box(x: number, y: number, z: number, w: number, h: number, l: number, color: number[], angle = 0) {
    const c = Math.cos(angle), s = Math.sin(angle)
    const P = (dx: number, dy: number, dz: number) => [x + c * dx + s * dz, y + dy, z - s * dx + c * dz]
    const hw = w / 2, hl = l / 2
    const shade = (f: number) => [color[0] * f, color[1] * f, color[2] * f]
    this.quad(P(-hw, h, -hl), P(hw, h, -hl), P(hw, h, hl), P(-hw, h, hl), shade(1.05))
    this.quad(P(-hw, 0, hl), P(hw, 0, hl), P(hw, h, hl), P(-hw, h, hl), shade(0.92))
    this.quad(P(hw, 0, -hl), P(-hw, 0, -hl), P(-hw, h, -hl), P(hw, h, -hl), shade(0.8))
    this.quad(P(hw, 0, hl), P(hw, 0, -hl), P(hw, h, -hl), P(hw, h, hl), shade(0.86))
    this.quad(P(-hw, 0, -hl), P(-hw, 0, hl), P(-hw, h, hl), P(-hw, h, -hl), shade(0.98))
  }
  build(scene: Scene, name: string, mat: StandardMaterial): Mesh | null {
    if (!this.idx.length) return null
    const mesh = new Mesh(name, scene)
    const vd = new VertexData()
    vd.positions = this.pos; vd.normals = this.norm; vd.colors = this.col; vd.uvs = this.uv; vd.indices = new Uint32Array(this.idx) as any
    vd.applyToMesh(mesh)
    mesh.material = mat
    mesh.isPickable = false
    return mesh
  }
}
const hex = (h: number): number[] => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255]
function vcolorMat(scene: Scene, name: string, tex?: Texture, alpha = false) {
  const m = new StandardMaterial(name, scene)
  m.vertexColorsEnabled = true
  if (tex) m.diffuseTexture = tex
  m.specularColor = new Color3(0.04, 0.04, 0.04)
  m.backFaceCulling = false
  if (alpha) { m.useAlphaFromDiffuseTexture = true; m.alphaCutOff = 0.35; m.backFaceCulling = false; m.transparencyMode = 1; if (tex) tex.hasAlpha = true }
  return m
}
function roadTexture(scene: Scene): Texture {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256
  const g = cv.getContext('2d')!
  g.fillStyle = '#c9b489'; g.fillRect(0, 0, 256, 256)               // hombro
  g.fillStyle = '#3a3d40'; g.fillRect(28, 0, 200, 256)              // asfalto
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(${140 + Math.random() * 60},${140 + Math.random() * 60},${140 + Math.random() * 60},.16)`; g.fillRect(28 + Math.random() * 200, Math.random() * 256, 2, 2) }
  g.fillStyle = '#f5f2e2'; g.fillRect(40, 0, 6, 256); g.fillRect(210, 0, 6, 256) // bordes
  g.fillStyle = '#ffc94d'; g.fillRect(124, 8, 8, 110)               // centro punteado
  const tex = new DynamicTexture('roadTex', cv, scene, true)
  tex.update(); tex.wrapU = Texture.CLAMP_ADDRESSMODE; tex.wrapV = Texture.WRAP_ADDRESSMODE
  tex.anisotropicFilteringLevel = 4
  return tex
}

// ---------- GLB de los camiones grandes (lector mínimo) ----------
interface Piece { mesh: Mesh; min: number[]; max: number[] }
async function loadTrucks(scene: Scene): Promise<Map<string, Piece>> {
  const buf = await assetBytes(TRUCK_URL)
  const dv = new DataView(buf)
  const jlen = dv.getUint32(12, true)
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jlen)))
  const boff = 20 + jlen
  const bin = new Uint8Array(buf, boff + 8, dv.getUint32(boff, true))
  const read = (ai: number) => {
    const a = gltf.accessors[ai], bv = gltf.bufferViews[a.bufferView]
    const start = (bv.byteOffset || 0) + (a.byteOffset || 0)
    const n = a.count * ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as any)[a.type]
    const bytes = bin.subarray(start, start + n * ({ 5121: 1, 5123: 2, 5125: 4, 5126: 4 } as any)[a.componentType])
    const copy = new Uint8Array(bytes); // copia alineada
    return a.componentType === 5126 ? new Float32Array(copy.buffer)
      : a.componentType === 5125 ? new Uint32Array(copy.buffer)
      : a.componentType === 5123 ? new Uint16Array(copy.buffer) : copy
  }
  const out = new Map<string, Piece>()
  for (const node of gltf.nodes) {
    const prim = gltf.meshes[node.mesh].primitives[0]
    const pos = read(prim.attributes.POSITION) as Float32Array
    const nor = read(prim.attributes.NORMAL) as Float32Array
    const uv = read(prim.attributes.TEXCOORD_0) as Float32Array
    const idx = read(prim.indices)
    const n = pos.length / 3
    const P = new Float32Array(n * 3), N = new Float32Array(n * 3)
    let min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9]
    for (let i = 0; i < n; i++) {
      // GLB: x=ancho, y=largo (frente +y), z=alto  ->  Babylon: x, alto, largo
      P[i * 3] = pos[i * 3]; P[i * 3 + 1] = pos[i * 3 + 2]; P[i * 3 + 2] = pos[i * 3 + 1]
      N[i * 3] = nor[i * 3]; N[i * 3 + 1] = nor[i * 3 + 2]; N[i * 3 + 2] = nor[i * 3 + 1]
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[i * 3 + k]); max[k] = Math.max(max[k], P[i * 3 + k]) }
    }
    const I: number[] = []
    for (let i = 0; i < idx.length; i += 3) I.push(idx[i], idx[i + 2], idx[i + 1])
    const mesh = new Mesh(node.name, scene)
    const vd = new VertexData()
    vd.positions = Array.from(P); vd.normals = Array.from(N); vd.uvs = Array.from(uv); vd.indices = I
    vd.applyToMesh(mesh)
    const mat = gltf.materials[prim.material]
    const sm = new StandardMaterial('mat_' + node.name, scene)
    sm.specularColor = new Color3(0.12, 0.12, 0.12); sm.backFaceCulling = false
    const texInfo = mat?.pbrMetallicRoughness?.baseColorTexture
    if (texInfo) {
      const tex = gltf.textures[texInfo.index], img = gltf.images[tex.source]
      const bv = gltf.bufferViews[img.bufferView]
      const blob = new Blob([bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength)], { type: img.mimeType })
      const t = new Texture(URL.createObjectURL(blob), scene, false, false)
      t.anisotropicFilteringLevel = 4
      sm.diffuseTexture = t
    }
    mesh.material = sm
    mesh.isPickable = false
    out.set(node.name, { mesh, min, max })
  }
  return out
}

type VehicleId = 'rastra' | 'bus' | 'caja' | 'camion'
const SPECS: Record<VehicleId, { label: string; icon: string; pieces: string[]; trailer?: string; len: number; wid: number; power: number; top: number; grip: number }> = {
  rastra: { label: 'Rastra con remolque', icon: '🚛', pieces: ['cabezal'], trailer: 'remolque', len: 8, wid: 2.5, power: 9.5, top: 38, grip: 7.6 },
  bus: { label: 'Bus grande', icon: '🚌', pieces: ['bus', 'bus_interior'], len: 10.7, wid: 2.5, power: 9, top: 40, grip: 7.8 },
  caja: { label: 'Camión caja grande', icon: '🚚', pieces: ['caja_grande', 'cabina_caja'], len: 7.8, wid: 2.6, power: 10.5, top: 42, grip: 8.2 },
  camion: { label: 'Camión caja', icon: '🚐', pieces: ['camion_caja'], len: 7.5, wid: 2.5, power: 11, top: 44, grip: 8.4 },
}

interface Seg { ax: number; az: number; bx: number; bz: number; w: number }
function segDist(px: number, pz: number, s: Seg) {
  const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1
  const t = clamp(((px - s.ax) * dx + (pz - s.az) * dz) / l2, 0, 1)
  const x = s.ax + dx * t, z = s.az + dz * t
  return { d: Math.hypot(px - x, pz - z), x, z, t }
}

async function main() {
  const loadTxt = $('loadTxt')
  const canvas = document.createElement('canvas')
  $('scene').append(canvas)
  const engine = new Engine(canvas, true, { stencil: false, antialias: true, powerPreference: 'high-performance' })
  engine.setHardwareScalingLevel(1 / Math.min(1.3, devicePixelRatio || 1))
  const scene = new Scene(engine)
  scene.clearColor = new Color4(0.55, 0.76, 0.9, 1)
  scene.fogMode = Scene.FOGMODE_LINEAR
  scene.fogColor = new Color3(0.78, 0.88, 0.94)
  scene.fogStart = 9000; scene.fogEnd = 90000
  const hemi = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene)
  hemi.intensity = 0.95; hemi.groundColor = new Color3(0.55, 0.48, 0.36)
  const sun = new DirectionalLight('sun', new Vector3(-0.55, -1, 0.35), scene)
  sun.intensity = 1.15
  const cam = new FreeCamera('cam', new Vector3(0, 8, -30), scene)
  cam.fov = 62 * Math.PI / 180; cam.minZ = 0.3; cam.maxZ = 700000
  scene.activeCamera = cam

  // DEM + textura del atlas
  loadTxt.textContent = 'Cargando terreno de todo Nicaragua…'
  const [atlasImg, demImg, tree0, tree1] = await Promise.all([
    assetImage('atlas.webp'), assetImage('atlas-h.png'), assetImage('tree0.webp'), assetImage('tree1.webp'),
  ])
  {
    const c = document.createElement('canvas'); c.width = demImg.width; c.height = demImg.height
    const g = c.getContext('2d', { willReadFrequently: true })!
    g.drawImage(demImg, 0, 0)
    demData = g.getImageData(0, 0, c.width, c.height).data; demW = c.width; demH = c.height
  }
  const blobTex = (img: HTMLImageElement, name: string) => {
    const t = new Texture(img.src, scene, false, true)
    t.name = name; t.anisotropicFilteringLevel = 4
    return t
  }

  // Terreno: malla sobre todo Nicaragua con relieve real y color del atlas
  {
    const latA = 10.6, latB = 15.1, lonA = -87.8, lonB = -82.9
    const NX = 180, NZ = 145
    const b = new Builder()
    const pt = (i: number, j: number) => {
      const lon = lonA + (lonB - lonA) * i / NX
      const lat = latB - (latB - latA) * j / NZ
      const [x, z] = toLocal(lat, lon)
      const tx = (lon + 180) / 360 * 16384
      const ty = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 8192
      const u = (tx - ATLAS.tx) / ATLAS.w
      const v = 1 - (ty - ATLAS.ty) / ATLAS.h
      return { p: [x, heightAt(x, z), z], uv: [u, v] }
    }
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const a = pt(i, j), c = pt(i + 1, j), d = pt(i + 1, j + 1), e = pt(i, j + 1)
      b.quad(a.p, e.p, d.p, c.p, [1, 1, 1], [a.uv, e.uv, d.uv, c.uv])
    }
    const mat = new StandardMaterial('terrain', scene)
    mat.diffuseTexture = blobTex(atlasImg, 'atlas')
    mat.specularColor = new Color3(0, 0, 0); mat.backFaceCulling = false
    b.build(scene, 'terreno', mat)
    // Agua: plano bajo con brillo animado (lagos y mar)
    const wcv = document.createElement('canvas'); wcv.width = wcv.height = 128
    const wg = wcv.getContext('2d')!
    wg.fillStyle = '#1d6f9e'; wg.fillRect(0, 0, 128, 128)
    for (let i = 0; i < 260; i++) { wg.fillStyle = `rgba(255,255,255,${Math.random() * 0.25})`; wg.fillRect(Math.random() * 128, Math.random() * 128, 8 + Math.random() * 18, 1.6) }
    const wtex = new DynamicTexture('water', wcv, scene, true)
    wtex.update(); wtex.wrapU = wtex.wrapV = Texture.WRAP_ADDRESSMODE; wtex.uScale = wtex.vScale = 900
    const wb = new Builder()
    const [x0, z0] = toLocal(latB, lonA), [x1, z1] = toLocal(latA, lonB)
    wb.quad([x0, 0.45, z0], [x0, 0.45, z1], [x1, 0.45, z1], [x1, 0.45, z0], [1, 1, 1], [[0, 0], [0, 1], [1, 1], [1, 0]])
    const wmat = new StandardMaterial('waterMat', scene)
    wmat.diffuseTexture = wtex; wmat.alpha = 0.62; wmat.backFaceCulling = false; wmat.specularColor = new Color3(0.5, 0.6, 0.65)
    const water = wb.build(scene, 'agua', wmat)
    setInterval(() => { if (!document.hidden) { wtex.uOffset += 0.004; wtex.vOffset += 0.0016 } }, 120)
    void water
  }

  // Rutas largas de todo Nicaragua (lines1 del mapa grande)
  const routeSegs: Seg[] = []
  {
    loadTxt.textContent = 'Dibujando carreteras de todo Nicaragua…'
    const buf = await assetBytes(ASSETS + 'lines1.bin.b64.txt')
    const src = new Uint16Array(buf)
    const b = new Builder()
    const roadMat = vcolorMat(scene, 'routes', roadTexture(scene))
    for (let i = 0; i + 3 < src.length; i += 4) {
      const [latA, lonA] = tileLatLon(ATLAS.tx + src[i] / 128, ATLAS.ty + src[i + 1] / 128)
      const [latB, lonB] = tileLatLon(ATLAS.tx + src[i + 2] / 128, ATLAS.ty + src[i + 3] / 128)
      const [ax, az] = toLocal(latA, lonA), [bx, bz] = toLocal(latB, lonB)
      const len = Math.hypot(bx - ax, bz - az)
      if (!len || len > 60000) continue
      routeSegs.push({ ax, az, bx, bz, w: 15 })
      const steps = Math.max(1, Math.ceil(len / 420))
      const nx = -(bz - az) / len, nz = (bx - ax) / len, hw = 6.6
      let prev: any = null, along = 0
      for (let sIdx = 0; sIdx <= steps; sIdx++) {
        const t = sIdx / steps
        const x = lerp(ax, bx, t), z = lerp(az, bz, t)
        const y = Math.max(heightAt(x, z), 0.6) + 0.45
        const cur = { l: [x - nx * hw, y, z - nz * hw], r: [x + nx * hw, y, z + nz * hw], v: along / 26 }
        if (prev) b.quad(prev.l, cur.l, cur.r, prev.r, [1, 1, 1], [[0, prev.v], [0, cur.v], [1, cur.v], [1, prev.v]])
        prev = cur; along += len / steps
      }
    }
    b.build(scene, 'rutas', roadMat)
  }

  // Marcadores de los 217 lugares (postes con rótulo en el minimapa; en 3D, hitos)
  {
    const b = new Builder()
    for (const p of PLACES) {
      const y = Math.max(heightAt(p.x, p.z), 0)
      const col = p.cat === 'Ciudades' ? hex(0x0b7a68) : p.cat === 'Volcanes' ? hex(0xc94f38) : hex(0x2e7d9b)
      b.box(p.x, y, p.z, 2.2, p.cat === 'Ciudades' ? 26 : 16, 2.2, col)
      b.box(p.x, y + (p.cat === 'Ciudades' ? 26 : 16), p.z, 9, 3.2, 0.6, hex(0xffffff))
    }
    b.build(scene, 'lugares', vcolorMat(scene, 'placesMat'))
  }

  // ---------- camiones grandes del GLB ----------
  loadTxt.textContent = 'Cargando tus camiones grandes…'
  const pieces = await loadTrucks(scene)
  const SCALE = 1.9
  function makeVehicle(id: VehicleId) {
    const spec = SPECS[id]
    const root = new TransformNode('veh_' + id, scene)
    const group = (names: string[]) => {
      const node = new TransformNode('g', scene)
      let min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9]
      for (const nm of names) {
        const pc = pieces.get(nm)!
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], pc.min[k]); max[k] = Math.max(max[k], pc.max[k]) }
      }
      const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2
      for (const nm of names) {
        const clone = pieces.get(nm)!.mesh.clone(nm + '_c', node)!
        clone.position.set(-cx * SCALE, -min[1] * SCALE, -cz * SCALE)
        clone.scaling.setAll(SCALE)
        clone.setEnabled(true)
      }
      return { node, len: (max[2] - min[2]) * SCALE, wid: (max[0] - min[0]) * SCALE }
    }
    const main = group(spec.pieces)
    main.node.parent = root
    let trailer: TransformNode | null = null, trailerLen = 0
    if (spec.trailer) {
      const t = group([spec.trailer])
      trailer = new TransformNode('trailerPivot', scene)
      t.node.parent = trailer
      t.node.position.z = -t.len / 2 + 1.2 // enganche cerca del frente del remolque
      trailerLen = t.len
    }
    root.setEnabled(false)
    if (trailer) trailer.setEnabled(false)
    return { root, trailer, trailerLen }
  }
  for (const pc of pieces.values()) pc.mesh.setEnabled(false)
  const vehicles = {} as Record<VehicleId, ReturnType<typeof makeVehicle>>
  for (const id of Object.keys(SPECS) as VehicleId[]) vehicles[id] = makeVehicle(id)

  // ---------- calles y edificios reales alrededor del camión (OSM) ----------
  const treeTexA = blobTex(tree0, 'tree0'), treeTexB = blobTex(tree1, 'tree1')
  const urbanMats = {
    solid: vcolorMat(scene, 'urbanSolid'),
    road: vcolorMat(scene, 'urbanRoad', roadTexture(scene)),
    treeA: vcolorMat(scene, 'treeA', treeTexA, true),
    treeB: vcolorMat(scene, 'treeB', treeTexB, true),
  }
  let urbanMeshes: Mesh[] = []
  let roadSegs: Seg[] = [], wallSegs: Seg[] = []
  let urbanCenter: [number, number] | null = null, urbanBusy = false, urbanTicket = 0
  const tileCache = new Map<string, Promise<any>>()
  function fetchTile(i: number, j: number) {
    const key = i + '-' + j
    if (!tileCache.has(key)) {
      if (tileCache.size > 26) tileCache.delete(tileCache.keys().next().value)
      tileCache.set(key, (async () => {
        try {
          const r = await fetch(`https://tiles.openfreemap.org/planet/latest/14/${i}/${j}.pbf`, { signal: AbortSignal.timeout(6000) })
          if (!r.ok) return null
          let data = new Uint8Array(await r.arrayBuffer())
          if (data[0] === 31) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
          if (data[0] === 26) return new VectorTile(new PbfReader(data))
        } catch { /* sin tesela */ }
        return null
      })())
    }
    return tileCache.get(key)!
  }
  const PALETTES: Record<string, number[]> = {
    Granada: [0xf2c14e, 0xe8836b, 0x7fb3a3, 0xf3e5c3, 0xd96c4f, 0x88a8c8],
    León: [0xf7f1de, 0xefe3c8, 0xe8dcc0, 0xf3e9d2],
    Estelí: [0xf3e7d5, 0xe8d9bd, 0xdcc7a8, 0xcfe0d8],
    Masaya: [0xf6e3c2, 0xf2c9a0, 0xe8b4b8, 0xcfe3c0],
    Bluefields: [0x7fd1c8, 0xf2c14e, 0xe8836b, 0x88c8e8],
  }
  const DEFAULT_PAL = [0xe4d4b9, 0xf3e7d5, 0xe8dcc4, 0xdcc7a8, 0xefe0c8, 0xcfd4c8]
  const ROOFS = [0x9c5f42, 0xbaa991, 0xa86a4c, 0x9eaaa6, 0x8f9a94]

  async function buildUrban(cx: number, cz: number) {
    const ticket = ++urbanTicket
    urbanBusy = true
    const [lat, lon] = toLatLon(cx, cz)
    const ti = Math.floor((lon + 180) / 360 * 16384)
    const tj = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 8192)
    const jobs: Promise<any>[] = []
    for (let i = ti - 1; i <= ti + 1; i++) for (let j = tj - 1; j <= tj + 1; j++)
      jobs.push(fetchTile(i, j).then(data => ({ data, i, j })))
    const results = await Promise.all(jobs)
    if (ticket !== urbanTicket) { urbanBusy = false; return }
    let seed = 12345
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    let cityName = '', bestD = 1e18
    for (const p of CITIES) { const d = (p.x - cx) ** 2 + (p.z - cz) ** 2; if (d < bestD) { bestD = d; cityName = p.name } }
    const pal = (PALETTES[cityName] || DEFAULT_PAL).map(hex)
    const roofs = ROOFS.map(hex)
    const solid = new Builder(), roads = new Builder(), treesA = new Builder(), treesB = new Builder()
    const newRoads: Seg[] = [], newWalls: Seg[] = []
    const R = 1500
    const ground = (x: number, z: number) => Math.max(heightAt(x, z), 0)
    const tree = (x: number, z: number) => {
      if (wetAt(x, z) > 0.55) return
      const y = ground(x, z), h = 8 + rand() * 5, w = h * 0.82
      const palm = y < 120 && rand() < 0.35
      const b = palm ? treesB : treesA
      const tone = 0.8 + rand() * 0.35
      const col = [tone, tone, tone]
      const a = rand() * Math.PI, c = Math.cos(a), s = Math.sin(a)
      for (const rot of [0, Math.PI / 2]) {
        const cc = Math.cos(a + rot), ss = Math.sin(a + rot)
        b.quad(
          [x - cc * w / 2, y, z + ss * w / 2], [x + cc * w / 2, y, z - ss * w / 2],
          [x + cc * w / 2, y + h, z - ss * w / 2], [x - cc * w / 2, y + h, z + ss * w / 2],
          col, [[0, 0], [1, 0], [1, 1], [0, 1]])
      }
      void c; void s
    }
    for (const { data, i, j } of results) {
      if (!data) continue
      const conv = (pt: any, extent: number): [number, number] => {
        const [la, lo] = tileLatLon(i + pt.x / extent, j + pt.y / extent)
        return toLocal(la, lo)
      }
      // calles
      const trans = data.layers.transportation
      if (trans) for (let f = 0; f < trans.length; f++) {
        const feat = trans.feature(f)
        if (feat.type !== 2) continue
        const cls = String(feat.properties.class)
        const w = /motorway|trunk/.test(cls) ? 15 : /primary/.test(cls) ? 12.5 : /secondary/.test(cls) ? 10.5
          : /tertiary/.test(cls) ? 8.5 : /service|pedestrian|living_street/.test(cls) ? 5
          : /track|path|footway|cycleway|steps/.test(cls) ? 3 : 7
        for (const ring of feat.loadGeometry()) {
          const pts = ring.map((pt: any) => conv(pt, feat.extent))
          for (let n = 1; n < pts.length; n++) {
            const [ax, az] = pts[n - 1], [bx, bz] = pts[n]
            const mx = (ax + bx) / 2, mz = (az + bz) / 2
            if (Math.hypot(mx - cx, mz - cz) > R) continue
            const len = Math.hypot(bx - ax, bz - az); if (!len) continue
            newRoads.push({ ax, az, bx, bz, w })
            const nx = -(bz - az) / len, nz = (bx - ax) / len, hw = w / 2 + 1.6
            const steps = Math.max(1, Math.ceil(len / 26))
            let prev: any = null
            for (let sIdx = 0; sIdx <= steps; sIdx++) {
              const t = sIdx / steps, x = lerp(ax, bx, t), z = lerp(az, bz, t)
              const y = ground(x, z) + 0.55
              const cur = { l: [x - nx * hw, y, z - nz * hw], r: [x + nx * hw, y, z + nz * hw], v: (t * len) / 24 }
              if (prev) roads.quad(prev.l, cur.l, cur.r, prev.r, [1, 1, 1], [[0, prev.v], [0, cur.v], [1, cur.v], [1, prev.v]])
              prev = cur
            }
            // árboles, postes y señalización a los lados
            if (w >= 7 && rand() < 0.55) {
              const side = rand() < 0.5 ? -1 : 1, t = rand()
              tree(lerp(ax, bx, t) + nx * side * (hw + 3.5), lerp(az, bz, t) + nz * side * (hw + 3.5))
            }
            if (w >= 8.5 && rand() < 0.3) {
              const side = rand() < 0.5 ? -1 : 1, t = rand()
              const x = lerp(ax, bx, t) + nx * side * (hw + 1), z = lerp(az, bz, t) + nz * side * (hw + 1)
              const y = ground(x, z)
              solid.box(x, y, z, 0.22, 7, 0.22, hex(0x3c454c))
              solid.box(x, y + 6.8, z, 1.6, 0.25, 0.5, hex(0xffe9a8), Math.atan2(bx - ax, bz - az))
            }
            if (w >= 10 && rand() < 0.16) { // rótulo / alto
              const side = rand() < 0.5 ? -1 : 1, t = rand()
              const x = lerp(ax, bx, t) + nx * side * (hw + 0.8), z = lerp(az, bz, t) + nz * side * (hw + 0.8)
              const y = ground(x, z)
              solid.box(x, y, z, 0.14, 2.8, 0.14, hex(0x666666))
              solid.box(x, y + 2.5, z, 0.85, 0.85, 0.08, hex(rand() < 0.5 ? 0xc22e2e : 0x1d7a4f), Math.atan2(bx - ax, bz - az))
            }
          }
        }
      }
      // edificios
      const bld = data.layers.building
      if (bld) for (let f = 0; f < bld.length; f++) {
        const feat = bld.feature(f)
        if (feat.type !== 3) continue
        for (const ring of feat.loadGeometry()) {
          const pts = ring.map((pt: any) => conv(pt, feat.extent))
          if (pts.length < 3) continue
          let mx = 0, mz = 0
          for (const p of pts) { mx += p[0]; mz += p[1] }
          mx /= pts.length; mz /= pts.length
          if (Math.hypot(mx - cx, mz - cz) > R) continue
          const hgt = clamp(Number(feat.properties.render_height) || 0, 0, 60) || (3.2 + rand() * 4.5)
          const y0 = ground(mx, mz) - 0.4
          const wall = pal[Math.floor(rand() * pal.length)]
          const roof = roofs[Math.floor(rand() * roofs.length)]
          const dark = [wall[0] * 0.72, wall[1] * 0.72, wall[2] * 0.72]
          for (let n = 0; n < pts.length; n++) {
            const [ax, az] = pts[n], [bx, bz] = pts[(n + 1) % pts.length]
            if (Math.hypot(bx - ax, bz - az) < 0.4) continue
            newWalls.push({ ax, az, bx, bz, w: 0 })
            const ya = ground(ax, az) - 0.4, yb = ground(bx, bz) - 0.4
            solid.quad([ax, ya, az], [bx, yb, bz], [bx, yb + hgt, bz], [ax, ya + hgt, az], n % 2 ? dark : wall)
            solid.tri([mx, y0 + hgt + 0.7, mz], [bx, yb + hgt, bz], [ax, ya + hgt, az], roof)
          }
          if (rand() < 0.4) tree(mx + (rand() - 0.5) * 26, mz + (rand() - 0.5) * 26)
        }
      }
      // parques y vegetación
      const lu = data.layers.landuse
      if (lu) for (let f = 0; f < lu.length; f++) {
        const feat = lu.feature(f)
        if (!/park|grass|wood|garden/.test(String(feat.properties.class))) continue
        for (const ring of feat.loadGeometry()) {
          const pts = ring.map((pt: any) => conv(pt, feat.extent))
          if (!pts.length) continue
          let mx = 0, mz = 0
          for (const p of pts) { mx += p[0]; mz += p[1] }
          mx /= pts.length; mz /= pts.length
          if (Math.hypot(mx - cx, mz - cz) > R) continue
          for (let k = 0; k < 7; k++) tree(mx + (rand() - 0.5) * 60, mz + (rand() - 0.5) * 60)
        }
      }
    }
    for (let k = 0; k < 340; k++) {
      const a = rand() * Math.PI * 2, d = 60 + rand() * 1250
      const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d
      if (wetAt(x, z) > 0.55) continue
      let nearRoad = false
      for (const sgm of newRoads) { if (Math.abs(sgm.ax - x) < 26 && Math.abs(sgm.az - z) < 26 && segDist(x, z, sgm).d < 13) { nearRoad = true; break } }
      if (!nearRoad) tree(x, z)
    }
    if (ticket !== urbanTicket) { urbanBusy = false; return }
    for (const m of urbanMeshes) m.dispose()
    urbanMeshes = [
      solid.build(scene, 'urbanSolid', urbanMats.solid),
      roads.build(scene, 'urbanRoads', urbanMats.road),
      treesA.build(scene, 'treesA', urbanMats.treeA),
      treesB.build(scene, 'treesB', urbanMats.treeB),
    ].filter(Boolean) as Mesh[]
    roadSegs = newRoads; wallSegs = newWalls
    urbanCenter = [cx, cz]
    urbanBusy = false
  }

  // ---------- estado del juego ----------
  const managua = PLACES.find(p => p.name === 'Managua')!
  const S = {
    x: managua.x, z: managua.z, heading: 2.2, vx: 0, vz: 0, steer: 0,
    vehicle: 'rastra' as VehicleId, dest: PLACES.find(p => p.name === 'Granada')!,
    money: 0, done: 0, fuel: 100, damage: 0, camMode: 0, paused: false,
    trailerHeading: 2.2, snapped: false, msgT: 0,
  }
  try {
    const saved = JSON.parse(localStorage.getItem('american-simulator-grande') || 'null')
    if (saved) { S.money = saved.money || 0; S.done = saved.done || 0; if (SPECS[saved.vehicle as VehicleId]) S.vehicle = saved.vehicle }
  } catch { /* nuevo */ }
  const input = { gas: 0, brake: 0, left: 0, right: 0, hand: 0, steerAxis: 0 }
  let msgTimer: any = null
  function showMsg(m: string) {
    const el = $('msg'); el.textContent = m; el.style.display = 'block'
    clearTimeout(msgTimer); msgTimer = setTimeout(() => el.style.display = 'none', 4200)
  }
  function persist() {
    try { localStorage.setItem('american-simulator-grande', JSON.stringify({ money: S.money, done: S.done, vehicle: S.vehicle })) } catch { /* */ }
  }
  function setVehicle(id: VehicleId) {
    for (const v of Object.values(vehicles)) { v.root.setEnabled(false); v.trailer?.setEnabled(false) }
    S.vehicle = id
    vehicles[id].root.setEnabled(true)
    vehicles[id].trailer?.setEnabled(true)
    S.trailerHeading = S.heading
    document.querySelectorAll('#vehicles button').forEach(b => b.classList.toggle('active', (b as HTMLElement).dataset.id === id))
    persist()
  }
  function snapToRoad() {
    let best: any = null
    for (const s of roadSegs) {
      if (s.w < 7) continue
      const r = segDist(S.x, S.z, s)
      if (!best || r.d < best.d) best = { ...r, s }
    }
    if (best) {
      S.x = best.x; S.z = best.z
      const dx = best.s.bx - best.s.ax, dz = best.s.bz - best.s.az
      // rumbo hacia el destino
      const toDest = Math.atan2(S.dest.x - S.x, S.dest.z - S.z)
      let h = Math.atan2(dx, dz)
      if (Math.abs(Math.atan2(Math.sin(h - toDest), Math.cos(h - toDest))) > Math.PI / 2) h += Math.PI
      S.heading = h; S.trailerHeading = h; S.vx = S.vz = 0
      return true
    }
    // ruta larga más cercana
    for (const s of routeSegs) {
      const r = segDist(S.x, S.z, s)
      if (!best || r.d < best.d) best = { ...r, s }
    }
    if (best) {
      S.x = best.x; S.z = best.z
      S.heading = Math.atan2(best.s.bx - best.s.ax, best.s.bz - best.s.az)
      S.trailerHeading = S.heading; S.vx = S.vz = 0
      return true
    }
    return false
  }
  function resetManagua() {
    S.x = managua.x; S.z = managua.z; S.vx = S.vz = 0; S.snapped = false
    buildUrban(S.x, S.z).then(() => { snapToRoad(); S.snapped = true })
    showMsg('🏙 Managua · entrega a ' + S.dest.name)
  }

  // UI
  const vehBox = $('vehicles')
  for (const [id, spec] of Object.entries(SPECS)) {
    const b = document.createElement('button')
    b.dataset.id = id; b.textContent = `${spec.icon} ${spec.label}`
    b.onclick = () => { setVehicle(id as VehicleId); showMsg(spec.icon + ' ' + spec.label) }
    vehBox.append(b)
  }
  const placesBox = $('places')
  for (const p of CITIES.slice(0, 42)) {
    const b = document.createElement('button')
    b.textContent = p.name
    b.onclick = () => { S.dest = p; showMsg('🎯 Destino: ' + p.name); $('menu').style.display = 'none'; S.paused = false }
    placesBox.append(b)
  }
  $('menuBtn').onclick = () => { $('menu').style.display = 'block'; S.paused = true; $('stats').textContent = `C$ ${S.money.toLocaleString()} · ${S.done} entregas · ⛽ ${Math.round(S.fuel)}% · 🔧 daño ${Math.round(S.damage)}%` }
  document.querySelectorAll('[data-close]').forEach(b => (b as HTMLElement).onclick = () => { $(b.getAttribute('data-close')!).style.display = 'none'; S.paused = false })
  $('mapBtn').onclick = () => { $('menu').style.display = 'none'; $('bigmap').style.display = 'block'; drawMap($('big') as HTMLCanvasElement, true) }
  $('miniWrap').onclick = () => { $('bigmap').style.display = 'block'; S.paused = true; drawMap($('big') as HTMLCanvasElement, true) }
  $('resetBtn').onclick = () => { $('menu').style.display = 'none'; S.paused = false; resetManagua() }
  $('serviceBtn').onclick = () => { S.fuel = 100; S.damage = 0; showMsg('⛽ Tanque lleno y camión reparado') }
  let highQ = true
  $('qualityBtn').onclick = (e) => {
    highQ = !highQ
    engine.setHardwareScalingLevel(highQ ? 1 / Math.min(1.3, devicePixelRatio || 1) : 1.6)
    ;(e.target as HTMLElement).textContent = highQ ? '⚡ Calidad: alta' : '⚡ Calidad: fluida'
  }
  $('camBtn').onclick = () => { S.camMode = (S.camMode + 1) % 4 }
  $('roadBtn').onclick = () => { snapToRoad(); showMsg('↩ De vuelta en la carretera') }
  let audio: AudioContext | null = null
  $('hornBtn').onclick = () => {
    try {
      audio = audio || new AudioContext()
      const o = audio.createOscillator(), g = audio.createGain()
      o.type = 'square'; o.frequency.value = 370; g.gain.value = 0.08
      o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.45)
    } catch { /* */ }
  }
  const hold = (id: string, key: keyof typeof input) => {
    const el = $(id)
    const on = (e: Event) => { e.preventDefault(); (input as any)[key] = 1 }
    const off = () => { (input as any)[key] = 0 }
    el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off)
    el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off)
    el.addEventListener('contextmenu', e => e.preventDefault())
  }
  hold('gas', 'gas'); hold('brake', 'brake'); hold('left', 'left'); hold('right', 'right'); hold('hand', 'hand')
  const keys: Record<string, keyof typeof input> = {
    KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake',
    KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', Space: 'hand',
  }
  addEventListener('keydown', e => {
    if (keys[e.code]) { (input as any)[keys[e.code]] = 1; e.preventDefault() }
    if (e.code === 'KeyC') S.camMode = (S.camMode + 1) % 4
    if (e.code === 'KeyR') snapToRoad()
    if (e.code === 'KeyP') S.paused = !S.paused
  })
  addEventListener('keyup', e => { if (keys[e.code]) (input as any)[keys[e.code]] = 0 })

  // minimapa / mapa grande
  const BOUNDS = { x0: toLocal(15.1, -87.8)[0], x1: toLocal(10.6, -82.9)[0], z0: toLocal(15.1, -87.8)[1], z1: toLocal(10.6, -82.9)[1] }
  function drawMap(cv: HTMLCanvasElement, big = false) {
    const g = cv.getContext('2d')!, W = cv.width, H = cv.height
    g.fillStyle = '#a8d3e8'; g.fillRect(0, 0, W, H)
    const px = (x: number) => (x - BOUNDS.x0) / (BOUNDS.x1 - BOUNDS.x0) * W
    const py = (z: number) => (z - BOUNDS.z0) / (BOUNDS.z1 - BOUNDS.z0) * H
    g.fillStyle = '#cfe6c8'
    g.beginPath()
    // silueta aproximada del país con los lugares extremos
    const hull: [number, number][] = [[14.99, -83.15], [14.74, -83.97], [13.9, -85.6], [13.63, -86.48], [12.98, -87.57], [12.48, -87.17], [12.16, -86.75], [11.25, -85.87], [11.02, -84.4], [10.95, -83.7], [12.01, -83.76], [14.03, -83.39]]
    hull.forEach(([la, lo], i) => { const [x, z] = toLocal(la, lo); i ? g.lineTo(px(x), py(z)) : g.moveTo(px(x), py(z)) })
    g.closePath(); g.fill()
    g.strokeStyle = 'rgba(90,90,90,.55)'; g.lineWidth = big ? 1.6 : 1
    g.beginPath()
    for (let i = 0; i < routeSegs.length; i += 3) {
      const s = routeSegs[i]; g.moveTo(px(s.ax), py(s.az)); g.lineTo(px(s.bx), py(s.bz))
    }
    g.stroke()
    for (const p of PLACES) {
      if (!big && p.cat !== 'Ciudades') continue
      g.fillStyle = p === S.dest ? '#e33' : p.cat === 'Ciudades' ? '#0b7a68' : '#7aa'
      g.beginPath(); g.arc(px(p.x), py(p.z), big ? (p.cat === 'Ciudades' ? 4 : 2.4) : 2.6, 0, 7); g.fill()
      if (big && p.cat === 'Ciudades') { g.fillStyle = '#234'; g.font = '15px system-ui'; g.fillText(p.name, px(p.x) + 6, py(p.z) + 4) }
    }
    // jugador
    g.save(); g.translate(px(S.x), py(S.z)); g.rotate(Math.atan2(Math.sin(S.heading), -Math.cos(S.heading)) + Math.PI)
    g.fillStyle = '#ff8c1a'; g.beginPath(); g.moveTo(0, -9); g.lineTo(6, 7); g.lineTo(-6, 7); g.closePath(); g.fill(); g.restore()
  }
  ;($('big') as HTMLCanvasElement).onclick = (e) => {
    const cv = e.currentTarget as HTMLCanvasElement, r = cv.getBoundingClientRect()
    const x = BOUNDS.x0 + (e.clientX - r.left) / r.width * (BOUNDS.x1 - BOUNDS.x0)
    const z = BOUNDS.z0 + (e.clientY - r.top) / r.height * (BOUNDS.z1 - BOUNDS.z0)
    let best: Place | null = null, bd = 1e18
    for (const p of PLACES) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = p } }
    if (best) { S.dest = best; showMsg('🎯 Destino: ' + best.name) }
    $('bigmap').style.display = 'none'; S.paused = false
  }

  setVehicle(S.vehicle)
  await buildUrban(S.x, S.z)
  snapToRoad(); S.snapped = true
  $('loading').style.display = 'none'
  showMsg('🚛 Managua · entrega a ' + S.dest.name + ' · mapa grande de Nicaragua')

  let last = performance.now(), hudT = 0, miniT = 0
  function frame(now: number) {
    requestAnimationFrame(frame)
    const dt = clamp((now - last) / 1000, 0, 0.05); last = now
    const spec = SPECS[S.vehicle]
    const fx = Math.sin(S.heading), fz = Math.cos(S.heading)
    const rx = fz, rz = -fx
    let vf = S.vx * fx + S.vz * fz
    let vr = S.vx * rx + S.vz * rz
    if (!S.paused) {
      const steerIn = (input.right - input.left) + input.steerAxis
      const maxSteer = 0.62 / (1 + Math.abs(vf) * 0.055)
      S.steer = lerp(S.steer, clamp(steerIn, -1, 1) * maxSteer, 1 - Math.exp(-dt * 7))
      // superficie
      let onRoad = false, roadW = 0
      for (const s of roadSegs) {
        if (Math.abs(s.ax - S.x) > 90 || Math.abs(s.az - S.z) > 90) continue
        const r = segDist(S.x, S.z, s)
        if (r.d < s.w / 2 + 1.5) { onRoad = true; roadW = s.w; break }
      }
      if (!onRoad) for (const s of routeSegs) {
        if (Math.abs(s.ax - S.x) > 400 || Math.abs(s.az - S.z) > 400) continue
        if (segDist(S.x, S.z, s).d < 9) { onRoad = true; roadW = 15; break }
      }
      const wet = wetAt(S.x, S.z) > 0.55 && heightAt(S.x, S.z) < 1.2
      const grip = spec.grip * (onRoad ? 1 : wet ? 0.35 : 0.62) * (input.hand ? 0.35 : 1)
      const slope = (heightAt(S.x + fx * 8, S.z + fz * 8) - heightAt(S.x - fx * 8, S.z - fz * 8)) / 16
      if (input.gas && S.fuel > 0) vf += spec.power * (1 - Math.max(0, vf) / spec.top) * dt * (onRoad ? 1 : 0.65)
      if (input.brake) vf += (vf > 0.6 ? -16 : -6.5 * (1 - Math.abs(Math.min(0, vf)) / 9)) * dt
      vf -= vf * (onRoad ? 0.22 : 0.55) * dt
      vf -= slope * 7.5 * dt
      if (input.hand) vf -= vf * 1.7 * dt
      vr -= vr * Math.min(1, grip * dt)
      const yawRate = vf / Math.max(4.2, spec.len * 0.62) * Math.tan(S.steer)
      S.heading += yawRate * dt
      const nfx = Math.sin(S.heading), nfz = Math.cos(S.heading), nrx = nfz, nrz = -nfx
      S.vx = nfx * vf + nrx * vr; S.vz = nfz * vf + nrz * vr
      S.x += S.vx * dt; S.z += S.vz * dt
      // colisiones con edificios
      for (const s of wallSegs) {
        if (Math.abs(s.ax - S.x) > 40 || Math.abs(s.az - S.z) > 40) continue
        const r = segDist(S.x, S.z, s)
        const rad = spec.wid * 0.72
        if (r.d < rad && r.d > 0.01) {
          const push = (rad - r.d)
          S.x += (S.x - r.x) / r.d * push; S.z += (S.z - r.z) / r.d * push
          const impact = Math.abs(vf)
          if (impact > 4) { S.damage = clamp(S.damage + impact * 0.55, 0, 100); showMsg('💥 ¡Choque! Daño ' + Math.round(S.damage) + '%') }
          vf *= 0.35; S.vx *= 0.35; S.vz *= 0.35
        }
      }
      if (Math.abs(vf) > 0.5) S.fuel = clamp(S.fuel - dt * (0.32 + Math.abs(vf) * 0.016), 0, 100)
      // remolque articulado
      if (vehicles[S.vehicle].trailer) {
        const hitchX = S.x - nfx * spec.len * 0.42, hitchZ = S.z - nfz * spec.len * 0.42
        const tLen = vehicles[S.vehicle].trailerLen
        const tx = hitchX - Math.sin(S.trailerHeading) * tLen * 0.32
        const tz = hitchZ - Math.cos(S.trailerHeading) * tLen * 0.32
        const desired = Math.atan2(hitchX - tx, hitchZ - tz)
        let diff = Math.atan2(Math.sin(desired - S.trailerHeading), Math.cos(desired - S.trailerHeading))
        S.trailerHeading += clamp(diff, -dt * 1.4, dt * 1.4) * clamp(Math.abs(vf) / 6, 0, 1)
        const tr = vehicles[S.vehicle].trailer!
        tr.position.set(hitchX, Math.max(heightAt(hitchX, hitchZ), 0) + 0.55, hitchZ)
        tr.rotation.y = S.trailerHeading
      }
      // streaming urbano
      if (!urbanBusy && (!urbanCenter || Math.hypot(S.x - urbanCenter[0], S.z - urbanCenter[1]) > 620))
        buildUrban(S.x, S.z)
      // llegada
      const distDest = Math.hypot(S.dest.x - S.x, S.dest.z - S.z)
      if (distDest < 650 && S.dest.name !== 'Managua') {
        const reward = 900 + Math.round(distDest / 100)
        S.money += reward; S.done++
        showMsg(`✅ Entrega en ${S.dest.name} · +C$ ${reward.toLocaleString()}`)
        const next = CITIES[Math.floor(Math.random() * CITIES.length)]
        S.dest = next.name === S.dest.name ? PLACES.find(p => p.name === 'Estelí')! : next
        persist()
      }
      ;(frame as any).onRoad = onRoad; (frame as any).wet = wet; (frame as any).vf = vf
    }
    // posicionar vehículo y cámara
    const gy = Math.max(heightAt(S.x, S.z), 0) + 0.55
    const veh = vehicles[S.vehicle].root
    veh.position.set(S.x, gy, S.z)
    veh.rotation.y = S.heading
    const pitch = Math.atan2(heightAt(S.x + fx * 7, S.z + fz * 7) - heightAt(S.x - fx * 7, S.z - fz * 7), 14)
    veh.rotation.x = -pitch * 0.75
    const extra = S.vehicle === 'rastra' ? 13 : 0
    const camDist = [30 + extra, 48 + extra, 10, 150][S.camMode], camH = [12, 19, 4.6, 110][S.camMode]
    const cxp = S.x - fx * camDist, czp = S.z - fz * camDist
    const cyp = Math.max(heightAt(cxp, czp), 0) + camH
    cam.position.x = lerp(cam.position.x || cxp, cxp, 1 - Math.exp(-dt * 4.5))
    cam.position.y = lerp(cam.position.y || cyp, cyp, 1 - Math.exp(-dt * 4.5))
    cam.position.z = lerp(cam.position.z || czp, czp, 1 - Math.exp(-dt * 4.5))
    cam.setTarget(new Vector3(S.x + fx * 14, gy + 3.2, S.z + fz * 14))
    scene.render()
    hudT += dt; miniT += dt
    if (hudT > 0.14) {
      hudT = 0
      const vf2 = (frame as any).vf || 0
      $('kmh').textContent = String(Math.round(Math.abs(vf2) * 3.6))
      $('gear').textContent = vf2 > 0.4 ? 'D' : vf2 < -0.4 ? 'R' : 'N'
      let nearest = managua, nd = 1e18
      for (const p of PLACES) { const d = (p.x - S.x) ** 2 + (p.z - S.z) ** 2; if (d < nd) { nd = d; nearest = p } }
      $('place').textContent = nearest.name + ' · ⛽' + Math.round(S.fuel) + '%'
      $('surface').textContent = (frame as any).wet ? '💧 En agua' : (frame as any).onRoad ? 'En carretera' : 'Fuera de carretera'
      const distKm = Math.hypot(S.dest.x - S.x, S.dest.z - S.z) / 1000
      $('mission').textContent = `🚛 Entrega a ${S.dest.name}`
      $('missionSub').textContent = `${distKm.toFixed(1)} km · C$ ${S.money.toLocaleString()} · ${S.done} entregas`
      const bearing = Math.atan2(S.dest.x - S.x, S.dest.z - S.z) - S.heading
      ;($('arrow') as HTMLElement).style.transform = `rotate(${bearing - Math.PI / 2}rad)`
    }
    if (miniT > 0.5) { miniT = 0; drawMap($('mini') as HTMLCanvasElement) }
  }
  requestAnimationFrame(frame)
  addEventListener('resize', () => engine.resize())
  ;(window as any).__sim = { S, PLACES, scene, engine, snapToRoad, setVehicle }
}
main().catch(e => {
  console.error(e)
  $('loadTxt').textContent = 'No se pudo cargar: ' + e.message + '. Revisá tu internet y recargá.'
})

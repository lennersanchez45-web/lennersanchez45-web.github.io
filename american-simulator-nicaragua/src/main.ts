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
import urbanIndex from './urban-index.json'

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
const URBAN_ASSETS = isGH ? 'american-simulator-nicaragua/public/assets/urban/' : 'assets/urban/'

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

function heightSmooth(x: number, z: number): number {
  // promedio local: carreteras y vehículo sin saltos por el DEM grueso
  return (heightAt(x, z) * 2 + heightAt(x + 55, z) + heightAt(x - 55, z) + heightAt(x, z + 55) + heightAt(x, z - 55)) / 6
}
const hash2 = (x: number, z: number) => {
  const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453
  return v - Math.floor(v)
}
function terrainTint(lat: number, lon: number, h: number, wet: number): number[] {
  // color por altura/zona que multiplica el atlas: seco al oeste, verde al este/norte, roca arriba, arena en costa
  const east = clamp((lon + 86.9) / 3.6, 0, 1)
  const north = clamp((lat - 11.2) / 3.4, 0, 1)
  const patch = hash2(Math.floor(lon * 22), Math.floor(lat * 22))
  const field = hash2(Math.floor(lon * 55) + 9, Math.floor(lat * 55))
  let r = 1.06 - east * 0.16, g = 0.96 + east * 0.10 + north * 0.05, b = 0.82 - east * 0.10
  if (field > 0.72) { r *= 1.10; g *= 1.02; b *= 0.78 }        // parcela seca / rastrojo
  if (field < 0.18) { r *= 0.86; g *= 1.08; b *= 0.84 }        // parcela verde
  const v = 0.92 + patch * 0.16
  r *= v; g *= v; b *= v
  if (h > 900) { const t = clamp((h - 900) / 900, 0, 0.65); r = lerp(r, 0.72, t); g = lerp(g, 0.70, t); b = lerp(b, 0.68, t) } // roca
  if (h < 14 && wet > 0.25) { r = lerp(r, 1.18, 0.45); g = lerp(g, 1.08, 0.45); b = lerp(b, 0.86, 0.45) } // arena
  return [clamp(r, 0.55, 1.25), clamp(g, 0.55, 1.25), clamp(b, 0.5, 1.2)]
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
  quadC(pts: number[][], cols: number[][], uv?: number[][]) {
    const triC = (i: number, j: number, k: number) => {
      const a = pts[i], b = pts[j], c = pts[k], base = this.pos.length / 3
      const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2]
      const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2]
      let nx = uy*vz-uz*vy, ny = uz*vx-ux*vz, nz = ux*vy-uy*vx
      const l = Math.hypot(nx, ny, nz) || 1; nx/=l; ny/=l; nz/=l
      for (const n of [i, j, k]) {
        this.pos.push(...pts[n]); this.norm.push(nx, ny, nz)
        this.col.push(cols[n][0], cols[n][1], cols[n][2], 1)
        const t = uv ? uv[n] : [0, 0]; this.uv.push(t[0], t[1])
      }
      this.idx.push(base, base+1, base+2)
    }
    triC(0, 1, 2); triC(0, 2, 3)
  }
  prism(x: number, y: number, z: number, w: number, h: number, l: number, color: number[], angle = 0) {
    // techo a dos aguas / torre con punta
    const c = Math.cos(angle), sn = Math.sin(angle)
    const P = (dx: number, dy: number, dz: number) => [x + c*dx + sn*dz, y + dy, z - sn*dx + c*dz]
    const hw = w/2, hl = l/2, sh = (f:number)=>[color[0]*f,color[1]*f,color[2]*f]
    this.quad(P(-hw,0,-hl), P(0,h,-hl), P(0,h,hl), P(-hw,0,hl), sh(1.02))
    this.quad(P(0,h,-hl), P(hw,0,-hl), P(hw,0,hl), P(0,h,hl), sh(0.82))
    this.tri(P(-hw,0,-hl), P(hw,0,-hl), P(0,h,-hl), sh(0.92))
    this.tri(P(hw,0,hl), P(-hw,0,hl), P(0,h,hl), sh(0.92))
  }
  cyl(x: number, y: number, z: number, r: number, h: number, color: number[], seg = 10) {
    for (let i = 0; i < seg; i++) {
      const a0 = i/seg*Math.PI*2, a1 = (i+1)/seg*Math.PI*2
      const f = 0.78 + 0.3*Math.abs(Math.cos(a0))
      this.quad([x+Math.cos(a0)*r,y,z+Math.sin(a0)*r],[x+Math.cos(a1)*r,y,z+Math.sin(a1)*r],
        [x+Math.cos(a1)*r,y+h,z+Math.sin(a1)*r],[x+Math.cos(a0)*r,y+h,z+Math.sin(a0)*r],
        [color[0]*f,color[1]*f,color[2]*f])
      this.tri([x,y+h,z],[x+Math.cos(a0)*r,y+h,z+Math.sin(a0)*r],[x+Math.cos(a1)*r,y+h,z+Math.sin(a1)*r],color)
    }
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
  ;(m as any).vertexColorsEnabled = true
  if (tex) m.diffuseTexture = tex
  m.specularColor = new Color3(0.04, 0.04, 0.04)
  m.backFaceCulling = false
  if (alpha) { m.useAlphaFromDiffuseTexture = true; m.alphaCutOff = 0.35; m.backFaceCulling = false; m.transparencyMode = 1; if (tex) tex.hasAlpha = true }
  return m
}
function roadTexture(scene: Scene): Texture {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 256
  const g = cv.getContext('2d')!
  let seed = 987654
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  g.fillStyle = '#b39b6d'; g.fillRect(0, 0, 256, 256)               // hombro de grava
  for (let i = 0; i < 2600; i++) { const v = 120 + rnd() * 90; g.fillStyle = `rgba(${v},${v*0.88},${v*0.62},.5)`; g.fillRect(rnd()*256, rnd()*256, 2.4, 2.4) }
  const grad = g.createLinearGradient(28, 0, 228, 0)
  grad.addColorStop(0, '#34373b'); grad.addColorStop(0.5, '#45484c'); grad.addColorStop(1, '#323539')
  g.fillStyle = grad; g.fillRect(28, 0, 200, 256)                    // asfalto
  for (let i = 0; i < 5200; i++) { const v = 95 + rnd() * 105; g.fillStyle = `rgba(${v},${v},${v+6},.20)`; g.fillRect(28 + rnd()*200, rnd()*256, 1.8, 1.8) }
  // huellas de llanta en cada carril
  for (const x of [62, 96, 160, 194]) { g.fillStyle = 'rgba(18,19,21,.28)'; g.fillRect(x, 0, 17, 256) }
  // parches y grietas
  for (let i = 0; i < 7; i++) { g.fillStyle = `rgba(24,25,27,${0.25+rnd()*0.3})`; g.fillRect(36+rnd()*160, rnd()*230, 22+rnd()*46, 12+rnd()*26) }
  g.strokeStyle = 'rgba(20,20,22,.55)'; g.lineWidth = 1.4
  for (let i = 0; i < 9; i++) { g.beginPath(); let x = 36+rnd()*184, y = rnd()*256; g.moveTo(x,y); for(let k=0;k<5;k++){ x+=(rnd()-0.5)*26; y+=rnd()*22; g.lineTo(x,y) } g.stroke() }
  g.fillStyle = 'rgba(245,242,226,.92)'; g.fillRect(40, 0, 6, 256); g.fillRect(210, 0, 6, 256) // bordes
  g.fillStyle = '#ffc94d'; g.fillRect(124, 10, 8, 104)               // centro punteado
  g.fillStyle = 'rgba(255,255,255,.75)'; g.fillRect(124, 196, 8, 26)
  const tex = new DynamicTexture('roadTex', cv, scene, true)
  tex.update(); tex.wrapU = Texture.CLAMP_ADDRESSMODE; tex.wrapV = Texture.WRAP_ADDRESSMODE
  tex.anisotropicFilteringLevel = 8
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
const SPECS: Record<VehicleId, { label: string; icon: string; pieces: string[]; trailer?: string; len: number; wid: number; power: number; top: number; grip: number; mass: number; brake: number }> = {
  rastra: { label: 'Rastra con remolque', icon: '🚛', pieces: ['cabezal'], trailer: 'remolque', len: 8, wid: 2.5, power: 9.5, top: 38, grip: 7.6, mass: 26000, brake: 11 },
  bus: { label: 'Bus grande', icon: '🚌', pieces: ['bus', 'bus_interior'], len: 10.7, wid: 2.5, power: 9, top: 40, grip: 7.8, mass: 14500, brake: 13 },
  caja: { label: 'Camión caja grande', icon: '🚚', pieces: ['caja_grande', 'cabina_caja'], len: 7.8, wid: 2.6, power: 10.5, top: 42, grip: 8.2, mass: 11800, brake: 14 },
  camion: { label: 'Camión caja', icon: '🚐', pieces: ['camion_caja'], len: 7.5, wid: 2.5, power: 11, top: 44, grip: 8.4, mass: 8200, brake: 15 },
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
    const NX = 252, NZ = 204
    const b = new Builder()
    const pt = (i: number, j: number) => {
      const lon = lonA + (lonB - lonA) * i / NX
      const lat = latB - (latB - latA) * j / NZ
      const [x, z] = toLocal(lat, lon)
      const tx = (lon + 180) / 360 * 16384
      const ty = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 8192
      const u = (tx - ATLAS.tx) / ATLAS.w
      const v = 1 - (ty - ATLAS.ty) / ATLAS.h
      const h = heightAt(x, z)
      return { p: [x, h, z], uv: [u, v], col: terrainTint(lat, lon, h, wetAt(x, z)) }
    }
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const a = pt(i, j), c = pt(i + 1, j), d = pt(i + 1, j + 1), e = pt(i, j + 1)
      b.quadC([a.p, e.p, d.p, c.p], [a.col, e.col, d.col, c.col], [a.uv, e.uv, d.uv, c.uv])
    }
    const mat = new StandardMaterial('terrain', scene)
    mat.diffuseTexture = blobTex(atlasImg, 'atlas')
    ;(mat as any).vertexColorsEnabled = true
    mat.specularColor = new Color3(0, 0, 0); mat.backFaceCulling = false
    b.build(scene, 'terreno', mat)
    // Agua: plano bajo con brillo animado (lagos y mar)
    const wcv = document.createElement('canvas'); wcv.width = wcv.height = 128
    const wg = wcv.getContext('2d')!
    const wgr=wg.createLinearGradient(0,0,128,128); wgr.addColorStop(0,'#155e8a'); wgr.addColorStop(.55,'#1d7fae'); wgr.addColorStop(1,'#2a9db8'); wg.fillStyle=wgr; wg.fillRect(0, 0, 128, 128)
    for (let i = 0; i < 420; i++) { wg.fillStyle = `rgba(255,255,255,${Math.random() * 0.25})`; wg.fillRect(Math.random() * 128, Math.random() * 128, 8 + Math.random() * 18, 1.6) }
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
    const shoulder = new Builder()
    const posts = new Builder()
    const roadMat = vcolorMat(scene, 'routes', roadTexture(scene))
    for (let i = 0; i + 3 < src.length; i += 4) {
      const [latA, lonA] = tileLatLon(ATLAS.tx + src[i] / 128, ATLAS.ty + src[i + 1] / 128)
      const [latB, lonB] = tileLatLon(ATLAS.tx + src[i + 2] / 128, ATLAS.ty + src[i + 3] / 128)
      const [ax, az] = toLocal(latA, lonA), [bx, bz] = toLocal(latB, lonB)
      const len = Math.hypot(bx - ax, bz - az)
      if (!len || len > 60000) continue
      routeSegs.push({ ax, az, bx, bz, w: 15 })
      const steps = Math.max(1, Math.ceil(len / 240))
      const nx = -(bz - az) / len, nz = (bx - ax) / len, hw = 6.6
      let prev: any = null, along = 0
      for (let sIdx = 0; sIdx <= steps; sIdx++) {
        const t = sIdx / steps
        const x = lerp(ax, bx, t), z = lerp(az, bz, t)
        const y = Math.max(heightSmooth(x, z), 0.6) + 0.5
        const cur = { l: [x - nx * hw, y, z - nz * hw], r: [x + nx * hw, y, z + nz * hw], v: along / 26,
          sl: [x - nx * (hw + 2.6), y - 0.28, z - nz * (hw + 2.6)], sr: [x + nx * (hw + 2.6), y - 0.28, z + nz * (hw + 2.6)] }
        if (prev) {
          shoulder.quad(prev.sl, cur.sl, cur.sr, prev.sr, hex(0xa8905f))
          b.quad(prev.l, cur.l, cur.r, prev.r, [1, 1, 1], [[0, prev.v], [0, cur.v], [1, cur.v], [1, prev.v]])
        }
        // reflectores laterales cada ~700 m (determinista, pocos)
        if (Math.floor(along / 700) !== Math.floor((along + len / steps) / 700)) {
          for (const sd of [-1, 1]) {
            const px2 = x + nx * sd * (hw + 2.2), pz2 = z + nz * sd * (hw + 2.2)
            posts.box(px2, y - 0.2, pz2, 0.22, 1.05, 0.22, hex(0xf2f2f2))
            posts.box(px2, y + 0.72, pz2, 0.3, 0.3, 0.3, hex(sd < 0 ? 0xff5544 : 0xffcc33))
          }
        }
        prev = cur; along += len / steps
      }
    }
    shoulder.build(scene, 'hombros', vcolorMat(scene, 'shoulderMat'))
    b.build(scene, 'rutas', roadMat)
    posts.build(scene, 'reflectores', vcolorMat(scene, 'postsMat'))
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
  // Todo el contenido urbano del mapa original/completo, por cercanía:
  // 5.971 teselas locales (calles, edificios OSM y landuse) en paquetes,
  // 292.528 huellas Microsoft en 184 teselas, e internet solo fuera de cobertura.
  const URBAN_PACKS = new Set<string>((urbanIndex as any).urbanPacks)
  const FOOTPRINT_TILES = new Set<string>((urbanIndex as any).footprintTiles)
  let roadSegs: Seg[] = [], wallSegs: Seg[] = []
  let urbanCenter: [number, number] | null = null
  const urbanStats: any = {
    cells: 0, houses: 0, footprintHouses: 0, osmHouses: 0, dedupedOsm: 0,
    roadSegments: 0, landuse: 0, trees: 0, triangles: 0,
    localTiles: 0, internetTiles: 0, packsLoaded: 0, footprintTilesLoaded: 0,
    availableUrbanTiles: (urbanIndex as any).urbanTiles, availableFootprintTiles: FOOTPRINT_TILES.size,
    radius: 950,
  }
  ;(window as any).__americanSimulatorUrban = urbanStats

  const packCache = new Map<string, Promise<Map<string, Uint8Array> | null>>()
  const tileCache = new Map<string, Promise<any>>()
  const footprintCache = new Map<string, Promise<number[][][]>>()
  function trimCache<K, V>(cache: Map<K, V>, max: number) {
    while (cache.size > max) cache.delete(cache.keys().next().value!)
  }
  async function parseTileBytes(input: Uint8Array) {
    let data = input
    if (data[0] === 31) data = new Uint8Array(await new Response(new Blob([data as any]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    if (data[0] === 26) return new VectorTile(new PbfReader(data))
    return null
  }
  function fetchPack(px: number, py: number) {
    const key = px + '-' + py
    if (!packCache.has(key)) {
      trimCache(packCache, 23)
      packCache.set(key, (async () => {
        if (!URBAN_PACKS.has(key)) return null
        try {
          const buf = await assetBytes(URBAN_ASSETS + 'pack-' + key + '.b64.txt')
          const bytes = new Uint8Array(buf)
          if (new TextDecoder().decode(bytes.subarray(0, 4)) !== 'ASU1') return null
          const dv = new DataView(buf)
          const count = dv.getUint16(4, true)
          const out = new Map<string, Uint8Array>()
          let off = 6
          for (let n = 0; n < count; n++) {
            const i = dv.getUint16(off, true), j = dv.getUint16(off + 2, true), len = dv.getUint32(off + 4, true)
            off += 8
            out.set(i + '-' + j, bytes.subarray(off, off + len))
            off += len
          }
          urbanStats.packsLoaded++
          return out
        } catch { return null }
      })())
    }
    return packCache.get(key)!
  }
  function fetchTile(i: number, j: number) {
    const key = i + '-' + j
    if (!tileCache.has(key)) {
      trimCache(tileCache, 39)
      tileCache.set(key, (async () => {
        const pack = await fetchPack(Math.floor(i / 4), Math.floor(j / 4))
        const local = pack?.get(key)
        if (local) {
          try {
            const tile = await parseTileBytes(local)
            if (tile) { urbanStats.localTiles++; return tile }
          } catch { /* sigue al respaldo */ }
        }
        try {
          const r = await fetch(`https://tiles.openfreemap.org/planet/latest/14/${i}/${j}.pbf`, { signal: AbortSignal.timeout(6000) })
          if (!r.ok) return null
          const tile = await parseTileBytes(new Uint8Array(await r.arrayBuffer()))
          if (tile) urbanStats.internetTiles++
          return tile
        } catch { return null }
      })())
    }
    return tileCache.get(key)!
  }
  function fetchFootprints(i: number, j: number) {
    const key = i + '-' + j
    if (!footprintCache.has(key)) {
      trimCache(footprintCache, 23)
      footprintCache.set(key, (async () => {
        if (!FOOTPRINT_TILES.has(key)) return []
        try {
          const buf = await assetBytes(ASSETS + 'plantas/' + key + '.bin.b64.txt')
          const bin = new Int16Array(buf)
          const rings: number[][][] = []
          for (let n = 0; n < bin.length;) {
            const size = bin[n++]
            if (size < 3 || size > 160) break
            const ring: number[][] = []
            for (let k = 0; k < size; k++) ring.push([bin[n++], bin[n++]])
            rings.push(ring)
          }
          urbanStats.footprintTilesLoaded++
          return rings
        } catch { return [] }
      })())
    }
    return footprintCache.get(key)!
  }
  const PALETTES: Record<string, number[]> = {
    Managua: [0xf2c200, 0x2e9cca, 0xe94f37, 0xf3e5c3, 0x8ad0c2, 0xe8dcc4],
    Granada: [0xf4b400, 0xe86a92, 0x2fa8a0, 0xf3e5c3, 0xb5442c, 0x88a8c8],
    León: [0xf7f3e8, 0xefe3c8, 0xe8dcc0, 0xf3e9d2, 0xd9a441],
    Estelí: [0xffffff, 0xd94f30, 0x1f7a5c, 0xf2c14e, 0xe8d9bd, 0x2e9cca],
    Masaya: [0xf6e3c2, 0xe67e22, 0xc0392b, 0x27ae60, 0xf2c9a0],
    Jinotega: [0xf3e7d5, 0xdde8e6, 0xc62828, 0xe8d9bd, 0xcfd8c8],
    Matagalpa: [0xfafaf5, 0xf3e7d5, 0xa1887f, 0xe8d9bd, 0xd7e3c8],
    Bluefields: [0x00a6a6, 0xff6b6b, 0xffd166, 0xffffff, 0x7fd1c8, 0xff8fa3],
    'San Juan del Sur': [0xffffff, 0x1b9aaa, 0xf4d35e, 0xee6c4d, 0xf3e5c3],
    Rivas: [0xe8dcc3, 0xb5522d, 0xf2a541, 0xf3e7d5],
    Chinandega: [0xfff3e0, 0xf9a825, 0xe8dcc4, 0xd7e3c8],
    Boaco: [0xf5efe0, 0xf2c14e, 0xe8d9bd, 0xdcc7a8],
    Juigalpa: [0xeceff1, 0xf3e7d5, 0xe8d9bd, 0xd7e3c8],
    Ocotal: [0xf7f1df, 0xb5442c, 0xe8d9bd, 0xd7e3c8],
    Somoto: [0xf3e5c3, 0xc47b2b, 0xe8d9bd, 0x2e7d6b],
    'Puerto Cabezas': [0x26a6a0, 0xffd166, 0xef476f, 0xffffff, 0x7fd1c8],
    'San Carlos': [0x1b9aaa, 0xffd166, 0xf3e5c3, 0xe8836b],
    'El Rama': [0xf3e7d5, 0xf2c14e, 0x2e86ab, 0xe8d9bd],
    Corinto: [0xf3e5c3, 0x2e86ab, 0xe8836b, 0xffffff],
  }
  const DEFAULT_PAL = [0xe4d4b9, 0xf3e7d5, 0xe8dcc4, 0xdcc7a8, 0xefe0c8, 0xcfd4c8]
  const ROOFS = [0x9c5f42, 0xbaa991, 0xa86a4c, 0x9eaaa6, 0x8f9a94]

  interface House { pts: [number, number][]; mx: number; mz: number; area: number; source: 'ms' | 'osm'; height: number }
  interface UrbanCell {
    key: string; cx: number; cz: number; lod: number; meshes: Mesh[]
    roads: Seg[]; walls: Seg[]; houses: number; footprintHouses: number; osmHouses: number
    dedupedOsm: number; landuse: number; trees: number; triangles: number
  }
  const CELL = 500, URBAN_R = 950, URBAN_REMOVE_R = 1550
  const urbanCells = new Map<string, UrbanCell>()
  const urbanBuilding = new Set<string>()
  let urbanQueue: { key: string; gx: number; gz: number; lod: number; dist: number }[] = []
  let urbanWorker = false, landmarkMeshes: Mesh[] = [], landmarkKey = ''
  const groundAt = (x: number, z: number) => Math.max(heightAt(x, z), 0)
  const seeded = (seed: number) => {
    let s = (seed >>> 0) || 12345
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 }
  }
  const featureSeed = (x: number, z: number, salt = 0) =>
    Math.floor(Math.abs(Math.sin(Math.round(x) * 127.1 + Math.round(z) * 311.7 + salt) * 43758.5453) % 2147483647)
  const yieldFrame = () => new Promise<void>(resolve => setTimeout(resolve, 0))
  function nearestCity(x: number, z: number) {
    let cityName = '', bestD = 1e18, cityPlace: Place | null = null
    for (const p of CITIES) {
      const d = (p.x - x) ** 2 + (p.z - z) ** 2
      if (d < bestD) { bestD = d; cityName = p.name; cityPlace = p }
    }
    return { cityName, bestD, cityPlace }
  }
  function refreshUrbanStats() {
    urbanStats.cells = urbanCells.size
    urbanStats.houses = urbanStats.footprintHouses = urbanStats.osmHouses = 0
    urbanStats.dedupedOsm = urbanStats.roadSegments = urbanStats.landuse = 0
    urbanStats.trees = urbanStats.triangles = 0
    for (const c of urbanCells.values()) {
      urbanStats.houses += c.houses
      urbanStats.footprintHouses += c.footprintHouses
      urbanStats.osmHouses += c.osmHouses
      urbanStats.dedupedOsm += c.dedupedOsm
      urbanStats.roadSegments += c.roads.length
      urbanStats.landuse += c.landuse
      urbanStats.trees += c.trees
      urbanStats.triangles += c.triangles
    }
  }
  function rebuildActiveSegs(cx: number, cz: number) {
    roadSegs = []; wallSegs = []
    for (const c of urbanCells.values()) {
      if (Math.hypot(c.cx - cx, c.cz - cz) > 560) continue
      roadSegs.push(...c.roads)
      wallSegs.push(...c.walls)
    }
    urbanStats.activeRoadSegments = roadSegs.length
    urbanStats.activeWallSegments = wallSegs.length
  }
  function disposeCell(cell: UrbanCell) {
    for (const m of cell.meshes) m.dispose()
  }

  async function buildCell(gx: number, gz: number, lod: number, focusX: number, focusZ: number): Promise<UrbanCell | null> {
    const key = gx + ':' + gz
    const x0 = gx * CELL, z0 = gz * CELL, x1 = x0 + CELL, z1 = z0 + CELL
    const cx = x0 + CELL / 2, cz = z0 + CELL / 2
    const { cityName } = nearestCity(cx, cz)
    const pal = (PALETTES[cityName] || DEFAULT_PAL).map(hex)
    const roofs = ROOFS.map(hex)
    const solid = new Builder(), roadsB = new Builder(), treesA = new Builder(), treesB = new Builder()
    const newRoads: Seg[] = [], newWalls: Seg[] = []
    let treeCount = 0
    const tree = (x: number, z: number, rand: () => number) => {
      if (wetAt(x, z) > 0.55) return
      const y = groundAt(x, z), h = 8 + rand() * 5, w = h * 0.82
      const b = y < 120 && rand() < 0.35 ? treesB : treesA
      const tone = 0.8 + rand() * 0.35, col = [tone, tone, tone]
      const a = rand() * Math.PI
      for (const rot of [0, Math.PI / 2]) {
        const cc = Math.cos(a + rot), ss = Math.sin(a + rot)
        b.quad(
          [x - cc * w / 2, y, z + ss * w / 2], [x + cc * w / 2, y, z - ss * w / 2],
          [x + cc * w / 2, y + h, z - ss * w / 2], [x - cc * w / 2, y + h, z + ss * w / 2],
          col, [[0, 0], [1, 0], [1, 1], [0, 1]])
      }
      treeCount++
    }
    // Teselas que tocan la celda (con un margen para calles que la cruzan).
    const tileRange = (ax: number, az: number, bx: number, bz: number) => {
      const [latA, lonA] = toLatLon(ax, az), [latB, lonB] = toLatLon(bx, bz)
      const tx = (lon: number) => Math.floor((lon + 180) / 360 * 16384)
      const ty = (lat: number) => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * 8192)
      return { i0: tx(Math.min(lonA, lonB)), i1: tx(Math.max(lonA, lonB)), j0: ty(Math.max(latA, latB)), j1: ty(Math.min(latA, latB)) }
    }
    const tr = tileRange(x0 - 90, z0 - 90, x1 + 90, z1 + 90)
    const jobs: Promise<any>[] = []
    for (let i = tr.i0; i <= tr.i1; i++) for (let j = tr.j0; j <= tr.j1; j++)
      jobs.push(Promise.all([fetchTile(i, j), fetchFootprints(i, j)]).then(([data, rings]) => ({ data, i, j, rings })))
    const results = await Promise.all(jobs)
    if (!urbanBuilding.has(key)) return null

    const houses: House[] = []
    const landusePolys: [number, number][][] = []
    const roadFeatures: { pts: [number, number][]; cls: string }[] = []
    const cleanRing = (pts: [number, number][]) => {
      const out: [number, number][] = []
      for (const p of pts) {
        const last = out[out.length - 1]
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.25) out.push(p)
      }
      if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 0.6) out.pop()
      return out
    }
    const ringInfo = (pts: [number, number][]) => {
      let mx = 0, mz = 0, area2 = 0
      for (let n = 0; n < pts.length; n++) {
        const [ax, az] = pts[n], [bx, bz] = pts[(n + 1) % pts.length]
        mx += ax; mz += az; area2 += ax * bz - bx * az
      }
      return { mx: mx / pts.length, mz: mz / pts.length, area: Math.abs(area2) / 2 }
    }
    const inCell = (x: number, z: number) => x >= x0 && x < x1 && z >= z0 && z < z1

    for (const { data, i, j, rings } of results) {
      const conv = (px: number, py: number, extent: number): [number, number] => {
        const [la, lo] = tileLatLon(i + px / extent, j + py / extent)
        return toLocal(la, lo)
      }
      // Huellas Microsoft: todas las de la celda, sin inventar ninguna.
      for (const ring of rings) {
        const pts = cleanRing(ring.map((p: number[]) => conv(p[0], p[1], 4096)))
        if (pts.length < 3) continue
        const info = ringInfo(pts)
        if (!inCell(info.mx, info.mz) || info.area < 3 || info.area > 30000) continue
        houses.push({ pts, ...info, source: 'ms', height: 0 })
      }
      if (!data) continue
      const bld = data.layers.building
      if (bld) for (let f = 0; f < bld.length; f++) {
        const feat = bld.feature(f)
        if (feat.type !== 3) continue
        const renderH = clamp(Number(feat.properties.render_height) || 0, 0, 60)
        for (const ring of feat.loadGeometry()) {
          const pts = cleanRing(ring.map((pt: any) => conv(pt.x, pt.y, feat.extent)))
          if (pts.length < 3) continue
          const info = ringInfo(pts)
          if (!inCell(info.mx, info.mz) || info.area < 3 || info.area > 30000) continue
          houses.push({ pts, ...info, source: 'osm', height: renderH })
        }
      }
      const trans = data.layers.transportation
      if (trans) for (let f = 0; f < trans.length; f++) {
        const feat = trans.feature(f)
        if (feat.type !== 2) continue
        const cls = String(feat.properties.class || '')
        for (const ring of feat.loadGeometry()) {
          const pts = ring.map((pt: any) => conv(pt.x, pt.y, feat.extent)) as [number, number][]
          if (pts.length > 1) roadFeatures.push({ pts, cls })
        }
      }
      const lu = data.layers.landuse
      if (lu) for (let f = 0; f < lu.length; f++) {
        const feat = lu.feature(f)
        if (feat.type !== 3) continue
        for (const ring of feat.loadGeometry()) {
          const pts = cleanRing(ring.map((pt: any) => conv(pt.x, pt.y, feat.extent)))
          if (pts.length < 3) continue
          const info = ringInfo(pts)
          if (inCell(info.mx, info.mz)) landusePolys.push(pts)
        }
      }
    }

    // Unión sin duplicar: si OSM y Microsoft traen la misma casa, queda una.
    const footprintHouses = houses.filter(h => h.source === 'ms')
    const houseHash = new Map<string, House[]>()
    const hashKey = (x: number, z: number) => Math.floor(x / 8) + ':' + Math.floor(z / 8)
    for (const h of footprintHouses) {
      const k = hashKey(h.mx, h.mz)
      if (!houseHash.has(k)) houseHash.set(k, [])
      houseHash.get(k)!.push(h)
    }
    let dedupedOsm = 0
    const uniqueHouses = houses.filter(h => {
      if (h.source === 'ms') return true
      const gx2 = Math.floor(h.mx / 8), gz2 = Math.floor(h.mz / 8)
      for (let a = gx2 - 1; a <= gx2 + 1; a++) for (let b = gz2 - 1; b <= gz2 + 1; b++) {
        for (const other of houseHash.get(a + ':' + b) || []) {
          const ratio = h.area / Math.max(other.area, 1)
          if (Math.hypot(h.mx - other.mx, h.mz - other.mz) < 7 && ratio > 0.3 && ratio < 3.2) {
            dedupedOsm++
            return false
          }
        }
      }
      return true
    })
    uniqueHouses.sort((a, b) => Math.hypot(a.mx - focusX, a.mz - focusZ) - Math.hypot(b.mx - focusX, b.mz - focusZ))
    const nearHouse = (x: number, z: number, dist: number) => {
      const gx2 = Math.floor(x / 8), gz2 = Math.floor(z / 8)
      for (let a = gx2 - 1; a <= gx2 + 1; a++) for (let b = gz2 - 1; b <= gz2 + 1; b++)
        for (const h of houseHash.get(a + ':' + b) || [])
          if (Math.hypot(h.mx - x, h.mz - z) < dist) return true
      return false
    }

    // Calles completas de la celda.
    let roadTreeBudget = lod === 2 ? 55 : lod === 1 ? 34 : 14
    let lampBudget = lod === 2 ? 24 : lod === 1 ? 12 : 0
    let signBudget = lod === 2 ? 12 : lod === 1 ? 6 : 0
    let roadWork = 0
    for (const feature of roadFeatures) {
      const cls = feature.cls
      const w = /motorway|trunk/.test(cls) ? 15 : /primary/.test(cls) ? 12.5 : /secondary/.test(cls) ? 10.5
        : /tertiary/.test(cls) ? 8.5 : /service|pedestrian|living_street/.test(cls) ? 5
        : /track|path|footway|cycleway|steps/.test(cls) ? 3 : 7.5
      for (let n = 1; n < feature.pts.length; n++) {
        const [ax, az] = feature.pts[n - 1], [bx, bz] = feature.pts[n]
        const mx = (ax + bx) / 2, mz = (az + bz) / 2
        if (!inCell(mx, mz)) continue
        const len = Math.hypot(bx - ax, bz - az)
        if (!len) continue
        newRoads.push({ ax, az, bx, bz, w })
        const nx = -(bz - az) / len, nz = (bx - ax) / len, hw = w / 2 + 1.6
        const steps = Math.max(1, Math.ceil(len / (lod === 0 ? 48 : lod === 1 ? 34 : 26)))
        let prev: any = null
        for (let sIdx = 0; sIdx <= steps; sIdx++) {
          const t = sIdx / steps, x = lerp(ax, bx, t), z = lerp(az, bz, t)
          const y = Math.max(heightSmooth(x, z), 0) + 0.55
          const cur = { l: [x - nx * hw, y, z - nz * hw], r: [x + nx * hw, y, z + nz * hw], v: (t * len) / 24 }
          if (prev) roadsB.quad(prev.l, cur.l, cur.r, prev.r, [1, 1, 1], [[0, prev.v], [0, cur.v], [1, cur.v], [1, prev.v]])
          prev = cur
        }
        if (len > 16 && w >= 5) {
          const rand = seeded(featureSeed(mx, mz, 17))
          const side = rand() < 0.5 ? -1 : 1, t = 0.18 + rand() * 0.64
          const px = lerp(ax, bx, t) + nx * side * (hw + 3.4)
          const pz = lerp(az, bz, t) + nz * side * (hw + 3.4)
          if (roadTreeBudget > 0 && rand() < 0.42 && inCell(px, pz) && !nearHouse(px, pz, 10)) {
            tree(px, pz, rand); roadTreeBudget--
          } else if (lampBudget > 0 && w >= 7 && rand() < 0.20) {
            const lx = lerp(ax, bx, t) + nx * side * (hw + 1), lz = lerp(az, bz, t) + nz * side * (hw + 1)
            if (!nearHouse(lx, lz, 7)) {
              const y = groundAt(lx, lz)
              solid.box(lx, y, lz, 0.22, 7, 0.22, hex(0x3c454c))
              solid.box(lx, y + 6.8, lz, 1.6, 0.25, 0.5, hex(0xffe9a8), Math.atan2(bx - ax, bz - az))
              lampBudget--
            }
          } else if (signBudget > 0 && w >= 7 && rand() < 0.10) {
            const sx = lerp(ax, bx, t) + nx * side * (hw + 0.8), sz = lerp(az, bz, t) + nz * side * (hw + 0.8)
            if (!nearHouse(sx, sz, 7)) {
              const y = groundAt(sx, sz)
              solid.box(sx, y, sz, 0.14, 2.8, 0.14, hex(0x666666))
              solid.box(sx, y + 2.5, sz, 0.85, 0.85, 0.08, hex(rand() < 0.5 ? 0xc22e2e : 0x1d7a4f), Math.atan2(bx - ax, bz - az))
              signBudget--
            }
          }
        }
        if (++roadWork % 2600 === 0) {
          await yieldFrame()
          if (!urbanBuilding.has(key)) return null
        }
      }
    }

    // Landuse del mapa original como suelo verde con árboles cruzados.
    for (const pts of landusePolys) {
      const info = ringInfo(pts)
      const y = groundAt(info.mx, info.mz) + 0.18
      for (let n = 0; n < pts.length; n++) {
        const [ax, az] = pts[n], [bx, bz] = pts[(n + 1) % pts.length]
        solid.tri([info.mx, y, info.mz], [ax, groundAt(ax, az) + 0.18, az], [bx, groundAt(bx, bz) + 0.18, bz], hex(0x729c49))
      }
      const rand = seeded(featureSeed(info.mx, info.mz, 31))
      const xs = pts.map(p => p[0]), zs = pts.map(p => p[1])
      for (let k = 0; k < 14; k++) {
        const x = lerp(Math.min(...xs), Math.max(...xs), rand())
        const z = lerp(Math.min(...zs), Math.max(...zs), rand())
        if (inCell(x, z) && !nearHouse(x, z, 9)) tree(x, z, rand)
      }
    }

    // Todas las casas únicas de la celda, con detalle según cercanía.
    let windowBudget = lod === 2 ? 1500 : 0
    for (let hi = 0; hi < uniqueHouses.length; hi++) {
      const house = uniqueHouses[hi]
      const rand = seeded(featureSeed(house.mx, house.mz, house.source === 'ms' ? 41 : 43))
      const distFocus = Math.hypot(house.mx - focusX, house.mz - focusZ)
      const hgt = house.height || clamp(3.05 + rand() * 3.9 + Math.sqrt(house.area) * 0.035, 3.05, 9.5)
      const y0 = groundAt(house.mx, house.mz) - 0.45
      const wall = pal[Math.floor(rand() * pal.length)]
      const roof = roofs[Math.floor(rand() * roofs.length)]
      const mural = (cityName === 'Estelí' || cityName === 'León') && rand() < 0.14
      const shade = (c: number[], f: number) => [c[0] * f, c[1] * f, c[2] * f]
      if (lod === 0) {
        const xs = house.pts.map(q => q[0]), zs = house.pts.map(q => q[1])
        const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
        const bx = (minX + maxX) / 2, bz = (minZ + maxZ) / 2
        const by = groundAt(bx, bz) - 0.45
        // caja lejana: techo del color real de la casa y paredes de su paleta
        solid.quad([minX, by + hgt, minZ], [maxX, by + hgt, minZ], [maxX, by + hgt, maxZ], [minX, by + hgt, maxZ], roof)
        solid.quad([minX, by, maxZ], [maxX, by, maxZ], [maxX, by + hgt, maxZ], [minX, by + hgt, maxZ], shade(wall, 0.92))
        solid.quad([maxX, by, minZ], [minX, by, minZ], [minX, by + hgt, minZ], [maxX, by + hgt, minZ], shade(wall, 0.78))
        solid.quad([maxX, by, maxZ], [maxX, by, minZ], [maxX, by + hgt, minZ], [maxX, by + hgt, maxZ], shade(wall, 0.86))
        solid.quad([minX, by, minZ], [minX, by, maxZ], [minX, by + hgt, maxZ], [minX, by + hgt, minZ], shade(wall, 0.98))
        for (let n = 0; n < house.pts.length; n++) {
          const [ax, az] = house.pts[n], [bx2, bz2] = house.pts[(n + 1) % house.pts.length]
          if (Math.hypot(bx2 - ax, bz2 - az) >= 0.4) newWalls.push({ ax, az, bx: bx2, bz: bz2, w: 0 })
        }
        continue
      }
      for (let n = 0; n < house.pts.length; n++) {
        const [ax, az] = house.pts[n], [bx, bz] = house.pts[(n + 1) % house.pts.length]
        const wallLen = Math.hypot(bx - ax, bz - az)
        if (wallLen < 0.4) continue
        newWalls.push({ ax, az, bx, bz, w: 0 })
        const ya = groundAt(ax, az) - 0.45, yb = groundAt(bx, bz) - 0.45
        const baseCol = mural && n === 0 ? pal[Math.floor(rand() * pal.length)] : wall
        const lit = 0.82 + 0.24 * Math.abs((bx - ax) / wallLen)
        if (lod === 0) {
          solid.quad([ax, ya, az], [bx, yb, bz], [bx, yb + hgt, bz], [ax, ya + hgt, az], shade(baseCol, lit * 0.9))
        } else {
          solid.quadC(
            [[ax, ya, az], [bx, yb, bz], [bx, yb + hgt, bz], [ax, ya + hgt, az]],
            [shade(baseCol, lit * 0.72), shade(baseCol, lit * 0.72), shade(baseCol, lit * 1.03), shade(baseCol, lit * 1.03)])
          if (lod === 2) {
            const zoc = pal[Math.floor(rand() * pal.length)]
            const zh = Math.min(1.0, hgt * 0.27)
            solid.quad([ax, ya, az], [bx, yb, bz], [bx, yb + zh, bz], [ax, ya + zh, az], shade(zoc, lit * 0.8))
          }
        }
        if (lod === 2 && distFocus < 560 && wallLen > 4.5 && hgt > 2.6 && windowBudget > 0) {
          const dxw = bx - ax, dzw = bz - az
          let ox = -dzw / wallLen, oz = dxw / wallLen
          const midx = (ax + bx) / 2 - house.mx, midz = (az + bz) / 2 - house.mz
          if (ox * midx + oz * midz < 0) { ox = -ox; oz = -oz }
          const wins = clamp(Math.floor(wallLen / 4.4), 1, 4)
          for (let wi = 0; wi < wins && windowBudget > 0; wi++) {
            const t0 = (wi + 0.28) / wins, t1 = (wi + 0.72) / wins
            const wy0 = ya + hgt * 0.42, wy1 = ya + hgt * 0.82
            solid.quad(
              [ax + dxw * t0 + ox * 0.06, wy0, az + dzw * t0 + oz * 0.06],
              [ax + dxw * t1 + ox * 0.06, wy0 + (yb - ya) * t1, az + dzw * t1 + oz * 0.06],
              [ax + dxw * t1 + ox * 0.06, wy1 + (yb - ya) * t1, az + dzw * t1 + oz * 0.06],
              [ax + dxw * t0 + ox * 0.06, wy1, az + dzw * t0 + oz * 0.06],
              rand() < 0.2 ? hex(0xffe9a8) : hex(0x24333d))
            windowBudget--
          }
          if (rand() < 0.28) {
            const t0 = 0.2, t1 = 0.8, aw = 1.45
            solid.quad(
              [ax + dxw * t0, ya + 2.72, az + dzw * t0],
              [ax + dxw * t1, ya + (yb - ya) * t1 + 2.72, az + dzw * t1],
              [ax + dxw * t1 + ox * aw, ya + (yb - ya) * t1 + 2.25, az + dzw * t1 + oz * aw],
              [ax + dxw * t0 + ox * aw, ya + 2.25, az + dzw * t0 + oz * aw],
              pal[Math.floor(rand() * pal.length)])
          }
        }
        solid.tri([house.mx, y0 + hgt + (lod === 0 ? 0.35 : 0.7), house.mz], [bx, yb + hgt, bz], [ax, ya + hgt, az], roof)
      }
      if (lod === 2 && distFocus < 760 && rand() < 0.13)
        solid.cyl(house.mx, y0 + hgt + 0.5, house.mz, 0.85, 1.15, hex(rand() < 0.6 ? 0x22262a : 0x2e6da4), 9)
      if ((hi + 1) % 650 === 0) {
        await yieldFrame()
        if (!urbanBuilding.has(key)) return null
      }
    }

    // Vegetación extra solo donde no tapa casas ni calzada.
    const extraTrees = Math.max(0, (lod === 2 ? 34 : lod === 1 ? 24 : 10) - Math.floor(uniqueHouses.length / 28))
    const cellRand = seeded(featureSeed(cx, cz, 53))
    for (let k = 0; k < extraTrees; k++) {
      const x = x0 + cellRand() * CELL, z = z0 + cellRand() * CELL
      if (nearHouse(x, z, 11)) continue
      let nearRoad = false
      for (const sgm of newRoads) {
        if (Math.abs(sgm.ax - x) < 24 && Math.abs(sgm.az - z) < 24 && segDist(x, z, sgm).d < 12) { nearRoad = true; break }
      }
      if (!nearRoad) tree(x, z, cellRand)
    }

    const meshes = [
      solid.build(scene, 'urbanSolid_' + key, urbanMats.solid),
      roadsB.build(scene, 'urbanRoads_' + key, urbanMats.road),
      treesA.build(scene, 'treesA_' + key, urbanMats.treeA),
      treesB.build(scene, 'treesB_' + key, urbanMats.treeB),
    ].filter(Boolean) as Mesh[]
    const triangles = [solid, roadsB, treesA, treesB].reduce((sum, b) => sum + b.idx.length / 3, 0)
    return {
      key, cx, cz, lod, meshes, roads: newRoads, walls: newWalls,
      houses: uniqueHouses.length,
      footprintHouses: uniqueHouses.filter(h => h.source === 'ms').length,
      osmHouses: uniqueHouses.filter(h => h.source === 'osm').length,
      dedupedOsm, landuse: landusePolys.length, trees: treeCount, triangles,
    }
  }

  async function processUrbanQueue() {
    if (urbanWorker) return
    urbanWorker = true
    while (urbanQueue.length) {
      urbanQueue.sort((a, b) => a.dist - b.dist)
      const job = urbanQueue.shift()!
      const existing = urbanCells.get(job.key)
      if ((existing && existing.lod >= job.lod) || urbanBuilding.has(job.key)) continue
      if (!urbanCenter || Math.hypot(job.gx * CELL + CELL / 2 - urbanCenter[0], job.gz * CELL + CELL / 2 - urbanCenter[1]) > URBAN_REMOVE_R) continue
      urbanBuilding.add(job.key)
      try {
        const cell = await buildCell(job.gx, job.gz, job.lod, urbanCenter[0], urbanCenter[1])
        if (cell) {
          const old = urbanCells.get(job.key)
          if (old) disposeCell(old)
          urbanCells.set(job.key, cell)
          refreshUrbanStats()
          rebuildActiveSegs(urbanCenter[0], urbanCenter[1])
        }
      } catch (e) {
        console.warn('No se pudo cargar una celda urbana', job.key, e)
      } finally {
        urbanBuilding.delete(job.key)
      }
      await yieldFrame()
    }
    urbanWorker = false
  }

  async function buildUrban(cx: number, cz: number, initial = false) {
    urbanCenter = [cx, cz]
    for (const [key, cell] of [...urbanCells]) {
      if (Math.hypot(cell.cx - cx, cell.cz - cz) > URBAN_REMOVE_R) {
        disposeCell(cell)
        urbanCells.delete(key)
      }
    }
    const desired: { key: string; gx: number; gz: number; lod: number; dist: number }[] = []
    const gx0 = Math.floor((cx - URBAN_R - CELL) / CELL), gx1 = Math.floor((cx + URBAN_R + CELL) / CELL)
    const gz0 = Math.floor((cz - URBAN_R - CELL) / CELL), gz1 = Math.floor((cz + URBAN_R + CELL) / CELL)
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
      const ccx = gx * CELL + CELL / 2, ccz = gz * CELL + CELL / 2
      const dist = Math.hypot(ccx - cx, ccz - cz)
      if (dist > URBAN_R + CELL * 0.72) continue
      desired.push({ key: gx + ':' + gz, gx, gz, lod: dist < 470 ? 2 : dist < 790 ? 1 : 0, dist })
    }
    desired.sort((a, b) => a.dist - b.dist)
    buildLandmarks(cx, cz)
    if (initial) {
      let done = 0
      for (const job of desired) {
        const existing = urbanCells.get(job.key)
        if (!existing || existing.lod < job.lod) {
          urbanBuilding.add(job.key)
          try {
            const cell = await buildCell(job.gx, job.gz, job.lod, cx, cz)
            if (cell) {
              if (existing) disposeCell(existing)
              urbanCells.set(job.key, cell)
            }
          } finally {
            urbanBuilding.delete(job.key)
          }
        }
        done++
        loadTxt.textContent = `Cargando todas las casas y calles de Managua… ${Math.round(done / desired.length * 100)}%`
      }
      refreshUrbanStats()
      rebuildActiveSegs(cx, cz)
      return
    }
    const queued = new Set(urbanQueue.map(q => q.key))
    for (const job of desired) {
      const existing = urbanCells.get(job.key)
      if ((!existing || existing.lod < job.lod) && !queued.has(job.key) && !urbanBuilding.has(job.key))
        urbanQueue.push(job)
    }
    refreshUrbanStats()
    rebuildActiveSegs(cx, cz)
    void processUrbanQueue()
  }

  function buildLandmarks(cx: number, cz: number) {
    const { cityName, bestD, cityPlace } = nearestCity(cx, cz)
    const sitios = PLACES.filter(p => p.cat === 'Sitios' && Math.hypot(p.x - cx, p.z - cz) < 2350)
    const key = cityName + '|' + sitios.map(p => p.name).join('|')
    if (key === landmarkKey && landmarkMeshes.length) return
    landmarkKey = key
    for (const m of landmarkMeshes) {
      const mat = m.material as any
      m.dispose()
      if (mat && mat !== urbanMats.solid && mat !== urbanMats.treeA && mat !== urbanMats.treeB) {
        mat.diffuseTexture?.dispose?.()
        mat.dispose?.()
      }
    }
    landmarkMeshes = []
    const solid = new Builder(), treesA = new Builder(), treesB = new Builder()
    const ground = groundAt
    let seed = 98765
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    const tree = (x: number, z: number) => {
      if (wetAt(x, z) > 0.55) return
      const y = ground(x, z), h = 8 + rand() * 5, w = h * 0.82
      const b = y < 120 && rand() < 0.35 ? treesB : treesA
      const tone = 0.8 + rand() * 0.35, col = [tone, tone, tone], a = rand() * Math.PI
      for (const rot of [0, Math.PI / 2]) {
        const cc = Math.cos(a + rot), ss = Math.sin(a + rot)
        b.quad([x - cc * w / 2, y, z + ss * w / 2], [x + cc * w / 2, y, z - ss * w / 2],
          [x + cc * w / 2, y + h, z - ss * w / 2], [x - cc * w / 2, y + h, z + ss * w / 2],
          col, [[0, 0], [1, 0], [1, 1], [0, 1]])
      }
    }
    const extraMeshes: Mesh[] = []

  if (cityPlace && bestD < 1700 * 1700) {
    const cp = cityPlace
    const lx = cp.x + 64, lz = cp.z - 46
    const ly = ground(lx, lz)
    const cathedral = (wallC: number, roofC: number, towers = 2, big = 1) => {
      solid.box(lx, ly, lz, 20 * big, 13 * big, 34 * big, hex(wallC))
      solid.prism(lx, ly + 13 * big, lz, 21 * big, 5 * big, 35 * big, hex(roofC))
      for (const sd of [-1, 1].slice(0, towers)) {
        solid.box(lx + sd * 8.5 * big, ly, lz + 15 * big, 6 * big, 24 * big, 6 * big, hex(wallC))
        solid.prism(lx + sd * 8.5 * big, ly + 24 * big, lz + 15 * big, 7 * big, 6 * big, 7 * big, hex(roofC))
        solid.box(lx + sd * 8.5 * big, ly + 16 * big, lz + 18.2 * big, 2.4 * big, 5 * big, 0.4, hex(0x24333d))
      }
      solid.cyl(lx, ly + 15 * big, lz - 4 * big, 5.2 * big, 6 * big, hex(wallC), 12)
      solid.prism(lx, ly + 21 * big, lz - 4 * big, 11 * big, 5 * big, 11 * big, hex(roofC))
      solid.box(lx, ly, lz + 17.3 * big, 5 * big, 8 * big, 0.5, hex(0x4a3220))
      // plaza con quiosco, bancas y farolas
      solid.box(lx, ly + 0.06, lz + 34 * big, 42 * big, 0.22, 26 * big, hex(0xd9c9a3))
      solid.cyl(lx, ly, lz + 34 * big, 4.4, 3.4, hex(0xf3e5c3), 8)
      solid.prism(lx, ly + 3.4, lz + 34 * big, 10, 2.6, 10, hex(roofC))
      for (let k = -2; k <= 2; k++) if (k) {
        solid.box(lx + k * 8, ly + 0.2, lz + 26 * big, 3.2, 0.7, 1.1, hex(0x6d4c41))
        solid.box(lx + k * 8, ly, lz + 44 * big, 0.22, 5.6, 0.22, hex(0x3c454c))
        solid.box(lx + k * 8, ly + 5.4, lz + 44 * big, 0.8, 0.8, 0.8, hex(0xffe9a8))
      }
    }
    const arbolVida = (x: number, z: number, col: number) => {
      const y = ground(x, z)
      for (let k = 0; k < 7; k++) {
        const t = k / 6, bend = Math.sin(t * 1.5) * 3.2
        solid.box(x + bend, y + k * 3.1, z, 0.85, 3.3, 0.85, hex(col), t * 0.5)
      }
      for (let k = 0; k < 6; k++) {
        const a = k / 6 * Math.PI * 2
        solid.box(x + 3.2 + Math.cos(a) * 3.4, y + 19 + Math.sin(a) * 2.6, z + Math.sin(a) * 1.2, 2.6, 0.55, 0.55, hex(col), a)
      }
      solid.cyl(x, y, z, 3.4, 0.7, hex(0xd9c9a3), 12)
    }
    const market = (wallC: number) => {
      solid.box(lx, ly, lz, 38, 8, 26, hex(wallC))
      solid.prism(lx, ly + 8, lz, 40, 4, 28, hex(0x9c5f42))
      for (const [dx, dz] of [[-18,-12],[18,-12],[-18,12],[18,12]] as const) {
        solid.box(lx + dx, ly, lz + dz, 5, 13, 5, hex(wallC))
        solid.prism(lx + dx, ly + 13, lz + dz, 6, 3.4, 6, hex(0x8d6e63))
      }
      const cols = [0xe67e22, 0xc0392b, 0x27ae60, 0xf2c14e, 0x2e9cca, 0xe86a92]
      for (let k = 0; k < 8; k++) {
        const x = lx - 24 + k * 6.8, z = lz + 19
        solid.box(x, ground(x, z), z, 4.6, 2.2, 3.4, hex(0xf3e5c3))
        solid.prism(x, ground(x, z) + 2.2, z, 5.4, 1.5, 4.2, hex(cols[k % cols.length]))
      }
    }
    const pier = (col: number) => {
      for (let k = 0; k < 9; k++) {
        const x = lx + k * 7, z = lz + 26
        solid.box(x, Math.max(ground(x, z), 0.4), z, 7.2, 0.8, 7, hex(0x8a6a48))
        solid.box(x, 0, z - 3, 0.6, 3.4, 0.6, hex(0x6d4c41))
        solid.box(x, 0, z + 3, 0.6, 3.4, 0.6, hex(0x6d4c41))
      }
      for (let k = 0; k < 5; k++) { // pangas de colores
        const x = lx + 8 + k * 13, z = lz + 36 + (k % 2) * 7
        solid.box(x, 0.55, z, 2.4, 1.1, 7.5, hex([0x2e9cca,0xe94f37,0xf2c14e,0x27ae60,0xffffff][k]), 0.25 * k)
        solid.box(x, 1.5, z, 1.8, 0.5, 2.2, hex(0xf3e5c3), 0.25 * k)
      }
      void col
    }
    const coffee = () => {
      for (let k = 0; k < 10; k++) {
        const x = lx - 22 + (k % 5) * 5.4, z = lz + 24 + Math.floor(k / 5) * 4.6
        solid.cyl(x, ground(x, z), z, 1.55, 1.7, hex(k % 2 ? 0xb59a6a : 0x9a7d52), 8)
      }
      solid.box(lx + 18, ly, lz + 25, 9, 3.4, 4.4, hex(0x6d4c41))
      solid.box(lx + 18, ly + 3.4, lz + 25, 9.6, 0.7, 5, hex(0x33691e))
    }
    switch (cityName) {
      case 'Managua':
        cathedral(0x9a9da0, 0x6e7276, 2, 1.05) // Catedral Vieja gris
        arbolVida(cp.x - 42, cp.z + 30, 0xf2c200); arbolVida(cp.x + 96, cp.z + 58, 0x2e9cca); arbolVida(cp.x - 96, cp.z - 70, 0xe94f37)
        pier(0x2e9cca); break
      case 'Granada': cathedral(0xf4b400, 0xb5442c, 2, 1.1); pier(0xf4b400); break
      case 'León': cathedral(0xf7f3e8, 0xd9c9a3, 2, 1.35); break
      case 'Estelí': {
        cathedral(0xffffff, 0xb5442c, 2, 0.95)
        // Estadio Independencia: gradería y torres de luz
        solid.box(lx - 62, ground(lx - 62, lz + 10), lz + 10, 52, 7, 12, hex(0xd94f30))
        solid.box(lx - 62, ground(lx - 62, lz + 34), lz + 34, 52, 0.5, 30, hex(0x3e7c3a))
        for (const dx of [-86, -38]) { solid.box(lx + dx, ly, lz + 4, 0.7, 24, 0.7, hex(0x666666)); solid.box(lx + dx, ly + 23, lz + 4, 6, 3, 0.6, hex(0xfff6cc)) }
        break }
      case 'Masaya': market(0x8d6e63); break
      case 'Jinotega': {
        cathedral(0xf3e7d5, 0xc62828, 2, 0.95); coffee()
        const hx = cp.x - 260, hz = cp.z - 190, hy = ground(hx, hz)
        solid.box(hx, hy, hz, 1.4, 26, 1.4, hex(0xffffff))
        solid.box(hx, hy + 18, hz, 11, 1.4, 1.4, hex(0xffffff))
        break }
      case 'Matagalpa': cathedral(0xfafaf5, 0x795548, 2, 1); coffee(); break
      case 'Bluefields': case 'Puerto Cabezas': cathedral(0xffffff, 0xb5442c, 1, 0.85); pier(0x00a6a6); break
      case 'San Juan del Sur': {
        pier(0x1b9aaa)
        const hx = cp.x - 210, hz = cp.z + 120, hy = ground(hx, hz)
        solid.box(hx, hy, hz, 3.2, 15, 2.2, hex(0xffffff))
        solid.box(hx, hy + 11.5, hz, 11, 2, 2, hex(0xffffff))
        solid.cyl(hx, hy + 15, hz, 1.7, 2.6, hex(0xffffff), 9)
        break }
      case 'Rivas': cathedral(0xe8dcc3, 0xb5522d, 2, 0.95); break
      case 'Chinandega': cathedral(0xfff3e0, 0xf9a825, 2, 0.95); break
      case 'Boaco': {
        cathedral(0xf5efe0, 0xa0522d, 2, 0.9)
        solid.cyl(lx - 48, ground(lx - 48, lz + 22), lz + 22, 3, 19, hex(0xffffff), 12)
        solid.cyl(lx - 48, ground(lx - 48, lz + 22) + 19, lz + 22, 3.4, 2.4, hex(0xc22e2e), 12)
        break }
      case 'Juigalpa': {
        cathedral(0xeceff1, 0x6d4c41, 1, 0.95)
        const bx = lx - 44, bz = lz + 30, by = ground(bx, bz)
        solid.box(bx, by + 2.4, bz, 3.2, 3.4, 8.5, hex(0x8d6e63))
        solid.box(bx, by + 4.6, bz + 5.4, 2.6, 2.6, 3, hex(0x795548))
        for (const [dx, dz] of [[-1.2,-3],[1.2,-3],[-1.2,3],[1.2,3]] as const) solid.box(bx + dx, by, bz + dz, 0.8, 2.6, 0.8, hex(0x6d4c41))
        break }
      case 'Ocotal': cathedral(0xf7f1df, 0xb5442c, 2, 0.95); break
      case 'Somoto': {
        cathedral(0xf3e5c3, 0xc47b2b, 2, 0.9)
        for (let k = 0; k < 4; k++) solid.cyl(lx - 34 + k * 5, ly + 3.2, lz + 30, 1.9, 0.75, hex(0xd9a441), 14)
        break }
      case 'San Carlos': {
        pier(0x1b9aaa)
        solid.box(lx - 52, ground(lx - 52, lz - 18), lz - 18, 30, 9, 22, hex(0x8d6e63))
        solid.box(lx - 52, ground(lx - 52, lz - 18) + 9, lz - 18, 32, 1.6, 24, hex(0x6d4c41))
        break }
      case 'El Rama': pier(0x1f7a5c); market(0xd9c9a3); break
      case 'Corinto': {
        pier(0x2e86ab)
        solid.cyl(lx - 46, ground(lx - 46, lz + 8), lz + 8, 3.2, 22, hex(0xffffff), 12)
        solid.cyl(lx - 46, ground(lx - 46, lz + 8) + 22, lz + 8, 3.6, 3, hex(0xc22e2e), 12)
        break }
      default: cathedral(0xf3e7d5, 0x9c5f42, 2, 0.82); break
    }
    // rótulo verde de entrada con el nombre de la ciudad
    const scv = document.createElement('canvas'); scv.width = 512; scv.height = 160
    const sg = scv.getContext('2d')!
    sg.fillStyle = '#0b6e4f'; sg.fillRect(0, 0, 512, 160)
    sg.strokeStyle = '#ffffff'; sg.lineWidth = 8; sg.strokeRect(8, 8, 496, 144)
    sg.fillStyle = '#ffffff'; sg.textAlign = 'center'
    sg.font = 'bold 58px system-ui, sans-serif'
    sg.fillText(cityName.toUpperCase(), 256, 78)
    sg.font = '30px system-ui, sans-serif'
    sg.fillText('Bienvenidos · Nicaragua', 256, 124)
    const stex = new DynamicTexture('sign_' + cityName, scv, scene, true)
    stex.update()
    const sb = new Builder()
    const sx = cp.x - 30, sz = cp.z + 42, sy = ground(sx, sz)
    sb.box(sx - 5.4, sy, sz, 0.35, 5.6, 0.35, hex(0x666666))
    sb.box(sx + 5.4, sy, sz, 0.35, 5.6, 0.35, hex(0x666666))
    sb.quad([sx - 8, sy + 3.4, sz], [sx + 8, sy + 3.4, sz], [sx + 8, sy + 8.4, sz], [sx - 8, sy + 8.4, sz],
      [1, 1, 1], [[0, 0], [1, 0], [1, 1], [0, 1]])
    const signMesh = sb.build(scene, 'rotulo', vcolorMat(scene, 'signMat', stex))
    if (signMesh) extraMeshes.push(signMesh)
  }
    // Objetos de los Sitios del mapa original, en sus coordenadas.
    for (const q of sitios) {
      const x = q.x, z = q.z, y = ground(x, z), name = q.name
      const gold = 0xdbaa48, white = 0xfff1d6, red = 0xb65130
      const part = (dx: number, dz: number, w: number, h: number, l: number, color: number, base = 0) =>
        solid.box(x + dx, y + base, z + dz, w, h, l, hex(color))
      const alreadyCityLandmark =
        (cityName === 'Estelí' && /Catedral de Estelí|Parque Central de Estelí|Estadio Independencia/.test(name)) ||
        (cityName === 'Granada' && /Catedral de Granada|Parque Central de Granada|Malecón de Granada/.test(name)) ||
        (cityName === 'León' && /Catedral de León|Parque Central de León/.test(name)) ||
        (cityName === 'Jinotega' && /Catedral de Jinotega/.test(name)) ||
        (cityName === 'Masaya' && /Parque Central de Masaya|Mercado de Masaya/.test(name)) ||
        (cityName === 'Managua' && /Catedral Antigua|Malecón de Managua|Árboles de la Vida/.test(name))
      if (alreadyCityLandmark) continue
      if (/Catedral|Iglesia/.test(name)) {
        const paint = name.includes('Granada') ? gold : white
        part(0, 0, 31, 15, 49, paint)
        solid.prism(x, y + 15, z, 32, 5, 50, hex(red))
        for (const a of [-12, 12]) {
          part(a, 19, 9, 28, 9, paint)
          solid.prism(x + a, y + 28, z + 19, 10, 7, 10, hex(red))
          part(a, 24, 3, 6, 1, 0x553c27, 15)
        }
        solid.cyl(x, y + 16, z - 7, 5, 7, hex(paint), 12)
        solid.prism(x, y + 23, z - 7, 11, 6, 11, hex(red))
        part(0, 25, 5, 9, 1, 0x553521)
      } else if (/Parque/.test(name)) {
        part(0, 0, 82, 0.45, 72, 0x799b45)
        part(0, 0, 5, 0.65, 72, white); part(0, 0, 82, 0.65, 5, white)
        solid.cyl(x, y + 0.4, z, 5, 1.1, hex(0x56c5da), 14)
        for (let k = -3; k <= 3; k++) if (k) {
          tree(x + k * 11, z - 31); tree(x + k * 11, z + 31)
          tree(x - 37, z + k * 9); tree(x + 37, z + k * 9)
        }
      } else if (/Estadio/.test(name)) {
        part(0, 0, 95, 0.8, 140, 0x448d49)
        for (let i = 0; i < 5; i++) for (const k of [-1, 1]) {
          part(k * (49 + i * 4), 0, 4, 3 + i * 2, 140, 0x4c7da8)
          part(0, k * (70 + i * 4), 100, 3 + i * 2, 4, white)
        }
        for (const dx of [-58, 58]) for (const dz of [-78, 78]) {
          part(dx, dz, 0.8, 27, 0.8, 0x666666)
          part(dx, dz, 7, 3.4, 0.7, 0xfff6cc, 26)
        }
      } else if (/Mercado/.test(name)) {
        for (let k = -3; k < 4; k++) {
          part(k * 12, 0, 10, 7, 70, white)
          solid.prism(x + k * 12, y + 7, z, 11, 2.2, 72, hex(k % 2 ? red : gold))
        }
      } else if (/Faro/.test(name)) {
        solid.cyl(x, y, z, 3.2, 29, hex(white), 14)
        solid.cyl(x, y + 10, z, 3.35, 4, hex(red), 14)
        solid.cyl(x, y + 21, z, 3.35, 4, hex(red), 14)
        solid.cyl(x, y + 29, z, 4, 4, hex(red), 14)
      } else if (/Aeropuerto/.test(name)) {
        part(0, 0, 1450, 0.55, 48, 0x555454)
        for (let k = -20; k < 21; k++) part(k * 34, 0, 18, 0.16, 1.1, white, 0.55)
        part(0, 85, 156, 12, 40, white)
        part(0, 85, 160, 1.2, 44, 0x8d6e63, 12)
        part(52, 85, 10, 28, 10, white)
      } else if (/Puerto|Malecón/.test(name)) {
        part(0, 0, 165, 2.6, 12, 0xad9065)
        for (let k = -2; k < 3; k++) part(k * 32, -32, 6, 2.4, 60, 0x977e54)
        for (let k = 0; k < 6; k++) tree(x - 70 + k * 28, z + 12)
      } else if (/Cristo|Cruz/.test(name)) {
        part(0, 0, 4, 25, 4, white)
        part(0, 0, 22, 3, 4, white, 17)
        part(0, 0, 12, 2, 12, 0xd9c9a3)
      } else if (/Palacio|Teatro/.test(name)) {
        part(0, 0, 54, 14, 34, white)
        solid.prism(x, y + 14, z, 56, 5, 36, hex(red))
        for (let k = -4; k <= 4; k++) part(k * 6, 18, 1.4, 13, 1.4, white)
      } else if (/Rotonda/.test(name)) {
        solid.cyl(x, y + 0.15, z, 24, 0.5, hex(0x799b45), 28)
        solid.cyl(x, y + 0.4, z, 5, 3, hex(0xd9c9a3), 18)
        for (let k = 0; k < 10; k++) {
          const a = k / 10 * Math.PI * 2
          tree(x + Math.cos(a) * 17, z + Math.sin(a) * 17)
        }
      }
    }
    landmarkMeshes = [
      solid.build(scene, 'landmarks', urbanMats.solid),
      treesA.build(scene, 'landmarkTreesA', urbanMats.treeA),
      treesB.build(scene, 'landmarkTreesB', urbanMats.treeB),
      ...extraMeshes,
    ].filter(Boolean) as Mesh[]
    urbanStats.landmarks = landmarkMeshes.length
    urbanStats.sitios = sitios.length
  }


  // ---------- estado del juego ----------
  const managua = PLACES.find(p => p.name === 'Managua')!
  const S = {
    x: managua.x, z: managua.z, heading: 2.2, vx: 0, vz: 0, steer: 0,
    vehicle: 'rastra' as VehicleId, dest: PLACES.find(p => p.name === 'Granada')!,
    money: 0, done: 0, fuel: 100, damage: 0, camMode: 0, paused: false,
    trailerHeading: 2.2, snapped: false, msgT: 0, pitchSm: 0, rollSm: 0, ySm: 0, gear: 1, rpm: 900, camSnap: true,
  }
  try {
    const saved = JSON.parse(localStorage.getItem('american-simulator-grande') || 'null')
    if (saved) { S.money = saved.money || 0; S.done = saved.done || 0; if (SPECS[saved.vehicle as VehicleId]) S.vehicle = saved.vehicle }
  } catch { /* nuevo */ }
  const input = { gas: 0, brake: 0, left: 0, right: 0, hand: 0, steerAxis: 0 }
  // vista libre: zoom, arriba/abajo, dar vuelta la pantalla (mirar alrededor)
  const view = { yaw: 0, yawSm: 0, pitch: 0, pitchSm: 0, zoom: 1, lookBack: 0 }
  let wheelTouch = false, sliderTouch = false
  let controlMode = 'wheel'
  try { controlMode = localStorage.getItem('american-simulator-control') || 'wheel' } catch { /* */ }
  if (!['wheel', 'arrows', 'slider'].includes(controlMode)) controlMode = 'wheel'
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
  function snapToRoad() { S.camSnap = true; S.ySm = 0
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
    buildUrban(S.x, S.z, true).then(() => { snapToRoad(); S.snapped = true })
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
  $('miniBtn').onclick = () => { $('bigmap').style.display = 'block'; S.paused = true; drawMap($('big') as HTMLCanvasElement, true) }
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
    const on = (e: Event) => { e.preventDefault(); (input as any)[key] = 1; el.classList.add('on'); try { (el as HTMLElement).setPointerCapture((e as PointerEvent).pointerId) } catch { /* */ } }
    const off = () => { (input as any)[key] = 0; el.classList.remove('on') }
    el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off)
    el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off)
    el.addEventListener('contextmenu', e => e.preventDefault())
  }
  hold('left', 'left'); hold('right', 'right'); hold('hand', 'hand')
  // pedales analógicos: tocar más arriba = más fuerza, deslizar regula
  const pedal = (id: string, key: 'gas' | 'brake') => {
    const el = $(id), fill = el.querySelector('.fill') as HTMLElement
    let pid: number | null = null
    const setFromEvent = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      const t = clamp(1 - (e.clientY - r.top) / r.height, 0, 1) // arriba 1, abajo 0
      input[key] = 0.30 + 0.70 * t
      fill.style.height = Math.round(input[key] * 100) + '%'
    }
    el.addEventListener('pointerdown', e => { e.preventDefault(); pid = e.pointerId; try { el.setPointerCapture(pid) } catch { /* */ } setFromEvent(e) })
    el.addEventListener('pointermove', e => { if (pid === e.pointerId) setFromEvent(e) })
    const off = (e: PointerEvent) => { if (pid !== e.pointerId) return; pid = null; input[key] = 0; fill.style.height = '0%' }
    el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off)
    el.addEventListener('contextmenu', e => e.preventDefault())
  }
  pedal('gas', 'gas'); pedal('brake', 'brake')
  // tipo de control: volante / flechas / deslizable
  function setControlMode(mode: string) {
    controlMode = mode
    document.body.dataset.control = mode
    input.steerAxis = 0; input.left = 0; input.right = 0
    document.querySelectorAll('#ctlModes button').forEach(b => b.classList.toggle('active', (b as HTMLElement).dataset.mode === mode))
    try { localStorage.setItem('american-simulator-control', mode) } catch { /* */ }
  }
  document.querySelectorAll('#ctlModes button').forEach(b => (b as HTMLElement).onclick = () => {
    setControlMode((b as HTMLElement).dataset.mode!)
    showMsg({ wheel: '🛞 Control: volante', arrows: '◀ ▶ Control: flechas', slider: '↔ Control: deslizable' }[controlMode] || '')
  })
  setControlMode(controlMode)
  // volante que se agarra y gira, vuelve solo al centro
  const wheelEl = $('wheel'), wheelRing = $('wheelRing')
  let wheelPid: number | null = null, wheelLastAng = 0, wheelDeg = 0
  const angOf = (e: PointerEvent) => {
    const r = wheelEl.getBoundingClientRect()
    return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI
  }
  wheelEl.addEventListener('pointerdown', e => {
    e.preventDefault(); wheelPid = e.pointerId; wheelTouch = true; wheelLastAng = angOf(e)
    try { wheelEl.setPointerCapture(wheelPid) } catch { /* */ }
  })
  wheelEl.addEventListener('pointermove', e => {
    if (wheelPid !== e.pointerId) return
    const a = angOf(e)
    let d = a - wheelLastAng
    if (d > 180) d -= 360; if (d < -180) d += 360
    wheelLastAng = a
    wheelDeg = clamp(wheelDeg + d, -135, 135)
    input.steerAxis = wheelDeg / 135
  })
  const wheelOff = (e: PointerEvent) => { if (wheelPid === e.pointerId) { wheelPid = null; wheelTouch = false } }
  wheelEl.addEventListener('pointerup', wheelOff); wheelEl.addEventListener('pointercancel', wheelOff)
  wheelEl.addEventListener('contextmenu', e => e.preventDefault())
  // deslizable
  const sliderEl = $('sliderTrack'), sliderKnob = $('sliderKnob')
  let sliderPid: number | null = null
  const sliderSet = (e: PointerEvent) => {
    const r = sliderEl.getBoundingClientRect()
    input.steerAxis = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1)
  }
  sliderEl.addEventListener('pointerdown', e => { e.preventDefault(); sliderPid = e.pointerId; sliderTouch = true; try { sliderEl.setPointerCapture(sliderPid) } catch { /* */ } sliderSet(e) })
  sliderEl.addEventListener('pointermove', e => { if (sliderPid === e.pointerId) sliderSet(e) })
  const sliderOff = (e: PointerEvent) => { if (sliderPid === e.pointerId) { sliderPid = null; sliderTouch = false } }
  sliderEl.addEventListener('pointerup', sliderOff); sliderEl.addEventListener('pointercancel', sliderOff)
  sliderEl.addEventListener('contextmenu', e => e.preventDefault())
  // pantalla horizontal
  async function goLandscape() {
    try {
      const el: any = document.documentElement
      if (!document.fullscreenElement && el.requestFullscreen) await el.requestFullscreen()
      const so: any = (screen as any).orientation
      if (so && so.lock) await so.lock('landscape')
      showMsg('⛶ Horizontal · a manejar')
    } catch { showMsg('📱 Girá el teléfono a horizontal') }
    setTimeout(() => engine.resize(), 350)
  }
  $('rotateBtn').onclick = goLandscape
  $('rotateBtn2').onclick = goLandscape
  $('rotateHint').onclick = goLandscape
  // vista: zoom, arriba/abajo, dar vuelta
  const viewHold = (id: string, fn: (dt: number) => void) => {
    const el = $(id); let t: any = null, lastT = 0
    const step = () => { const now = performance.now(); fn(clamp((now - lastT) / 1000, 0, 0.05)); lastT = now; t = requestAnimationFrame(step) }
    el.addEventListener('pointerdown', e => { e.preventDefault(); el.classList.add('on'); fn(0.12); lastT = performance.now(); t = requestAnimationFrame(step) })
    const off = () => { el.classList.remove('on'); if (t) cancelAnimationFrame(t); t = null }
    el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('pointerleave', off)
    el.addEventListener('contextmenu', e => e.preventDefault())
  }
  viewHold('zoomIn', dt => { view.zoom = clamp(view.zoom * Math.exp(-dt * 1.6), 0.45, 2.4) }) // zoom + = cámara más cerca
  viewHold('zoomOut', dt => { view.zoom = clamp(view.zoom * Math.exp(dt * 1.6), 0.45, 2.4) })
  viewHold('camUp', dt => { view.pitch = clamp(view.pitch + dt * 22, -16, 70) })
  viewHold('camDown', dt => { view.pitch = clamp(view.pitch - dt * 22, -16, 70) })
  const lookEl = $('lookBack')
  lookEl.addEventListener('pointerdown', e => { e.preventDefault(); view.lookBack = 1; lookEl.classList.add('on') })
  const lookOff = () => { view.lookBack = 0; lookEl.classList.remove('on') }
  lookEl.addEventListener('pointerup', lookOff); lookEl.addEventListener('pointercancel', lookOff); lookEl.addEventListener('pointerleave', lookOff)
  lookEl.addEventListener('dblclick', () => { view.yaw = 0; view.pitch = 0; view.zoom = 1; showMsg('📷 Vista centrada') })
  // arrastrar la pantalla para mirar alrededor + pellizcar para zoom
  const canvasEl = engine.getRenderingCanvas() as HTMLCanvasElement
  const touches = new Map<number, { x: number, y: number }>()
  let pinchD = 0
  canvasEl.addEventListener('pointerdown', e => { touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); pinchD = 0 })
  canvasEl.addEventListener('pointermove', e => {
    const prev = touches.get(e.pointerId); if (!prev) return
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (touches.size === 1) {
      view.yaw = clamp(view.yaw - dx * 0.006, -Math.PI, Math.PI)
      view.pitch = clamp(view.pitch - dy * 0.22, -16, 70)
    } else if (touches.size === 2) {
      const pts = [...touches.values()]
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
      if (pinchD > 0 && d > 0) view.zoom = clamp(view.zoom * pinchD / d, 0.45, 2.4)
      pinchD = d
    }
  })
  const touchOff = (e: PointerEvent) => { touches.delete(e.pointerId); pinchD = 0 }
  canvasEl.addEventListener('pointerup', touchOff); canvasEl.addEventListener('pointercancel', touchOff)
  canvasEl.addEventListener('wheel', e => { e.preventDefault(); view.zoom = clamp(view.zoom * Math.exp(Math.sign(e.deltaY) * 0.12), 0.45, 2.4) }, { passive: false })
  const keys: Record<string, keyof typeof input> = {
    KeyW: 'gas', ArrowUp: 'gas', KeyS: 'brake', ArrowDown: 'brake',
    KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', Space: 'hand',
  }
  addEventListener('keydown', e => {
    if (keys[e.code]) { (input as any)[keys[e.code]] = 1; e.preventDefault() }
    if (e.code === 'KeyC') S.camMode = (S.camMode + 1) % 4
    if (e.code === 'KeyR') snapToRoad()
    if (e.code === 'KeyP') S.paused = !S.paused
    if (e.code === 'KeyQ') view.yaw = clamp(view.yaw + 0.35, -Math.PI, Math.PI)
    if (e.code === 'KeyE') view.yaw = clamp(view.yaw - 0.35, -Math.PI, Math.PI)
    if (e.code === 'KeyF') goLandscape()
  })
  addEventListener('keyup', e => { if (keys[e.code]) (input as any)[keys[e.code]] = 0 })

  // minimapa / mapa grande
  const BOUNDS = { x0: toLocal(15.1, -87.8)[0], x1: toLocal(10.6, -82.9)[0], z0: toLocal(15.1, -87.8)[1], z1: toLocal(10.6, -82.9)[1] }
  // minimapa local centrado en el camión, con zoom; mapa grande con zoom y arrastre
  let miniSpan = 60000 // metros de ancho que muestra el minimapa
  const bigView = { cx: (BOUNDS.x0 + BOUNDS.x1) / 2, cz: (BOUNDS.z0 + BOUNDS.z1) / 2, span: BOUNDS.x1 - BOUNDS.x0 }
  function drawMapView(cv: HTMLCanvasElement, cx: number, cz: number, span: number, big = false) {
    const g = cv.getContext('2d')!, W = cv.width, H = cv.height
    const spanZ = span * H / W
    const x0 = cx - span / 2, z0 = cz - spanZ / 2
    const px = (x: number) => (x - x0) / span * W
    const py = (z: number) => (z - z0) / spanZ * H
    const inView = (x: number, z: number, m = 0) => x > x0 - m && x < x0 + span + m && z > z0 - m && z < z0 + spanZ + m
    g.fillStyle = '#a8d3e8'; g.fillRect(0, 0, W, H)
    g.fillStyle = '#cfe6c8'
    g.beginPath()
    const hull: [number, number][] = [[14.99, -83.15], [14.74, -83.97], [13.9, -85.6], [13.63, -86.48], [12.98, -87.57], [12.48, -87.17], [12.16, -86.75], [11.25, -85.87], [11.02, -84.4], [10.95, -83.7], [12.01, -83.76], [14.03, -83.39]]
    hull.forEach(([la, lo], i) => { const [x, z] = toLocal(la, lo); i ? g.lineTo(px(x), py(z)) : g.moveTo(px(x), py(z)) })
    g.closePath(); g.fill()
    // rutas
    g.strokeStyle = 'rgba(80,80,80,.65)'; g.lineWidth = big ? 1.8 : 2.2
    g.beginPath()
    const step = span > 250000 ? 3 : 1
    for (let i = 0; i < routeSegs.length; i += step) {
      const sg = routeSegs[i]
      if (!inView(sg.ax, sg.az, span * 0.1) && !inView(sg.bx, sg.bz, span * 0.1)) continue
      g.moveTo(px(sg.ax), py(sg.az)); g.lineTo(px(sg.bx), py(sg.bz))
    }
    g.stroke()
    // calles locales cuando el zoom es cercano
    if (span < 90000) {
      g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.4
      g.beginPath()
      for (const sg of roadSegs) {
        if (!inView(sg.ax, sg.az, 2000) && !inView(sg.bx, sg.bz, 2000)) continue
        g.moveTo(px(sg.ax), py(sg.az)); g.lineTo(px(sg.bx), py(sg.bz))
      }
      g.stroke()
    }
    for (const p of PLACES) {
      if (!inView(p.x, p.z)) continue
      if (!big && span > 120000 && p.cat !== 'Ciudades') continue
      const isDest = p === S.dest
      g.fillStyle = isDest ? '#e33' : p.cat === 'Ciudades' ? '#0b7a68' : '#5b8fa8'
      g.beginPath(); g.arc(px(p.x), py(p.z), big ? (p.cat === 'Ciudades' ? 4.5 : 2.6) : (p.cat === 'Ciudades' ? 4 : 2.6), 0, 7); g.fill()
      if (isDest) { g.strokeStyle = '#e33'; g.lineWidth = 2; g.beginPath(); g.arc(px(p.x), py(p.z), 9, 0, 7); g.stroke() }
      if ((big && p.cat === 'Ciudades') || (!big && p.cat === 'Ciudades' && span < 160000)) {
        g.fillStyle = '#17303d'; g.font = `bold ${big ? 15 : 19}px system-ui`
        g.fillText(p.name, px(p.x) + 7, py(p.z) + 5)
      }
    }
    // flecha al destino en el borde del minimapa si queda fuera
    if (!big && !inView(S.dest.x, S.dest.z)) {
      const ang = Math.atan2(py(S.dest.z) - H / 2, px(S.dest.x) - W / 2)
      const ex = W / 2 + Math.cos(ang) * (W / 2 - 22), ey = H / 2 + Math.sin(ang) * (H / 2 - 22)
      g.save(); g.translate(ex, ey); g.rotate(ang + Math.PI / 2)
      g.fillStyle = '#e33'; g.beginPath(); g.moveTo(0, -13); g.lineTo(9, 9); g.lineTo(-9, 9); g.closePath(); g.fill(); g.restore()
    }
    // norte
    g.fillStyle = '#17303d'; g.font = 'bold 17px system-ui'; g.fillText('N↑', 10, 22)
    // jugador
    if (inView(S.x, S.z)) {
      g.save(); g.translate(px(S.x), py(S.z)); g.rotate(Math.atan2(Math.sin(S.heading), -Math.cos(S.heading)) + Math.PI)
      g.fillStyle = '#ff8c1a'; g.strokeStyle = '#fff'; g.lineWidth = 2
      g.beginPath(); g.moveTo(0, -12); g.lineTo(8, 9); g.lineTo(-8, 9); g.closePath(); g.fill(); g.stroke(); g.restore()
    }
    return { px, py, x0, z0, span, spanZ }
  }
  function drawMap(cv: HTMLCanvasElement, big = false) {
    if (big) drawMapView(cv, bigView.cx, bigView.cz, bigView.span, true)
    else {
      drawMapView(cv, S.x, S.z, miniSpan, false)
      $('miniScale').textContent = miniSpan >= 1000 ? Math.round(miniSpan / 1000) + ' km' : Math.round(miniSpan) + ' m'
    }
  }
  const miniZoomBy = (f: number) => { miniSpan = clamp(miniSpan * f, 4000, 520000); drawMap($('mini') as HTMLCanvasElement) }
  $('miniIn').onclick = e => { e.stopPropagation(); miniZoomBy(0.55) }
  $('miniOut').onclick = e => { e.stopPropagation(); miniZoomBy(1.8) }
  // mapa grande: zoom, arrastre, pellizco y tocar destino
  const bigCv = $('big') as HTMLCanvasElement
  const bigZoomBy = (f: number) => { bigView.span = clamp(bigView.span * f, 6000, BOUNDS.x1 - BOUNDS.x0); drawMap(bigCv, true) }
  $('bigIn').onclick = () => bigZoomBy(0.55)
  $('bigOut').onclick = () => bigZoomBy(1.8)
  $('bigReset').onclick = () => { bigView.cx = (BOUNDS.x0 + BOUNDS.x1) / 2; bigView.cz = (BOUNDS.z0 + BOUNDS.z1) / 2; bigView.span = BOUNDS.x1 - BOUNDS.x0; drawMap(bigCv, true) }
  $('bigMe').onclick = () => { bigView.cx = S.x; bigView.cz = S.z; bigView.span = 60000; drawMap(bigCv, true) }
  {
    const pts = new Map<number, { x: number, y: number }>()
    let moved = 0, pinch = 0, downAt = 0
    bigCv.addEventListener('pointerdown', e => { pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; pinch = 0; downAt = performance.now(); try { bigCv.setPointerCapture(e.pointerId) } catch { /* */ } })
    bigCv.addEventListener('pointermove', e => {
      const prev = pts.get(e.pointerId); if (!prev) return
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const r = bigCv.getBoundingClientRect()
      if (pts.size === 1) {
        moved += Math.abs(dx) + Math.abs(dy)
        bigView.cx -= dx / r.width * bigView.span
        bigView.cz -= dy / r.height * bigView.span * (bigCv.height / bigCv.width)
        drawMap(bigCv, true)
      } else if (pts.size === 2) {
        const a = [...pts.values()], d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y)
        if (pinch > 0 && d > 0) { bigView.span = clamp(bigView.span * pinch / d, 6000, BOUNDS.x1 - BOUNDS.x0); drawMap(bigCv, true) }
        pinch = d; moved += 10
      }
    })
    bigCv.addEventListener('pointerup', e => {
      pts.delete(e.pointerId)
      if (moved < 8 && performance.now() - downAt < 600) {
        const r = bigCv.getBoundingClientRect()
        const spanZ = bigView.span * bigCv.height / bigCv.width
        const x = bigView.cx - bigView.span / 2 + (e.clientX - r.left) / r.width * bigView.span
        const z = bigView.cz - spanZ / 2 + (e.clientY - r.top) / r.height * spanZ
        let best: Place | null = null, bd = 1e18
        for (const p of PLACES) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; best = p } }
        if (best) { S.dest = best; showMsg('🎯 Destino: ' + best.name) }
        $('bigmap').style.display = 'none'; S.paused = false
      }
    })
    bigCv.addEventListener('pointercancel', e => pts.delete(e.pointerId))
    bigCv.addEventListener('wheel', e => { e.preventDefault(); bigZoomBy(e.deltaY > 0 ? 1.25 : 0.8) }, { passive: false })
  }

  setVehicle(S.vehicle)
  await buildUrban(S.x, S.z, true)
  snapToRoad(); S.snapped = true
  drawMap($('mini') as HTMLCanvasElement)
  $('mission').textContent = '🚛 Entrega a ' + S.dest.name
  $('missionSub').textContent = (Math.hypot(S.dest.x - S.x, S.dest.z - S.z) / 1000).toFixed(1) + ' km · C$ ' + S.money.toLocaleString() + ' · ' + S.done + ' entregas'
  $('loading').style.display = 'none'
  showMsg('🚛 Managua · entrega a ' + S.dest.name + ' · mapa grande de Nicaragua')

  let last = performance.now(), hudT = 0, miniT = 0, fpsAcc = 0, fpsN = 0, fpsT = 0, autoQ = 0
  function frame(now: number) {
    requestAnimationFrame(frame)
    const dt = clamp((now - last) / 1000, 0, 0.05); last = now
    // volante y deslizable vuelven solos al centro al soltarlos
    if (!wheelTouch && !sliderTouch && input.steerAxis !== 0) {
      const back = dt * 2.6
      input.steerAxis = Math.abs(input.steerAxis) <= back ? 0 : input.steerAxis - Math.sign(input.steerAxis) * back
      wheelDeg = input.steerAxis * 135
    }
    wheelRing.style.transform = `rotate(${input.steerAxis * 135}deg)`
    $('wheelAngle').textContent = 'volante ' + Math.round(input.steerAxis * 135) + '°'
    sliderKnob.style.left = (50 + input.steerAxis * 38) + '%'
    const spec = SPECS[S.vehicle]
    const fx = Math.sin(S.heading), fz = Math.cos(S.heading)
    const rx = fz, rz = -fx
    let vf = S.vx * fx + S.vz * fz
    let vr = S.vx * rx + S.vz * rz
    if (!S.paused) {
      const steerIn = (input.right - input.left) + input.steerAxis
      const speedKmh = Math.abs(vf) * 3.6
      const maxSteer = 0.60 / (1 + Math.abs(vf) * 0.075) // dirección pesada a velocidad, como camión
      const steerRate = vf >= 0 ? 5.2 : 4.2
      S.steer = lerp(S.steer, clamp(steerIn, -1, 1) * maxSteer, 1 - Math.exp(-dt * steerRate))
      // superficie
      let onRoad = false, roadW = 0; void roadW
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
      const surfGrip = onRoad ? 1 : wet ? 0.32 : 0.60
      const grip = spec.grip * surfGrip * (input.hand ? 0.30 : 1)
      // pendiente real en el sentido de marcha (gravedad según masa)
      const slope = (heightSmooth(S.x + fx * 11, S.z + fz * 11) - heightSmooth(S.x - fx * 11, S.z - fz * 11)) / 22
      const massF = 12000 / spec.mass // rastra cargada acelera y frena más lento
      // motor con engranajes: empuje fuerte abajo, se queda sin aire cerca del tope
      const gearTops = [0.16, 0.30, 0.46, 0.64, 0.82, 1.01]
      const ratio = clamp(Math.max(0, vf) / spec.top, 0, 1.05)
      S.gear = 1 + gearTops.findIndex(t => ratio < t)
      if (S.gear < 1) S.gear = 6
      const gearBase = S.gear > 1 ? gearTops[S.gear - 2] : 0
      const gearSpan = gearTops[S.gear - 1] - gearBase
      const inGear = clamp((ratio - gearBase) / Math.max(gearSpan, 0.01), 0, 1)
      S.rpm = Math.round(750 + inGear * 1450)
      if (input.gas && S.fuel > 0) {
        const torque = spec.power * massF * (1.25 - 0.75 * inGear) * (1 - Math.max(0, ratio - 0.92) * 6) * clamp(input.gas, 0, 1)
        vf += Math.max(0, torque) * dt * (onRoad ? 1 : wet ? 0.42 : 0.66)
      }
      if (input.brake) {
        if (vf > 0.5) vf -= spec.brake * (0.72 + 0.28 * massF) * surfGrip ** 0.4 * clamp(input.brake, 0, 1) * dt // freno de servicio según peso y pedal
        else vf -= 5.8 * massF * (1 - Math.abs(Math.min(0, vf)) / 8.5) * clamp(input.brake, 0, 1) * dt // reversa
      }
      // resistencias: rodadura, aire y gravedad en pendiente
      vf -= vf * (onRoad ? 0.10 : wet ? 0.85 : 0.42) * dt
      vf -= Math.sign(vf) * vf * vf * 0.0016 * (14000 / spec.mass) * dt
      vf -= slope * 9.81 * 0.82 * dt
      if (input.hand) vf -= vf * 1.55 * dt
      if (!input.gas && !input.brake && Math.abs(vf) < 0.35 && Math.abs(slope) < 0.012) vf = 0
      // agarre lateral: el camión desliza de lado en tierra/agua o con freno de mano
      vr -= vr * Math.min(1, grip * dt)
      const wheelbase = Math.max(4.4, spec.len * 0.66)
      const yawRate = vf / wheelbase * Math.tan(S.steer) * (1 - clamp(speedKmh / 320, 0, 0.35))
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
          const nxw = (S.x - r.x) / r.d, nzw = (S.z - r.z) / r.d
          S.x += nxw * push; S.z += nzw * push
          const vn = S.vx * nxw + S.vz * nzw // velocidad hacia la pared
          if (vn < 0) {
            const impact = -vn
            // deslizar a lo largo de la pared en vez de trabarse
            S.vx -= vn * nxw * 1.04; S.vz -= vn * nzw * 1.04
            S.vx *= 0.82; S.vz *= 0.82
            vf = S.vx * Math.sin(S.heading) + S.vz * Math.cos(S.heading)
            if (impact > 3.2) { S.damage = clamp(S.damage + impact * 0.6, 0, 100); showMsg('💥 ¡Choque! Daño ' + Math.round(S.damage) + '%') }
          }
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
        const follow = clamp(Math.abs(vf) / 7, 0, 1) * (vf < 0 ? 0.55 : 1)
        S.trailerHeading += clamp(diff, -dt * 1.15, dt * 1.15) * follow
        // límite anti-tijera: el remolque no pasa de ~68° respecto al cabezal
        let rel = Math.atan2(Math.sin(S.trailerHeading - S.heading), Math.cos(S.trailerHeading - S.heading))
        if (Math.abs(rel) > 1.19) S.trailerHeading = S.heading + Math.sign(rel) * 1.19
        const tr = vehicles[S.vehicle].trailer!
        tr.position.set(hitchX, Math.max(heightSmooth(hitchX, hitchZ), 0) + 0.55, hitchZ)
        tr.rotation.y = S.trailerHeading
      }
      // streaming urbano
      if (!urbanCenter || Math.hypot(S.x - urbanCenter[0], S.z - urbanCenter[1]) > 170)
        void buildUrban(S.x, S.z)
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
    const hl = spec.len * 0.38, hw2 = spec.wid * 0.5
    const gF = Math.max(heightSmooth(S.x + fx * hl, S.z + fz * hl), 0)
    const gB = Math.max(heightSmooth(S.x - fx * hl, S.z - fz * hl), 0)
    const gL = Math.max(heightSmooth(S.x - rx * hw2, S.z - rz * hw2), 0)
    const gR = Math.max(heightSmooth(S.x + rx * hw2, S.z + rz * hw2), 0)
    const gyRaw = (gF + gB + gL + gR) / 4 + 0.55
    if (!S.ySm) S.ySm = gyRaw
    S.ySm = lerp(S.ySm, gyRaw, 1 - Math.exp(-dt * 9)) // suspensión
    const gy = S.ySm
    const veh = vehicles[S.vehicle].root
    veh.position.set(S.x, gy, S.z)
    veh.rotation.y = S.heading
    const accelPitch = clamp(((frame as any).vf || 0) * 0.0016, -0.02, 0.045)
    S.pitchSm = lerp(S.pitchSm, -Math.atan2(gF - gB, hl * 2) * 0.8 - accelPitch, 1 - Math.exp(-dt * 6))
    S.rollSm = lerp(S.rollSm, Math.atan2(gR - gL, hw2 * 2) * 0.7 + S.steer * clamp(Math.abs((frame as any).vf || 0) / 26, 0, 1) * 0.055, 1 - Math.exp(-dt * 6))
    veh.rotation.x = S.pitchSm
    veh.rotation.z = S.rollSm
    const extra = S.vehicle === 'rastra' ? 13 : 0
    // vista libre suavizada: dar vuelta (lookBack = 180°), zoom y arriba/abajo
    const yawTarget = view.lookBack ? Math.PI : view.yaw
    let yawDiff = Math.atan2(Math.sin(yawTarget - view.yawSm), Math.cos(yawTarget - view.yawSm))
    view.yawSm += yawDiff * (1 - Math.exp(-dt * 7))
    view.pitchSm = lerp(view.pitchSm, view.pitch, 1 - Math.exp(-dt * 7))
    const camHeading = S.heading + view.yawSm
    const cfx = Math.sin(camHeading), cfz = Math.cos(camHeading)
    const camDist = [30 + extra, 48 + extra, 10, 150][S.camMode] * view.zoom
    const camH = Math.max(2.2, [12, 19, 4.6, 110][S.camMode] * Math.sqrt(view.zoom) + view.pitchSm)
    const cxp = S.x - cfx * camDist, czp = S.z - cfz * camDist
    const cyp = Math.max(heightSmooth(cxp, czp), heightSmooth((cxp + S.x) / 2, (czp + S.z) / 2), gy - 0.55) + camH
    if (S.camSnap || Math.hypot(cam.position.x - cxp, cam.position.z - czp) > 900) {
      cam.position.set(cxp, cyp, czp); S.camSnap = false
    } else {
      cam.position.x = lerp(cam.position.x, cxp, 1 - Math.exp(-dt * 4.5))
      cam.position.y = lerp(cam.position.y, cyp, 1 - Math.exp(-dt * 4.5))
      cam.position.z = lerp(cam.position.z, czp, 1 - Math.exp(-dt * 4.5))
    }
    cam.setTarget(new Vector3(S.x + cfx * 14, gy + 3.2 - view.pitchSm * 0.12, S.z + cfz * 14))
    scene.render()
    // calidad adaptativa: si el teléfono va lento, baja resolución sola; si sobra, la sube
    fpsAcc += dt; fpsN++; fpsT += dt
    if (fpsT > 3.5 && fpsN > 30) {
      const fps = fpsN / fpsAcc
      if (fps < 24 && autoQ < 2) { autoQ++; engine.setHardwareScalingLevel(autoQ === 1 ? 1.35 : 1.8) }
      else if (fps > 52 && autoQ > 0) { autoQ--; engine.setHardwareScalingLevel(autoQ === 0 ? 1 / Math.min(1.3, devicePixelRatio || 1) : 1.35) }
      fpsAcc = 0; fpsN = 0; fpsT = 0
    }
    hudT += dt; miniT += Math.min(0.5, dt * 4) // minimapa por tiempo real aunque el render vaya lento
    if (hudT > 0.14) {
      hudT = 0
      const vf2 = (frame as any).vf || 0
      $('kmh').textContent = String(Math.round(Math.abs(vf2) * 3.6))
      $('gear').textContent = vf2 > 0.4 ? 'D' + S.gear : vf2 < -0.4 ? 'R' : 'N'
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
  ;(window as any).__sim = { S, PLACES, scene, engine, snapToRoad, setVehicle, input, view, setControlMode, goLandscape, miniZoomBy, buildUrban, urbanStats, get miniSpan() { return miniSpan }, bigView }
}
main().catch(e => {
  console.error(e)
  $('loadTxt').textContent = 'No se pudo cargar: ' + e.message + '. Revisá tu internet y recargá.'
})

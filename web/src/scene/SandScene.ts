import * as THREE from 'three'
import type { Digest } from '../lib/figure'
import { grains, type GrainJob } from './grains'

/** What the sand forms. `mark` is the bell, given as points by the caller. */
export type Shape = { kind: 'figure' | 'pair' | 'bits' | 'loose' | 'rim'; digest: Digest } | { kind: 'points'; xy: Float32Array }
/** One camera and plate setting. The landing blends between these as the page scrolls. */
export interface View { cam: [number, number, number]; look: [number, number, number]; plate: [number, number, number]; tilt: number; scale: number; light: number; disc: number; spin: number }

const MOVE = /* glsl */ `
attribute vec3 to; attribute vec4 seed;
uniform float uT, uTime, uSize, uPass, uIdle, uDisc, uScan;
uniform vec2 uHit;
// where a grain is now: xy on the plate, z above it, w how strongly the wave front is on it
vec4 grainAt(out float side){
  vec2 a = position.xy;
  float wait = length(a - uHit)*.62 + seed.x*.12;
  float p = clamp((uT - wait)/(.75 + seed.y*.9), 0., 1.);
  float e = 1. - pow(1.-p, 3.2);
  vec2 xy = mix(a, to.xy, e);
  side = mix(position.z, to.z, e);
  // a grain leaves the plate when the wave reaches it and lands on its new place
  float hop = sin(3.14159*pow(p,.7))*(.05+.26*seed.z*seed.z)*(1.-p);
  float front = exp(-pow((length(xy - uHit) - uT*1.62)/.06, 2.))*exp(-uT*1.15);
  float loose = step(.93, seed.w);
  float z = hop + front*.1 + uIdle*loose*abs(sin(uTime*(7.+seed.x*9.)+seed.y*40.))*.014;
  // while the bits are shown a read line walks over them
  float scan = uScan*exp(-pow((xy.x - (mod(uTime*.42, 2.5) - 1.25))/.022, 2.));
  return vec4(xy, z + scan*.035, front + sin(3.14159*p)*.16 + scan);
}`
const vert = MOVE + /* glsl */ `
varying vec3 vCol;
void main(){
  float side; vec4 g = grainAt(side);
  vec4 mv = modelViewMatrix*vec4(g.xy, g.z + .004, 1.);
  gl_Position = projectionMatrix*mv;
  gl_PointSize = max(1.5, uSize*(.62 + .75*seed.y*seed.y)/ -mv.z);
  // quartz, amber and a few dark grains, each with its own facet to the light
  vec3 c = mix(vec3(.66,.385,.185), vec3(1.05,.80,.52), seed.x);
  c = mix(c, vec3(.16,.105,.07), step(.93, seed.z));
  float lum = .34 + .62*pow(seed.w, 1.7) + .5*side;
  c *= max(.07, lum);
  c = mix(c, mix(vec3(1.,.42,.07), vec3(1.,.17,.43), uPass)*1.5, clamp(g.w*1.15, 0., .92));
  vCol = c;
}`
const frag = /* glsl */ `
varying vec3 vCol;
void main(){ vec2 q = gl_PointCoord-.5; if(dot(q,q) > .25) discard; gl_FragColor = vec4(vCol*(1.12 - .5*(q.x + q.y + .5)), 1.); }`
// the same grains once more, flat on the plate and pushed away from the light: their contact shadow
const shadeVert = MOVE + /* glsl */ `
void main(){ float side; vec4 g = grainAt(side);
  vec4 mv = modelViewMatrix*vec4(g.xy + vec2(.011,-.014)*(1. + g.z*9.), .001, 1.);
  gl_Position = projectionMatrix*mv; gl_PointSize = max(2., uSize*1.9/ -mv.z); }`
const shadeFrag = `uniform float uDisc; void main(){ vec2 q = gl_PointCoord-.5; float d = dot(q,q); if(d>.25) discard; gl_FragColor = vec4(0.,0.,0.,.30*uDisc*(1.-d*4.)); }`

const discVert = `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`
const discFrag = /* glsl */ `
varying vec2 vP; uniform float uDisc, uT, uPass, uTime, uSide; uniform vec2 uHit;
float h1(float n){ return fract(sin(n)*43758.5453); }
float n1(float x){ float i = floor(x), f = fract(x); return mix(h1(i), h1(i+1.), f*f*(3.-2.*f)); }
void main(){
  float r = length(vP), w = fwidth(r), a = atan(vP.y, vP.x);
  float body = smoothstep(1.+w, 1.-w, r);
  if(uSide > .5){ // the edge of the plate, seen below its face
    vec3 c = mix(vec3(.012,.010,.009), vec3(.16,.125,.10), pow(abs(cos(a+1.9)), 3.));
    gl_FragColor = vec4(c, body*uDisc); return; }
  // turned steel: fine lathe lines, two broad reflections that hold still while the figure turns
  float lathe = n1(r*420.)*.55 + n1(r*130.)*.45;
  float s1 = pow(abs(cos(a - .85)), 10.), s2 = pow(abs(cos(a + .75)), 26.);
  vec3 c = vec3(.0062,.0056,.0052)*(.7 + .6*lathe);
  c += vec3(.036,.031,.028)*s1*(.35 + .65*r)*(.55 + .75*lathe);
  c += vec3(.020,.0145,.014)*s2*r*(.5 + .8*lathe);
  // the screw that holds the plate
  float b = smoothstep(.034+w, .034-w, r), slot = smoothstep(.006+w, .006-w, abs(dot(vP, vec2(.6,.8))));
  c = mix(c, mix(vec3(.05,.044,.04)*(1.2 + 14.*(vP.y - vP.x)), vec3(.002), slot), b);
  float ring = exp(-pow((length(vP-uHit) - uT*1.62)/.035, 2.))*exp(-uT*1.3);
  c += mix(vec3(1.,.42,.07), vec3(1.,.17,.43), uPass)*ring*.14;
  float edge = smoothstep(.984-w, .990, r)*smoothstep(1.+w, .996, r);
  c += vec3(.30,.255,.22)*edge*(.12 + .88*pow(abs(cos(a-1.9)), 3.));
  gl_FragColor = vec4(c, body*uDisc);
}`

const post = /* glsl */ `
varying vec2 vUv; uniform sampler2D tMap; uniform float uLight, uTime;
float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
void main(){
  vec4 t = texture2D(tMap, vUv);
  vec3 c = pow(1.-exp(-t.rgb*1.5), vec3(.4545));
  vec3 ground = vec3(.0745,.0706,.0667);
  // the lift behind the plate, warm and very low
  ground += vec3(.026,.022,.021)*smoothstep(.75, .0, length((vUv-vec2(.62,.52))*vec2(1.25,1.)));
  vec3 o = mix(ground, c, clamp(t.a, 0., 1.)*uLight);
  gl_FragColor = vec4(o + (h(vUv*vec2(1733.,977.))-.5)*.008, 1.);
}`

export class SandScene {
  private r: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private cam = new THREE.PerspectiveCamera(32, 1, 0.1, 40)
  private group = new THREE.Group()
  private turn = new THREE.Group()
  private geo = new THREE.BufferGeometry()
  private pts: THREE.ShaderMaterial
  private shade: THREE.ShaderMaterial
  private disc: THREE.ShaderMaterial
  private side: THREE.ShaderMaterial
  private fin: THREE.ShaderMaterial
  private finScene = new THREE.Scene()
  private finCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private rt: THREE.WebGLRenderTarget
  private worker: Worker | null = null
  private waiting = new Map<number, { ask: GrainJob; done: (xy: Float32Array) => void }>()
  private job = 0
  private raf = 0
  private last = 0
  private from: Float32Array
  private to: Float32Array
  private seed: Float32Array
  private view: View
  private goal: View
  private spin = 0
  private mouse = [0, 0, 0, 0]
  private visible = true
  readonly count: number
  onFirstFrame?: () => void

  constructor(private canvas: HTMLCanvasElement, first: View, private still: boolean) {
    const small = Math.min(window.innerWidth, window.innerHeight) < 600
    this.count = small ? 46000 : 96000
    this.view = structuredClone(first); this.goal = structuredClone(first)
    this.r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' })
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false })
    const n = this.count
    this.from = new Float32Array(n * 3); this.to = new Float32Array(n * 3); this.seed = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) {
      // before the first ring the sand lies evenly
      const a = Math.random() * 6.28318, q = Math.sqrt(Math.random()) * 0.985
      this.from[i * 3] = this.to[i * 3] = q * Math.cos(a); this.from[i * 3 + 1] = this.to[i * 3 + 1] = q * Math.sin(a); this.from[i * 3 + 2] = this.to[i * 3 + 2] = Math.random() * 0.8 - 0.55
      for (let k = 0; k < 4; k++) this.seed[i * 4 + k] = Math.random()
    }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.from, 3))
    this.geo.setAttribute('to', new THREE.BufferAttribute(this.to, 3))
    this.geo.setAttribute('seed', new THREE.BufferAttribute(this.seed, 4))
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 3)
    const shared = { uT: { value: 9 }, uPass: { value: 1 }, uTime: { value: 0 }, uDisc: { value: 1 }, uHit: { value: new THREE.Vector2() }, uSize: { value: 5 }, uIdle: { value: still ? 0 : 1 }, uScan: { value: 0 } }
    const flat = { depthTest: false, depthWrite: false, transparent: true }
    this.pts = new THREE.ShaderMaterial({ ...flat, vertexShader: vert, fragmentShader: frag, uniforms: shared })
    this.shade = new THREE.ShaderMaterial({ ...flat, vertexShader: shadeVert, fragmentShader: shadeFrag, uniforms: shared })
    this.disc = new THREE.ShaderMaterial({ ...flat, vertexShader: discVert, fragmentShader: discFrag, uniforms: { ...shared, uSide: { value: 0 } } })
    this.side = new THREE.ShaderMaterial({ ...flat, vertexShader: discVert, fragmentShader: discFrag, uniforms: { ...shared, uSide: { value: 1 } } })
    const round = new THREE.CircleGeometry(1.01, 160)
    const under = new THREE.Mesh(round, this.side), plate = new THREE.Mesh(round, this.disc); under.position.z = -0.045
    const cast = new THREE.Points(this.geo, this.shade), sand = new THREE.Points(this.geo, this.pts)
    ;[under, plate, cast, sand].forEach((o, i) => { o.renderOrder = i; o.frustumCulled = false })
    // the plate and its reflections stand still, the sand turns on it
    this.turn.add(cast, sand); this.group.add(under, plate, this.turn); this.scene.add(this.group)
    this.fin = new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: post, depthTest: false,
      uniforms: { tMap: { value: this.rt.texture }, uLight: { value: 1 }, uTime: shared.uTime } })
    this.finScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fin))
    // some places that embed pages do not allow workers: the same function then runs here
    const alone = () => { this.worker?.terminate(); this.worker = null; for (const [id, w] of [...this.waiting]) { this.waiting.delete(id); w.done(grains(w.ask)) } }
    try {
      this.worker = new Worker(new URL('./grains.worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (e: MessageEvent<{ id: number; xy: Float32Array }>) => { const w = this.waiting.get(e.data.id); this.waiting.delete(e.data.id); w?.done(e.data.xy) }
      this.worker.onerror = alone
    } catch { alone() }
    this.resize()
    window.addEventListener('resize', this.resize)
    window.addEventListener('pointermove', this.move, { passive: true })
    document.addEventListener('visibilitychange', this.vis)
    this.raf = requestAnimationFrame(this.frame)
  }

  /** Rings the plate: a wave leaves `hit` and the sand settles into `shape`. */
  ring(shape: Shape, pass = true, hit: [number, number] = [0, 0]): Promise<void> {
    const id = ++this.job
    const go = (xy: Float32Array) => {
      if (id !== this.job) return
      this.bake()
      this.to.set(xy.subarray(0, this.count * 3))
      this.geo.attributes.to!.needsUpdate = true; this.geo.attributes.position!.needsUpdate = true
      const u = this.pts.uniforms
      u.uT!.value = this.still ? 9 : 0; u.uPass!.value = pass ? 1 : 0; u.uScan!.value = shape.kind === 'bits' && !this.still ? 1 : 0; u.uHit!.value.set(...hit)
    }
    if (shape.kind === 'points') { go(shape.xy); return Promise.resolve() }
    return new Promise((done) => {
      const ask: GrainJob = { id, kind: shape.kind, digest: shape.digest, count: this.count }, end = (xy: Float32Array) => { go(xy); done() }
      if (!this.worker) { end(grains(ask)); return }
      this.waiting.set(id, { ask, done: end }); this.worker.postMessage(ask)
    })
  }

  /** Where the grains are right now becomes the start of the next move, so a new ring can interrupt an old one. */
  private bake() {
    const t = this.pts.uniforms.uT!.value as number, h = this.pts.uniforms.uHit!.value as THREE.Vector2
    for (let i = 0; i < this.count; i++) {
      const x = this.from[i * 3]!, y = this.from[i * 3 + 1]!, sx = this.seed[i * 4]!, sy = this.seed[i * 4 + 1]!
      const p = Math.min(1, Math.max(0, (t - (Math.hypot(x - h.x, y - h.y) * 0.62 + sx * 0.12)) / (0.75 + sy * 0.9)))
      const e = 1 - Math.pow(1 - p, 3.2)
      this.from[i * 3] = x + (this.to[i * 3]! - x) * e
      this.from[i * 3 + 1] = y + (this.to[i * 3 + 1]! - y) * e
      this.from[i * 3 + 2]! += (this.to[i * 3 + 2]! - this.from[i * 3 + 2]!) * e
    }
  }

  setView(v: View, now = false) { this.goal = v; if (now || this.still) this.view = structuredClone(v) }

  /** Screen point to a place on the plate, or null when the click misses it. */
  hitAt(clientX: number, clientY: number): [number, number] | null {
    const b = this.canvas.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((clientX - b.left) / b.width) * 2 - 1, 1 - ((clientY - b.top) / b.height) * 2), this.cam)
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(this.group.getWorldQuaternion(new THREE.Quaternion()))
    const p = ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, this.group.getWorldPosition(new THREE.Vector3())), new THREE.Vector3())
    if (!p) return null
    this.turn.worldToLocal(p)
    return Math.hypot(p.x, p.y) <= 1 ? [p.x, p.y] : null
  }

  private resize = () => {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.r.setPixelRatio(dpr); this.r.setSize(w, h, false)
    this.rt.setSize(w * dpr, h * dpr)
    this.cam.aspect = w / h; this.cam.updateProjectionMatrix()
    this.pts.uniforms.uSize!.value = (h * dpr) / 118
  }
  private move = (e: PointerEvent) => { this.mouse[2] = (e.clientX / window.innerWidth) * 2 - 1; this.mouse[3] = (e.clientY / window.innerHeight) * 2 - 1 }
  private vis = () => { this.visible = !document.hidden }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame)
    if (!this.visible) { this.last = now; return }
    const dt = Math.min(0.05, (now - (this.last || now)) / 1000); this.last = now
    const u = this.pts.uniforms
    if (!this.still) { u.uTime!.value += dt; u.uT!.value = Math.min(9, u.uT!.value + dt) }
    const k = this.still ? 1 : 1 - Math.exp(-dt * 5.5), v = this.view, g = this.goal
    for (const key of ['cam', 'look', 'plate'] as const) for (let i = 0; i < 3; i++) v[key][i]! += (g[key][i]! - v[key][i]!) * k
    for (const key of ['tilt', 'scale', 'light', 'disc', 'spin'] as const) v[key] += (g[key] - v[key]) * k
    if (!this.still) { this.mouse[0]! += (this.mouse[2]! - this.mouse[0]!) * k * 0.4; this.mouse[1]! += (this.mouse[3]! - this.mouse[1]!) * k * 0.4 }
    this.spin = this.still ? 0 : v.spin > 0.01 ? this.spin + dt * 0.035 * v.spin : this.spin * (1 - k)
    this.cam.position.set(v.cam[0] + this.mouse[0]! * 0.1, v.cam[1] - this.mouse[1]! * 0.07, v.cam[2]); this.cam.lookAt(...v.look)
    this.group.position.set(0, 0, v.plate[2]); this.group.scale.setScalar(v.scale); this.group.rotation.set(-v.tilt, 0, 0)
    this.turn.rotation.z = this.spin
    // The plate is moved by shifting the lens, not by moving the plate, so it is never seen askew.
    const half = Math.tan((this.cam.fov * Math.PI) / 360) * v.cam[2]
    this.cam.updateProjectionMatrix()
    this.cam.projectionMatrix.elements[8] = -v.plate[0] / (half * this.cam.aspect); this.cam.projectionMatrix.elements[9] = -v.plate[1] / half
    this.cam.projectionMatrixInverse.copy(this.cam.projectionMatrix).invert()
    u.uDisc!.value = v.disc; this.fin.uniforms.uLight!.value = v.light
    this.r.setRenderTarget(this.rt); this.r.setClearColor(0, 0); this.r.clear(); this.r.render(this.scene, this.cam)
    this.r.setRenderTarget(null); this.r.render(this.finScene, this.finCam)
    if (this.onFirstFrame) { this.onFirstFrame(); this.onFirstFrame = undefined }
  }

  dispose() {
    cancelAnimationFrame(this.raf); this.worker?.terminate()
    window.removeEventListener('resize', this.resize); window.removeEventListener('pointermove', this.move); document.removeEventListener('visibilitychange', this.vis)
    this.geo.dispose(); this.pts.dispose(); this.shade.dispose(); this.disc.dispose(); this.side.dispose(); this.fin.dispose(); this.rt.dispose(); this.r.dispose()
  }
}

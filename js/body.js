// 3D 全人體全息模型：以程序方式生成皮膚、骨骼、器官、血管與血流粒子。
// 單位約等於公尺（男性身高約 1.75）。人體面向 +Z，人體的左側為 +X。
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { STATUS, ORGANS } from './catalog.js?v=dev';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const curve = (pts) => new THREE.CatmullRomCurve3(pts.map((p) => V(...p)));
const mirror = (pts) => pts.map(([x, y, z]) => [-x, y, z]);
// 標籤錨點與方向（避免互相重疊）：[x, y, z, 'L' | 'R']
const LABEL_AT = {
  brain: [0.06, 1.72, 0, 'R'], eyes: [-0.035, 1.66, 0.08, 'L'], nasopharynx: [-0.02, 1.6, 0.04, 'L'], headVessels: [0.035, 1.56, 0.02, 'R'],
  thyroid: [-0.02, 1.48, 0.04, 'L'], lungs: [-0.11, 1.34, 0, 'L'], heart: [0.05, 1.27, 0.05, 'R'], coronary: [0.05, 1.205, 0.07, 'R'],
  stomach: [0.09, 1.14, 0.04, 'R'], spleen: [0.13, 1.08, -0.03, 'R'], pancreas: [0.06, 1.02, 0.0, 'R'], liver: [-0.1, 1.14, 0.03, 'L'],
  gallbladder: [-0.065, 1.07, 0.08, 'L'], kidneys: [-0.07, 1.0, -0.05, 'L'], colon: [-0.09, 0.93, 0.04, 'L'], bladder: [0.03, 0.83, 0.05, 'R'],
  prostate: [0.02, 0.76, 0.04, 'R'], uterus: [0.03, 0.77, 0.02, 'R'], breast: [-0.1, 1.27, 0.08, 'L'], spine: [0, 0.88, -0.06, 'L'],
  bones: [0.11, 0.6, 0, 'R'], vessels: [0.1, 0.42, 0.03, 'R'], blood: [-0.1, 0.3, 0.0, 'L'], body: [-0.16, 0.72, 0, 'L'],
};

const statusColor = (s) => new THREE.Color((STATUS[s] || STATUS.unknown).color);

// 半徑可變的管狀幾何（用於胃、大腸、胰臟、血管）
function varTube(c, seg, radial, rFn) {
  const g = new THREE.TubeGeometry(c, seg, 1, radial, false);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i <= seg; i++) {
    const center = c.getPointAt(i / seg);
    const r = rFn(i / seg);
    for (let j = 0; j <= radial; j++) {
      const idx = i * (radial + 1) + j;
      v.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(r).add(center);
      pos.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  return g;
}

function ellipsoid(rx, ry, rz, w = 32, h = 24) {
  const g = new THREE.SphereGeometry(1, w, h);
  g.scale(rx, ry, rz);
  return g;
}

// 兩點之間的錐形圓柱（四肢、骨頭）
function limb(a, b, r1, r2, radial = 20) {
  const A = V(...a), B = V(...b);
  const len = A.distanceTo(B);
  const g = new THREE.CylinderGeometry(r2, r1, len, radial, 6, true);
  g.translate(0, len / 2, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), B.clone().sub(A).normalize());
  g.applyQuaternion(q);
  g.translate(A.x, A.y, A.z);
  return g;
}

function displace(g, amp, freq) {
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.sin(v.x * freq) * Math.sin(v.y * freq * 1.3) * Math.sin(v.z * freq * 0.9);
    v.multiplyScalar(1 + n * amp);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

const skinVert = /* glsl */`
  varying vec3 vN; varying vec3 vView; varying float vY;
  void main(){
    vec4 wp = modelMatrix * vec4(position,1.0);
    vY = wp.y;
    vec4 mv = viewMatrix * wp;
    vView = mv.xyz;
    vN = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }`;
const skinFrag = /* glsl */`
  uniform vec3 uColor; uniform vec3 uScanColor; uniform float uTime; uniform float uScanY; uniform float uOpacity;
  varying vec3 vN; varying vec3 vView; varying float vY;
  void main(){
    float fres = pow(1.0 - abs(dot(normalize(-vView), normalize(vN))), 2.4);
    float stripes = smoothstep(0.86, 1.0, sin(vY * 240.0 - uTime * 1.5) * 0.5 + 0.5) * 0.10;
    float scan = exp(-pow((vY - uScanY) * 28.0, 2.0));
    vec3 col = uColor * (fres * 0.9 + stripes) + uScanColor * scan * 0.7;
    float a = clamp(fres * 0.6 + stripes + scan * 0.3 + 0.01, 0.0, 1.0) * uOpacity;
    gl_FragColor = vec4(col, a);
  }`;

const floorFrag = /* glsl */`
  uniform float uTime; varying vec2 vUv;
  void main(){
    vec2 p = vUv - 0.5; float r = length(p) * 2.0;
    float rings = smoothstep(0.03, 0.0, abs(fract(r * 8.0 - uTime * 0.15) - 0.5) - 0.46);
    vec2 g = abs(fract(p * 40.0) - 0.5);
    float grid = smoothstep(0.48, 0.5, max(g.x, g.y)) * 0.35;
    float ang = atan(p.y, p.x);
    float sweep = pow(max(0.0, cos(ang - uTime * 0.8)), 24.0) * (1.0 - r);
    float fade = smoothstep(1.0, 0.2, r);
    vec3 col = vec3(0.13, 0.85, 1.0) * (rings * 0.5 + grid + sweep * 0.8);
    gl_FragColor = vec4(col, (rings * 0.4 + grid + sweep * 0.7) * fade);
  }`;

export class BodyScene {
  constructor(container, { onSelect, onHover } = {}) {
    this.container = container;
    this.onSelect = onSelect;
    this.onHover = onHover;
    this.sex = 'M';
    this.statuses = {};
    this.pickables = [];
    this.organGroups = {};
    this.labels = {};
    this.flows = [];
    this.clock = new THREE.Clock();
    this.pulseRate = 72;
    this.layers = { skin: true, skeleton: true, organs: true, vessels: true, flow: true, labels: true };
    this.autoRotate = true;
    this._initRenderer();
    this._initEnvironment();
    this.build('M');
    this._bindEvents();
    this._animate = this._animate.bind(this);
    requestAnimationFrame(this._animate);
  }

  _initRenderer() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(0x02060d, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(w, h);
    this.labelRenderer.domElement.className = 'label-layer';
    this.container.appendChild(this.labelRenderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x02060d, 0.12);
    this.camera = new THREE.PerspectiveCamera(38, w / h, 0.01, 100);
    this.camera.position.set(0.9, 1.35, 3.1);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 1.0, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.25;
    this.controls.maxDistance = 7;
    this.controls.maxPolarAngle = Math.PI * 0.92;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.6, 0.5, 0.2);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  _initEnvironment() {
    const s = this.scene;
    s.add(new THREE.AmbientLight(0x4466aa, 0.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(2, 3, 3);
    s.add(key);
    const rim = new THREE.PointLight(0x22ccff, 3, 6);
    rim.position.set(-1.5, 1.6, -1.5);
    s.add(rim);
    const warm = new THREE.PointLight(0xff3377, 1.5, 5);
    warm.position.set(1.5, 0.6, -1);
    s.add(warm);

    // 地面雷達
    this.floorMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: floorFrag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    s.add(floor);

    // 旋轉環
    this.rings = new THREE.Group();
    const ringMat = (c, o) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    [[0.42, 0.44, 0x22e0ff, 0.6, 0], [0.5, 0.505, 0x22e0ff, 0.35, 1], [0.58, 0.6, 0x7a5cff, 0.4, 2]].forEach(([a, b, c, o, i]) => {
      const g = new THREE.RingGeometry(a, b, 96, 1, 0, i === 1 ? Math.PI * 2 : Math.PI * 1.4);
      const m = new THREE.Mesh(g, ringMat(c, o));
      m.rotation.x = -Math.PI / 2;
      m.position.y = 0.005 + i * 0.002;
      m.userData.speed = (i % 2 ? -1 : 1) * (0.25 + i * 0.15);
      this.rings.add(m);
    });
    s.add(this.rings);

    // 光柱
    const beamGeo = new THREE.CylinderGeometry(0.42, 0.42, 2.1, 64, 1, true);
    beamGeo.translate(0, 1.05, 0);
    const beamMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform float uTime; varying vec2 vUv; void main(){ float a = pow(1.0 - vUv.y, 4.0) * 0.07; a += smoothstep(0.995,1.0,sin(vUv.x*80.0+uTime)*0.5+0.5)*0.05*(1.0-vUv.y); gl_FragColor = vec4(0.1,0.8,1.0,a); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.beamMat = beamMat;
    s.add(new THREE.Mesh(beamGeo, beamMat));

    // 漂浮粒子
    const n = 600;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 0.5 + Math.random() * 2.2, a = Math.random() * Math.PI * 2;
      pos.set([Math.cos(a) * r, Math.random() * 2.6, Math.sin(a) * r], i * 3);
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.dust = new THREE.Points(dg, new THREE.PointsMaterial({ color: 0x5fd8ff, size: 0.008, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false }));
    s.add(this.dust);

    // 掃描環
    this.scanRing = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.0025, 8, 128), new THREE.MeshBasicMaterial({ color: 0x66f0ff, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending }));
    this.scanRing.rotation.x = Math.PI / 2;
    s.add(this.scanRing);
  }

  // ───────────────────────── 建構人體 ─────────────────────────
  build(sex) {
    this.sex = sex === 'F' ? 'F' : 'M';
    if (this.root) {
      this.scene.remove(this.root);
      this.root.traverse((o) => { o.geometry?.dispose(); if (o.material && !o.material._shared) o.material.dispose?.(); if (o.element) o.element.remove(); });
    }
    this.pickables = [];
    this.organGroups = {};
    this.labels = {};
    this.flows = [];
    this.root = new THREE.Group();
    this.skinGroup = new THREE.Group();
    this.skeletonGroup = new THREE.Group();
    this.organGroup = new THREE.Group();
    this.vesselGroup = new THREE.Group();
    this.flowGroup = new THREE.Group();
    this.labelGroup = new THREE.Group();
    this.root.add(this.skinGroup, this.skeletonGroup, this.organGroup, this.vesselGroup, this.flowGroup, this.labelGroup);
    const F = this.sex === 'F';
    this.root.scale.setScalar(F ? 0.94 : 1);
    this.scene.add(this.root);

    this._buildSkin(F);
    this._buildSkeleton(F);
    this._buildOrgans(F);
    this._buildVessels(F);
    this.applyStatuses(this.statuses);
    this._applyLayers();
  }

  _skinMaterial() {
    if (!this.skinMat) {
      this.skinMat = new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(0x2fb8ff) }, uScanColor: { value: new THREE.Color(0x9ff6ff) }, uTime: { value: 0 }, uScanY: { value: 1 }, uOpacity: { value: 1 } },
        vertexShader: skinVert, fragmentShader: skinFrag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      this.skinMat._shared = true;
    }
    return this.skinMat;
  }

  _joints(F) {
    const sh = F ? 0.175 : 0.2;
    const hip = F ? 0.1 : 0.09;
    return {
      sh, hip,
      shoulder: [sh, 1.42, -0.01], elbow: [sh + 0.06, 1.13, -0.02], wrist: [sh + 0.09, 0.87, 0.03], hand: [sh + 0.1, 0.79, 0.04],
      hipJ: [hip, 0.88, 0], knee: [hip + 0.005, 0.49, 0.01], ankle: [hip + 0.005, 0.08, -0.015], foot: [hip + 0.01, 0.03, 0.05],
    };
  }

  _buildSkin(F) {
    const mat = this._skinMaterial();
    const add = (g) => { const m = new THREE.Mesh(g, mat); m.userData.organ = 'body'; m.userData.skin = true; this.skinGroup.add(m); return m; };
    const J = this._joints(F);
    // 軀幹：旋轉體，再壓扁深度
    const prof = F
      ? [[0.001, 0.8], [0.12, 0.81], [0.175, 0.87], [0.18, 0.93], [0.15, 1.0], [0.125, 1.06], [0.135, 1.14], [0.155, 1.24], [0.16, 1.32], [0.175, 1.39], [0.16, 1.44], [0.08, 1.48], [0.05, 1.5]]
      : [[0.001, 0.8], [0.13, 0.81], [0.165, 0.87], [0.17, 0.93], [0.155, 1.0], [0.145, 1.07], [0.155, 1.15], [0.175, 1.25], [0.185, 1.33], [0.2, 1.4], [0.18, 1.45], [0.085, 1.48], [0.055, 1.5]];
    const torso = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 64);
    torso.scale(1, 1, 0.62);
    add(torso);
    // 頸、頭
    add(limb([0, 1.47, -0.005], [0, 1.57, 0.0], 0.052, 0.048));
    const head = ellipsoid(0.075, 0.1, 0.092, 48, 36);
    head.translate(0, 1.645, 0.005);
    add(head);
    const jaw = ellipsoid(0.06, 0.045, 0.07);
    jaw.translate(0, 1.585, 0.025);
    add(jaw);
    const nose = new THREE.ConeGeometry(0.012, 0.03, 12);
    nose.rotateX(Math.PI * 0.6);
    nose.translate(0, 1.635, 0.098);
    add(nose);
    if (F) {
      for (const s of [1, -1]) { const b = ellipsoid(0.058, 0.055, 0.05); b.translate(s * 0.075, 1.27, 0.075); add(b); }
    }
    for (const s of [1, -1]) {
      const m = (p) => [p[0] * s, p[1], p[2]];
      const sph = (p, r) => { const g = new THREE.SphereGeometry(r, 20, 14); g.translate(...m(p)); add(g); };
      // 手臂
      add(limb(m(J.shoulder), m(J.elbow), F ? 0.045 : 0.052, F ? 0.036 : 0.041));
      add(limb(m(J.elbow), m(J.wrist), F ? 0.036 : 0.041, F ? 0.026 : 0.03));
      sph(J.shoulder, F ? 0.05 : 0.057);
      sph(J.elbow, F ? 0.036 : 0.041);
      const hand = ellipsoid(0.026, 0.06, 0.018);
      hand.translate(...m(J.hand));
      add(hand);
      // 腿
      add(limb(m(J.hipJ), m(J.knee), F ? 0.088 : 0.085, 0.052));
      add(limb(m(J.knee), m(J.ankle), 0.052, 0.032));
      sph(J.knee, 0.052);
      const foot = ellipsoid(0.04, 0.03, 0.105);
      foot.translate(...m(J.foot));
      add(foot);
    }
  }

  _boneMat() {
    return new THREE.MeshStandardMaterial({ color: 0xbfe9ff, emissive: 0x3aa6ff, emissiveIntensity: 0.25, roughness: 0.5, transparent: true, opacity: 0.32, depthWrite: false });
  }

  _buildSkeleton(F) {
    const mat = this._boneMat();
    this.boneMat = mat;
    const add = (g) => { const m = new THREE.Mesh(g, mat); m.userData.organ = 'bones'; this.skeletonGroup.add(m); this.pickables.push(m); return m; };
    const J = this._joints(F);
    // 頭骨（線框）
    const skull = new THREE.Mesh(ellipsoid(0.068, 0.085, 0.085, 20, 14), new THREE.MeshBasicMaterial({ color: 0x7fd4ff, wireframe: true, transparent: true, opacity: 0.18 }));
    skull.position.set(0, 1.655, 0.0);
    skull.userData.organ = 'bones';
    this.skeletonGroup.add(skull);
    const mand = new THREE.TorusGeometry(0.045, 0.007, 8, 24, Math.PI);
    mand.rotateX(Math.PI / 2);
    mand.rotateY(Math.PI);
    mand.scale(1, 1, 1.3);
    mand.translate(0, 1.565, 0.03);
    add(mand);
    // 肋骨
    for (let i = 0; i < 10; i++) {
      const y0 = 1.41 - i * 0.031;
      const a = 0.075 + 0.055 * Math.sin(Math.PI * (i + 2) / 13);
      const c = 0.07 + 0.012 * Math.sin(Math.PI * (i + 1) / 11);
      for (const s of [1, -1]) {
        const pts = [];
        const end = i < 7 ? 1.25 : 0.7;
        for (let k = 0; k <= 16; k++) {
          const phi = -Math.PI / 2 + (k / 16) * (Math.PI / 2 + end);
          pts.push(V(s * a * Math.cos(phi), y0 - 0.05 * (k / 16), c * Math.sin(phi) + 0.005));
        }
        add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.0045, 6));
      }
    }
    const stern = new THREE.BoxGeometry(0.022, 0.15, 0.01);
    stern.translate(0, 1.31, 0.078);
    add(stern);
    for (const s of [1, -1]) {
      add(new THREE.TubeGeometry(curve([[s * 0.015, 1.43, 0.07], [s * 0.09, 1.445, 0.06], [s * (J.sh - 0.02), 1.45, 0.0]]), 16, 0.006, 6));
      // 肩胛骨
      const scap = new THREE.CircleGeometry(0.055, 3);
      scap.rotateZ(-Math.PI / 2 + s * 0.1);
      scap.translate(s * (J.sh - 0.08), 1.36, -0.085);
      add(scap);
    }
    // 骨盆
    for (const s of [1, -1]) {
      const wing = new THREE.TorusGeometry(0.07, 0.012, 8, 24, Math.PI * 1.1);
      wing.rotateY(s * 0.9);
      wing.rotateZ(Math.PI * 0.05 * s);
      wing.translate(s * 0.075, 0.9, -0.01);
      add(wing);
    }
    const pubis = new THREE.TorusGeometry(0.06, 0.01, 8, 24, Math.PI);
    pubis.rotateX(Math.PI * 0.6);
    pubis.translate(0, 0.83, 0.02);
    add(pubis);
    // 四肢骨
    for (const s of [1, -1]) {
      const m = (p) => [p[0] * s, p[1], p[2]];
      add(limb(m(J.shoulder), m(J.elbow), 0.011, 0.009));
      add(limb(m(J.elbow), m(J.wrist), 0.008, 0.007));
      add(limb([s * (J.elbow[0] + 0.01), J.elbow[1], J.elbow[2] + 0.01], m([J.wrist[0] - 0.012, J.wrist[1], J.wrist[2]]), 0.006, 0.006));
      add(limb(m([J.hipJ[0] + 0.02, J.hipJ[1] + 0.01, J.hipJ[2]]), m(J.knee), 0.015, 0.012));
      add(limb(m(J.knee), m(J.ankle), 0.012, 0.009));
      add(limb(m([J.knee[0] + 0.02, J.knee[1] - 0.03, J.knee[2] - 0.01]), m([J.ankle[0] + 0.02, J.ankle[1] + 0.02, J.ankle[2]]), 0.006, 0.006));
      const fh = new THREE.SphereGeometry(0.02, 12, 10);
      fh.translate(s * (J.hipJ[0] - 0.01), J.hipJ[1] + 0.015, J.hipJ[2]);
      add(fh);
      const pat = ellipsoid(0.018, 0.022, 0.008);
      pat.translate(s * J.knee[0], J.knee[1], 0.055);
      add(pat);
      const footB = ellipsoid(0.03, 0.015, 0.09);
      footB.translate(...m(J.foot));
      add(footB);
      const handB = ellipsoid(0.02, 0.05, 0.01);
      handB.translate(...m(J.hand));
      add(handB);
    }
    // 脊椎（獨立器官）
    const spine = new THREE.Group();
    spine.userData.organ = 'spine';
    const spinePath = curve([[0, 0.84, -0.04], [0, 0.95, -0.065], [0, 1.05, -0.055], [0, 1.2, -0.075], [0, 1.35, -0.07], [0, 1.47, -0.045], [0, 1.58, -0.03]]);
    this.spineCurve = spinePath;
    const N = 24;
    for (let i = 0; i < N; i++) {
      const t = 0.08 + (i / (N - 1)) * 0.9;
      const p = spinePath.getPointAt(t);
      const size = 0.022 - (i / N) * 0.01;
      const vb = new THREE.CylinderGeometry(size, size, 0.016, 14);
      const tan = spinePath.getTangentAt(t);
      vb.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), tan));
      vb.translate(p.x, p.y, p.z);
      const proc = new THREE.ConeGeometry(0.006, 0.03, 6);
      proc.rotateX(-Math.PI / 2 - 0.4);
      proc.translate(p.x, p.y - 0.005, p.z - size - 0.012);
      for (const g of [vb, proc]) spine.add(new THREE.Mesh(g, null));
    }
    const sac = new THREE.ConeGeometry(0.04, 0.09, 4);
    sac.rotateX(Math.PI + 0.3);
    sac.translate(0, 0.85, -0.045);
    spine.add(new THREE.Mesh(sac, null));
    this._registerOrgan('spine', spine, this.skeletonGroup, { opacity: 0.85 });
  }

  _organMaterial(opacity = 0.88) {
    return new THREE.MeshStandardMaterial({ color: 0x5c7a99, emissive: 0x5c7a99, emissiveIntensity: 0.35, roughness: 0.35, metalness: 0.15, transparent: true, opacity, depthWrite: opacity > 0.7 });
  }

  // 把一個 Group 註冊成可點選的器官，統一材質並加上線框
  _registerOrgan(id, group, parent = this.organGroup, { opacity = 0.88, wire = true } = {}) {
    if (!ORGANS[id]) return;
    const mat = this._organMaterial(opacity);
    const wireMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false });
    const meshes = [];
    group.traverse((o) => { if (o.isMesh) meshes.push(o); });
    for (const m of meshes) {
      m.material = mat;
      m.userData.organ = id;
      this.pickables.push(m);
      if (wire) {
        const w = new THREE.Mesh(m.geometry, wireMat);
        w.position.copy(m.position); w.rotation.copy(m.rotation); w.scale.copy(m.scale).multiplyScalar(1.01);
        w.userData.organ = id;
        m.parent.add(w);
      }
    }
    group.userData.organ = id;
    group.userData.mat = mat;
    group.userData.wireMat = wireMat;
    parent.add(group);
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.organGroups[id] = { group, mat, wireMat, center, size };
    this._makeLabel(id, center);
    return group;
  }

  _buildOrgans(F) {
    const G = () => new THREE.Group();
    const mesh = (g, pos, rot) => { const m = new THREE.Mesh(g); if (pos) m.position.set(...pos); if (rot) m.rotation.set(...rot); return m; };

    // 腦
    const brain = G();
    for (const s of [1, -1]) brain.add(mesh(displace(ellipsoid(0.034, 0.048, 0.072, 48, 36), 0.06, 160), [s * 0.036, 1.67, 0.0]));
    brain.add(mesh(displace(ellipsoid(0.04, 0.022, 0.03), 0.05, 220), [0, 1.615, -0.045]));
    brain.add(mesh(limb([0, 1.62, -0.02], [0, 1.57, -0.025], 0.01, 0.008), null));
    this._registerOrgan('brain', brain);

    const eyes = G();
    for (const s of [1, -1]) eyes.add(mesh(new THREE.SphereGeometry(0.012, 20, 16), [s * 0.03, 1.648, 0.078]));
    this._registerOrgan('eyes', eyes);

    const naso = G();
    naso.add(mesh(ellipsoid(0.014, 0.01, 0.016), [0, 1.605, 0.04]));
    this._registerOrgan('nasopharynx', naso, this.organGroup, { opacity: 0.7 });

    const thyroid = G();
    for (const s of [1, -1]) thyroid.add(mesh(ellipsoid(0.011, 0.022, 0.009), [s * 0.016, 1.475, 0.04], [0, 0, s * 0.2]));
    thyroid.add(mesh(ellipsoid(0.014, 0.005, 0.005), [0, 1.468, 0.047]));
    this._registerOrgan('thyroid', thyroid);

    // 肺
    const lungs = G();
    for (const s of [1, -1]) {
      const g = ellipsoid(0.068, 0.125, 0.072, 40, 32);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { // 內側壓平、底部凹
        let x = p.getX(i), y = p.getY(i);
        if (x * s < -0.02) x = s * (-0.02 + (x * s + 0.02) * 0.35);
        if (y < -0.08) y = -0.08 + (y + 0.08) * 0.4;
        p.setXY(i, x, y);
      }
      g.computeVertexNormals();
      lungs.add(mesh(g, [s * 0.078, 1.28, -0.005]));
    }
    lungs.add(mesh(limb([0, 1.47, 0.01], [0, 1.36, 0.0], 0.008, 0.008)));
    for (const s of [1, -1]) lungs.add(mesh(limb([0, 1.36, 0.0], [s * 0.04, 1.32, -0.005], 0.007, 0.005)));
    this._registerOrgan('lungs', lungs, this.organGroup, { opacity: 0.5 });

    // 心臟
    const heart = G();
    const hg = ellipsoid(0.048, 0.06, 0.045, 40, 32);
    const hp = hg.attributes.position;
    for (let i = 0; i < hp.count; i++) { const y = hp.getY(i); if (y < 0) { const k = 1 + y / 0.06 * 0.45; hp.setX(i, hp.getX(i) * k); hp.setZ(i, hp.getZ(i) * k); } }
    hg.computeVertexNormals();
    const hm = mesh(hg, [0, 0, 0], [0.2, 0, 0.55]);
    heart.add(hm);
    const atr = mesh(ellipsoid(0.03, 0.025, 0.03), [-0.015, 0.035, -0.012]);
    heart.add(atr);
    heart.position.set(0.022, 1.225, 0.035);
    this.heartGroup = heart;
    this._registerOrgan('heart', heart);

    // 冠狀動脈（貼著心臟表面的管線）
    const cor = G();
    const surf = (u, v) => { // 在心臟橢球表面取點
      const p = V(Math.cos(u) * Math.cos(v) * 0.05, Math.sin(v) * 0.062, Math.sin(u) * Math.cos(v) * 0.047);
      p.applyEuler(new THREE.Euler(0.2, 0, 0.55));
      return p.add(V(0.022, 1.225, 0.035));
    };
    const corPaths = [
      Array.from({ length: 10 }, (_, i) => surf(1.2 - i * 0.05, 0.75 - i * 0.17)), // LAD
      Array.from({ length: 10 }, (_, i) => surf(1.6 + i * 0.22, 0.65 - i * 0.04)), // LCX
      Array.from({ length: 10 }, (_, i) => surf(0.9 - i * 0.25, 0.6 - i * 0.05)), // RCA
    ];
    this.corCurves = corPaths.map((pts) => new THREE.CatmullRomCurve3(pts));
    for (const c of this.corCurves) cor.add(mesh(varTube(c, 40, 8, (t) => 0.0032 * (1 - t * 0.5))));
    this._registerOrgan('coronary', cor, this.organGroup, { wire: false });

    // 肝
    const liver = G();
    const lg = ellipsoid(0.115, 0.065, 0.08, 48, 32);
    const lp = lg.attributes.position;
    for (let i = 0; i < lp.count; i++) { const x = lp.getX(i); const k = 1 - Math.max(0, x / 0.115) * 0.55; lp.setY(i, lp.getY(i) * k); lp.setZ(i, lp.getZ(i) * (0.75 + 0.25 * k)); }
    lg.computeVertexNormals();
    liver.add(mesh(lg, [-0.045, 1.115, 0.025], [0, 0, 0.18]));
    this._registerOrgan('liver', liver);

    const gb = G();
    gb.add(mesh(ellipsoid(0.012, 0.026, 0.012), [-0.06, 1.06, 0.085], [0.5, 0, 0.3]));
    gb.add(mesh(varTube(curve([[-0.06, 1.085, 0.07], [-0.045, 1.08, 0.05], [-0.03, 1.06, 0.03]]), 20, 6, () => 0.003)));
    this._registerOrgan('gallbladder', gb, this.organGroup, { wire: false });

    // 食道 + 胃 + 十二指腸
    const st = G();
    const esoph = curve([[0, 1.48, -0.02], [0.0, 1.35, -0.03], [0.01, 1.22, -0.02], [0.03, 1.16, 0.0]]);
    st.add(mesh(varTube(esoph, 40, 10, () => 0.008)));
    const stomach = curve([[0.03, 1.16, 0.0], [0.07, 1.15, 0.025], [0.095, 1.11, 0.04], [0.085, 1.06, 0.055], [0.05, 1.035, 0.065], [0.015, 1.04, 0.06], [-0.015, 1.05, 0.045]]);
    st.add(mesh(varTube(stomach, 60, 20, (t) => 0.012 + 0.03 * Math.sin(Math.PI * Math.min(1, t * 1.3)) * (1 - t * 0.5))));
    const duo = curve([[-0.015, 1.05, 0.045], [-0.03, 1.045, 0.03], [-0.035, 1.02, 0.02], [-0.02, 0.995, 0.015], [0.01, 1.0, 0.01]]);
    st.add(mesh(varTube(duo, 40, 10, () => 0.009)));
    this._registerOrgan('stomach', st);

    const pan = G();
    pan.add(mesh(varTube(curve([[-0.025, 1.025, 0.01], [0.02, 1.04, -0.005], [0.07, 1.055, -0.02], [0.105, 1.075, -0.03]]), 40, 12, (t) => 0.014 - t * 0.007)));
    this._registerOrgan('pancreas', pan);

    const spleen = G();
    spleen.add(mesh(ellipsoid(0.022, 0.045, 0.032), [0.12, 1.11, -0.035], [0.3, 0.4, -0.3]));
    this._registerOrgan('spleen', spleen);

    const kid = G();
    for (const s of [1, -1]) {
      const g = ellipsoid(0.024, 0.045, 0.02);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i) * s; if (x < 0) { const y = p.getY(i); p.setX(i, p.getX(i) * (1 - 0.6 * Math.exp(-(y * y) / 0.0004))); } }
      g.computeVertexNormals();
      kid.add(mesh(g, [s * 0.065, s > 0 ? 1.03 : 1.01, -0.055], [0, 0, s * 0.15]));
      kid.add(mesh(varTube(curve([[s * 0.05, s > 0 ? 1.02 : 1.0, -0.045], [s * 0.045, 0.92, -0.03], [s * 0.03, 0.82, 0.02]]), 30, 6, () => 0.0028)));
    }
    this._registerOrgan('kidneys', kid);

    // 大腸
    const col = G();
    const colonPath = curve([[0.0, 0.79, -0.02], [0.005, 0.83, 0.0], [0.04, 0.86, 0.04], [0.085, 0.88, 0.035], [0.095, 0.95, 0.03], [0.09, 1.0, 0.035],
      [0.05, 0.985, 0.06], [0.0, 0.97, 0.07], [-0.05, 0.985, 0.06], [-0.09, 1.0, 0.04], [-0.095, 0.94, 0.035], [-0.085, 0.885, 0.04]]);
    this.colonCurve = colonPath;
    col.add(mesh(varTube(colonPath, 160, 16, (t) => 0.019 * (0.85 + 0.15 * Math.abs(Math.sin(t * 90))) * (t < 0.12 ? 0.75 : 1))));
    const cecum = new THREE.SphereGeometry(0.022, 16, 12);
    cecum.translate(-0.085, 0.875, 0.04);
    col.add(mesh(cecum));
    this._registerOrgan('colon', col);

    // 小腸（裝飾、不可點選）
    const si = [];
    for (let i = 0; i <= 140; i++) {
      const t = i / 140;
      const a = t * Math.PI * 14;
      si.push(V(Math.cos(a) * (0.055 - 0.02 * Math.sin(t * 9)), 0.96 - t * 0.09 + Math.sin(a * 0.5) * 0.008, 0.045 + Math.sin(a) * 0.02));
    }
    const siMesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(si), 400, 0.007, 6), new THREE.MeshStandardMaterial({ color: 0xff9fb0, emissive: 0xff4d6d, emissiveIntensity: 0.12, transparent: true, opacity: 0.22, depthWrite: false }));
    this.organGroup.add(siMesh);

    const blad = G();
    blad.add(mesh(ellipsoid(0.03, 0.026, 0.028), [0, 0.81, 0.05]));
    this._registerOrgan('bladder', blad, this.organGroup, { opacity: 0.7 });

    if (F) {
      const ut = G();
      const ug = ellipsoid(0.022, 0.032, 0.018);
      ug.translate(0, 0.845, 0.015);
      ut.add(mesh(ug));
      for (const s of [1, -1]) {
        ut.add(mesh(new THREE.SphereGeometry(0.01, 16, 12), [s * 0.05, 0.85, 0.01]));
        ut.add(mesh(varTube(curve([[s * 0.018, 0.87, 0.015], [s * 0.035, 0.875, 0.012], [s * 0.05, 0.862, 0.01]]), 16, 6, () => 0.0028)));
      }
      this._registerOrgan('uterus', ut);
      const br = G();
      for (const s of [1, -1]) {
        br.add(mesh(ellipsoid(0.045, 0.042, 0.035), [s * 0.075, 1.265, 0.065]));
      }
      this._registerOrgan('breast', br, this.organGroup, { opacity: 0.45 });
    } else {
      const pr = G();
      pr.add(mesh(new THREE.SphereGeometry(0.015, 20, 16), [0, 0.775, 0.03]));
      for (const s of [1, -1]) pr.add(mesh(ellipsoid(0.012, 0.017, 0.012), [s * 0.016, 0.72, 0.06]));
      this._registerOrgan('prostate', pr);
    }

    // 全身（體位）標籤錨點：放在腰際
    this.organGroups.body = { group: this.skinGroup, center: V(0, 1.05, 0), size: V(0.5, 1.8, 0.3), mat: null };
    // 骨骼 / 骨密度：錨點放在髖部
    this.organGroups.bones = { group: this.skeletonGroup, center: V(0.11, 0.86, 0), size: V(0.4, 0.5, 0.3), mat: this.boneMat };
    for (const id of ['body', 'bones']) this._makeLabel(id, this.organGroups[id].center);
  }

  _makeLabel(id, center) {
    const at = LABEL_AT[id];
    if (at) center = V(at[0], at[1], at[2]);
    const right = at ? at[3] === 'R' : center.x >= 0;
    const el = document.createElement('div');
    el.className = 'organ-tag ' + (right ? 'right' : 'left');
    el.innerHTML = `<span class="dot"></span><span class="txt">${ORGANS[id].name}</span>`;
    el.addEventListener('click', (e) => { e.stopPropagation(); this.onSelect?.(id); });
    const label = new CSS2DObject(el);
    label.position.copy(center);
    label.center.set(right ? 0 : 1, 0.5);
    this.labelGroup.add(label);
    this.labels[id] = label;
  }

  _buildVessels(F) {
    const J = this._joints(F);
    const arteries = [];
    const aorta = curve([[0.02, 1.25, 0.03], [0.005, 1.31, 0.02], [0.02, 1.34, -0.01], [0.03, 1.31, -0.05], [0.02, 1.2, -0.05], [0.01, 1.05, -0.035], [0.0, 0.92, -0.02]]);
    arteries.push({ c: aorta, r: 0.009, organ: 'vessels' });
    for (const s of [1, -1]) {
      const m = (pts) => (s > 0 ? pts : mirror(pts));
      arteries.push({ c: curve(m([[0.0, 0.92, -0.02], [0.04, 0.87, 0.0], [0.08, 0.8, 0.025], [0.095, 0.6, 0.035], [0.1, 0.49, -0.01], [0.1, 0.3, -0.01], [0.105, 0.09, 0.0], [0.11, 0.04, 0.08]])), r: 0.006, organ: 'vessels' });
      arteries.push({ c: curve(m([[0.012, 1.335, 0.0], [0.08, 1.4, 0.0], [J.sh - 0.02, 1.4, 0.0], [J.elbow[0], J.elbow[1], J.elbow[2] + 0.02], [J.wrist[0], J.wrist[1], J.wrist[2] + 0.01], [J.hand[0], J.hand[1] - 0.03, J.hand[2]]])), r: 0.0045, organ: 'vessels' });
      // 頸動脈 → 腦
      arteries.push({ c: curve(m([[0.008, 1.335, 0.005], [0.025, 1.43, 0.025], [0.03, 1.52, 0.02], [0.03, 1.58, 0.005], [0.02, 1.61, 0.0], [0.04, 1.66, 0.02], [0.03, 1.7, 0.04]])), r: 0.004, organ: 'headVessels' });
      arteries.push({ c: curve(m([[0.02, 1.61, 0.0], [0.045, 1.64, -0.03], [0.04, 1.69, -0.05]])), r: 0.0025, organ: 'headVessels' });
      // 腎動脈
      arteries.push({ c: curve(m([[0.012, 1.02, -0.04], [0.035, 1.02, -0.05], [0.05, 1.02, -0.055]])), r: 0.003, organ: 'vessels' });
    }
    // 基底動脈 + Willis 環
    arteries.push({ c: curve([[0, 1.55, -0.02], [0, 1.585, -0.01], [0, 1.605, 0.0]]), r: 0.003, organ: 'headVessels' });
    const willis = [];
    for (let i = 0; i <= 24; i++) { const a = (i / 24) * Math.PI * 2; willis.push(V(Math.cos(a) * 0.018, 1.608, Math.sin(a) * 0.016 + 0.005)); }
    arteries.push({ c: new THREE.CatmullRomCurve3(willis, true), r: 0.0022, organ: 'headVessels' });

    const vessels = new THREE.Group();
    const head = new THREE.Group();
    for (const a of arteries) {
      const m = new THREE.Mesh(varTube(a.c, 80, 8, () => a.r));
      (a.organ === 'headVessels' ? head : vessels).add(m);
    }
    // 靜脈（藍色、裝飾）
    const veinMat = new THREE.MeshStandardMaterial({ color: 0x3a6dff, emissive: 0x2244ff, emissiveIntensity: 0.4, transparent: true, opacity: 0.45, depthWrite: false });
    const veins = [curve([[-0.02, 1.25, 0.02], [-0.025, 1.35, 0.0], [-0.02, 1.15, -0.04], [-0.015, 0.92, -0.01]])];
    for (const s of [1, -1]) veins.push(curve((s > 0 ? (p) => p : mirror)([[0.015, 0.92, -0.01], [0.06, 0.82, 0.03], [0.085, 0.5, 0.0], [0.09, 0.1, -0.02]])));
    for (const v of veins) this.vesselGroup.add(new THREE.Mesh(varTube(v, 60, 8, () => 0.006), veinMat));

    this._registerOrgan('vessels', vessels, this.vesselGroup, { wire: false });
    this._registerOrgan('headVessels', head, this.vesselGroup, { wire: false });

    // 血流粒子（同時代表「血液」）
    const flowCurves = arteries.filter((a) => a.r >= 0.004).map((a) => a.c).concat(this.corCurves || []);
    const per = 40;
    const n = flowCurves.length * per;
    const pos = new Float32Array(n * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.flowMat = new THREE.PointsMaterial({ color: 0xff4d6d, size: 0.011, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, map: this._dotTexture() });
    const pts = new THREE.Points(g, this.flowMat);
    pts.userData.organ = 'blood';
    this.flowGroup.add(pts);
    this.flowData = { curves: flowCurves, per, offsets: Array.from({ length: n }, () => Math.random()), geo: g };
    this.organGroups.blood = { group: this.flowGroup, center: V(-0.12, 1.32, 0.05), size: V(0.4, 1.4, 0.3), mat: null };
    this._makeLabel('blood', this.organGroups.blood.center);
  }

  _dotTexture() {
    if (this._dot) return this._dot;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.35, 'rgba(255,255,255,0.7)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = gr;
    x.fillRect(0, 0, 64, 64);
    this._dot = new THREE.CanvasTexture(c);
    return this._dot;
  }

  // ───────────────────────── 狀態 / 互動 ─────────────────────────
  applyStatuses(statuses = {}) {
    this.statuses = statuses;
    for (const [id, o] of Object.entries(this.organGroups)) {
      const st = statuses[id] || 'unknown';
      const c = statusColor(st);
      if (o.mat) {
        o.mat.color.copy(c).lerp(new THREE.Color(0xffffff), id === 'bones' || id === 'spine' ? 0.35 : 0.15);
        o.mat.emissive.copy(c);
        o.mat.userData.base = st === 'unknown' ? 0.15 : st === 'normal' ? 0.35 : 0.6;
        o.mat.userData.pulse = st === 'abnormal' ? 1 : st === 'watch' ? 0.5 : 0;
      }
      if (o.wireMat) o.wireMat.color.copy(c);
      const lbl = this.labels[id];
      if (lbl) {
        lbl.element.dataset.status = st;
        lbl.element.style.setProperty('--c', (STATUS[st] || STATUS.unknown).color);
      }
    }
    if (this.flowMat) this.flowMat.color.copy(statusColor(statuses.blood || 'normal'));
    this._updateLabelVisibility();
  }

  _updateLabelVisibility() {
    for (const [id, l] of Object.entries(this.labels)) {
      const st = this.statuses[id] || 'unknown';
      const show = this.layers.labels && (this.showAllLabels || st === 'watch' || st === 'abnormal' || id === this.selected);
      l.visible = show;
      l.element.style.display = show ? '' : 'none';
    }
  }

  setShowAllLabels(v) { this.showAllLabels = v; this._updateLabelVisibility(); }

  setLayer(name, visible) {
    this.layers[name] = visible;
    this._applyLayers();
  }

  _applyLayers() {
    if (!this.skinGroup) return;
    this.skinGroup.visible = this.layers.skin;
    this.skeletonGroup.visible = this.layers.skeleton;
    this.organGroup.visible = this.layers.organs;
    this.vesselGroup.visible = this.layers.vessels;
    this.flowGroup.visible = this.layers.flow;
    this._updateLabelVisibility();
  }

  setPulse(bpm) { if (bpm > 30 && bpm < 200) this.pulseRate = bpm; }

  select(id, { fly = true } = {}) {
    this.selected = id;
    for (const [oid, o] of Object.entries(this.organGroups)) {
      if (!o.mat) continue;
      o.mat.opacity = !id || oid === id ? (o.mat.userData.baseOpacity ??= o.mat.opacity) : Math.min(0.25, o.mat.userData.baseOpacity ?? o.mat.opacity);
    }
    for (const [lid, l] of Object.entries(this.labels)) l.element.classList.toggle('active', lid === id);
    this._updateLabelVisibility();
    if (fly) {
      if (!id) this.flyTo(V(0, 1.0, 0), V(0.9, 1.35, 3.1));
      else {
        const o = this.organGroups[id];
        if (!o) return;
        const c = o.center.clone().multiplyScalar(this.root.scale.x);
        const r = Math.max(o.size.x, o.size.y, o.size.z) * this.root.scale.x;
        const dist = THREE.MathUtils.clamp(r * 3.2, 0.35, 3.2);
        const dir = this.camera.position.clone().sub(this.controls.target).normalize();
        dir.y = THREE.MathUtils.clamp(dir.y, -0.2, 0.45);
        if (dir.z < 0.2 && id !== 'spine' && id !== 'kidneys') dir.z = 0.6;
        dir.normalize();
        this.flyTo(c, c.clone().add(dir.multiplyScalar(dist)));
      }
    }
  }

  flyTo(target, position, ms = 1100) {
    this.autoRotatePaused = true;
    const t0 = performance.now();
    const fromT = this.controls.target.clone();
    const fromP = this.camera.position.clone();
    this.tween = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.controls.target.lerpVectors(fromT, target, e);
      this.camera.position.lerpVectors(fromP, position, e);
      if (k >= 1) this.tween = null;
    };
  }

  resetView() { this.select(null); this.autoRotatePaused = false; }

  setView(name) {
    const T = V(0, 1.0, 0);
    const views = { front: V(0, 1.2, 3.2), back: V(0, 1.2, -3.2), left: V(3.2, 1.2, 0), right: V(-3.2, 1.2, 0), top: V(0.01, 4.2, 0.4) };
    if (views[name]) this.flyTo(T, views[name]);
  }

  // DICOM 切面投影到人體
  setSlice(canvas, { region = 'chest', orientation = 'axial', widthM = 0.35, heightM = 0.35, offset = 0 } = {}) {
    if (!canvas) {
      if (this.slice) { this.root.remove(this.slice); this.slice.geometry.dispose(); this.slice.material.map?.dispose(); this.slice.material.dispose(); this.slice = null; }
      return;
    }
    const Y = { head: 1.65, neck: 1.5, chest: 1.27, abdomen: 1.05, pelvis: 0.86, spine: 1.2, whole: 1.0 }[region] ?? 1.2;
    if (!this.slice) {
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      this.slice = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      this.root.add(this.slice);
    }
    const s = this.slice;
    s.material.map.image = canvas;
    s.material.map.needsUpdate = true;
    s.scale.set(widthM, heightM, 1);
    s.rotation.set(0, 0, 0);
    s.position.set(0, Y, 0);
    if (orientation === 'axial') { s.rotation.x = Math.PI / 2; s.position.y = Y + offset; }
    else if (orientation === 'sagittal') { s.rotation.y = Math.PI / 2; s.position.x = offset; }
    else { s.position.z = offset; }
  }

  screenshot() {
    this.composer.render();
    return this.renderer.domElement.toDataURL('image/png');
  }

  _bindEvents() {
    this.ray = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    const el = this.renderer.domElement;
    const pick = (e) => {
      const r = el.getBoundingClientRect();
      this.mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.ray.setFromCamera(this.mouse, this.camera);
      const vis = this.pickables.filter((m) => { let o = m; while (o) { if (!o.visible) return false; o = o.parent; } return true; });
      const hit = this.ray.intersectObjects(vis, false)[0];
      if (hit) return hit.object.userData.organ;
      if (this.layers.skin && this.ray.intersectObjects(this.skinGroup.children, false)[0]) return 'body';
      return null;
    };
    let down = null;
    el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; this.autoRotatePaused = true; clearTimeout(this._resume); });
    el.addEventListener('pointerup', (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) {
        const id = pick(e);
        this.onSelect?.(id);
      }
      down = null;
      this._resume = setTimeout(() => { if (!this.selected) this.autoRotatePaused = false; }, 6000);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      const id = pick(e);
      if (id !== this.hovered) {
        this.hovered = id;
        el.style.cursor = id ? 'pointer' : 'grab';
        this.onHover?.(id, e);
        for (const [oid, o] of Object.entries(this.organGroups)) if (o.wireMat) o.wireMat.opacity = oid === id ? 0.35 : 0.07;
      } else if (id) this.onHover?.(id, e);
    });
    el.addEventListener('pointerleave', () => { this.hovered = null; this.onHover?.(null); });
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(this.container);
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.labelRenderer.setSize(w, h);
  }

  _animate(now) {
    requestAnimationFrame(this._animate);
    const t = this.clock.getElapsedTime();
    if (this.tween) this.tween(now);
    if (this.autoRotate && !this.autoRotatePaused && !this.tween) {
      const p = this.camera.position.clone().sub(this.controls.target);
      p.applyAxisAngle(V(0, 1, 0), 0.0016);
      this.camera.position.copy(this.controls.target).add(p);
    }
    this.controls.update();

    const scanY = 0.05 + (Math.sin(t * 0.45) * 0.5 + 0.5) * 1.75;
    if (this.skinMat) { this.skinMat.uniforms.uTime.value = t; this.skinMat.uniforms.uScanY.value = scanY * (this.root?.scale.y || 1); }
    this.scanRing.position.y = scanY * (this.root?.scale.y || 1);
    this.scanRing.material.opacity = this.layers.skin ? 0.7 : 0.25;
    this.floorMat.uniforms.uTime.value = t;
    this.beamMat.uniforms.uTime.value = t;
    for (const r of this.rings.children) r.rotation.z += r.userData.speed * 0.01;
    this.dust.rotation.y = t * 0.02;

    // 心跳
    const beat = (t * this.pulseRate / 60) % 1;
    const b = beat < 0.12 ? Math.sin(beat / 0.12 * Math.PI) : beat > 0.2 && beat < 0.3 ? Math.sin((beat - 0.2) / 0.1 * Math.PI) * 0.5 : 0;
    if (this.heartGroup) this.heartGroup.scale.setScalar(1 + b * 0.07);

    // 器官呼吸光
    for (const [id, o] of Object.entries(this.organGroups)) {
      if (!o.mat?.userData) continue;
      const base = o.mat.userData.base ?? 0.3;
      const pulse = o.mat.userData.pulse ?? 0;
      const hl = id === this.hovered || id === this.selected ? 0.5 : 0;
      o.mat.emissiveIntensity = base + hl + pulse * (Math.sin(t * (pulse > 0.8 ? 5 : 3)) * 0.5 + 0.5) * 0.7;
    }

    // 血流
    if (this.flowData && this.flowGroup.visible) {
      const { curves, per, offsets, geo } = this.flowData;
      const arr = geo.attributes.position.array;
      const speed = 0.12 * this.pulseRate / 72;
      const v = new THREE.Vector3();
      for (let ci = 0; ci < curves.length; ci++) {
        for (let k = 0; k < per; k++) {
          const i = ci * per + k;
          const u = (offsets[i] + t * speed * (1 + b * 0.8)) % 1;
          curves[ci].getPointAt(u, v);
          arr[i * 3] = v.x; arr[i * 3 + 1] = v.y; arr[i * 3 + 2] = v.z;
        }
      }
      geo.attributes.position.needsUpdate = true;
    }

    this.composer.render();
    this.labelRenderer.render(this.scene, this.camera);
  }
}

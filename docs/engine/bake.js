// bake.js — paint the projection into a UV layout, on the GPU.
//
// Direct projection replaces the model's UVs. Baking keeps a layout: the mesh is
// rasterised in UV space, each texel takes the painting through whatever projection was
// chosen, and the result is one ordinary texture. That is what makes triplanar blending
// (impossible as plain UVs) and mixing with the original surface possible.
//
// The lightmap lessons apply: islands are dilated so mipmaps never pull in the black
// between them, and the sampler stays flipY = false.
import * as THREE from 'three';

// position.xy is the place on the sheet; proj and the triplanar set are unplaced UVs
const VERT = /* glsl */`
  attribute vec2 proj;
  uniform mat3 place;
#ifdef TRI
  attribute vec2 pX; attribute vec2 pY; attribute vec2 pZ; attribute vec3 tw;
  varying vec2 vX; varying vec2 vY; varying vec2 vZ; varying vec3 vW;
#endif
#ifdef ORIG
  attribute vec2 ouv; attribute vec4 ocol;
  uniform mat3 origUv;
  varying vec2 vO; varying vec4 vC;
#endif
  varying vec2 vP;
  void main() {
    vP = (place * vec3(proj, 1.0)).xy;
#ifdef TRI
    vX = (place * vec3(pX, 1.0)).xy; vY = (place * vec3(pY, 1.0)).xy; vZ = (place * vec3(pZ, 1.0)).xy; vW = tw;
#endif
#ifdef ORIG
    vO = (origUv * vec3(ouv, 1.0)).xy; vC = ocol;
#endif
    gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0);
  }`;

const FRAG = /* glsl */`
  uniform sampler2D art;
  varying vec2 vP;
#ifdef TRI
  varying vec2 vX; varying vec2 vY; varying vec2 vZ; varying vec3 vW;
#endif
#ifdef ORIG
  uniform sampler2D orig;
  uniform vec4 origColor;
  uniform float mixAmt;
  uniform float cut;
  varying vec2 vO; varying vec4 vC;
#endif
  vec3 toSRGB(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }
  void main() {
#ifdef TRI
    vec3 w = vW / max(vW.x + vW.y + vW.z, 1e-5);
    vec4 a = texture2D(art, vX) * w.x + texture2D(art, vY) * w.y + texture2D(art, vZ) * w.z;
#else
    vec4 a = texture2D(art, vP);
#endif
    vec3 c = toSRGB(a.rgb);
    float solid = step(0.5, a.a);
#ifdef ORIG
    vec4 o = origColor * vC;
  #ifdef ORIG_MAP
    o *= texture2D(orig, vO);
  #endif
    // mixed the way a paint program does it, on the numbers the eye sees: in linear light a
    // fifth of white is enough to turn a dark painting to milk
    vec3 os = toSRGB(o.rgb);
  #if BLEND == 1
    vec3 b = min(os * 1.25, 1.0) * c; // lifted, or a stain on a dark original goes to black
  #elif BLEND == 2
    vec3 b = mix(2.0 * os * c, 1.0 - 2.0 * (1.0 - os) * (1.0 - c), step(0.5, os));
  #else
    vec3 b = c;
  #endif
    c = mix(os, b, mixAmt);
    solid *= step(cut, o.a); // a leaf card keeps its leaf shape
#endif
    // alpha carries coverage AND the cut-out: covered texels are 1 or 0.6, empty ones 0,
    // so dilation can tell them apart and the cut-out survives it
    gl_FragColor = vec4(c, mix(0.6, 1.0, solid));
  }`;

const QUAD_VERT = /* glsl */`
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DILATE = /* glsl */`
  uniform sampler2D src; uniform vec2 texel; varying vec2 vUv;
  void main() {
    vec4 c = texture2D(src, vUv);
    if (c.a > 0.0) { gl_FragColor = c; return; }
    vec4 sum = vec4(0.0); float k = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 s = texture2D(src, vUv + vec2(float(x), float(y)) * texel);
      if (s.a > 0.0) { sum += s; k += 1.0; }
    }
    gl_FragColor = k > 0.0 ? sum / k : vec4(0.0);
  }`;

const BLEND = { replace: 0, multiply: 1, overlay: 2 };

// One Baker per renderer. Programs and render targets are kept between bakes: building
// them again for each of a model's two hundred parts cost more than the painting did.
export class Baker {
  constructor(renderer) {
    this.renderer = renderer;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.scene = new THREE.Scene();
    this.mats = new Map();
    this.targets = new Map();
    this.dil = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT, fragmentShader: DILATE, depthTest: false, depthWrite: false,
      uniforms: { src: { value: null }, texel: { value: new THREE.Vector2() } },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.dil);
    this.quad.frustumCulled = false;
    this.count = new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0); }',
      fragmentShader: 'void main() { gl_FragColor = vec4(0.125); }',
      side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
    });
  }

  pair(size) {
    if (!this.targets.has(size)) {
      const make = () => new THREE.WebGLRenderTarget(size, size, {
        type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
        depthBuffer: false, generateMipmaps: false,
      });
      this.targets.set(size, [make(), make()]);
    }
    return this.targets.get(size);
  }

  // big sheets are not worth holding on to between wraps
  trim(max = 1024) {
    for (const [size, pair] of this.targets) if (size > max) { pair.forEach(t => t.dispose()); this.targets.delete(size); }
  }

  material(defines) {
    const key = JSON.stringify(defines);
    if (!this.mats.has(key)) this.mats.set(key, new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, defines, side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        art: { value: null }, place: { value: new THREE.Matrix3() }, orig: { value: null }, origUv: { value: new THREE.Matrix3() },
        origColor: { value: new THREE.Vector4(1, 1, 1, 1) }, mixAmt: { value: 1 }, cut: { value: 0 },
      },
    }));
    return this.mats.get(key);
  }

  isolated(fn) {
    const r = this.renderer, prev = r.getRenderTarget(), color = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    const auto = r.autoClear, shadows = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false; r.autoClear = true; r.setClearColor(0x000000, 0);
    try { return fn(r); }
    finally { r.setRenderTarget(prev); r.setClearColor(color, alpha); r.autoClear = auto; r.shadowMap.autoUpdate = shadows; }
  }

  draw(geo, mat) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.renderer.render(this.scene, this.cam);
    this.scene.remove(mesh);
  }

  // The fraction of a layout covered by more than one triangle: mirrored halves and
  // stacked islands, which can only hold one picture between them.
  overlap(geo) {
    const C = 256, [rt] = this.pair(C), px = new Uint8Array(C * C * 4);
    this.isolated(r => {
      r.setRenderTarget(rt);
      this.draw(geo, this.count);
      r.readRenderTargetPixels(rt, 0, 0, C, C, px);
    });
    let covered = 0, twice = 0;
    for (let i = 0; i < px.length; i += 4) { if (px[i] > 8) covered++; if (px[i] > 48) twice++; }
    return covered ? twice / covered : 0;
  }

  // geo: position (place on the sheet), proj, and optionally pX/pY/pZ/tw and ouv/ocol.
  // opts: { size, art, place, triplanar, orig: { map, color, opacity, cut } | null, blend, mix, alpha }
  bake(geo, opts) {
    const { size, orig } = opts, defines = {};
    if (opts.triplanar) defines.TRI = '';
    if (orig) { defines.ORIG = ''; defines.BLEND = BLEND[opts.blend] ?? 0; if (orig.map) defines.ORIG_MAP = ''; }
    const mat = this.material(defines), u = mat.uniforms;
    u.art.value = opts.art; u.place.value.copy(opts.place);
    if (orig) {
      u.orig.value = orig.map; u.mixAmt.value = opts.mix; u.cut.value = orig.cut || 0;
      u.origColor.value.set(orig.color.r, orig.color.g, orig.color.b, orig.opacity);
      if (orig.map) { orig.map.updateMatrix(); u.origUv.value.copy(orig.map.matrix); } else u.origUv.value.identity();
    }
    const px = new Uint8ClampedArray(size * size * 4);
    this.isolated(r => {
      let [a, b] = this.pair(size);
      r.setRenderTarget(a);
      this.draw(geo, mat);
      // enough passes to bridge mip levels down to about 1/64 of the sheet
      this.dil.uniforms.texel.value.set(1 / size, 1 / size);
      for (let i = Math.max(4, Math.round(size / 128)); i > 0; i--) {
        this.dil.uniforms.src.value = a.texture;
        r.setRenderTarget(b);
        this.scene.add(this.quad); r.render(this.scene, this.cam); this.scene.remove(this.quad);
        [a, b] = [b, a];
      }
      r.readRenderTargetPixels(a, 0, 0, size, size, new Uint8Array(px.buffer));
    });
    u.art.value = u.orig.value = null;

    // readback row 0 is v = 0, which in glTF is the top of the image: no flip
    for (let i = 3; i < px.length; i += 4) px[i] = opts.alpha && px[i] > 0 && px[i] < 204 ? 0 : 255;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    canvas.getContext('2d').putImageData(new ImageData(px, size, size), 0, 0);
    return canvas;
  }
}

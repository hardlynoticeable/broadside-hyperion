/**
 * BROADSIDE HYPERION — HDR Post-Processing & Multi-Mip Dual-Kawase Bloom
 *
 * Pure Three.js post-processing pipeline for WebGL:
 * 1. Renders the main 3D scene into a HalfFloat HDR render target (with WebGL2 MSAA when available).
 * 2. Extracts HDR highlights with a 4-tap Karis-weighted anti-firefly downsample + soft-knee threshold.
 * 3. Runs a 5-mip Dual-Kawase downsample pyramid and 4-pass 3x3 tent upsample with skip-level blend.
 * 4. Composites HDR scene + bloom, applies Three.js 0.187 Stephen Hill ACESFilmic tone mapping
 *    and piecewise linear-to-sRGB encoding directly to the default framebuffer.
 *
 * Zero DOM access, zero external dependencies, strict GLSL ES 1.00 shaders.
 */

import * as THREE from 'three';

export const BLOOM_MIP_COUNT = 5;

export const DEFAULT_BLOOM_CONFIG = Object.freeze({
  threshold: 0.85,
  softKnee: 0.35,
  strength: 0.42,
  radius: 1.0,
});

export const POSTFX_FULLSCREEN_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const POSTFX_EXTRACT_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uTexelSize;
uniform float uThreshold;
uniform float uSoftKnee;
varying vec2 vUv;

void main() {
  vec2 halfTexel = uTexelSize * 0.5;
  vec3 c0 = max(vec3(0.0), texture2D(tDiffuse, vUv + vec2(-halfTexel.x, -halfTexel.y)).rgb);
  vec3 c1 = max(vec3(0.0), texture2D(tDiffuse, vUv + vec2( halfTexel.x, -halfTexel.y)).rgb);
  vec3 c2 = max(vec3(0.0), texture2D(tDiffuse, vUv + vec2(-halfTexel.x,  halfTexel.y)).rgb);
  vec3 c3 = max(vec3(0.0), texture2D(tDiffuse, vUv + vec2( halfTexel.x,  halfTexel.y)).rgb);

  float l0 = max(c0.r, max(c0.g, c0.b));
  float l1 = max(c1.r, max(c1.g, c1.b));
  float l2 = max(c2.r, max(c2.g, c2.b));
  float l3 = max(c3.r, max(c3.g, c3.b));

  float w0 = 1.0 / (1.0 + l0);
  float w1 = 1.0 / (1.0 + l1);
  float w2 = 1.0 / (1.0 + l2);
  float w3 = 1.0 / (1.0 + l3);
  float wSum = w0 + w1 + w2 + w3;

  vec3 col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(wSum, 0.00001);
  float br = max(col.r, max(col.g, col.b));
  float knee = uThreshold * uSoftKnee + 0.00001;
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee);
  float contrib = max(soft, br - uThreshold) / max(br, 0.00001);

  gl_FragColor = vec4(col * contrib, 1.0);
}
`;

export const POSTFX_DOWNSAMPLE_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D tDiffuse;
uniform vec2 uTexelSize;
varying vec2 vUv;

void main() {
  vec2 o = uTexelSize;
  vec3 c = texture2D(tDiffuse, vUv).rgb * 4.0;
  c += texture2D(tDiffuse, vUv + vec2(-o.x, -o.y)).rgb;
  c += texture2D(tDiffuse, vUv + vec2( o.x, -o.y)).rgb;
  c += texture2D(tDiffuse, vUv + vec2(-o.x,  o.y)).rgb;
  c += texture2D(tDiffuse, vUv + vec2( o.x,  o.y)).rgb;
  gl_FragColor = vec4(max(vec3(0.0), c * 0.125), 1.0);
}
`;

export const POSTFX_UPSAMPLE_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tSource;
uniform vec2 uTexelSize;
uniform float uRadius;
varying vec2 vUv;

void main() {
  vec2 o = uTexelSize * uRadius;
  vec3 a = texture2D(tDiffuse, vUv + vec2(-o.x,  o.y)).rgb;
  vec3 b = texture2D(tDiffuse, vUv + vec2( 0.0,  o.y)).rgb;
  vec3 c = texture2D(tDiffuse, vUv + vec2( o.x,  o.y)).rgb;
  vec3 d = texture2D(tDiffuse, vUv + vec2(-o.x,  0.0)).rgb;
  vec3 e = texture2D(tDiffuse, vUv).rgb;
  vec3 f = texture2D(tDiffuse, vUv + vec2( o.x,  0.0)).rgb;
  vec3 g = texture2D(tDiffuse, vUv + vec2(-o.x, -o.y)).rgb;
  vec3 h = texture2D(tDiffuse, vUv + vec2( 0.0, -o.y)).rgb;
  vec3 i = texture2D(tDiffuse, vUv + vec2( o.x, -o.y)).rgb;

  vec3 upsample = (e * 4.0 + (b + d + f + h) * 2.0 + (a + c + g + i)) * 0.0625;
  vec3 src = texture2D(tSource, vUv).rgb;
  gl_FragColor = vec4(max(vec3(0.0), src + upsample), 1.0);
}
`;

export const POSTFX_COMPOSITE_FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tBloom;
uniform float uBloomStrength;
uniform float uExposure;
varying vec2 vUv;

vec3 rrtAndOdtFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}

vec3 acesFilmicToneMapping(vec3 color, float exposure) {
  mat3 acesInputMat = mat3(
    vec3(0.59719, 0.07600, 0.02840),
    vec3(0.35458, 0.90834, 0.13383),
    vec3(0.04823, 0.01566, 0.83777)
  );
  mat3 acesOutputMat = mat3(
    vec3( 1.60475, -0.10208, -0.00327),
    vec3(-0.53108,  1.10813, -0.07276),
    vec3(-0.07367, -0.00605,  1.07602)
  );
  color *= exposure / 0.6;
  color = acesInputMat * color;
  color = rrtAndOdtFit(color);
  color = acesOutputMat * color;
  return clamp(color, 0.0, 1.0);
}

vec3 linearToSRGB(vec3 c) {
  vec3 cl = max(c, vec3(0.0));
  vec3 hi = pow(max(cl, vec3(0.0031308)), vec3(0.41666)) * 1.055 - vec3(0.055);
  vec3 lo = cl * 12.92;
  return mix(hi, lo, vec3(lessThanEqual(cl, vec3(0.0031308))));
}

void main() {
  vec3 hdr = max(vec3(0.0), texture2D(tDiffuse, vUv).rgb);
  vec3 bloom = max(vec3(0.0), texture2D(tBloom, vUv).rgb);
  vec3 combined = hdr + bloom * uBloomStrength;
  vec3 mapped = acesFilmicToneMapping(combined, uExposure);
  vec3 srgb = linearToSRGB(mapped);
  gl_FragColor = vec4(srgb, 1.0);
}
`;

export class PostFx {
  /**
   * Returns true if the renderer exposes the framebuffer/render-target APIs and
   * floating-point color buffer extension required for HDR HalfFloat bloom.
   * @param {object} renderer
   * @returns {boolean}
   */
  static isSupported(renderer) {
    if (
      !renderer
      || typeof renderer.render !== 'function'
      || typeof renderer.setRenderTarget !== 'function'
      || typeof renderer.getRenderTarget !== 'function'
      || typeof renderer.getDrawingBufferSize !== 'function'
      || typeof renderer.clear !== 'function'
      || typeof renderer.clearDepth !== 'function'
    ) {
      return false;
    }
    if (renderer.extensions) {
      const hasFloat = Boolean(renderer.extensions.has?.('EXT_color_buffer_float'));
      const hasHalfFloat = Boolean(renderer.extensions.has?.('EXT_color_buffer_half_float'));
      if (!hasFloat && !hasHalfFloat) {
        return false;
      }
    }
    return true;
  }

  /**
   * @param {{ threshold?: number, softKnee?: number, strength?: number, radius?: number }} [options={}]
   */
  constructor({
    threshold = DEFAULT_BLOOM_CONFIG.threshold,
    softKnee = DEFAULT_BLOOM_CONFIG.softKnee,
    strength = DEFAULT_BLOOM_CONFIG.strength,
    radius = DEFAULT_BLOOM_CONFIG.radius,
  } = {}) {
    this.threshold = threshold;
    this.softKnee = softKnee;
    this.strength = strength;
    this.radius = radius;

    this._disposed = false;
    this._width = 0;
    this._height = 0;
    this._hdrSceneRT = null;
    this._downRTs = [];
    this._upRTs = [];

    this._quadGeo = new THREE.PlaneGeometry(2, 2);
    this._orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._sizeVec = new THREE.Vector2();

    this._extractMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uThreshold: { value: this.threshold },
        uSoftKnee: { value: this.softKnee },
      },
      vertexShader: POSTFX_FULLSCREEN_VERTEX_SHADER,
      fragmentShader: POSTFX_EXTRACT_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._downMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: POSTFX_FULLSCREEN_VERTEX_SHADER,
      fragmentShader: POSTFX_DOWNSAMPLE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._upMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tSource: { value: null },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uRadius: { value: this.radius },
      },
      vertexShader: POSTFX_FULLSCREEN_VERTEX_SHADER,
      fragmentShader: POSTFX_UPSAMPLE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tBloom: { value: null },
        uBloomStrength: { value: this.strength },
        uExposure: { value: 1.2 },
      },
      vertexShader: POSTFX_FULLSCREEN_VERTEX_SHADER,
      fragmentShader: POSTFX_COMPOSITE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this._quadMesh = new THREE.Mesh(this._quadGeo, this._extractMat);
    this._quadMesh.frustumCulled = false;
    this._quadScene = new THREE.Scene();
    this._quadScene.add(this._quadMesh);
  }

  /**
   * Allocates or resizes the HDR scene target and 5-level bloom mip chain.
   * @param {object} renderer
   * @param {number} w Drawing buffer width in pixels
   * @param {number} h Drawing buffer height in pixels
   */
  _ensureTargets(renderer, w, h) {
    if (this._hdrSceneRT && this._width === w && this._height === h) {
      return;
    }
    this.invalidate();

    const isWebGL2 = Boolean(renderer?.capabilities?.isWebGL2);
    const maxSamples = Number(renderer?.capabilities?.maxSamples) || 0;
    const desiredSamples = isWebGL2 && maxSamples > 0 ? Math.min(4, maxSamples) : 0;

    const hdrOpts = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
      colorSpace: THREE.LinearSRGBColorSpace,
      samples: desiredSamples,
    };

    try {
      this._hdrSceneRT = new THREE.WebGLRenderTarget(w, h, hdrOpts);
    } catch {
      this._hdrSceneRT = new THREE.WebGLRenderTarget(w, h, { ...hdrOpts, samples: 0 });
    }
    this._hdrSceneRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this._hdrSceneRT.texture.generateMipmaps = false;

    const mipOpts = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
      colorSpace: THREE.LinearSRGBColorSpace,
    };

    let mw = w;
    let mh = h;
    for (let i = 0; i < BLOOM_MIP_COUNT; i++) {
      mw = Math.max(1, mw >> 1);
      mh = Math.max(1, mh >> 1);
      const rt = new THREE.WebGLRenderTarget(mw, mh, mipOpts);
      rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
      rt.texture.generateMipmaps = false;
      this._downRTs.push(rt);
    }

    for (let i = 0; i < BLOOM_MIP_COUNT - 1; i++) {
      const match = this._downRTs[i];
      const rt = new THREE.WebGLRenderTarget(match.width, match.height, mipOpts);
      rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
      rt.texture.generateMipmaps = false;
      this._upRTs.push(rt);
    }

    this._width = w;
    this._height = h;
  }

  /**
   * Executes the HDR scene pass, Dual-Kawase bloom chain, and ACES sRGB composite pass.
   * @param {{ renderer: object, renderSceneFn: Function, exposure?: number, strength?: number }} params
   * @returns {boolean} True if rendered, false if skipped due to invalid dimensions or disposed state
   */
  render({ renderer, renderSceneFn, exposure = 1.2, strength = this.strength } = {}) {
    if (this._disposed || !renderer || typeof renderSceneFn !== 'function') {
      return false;
    }

    renderer.getDrawingBufferSize(this._sizeVec);
    const w = Math.floor(this._sizeVec.x);
    const h = Math.floor(this._sizeVec.y);
    if (!(w >= 1 && h >= 1)) {
      return false;
    }

    this._ensureTargets(renderer, w, h);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    try {
      renderer.setScissorTest?.(false);
      renderer.setRenderTarget(this._hdrSceneRT);
      renderSceneFn();

      renderer.autoClear = false;

      // 1. Karis-weighted highlight extraction (full-res HDR -> downRTs[0])
      this._quadMesh.material = this._extractMat;
      this._extractMat.uniforms.tDiffuse.value = this._hdrSceneRT.texture;
      this._extractMat.uniforms.uTexelSize.value.set(1 / w, 1 / h);
      this._extractMat.uniforms.uThreshold.value = this.threshold;
      this._extractMat.uniforms.uSoftKnee.value = this.softKnee;
      renderer.setRenderTarget(this._downRTs[0]);
      renderer.render(this._quadScene, this._orthoCam);

      // 2. 4 Dual-Kawase downsample passes (downRTs[0] -> ... -> downRTs[4])
      this._quadMesh.material = this._downMat;
      for (let i = 0; i < BLOOM_MIP_COUNT - 1; i++) {
        const src = this._downRTs[i];
        const dst = this._downRTs[i + 1];
        this._downMat.uniforms.tDiffuse.value = src.texture;
        this._downMat.uniforms.uTexelSize.value.set(1 / src.width, 1 / src.height);
        renderer.setRenderTarget(dst);
        renderer.render(this._quadScene, this._orthoCam);
      }

      // 3. 4 3x3 tent upsample + skip-level blend passes (downRTs[4] -> upRTs[3] -> ... -> upRTs[0])
      this._quadMesh.material = this._upMat;
      for (let i = BLOOM_MIP_COUNT - 2; i >= 0; i--) {
        const srcLow = i === BLOOM_MIP_COUNT - 2 ? this._downRTs[i + 1] : this._upRTs[i + 1];
        const srcSkip = this._downRTs[i];
        const dst = this._upRTs[i];
        this._upMat.uniforms.tDiffuse.value = srcLow.texture;
        this._upMat.uniforms.tSource.value = srcSkip.texture;
        this._upMat.uniforms.uTexelSize.value.set(1 / srcLow.width, 1 / srcLow.height);
        this._upMat.uniforms.uRadius.value = this.radius;
        renderer.setRenderTarget(dst);
        renderer.render(this._quadScene, this._orthoCam);
      }

      // 4. Composite HDR + Bloom with ACESFilmic + linear-to-sRGB to default framebuffer
      this._quadMesh.material = this._compositeMat;
      this._compositeMat.uniforms.tDiffuse.value = this._hdrSceneRT.texture;
      this._compositeMat.uniforms.tBloom.value = this._upRTs[0].texture;
      this._compositeMat.uniforms.uBloomStrength.value = strength;
      this._compositeMat.uniforms.uExposure.value = exposure;
      renderer.setRenderTarget(null);
      renderer.render(this._quadScene, this._orthoCam);

      return true;
    } finally {
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevTarget);
    }
  }

  /**
   * Releases all render targets and resets cached dimensions so the next render re-allocates.
   */
  invalidate() {
    this._hdrSceneRT?.dispose?.();
    this._hdrSceneRT = null;
    for (let i = 0; i < this._downRTs.length; i++) {
      this._downRTs[i]?.dispose?.();
    }
    this._downRTs.length = 0;
    for (let i = 0; i < this._upRTs.length; i++) {
      this._upRTs[i]?.dispose?.();
    }
    this._upRTs.length = 0;
    this._width = 0;
    this._height = 0;
  }

  /**
   * Disposes all render targets, fullscreen quad geometry, and shader materials.
   */
  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this.invalidate();
    this._quadGeo?.dispose?.();
    this._extractMat?.dispose?.();
    this._downMat?.dispose?.();
    this._upMat?.dispose?.();
    this._compositeMat?.dispose?.();
  }
}

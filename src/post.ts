import * as THREE from "three";

const fragmentShader = /* glsl */ `
  #include <common>
  uniform sampler2D tColor;
  uniform sampler2D tDepth;
  uniform vec2 texel;
  uniform float near;
  uniform float far;
  uniform float focus;
  uniform float maxBlur;
  varying vec2 vUv;

  float viewDistance(vec2 uv) {
    float z = texture2D(tDepth, uv).x * 2.0 - 1.0;
    return 2.0 * near * far / (far + near - z * (far - near));
  }

  float blurAt(float d) {
    float away = abs(d - focus) / d;
    return clamp((away - 0.1) * 2.6, 0.0, 1.0) * maxBlur;
  }

  void main() {
    float here = viewDistance(vUv);
    float radius = blurAt(here);
    vec3 sum = texture2D(tColor, vUv).rgb;
    float total = 1.0;
    float spin = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
    if (maxBlur > 0.0) {
      for (int i = 1; i <= TAPS; i++) {
        float r = sqrt(float(i) / float(TAPS)) * maxBlur;
        float a = float(i) * 2.39996323 + spin;
        vec2 uv = vUv + vec2(cos(a), sin(a)) * r * texel;
        float d = viewDistance(uv);
        float reach = blurAt(d);
        if (d > here) reach = min(reach, radius);
        float w = smoothstep(r - 1.0, r + 1.0, reach);
        sum += min(texture2D(tColor, uv).rgb, vec3(6.0)) * w;
        total += w;
      }
    }
    vec3 color = sum / total;
    vec2 q = vUv - 0.5;
    color *= 1.0 - dot(q, q) * 0.75;
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    float luma = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
    gl_FragColor.rgb = mix(vec3(luma), gl_FragColor.rgb, 1.1);
  }
`;

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/** Renders the scene off screen, then draws it with depth of field and tone mapping. */
export class LensPass {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(taps: number) {
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthTexture: new THREE.DepthTexture(1, 1),
    });
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      defines: { TAPS: taps },
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tColor: { value: this.target.texture },
        tDepth: { value: this.target.depthTexture },
        texel: { value: new THREE.Vector2() },
        near: { value: 0 },
        far: { value: 0 },
        focus: { value: 1 },
        maxBlur: { value: 0 },
      },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  setSize(width: number, height: number): void {
    this.target.setSize(width, height);
    this.material.uniforms.texel.value.set(1 / width, 1 / height);
    this.material.uniforms.maxBlur.value = Math.min(width, height) * 0.011;
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, focus: number): void {
    const { uniforms } = this.material;
    uniforms.near.value = camera.near;
    uniforms.far.value = camera.far;
    uniforms.focus.value = focus;
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }
}

// Body shading, ported from solidcraft's assets/shaders/viewport.wgsl:291-306: two-sided, a headlight-biased key light,
// a fill from the eye, a Blinn highlight, ambient 0.42; the arithmetic runs on sRGB values directly (as upstream does),
// so the material writes its result without three.js colour management.

import * as THREE from "three";

const vertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vWorld;
  #include <clipping_planes_pars_vertex>
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <clipping_planes_vertex>
  }
`;

const fragment = /* glsl */ `
  uniform vec3 base;
  uniform float opacity;
  uniform bool lit;
  uniform vec3 viewDir; // unit vector from the scene toward the eye (orthographic: constant)
  varying vec3 vNormal;
  varying vec3 vWorld;
  #include <clipping_planes_pars_fragment>
  void main() {
    #include <clipping_planes_fragment>
    if (!lit) { gl_FragColor = vec4(base, opacity); return; }
    vec3 v = normalize(viewDir);
    vec3 n = normalize(vNormal);
    if (dot(n, v) < 0.0) n = -n; // two-sided
    vec3 key = normalize(0.8 * v + vec3(-0.3, 0.2, 0.6));
    float diff = max(dot(n, key), 0.0);
    float fill = max(dot(n, v), 0.0);
    vec3 h = normalize(key + v);
    float spec = pow(max(dot(n, h), 0.0), 40.0) * 0.25;
    float k = 0.42 + 0.38 * diff + 0.25 * fill;
    gl_FragColor = vec4(min(base * k + vec3(spec), vec3(1.0)), opacity);
  }
`;

/** sRGB components of a CSS colour, without three.js linearisation (the shader works in sRGB like upstream). */
export function srgb(css: string): THREE.Vector3 {
  const c = new THREE.Color();
  c.setStyle(css, THREE.SRGBColorSpace);
  const out = { r: 0, g: 0, b: 0 };
  c.getRGB(out, THREE.SRGBColorSpace);
  return new THREE.Vector3(out.r, out.g, out.b);
}

/** Lifts a colour by `levels` grey levels per channel (hover_face_lift, palettes.rs:32). */
export function lifted(css: string, levels: number): THREE.Vector3 {
  const v = srgb(css);
  const d = levels / 255;
  return new THREE.Vector3(Math.min(1, v.x + d), Math.min(1, v.y + d), Math.min(1, v.z + d));
}

export function bodyMaterial(opts: { base: THREE.Vector3; lit?: boolean; opacity?: number; offset?: number; depthTest?: boolean }): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    uniforms: {
      base: { value: opts.base },
      opacity: { value: opts.opacity ?? 1 },
      lit: { value: opts.lit ?? true },
      viewDir: { value: new THREE.Vector3(0, 0, 1) },
    },
    vertexShader: vertex,
    fragmentShader: fragment,
    side: THREE.DoubleSide,
    transparent: (opts.opacity ?? 1) < 1,
    depthTest: opts.depthTest ?? true,
    depthWrite: (opts.opacity ?? 1) >= 1,
    // Faces are pushed back so their edges draw on top (gpu/view.rs:1192-1202: bias 8 steps, slope 1).
    polygonOffset: true,
    polygonOffsetFactor: opts.offset ?? 1,
    polygonOffsetUnits: (opts.offset ?? 1) * 8,
  });
  return m;
}

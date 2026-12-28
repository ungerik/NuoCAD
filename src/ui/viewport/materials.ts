// Body shading, ported from solidcraft's assets/shaders/viewport.wgsl:291-306: two-sided, a headlight-biased key light,
// a fill from the eye, a Blinn highlight, ambient 0.42; the arithmetic runs on sRGB values directly (as upstream does),
// so the material writes its result without three.js colour management.

import * as THREE from "three";
import { linearOf, type MeshMaterial, type MeshTexture } from "../../mesh/paint";
import { drawnOpacity } from "../../ops/appearance";
import { SHADE_GLSL } from "../../view/paintShade";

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

const paintVertex = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vWorld;
  #ifdef HAS_UV
    attribute vec2 paintUv;
    varying vec2 vUv2;
  #endif
  #ifdef HAS_COLOR
    attribute vec3 paintColor;
    varying vec3 vColor2;
  #endif
  #include <clipping_planes_pars_vertex>
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    #ifdef HAS_UV
      vUv2 = paintUv;
    #endif
    #ifdef HAS_COLOR
      vColor2 = paintColor;
    #endif
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <clipping_planes_vertex>
  }
`;

const paintFragment = /* glsl */ `
  uniform vec3 base; // linear, as what multiplies it is
  uniform float opacity, metallic, roughness, cutoff, bump, reach;
  uniform vec3 glow, viewDir;
  uniform vec4 wash; // an sRGB colour over the whole (selected, hovered) and how much of it
  uniform sampler2D colorMap, normalMap, surfaceMap, emissiveMap, occlusionMap;
  varying vec3 vNormal;
  varying vec3 vWorld;
  #ifdef HAS_UV
    varying vec2 vUv2;
  #endif
  #ifdef HAS_COLOR
    varying vec3 vColor2;
  #endif
  #include <clipping_planes_pars_fragment>
  vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  ${SHADE_GLSL}
  void main() {
    #include <clipping_planes_fragment>
    vec3 c = base;
    float alpha = 1.0;
    #ifdef HAS_COLOR_MAP
      vec4 t = texture2D(colorMap, vUv2);
      c *= toLinear(t.rgb);
      alpha = t.a;
    #endif
    if (cutoff >= 0.0 && alpha * opacity < cutoff) discard;
    #ifdef HAS_COLOR
      c *= toLinear(vColor2);
    #endif
    vec3 own = toSrgb(c), lit = own;
    #ifndef BLEND
      alpha = 1.0;
    #endif
    #ifndef UNLIT
      vec3 v = normalize(viewDir);
      vec3 n = normalize(vNormal);
      if (dot(n, v) < 0.0) n = -n;
      vec3 key = normalize(0.8 * v + vec3(-0.3, 0.2, 0.6));
      #ifdef HAS_NORMAL_MAP
        // The directions the image's u and v run in over the surface, from how both change across the screen (three.js's
        // normal_pars_fragment). glTF counts v downwards, the image's green up.
        vec3 m = texture2D(normalMap, vUv2).xyz * 2.0 - 1.0;
        m.xy *= vec2(bump, -bump);
        vec3 q0 = dFdx(vWorld), q1 = dFdy(vWorld);
        vec2 s0 = dFdx(vUv2), s1 = dFdy(vUv2);
        vec3 a = cross(q1, n), b = cross(n, q0);
        vec3 tu = a * s0.x + b * s1.x, tv = a * s0.y + b * s1.y;
        float d = max(dot(tu, tu), dot(tv, tv));
        if (d > 0.0) n = normalize((tu * m.x + tv * m.y) * inversesqrt(d) + n * max(m.z, 0.05));
      #endif
      float metal = metallic, rough = roughness, open = 1.0;
      #ifdef HAS_SURFACE_MAP
        vec4 s = texture2D(surfaceMap, vUv2);
        rough *= s.g;
        metal *= s.b;
      #endif
      #ifdef HAS_OCCLUSION_MAP
        open = 1.0 + reach * (texture2D(occlusionMap, vUv2).r - 1.0);
      #endif
      lit = shadePaint(own, metal, rough, open, n, v, 0.42, key);
      vec3 light = glow;
      #ifdef HAS_EMISSIVE_MAP
        light *= toLinear(texture2D(emissiveMap, vUv2).rgb);
      #endif
      lit += toSrgb(light);
    #endif
    gl_FragColor = vec4(mix(min(lit, vec3(1.0)), wash.rgb, wash.a), opacity * alpha);
  }
`;

/** The texture an image of a mesh asset has by now, or null: it still loads, or cannot be drawn. */
export type TextureFor = (t: MeshTexture) => THREE.Texture | null;

/** The material a file gave a mesh (src/mesh/paint.ts), lit as paintShade.ts says. A texture not there yet leaves its
 *  part at the plain value. `fade`: how much of its opacity a picture leaves it. */
export function paintMaterial(m: MeshMaterial, has: { readonly uvs: boolean; readonly colors: boolean }, textureFor: TextureFor, fade = 1): THREE.ShaderMaterial {
  const map = (t: MeshTexture | undefined) => (t && has.uvs ? textureFor(t) : null);
  const maps = { colorMap: map(m.colorMap), normalMap: map(m.normalMap), surfaceMap: map(m.surfaceMap), emissiveMap: map(m.emissiveMap), occlusionMap: map(m.occlusionMap) };
  const linear = (hex: string) => new THREE.Vector3(...[1, 3, 5].map((i) => linearOf(parseInt(hex.slice(i, i + 2), 16))));
  const opacity = drawnOpacity(m.opacity) * fade, glass = m.blend === true || opacity < 1;
  const uniforms: Record<string, THREE.IUniform> = {
    base: { value: linear(m.color) },
    opacity: { value: opacity },
    metallic: { value: m.metallic },
    roughness: { value: m.roughness },
    cutoff: { value: m.alphaCutoff ?? -1 },
    bump: { value: m.normalMap?.scale ?? 1 },
    reach: { value: m.occlusionMap?.strength ?? 1 },
    glow: { value: m.emissive && (!m.emissiveMap || maps.emissiveMap) ? linear(m.emissive) : new THREE.Vector3() },
    wash: { value: new THREE.Vector4(0, 0, 0, 0) },
    viewDir: { value: new THREE.Vector3(0, 0, 1) },
  };
  for (const [name, texture] of Object.entries(maps)) uniforms[name] = { value: texture };
  const defines: Record<string, string> = {
    ...(maps.colorMap ? { HAS_COLOR_MAP: "" } : {}),
    ...(maps.normalMap ? { HAS_NORMAL_MAP: "" } : {}),
    ...(maps.surfaceMap ? { HAS_SURFACE_MAP: "" } : {}),
    ...(maps.emissiveMap ? { HAS_EMISSIVE_MAP: "" } : {}),
    ...(maps.occlusionMap ? { HAS_OCCLUSION_MAP: "" } : {}),
    ...(Object.values(maps).some((t) => t) ? { HAS_UV: "" } : {}),
    ...(has.colors ? { HAS_COLOR: "" } : {}),
    ...(m.blend ? { BLEND: "" } : {}),
    ...(m.unlit ? { UNLIT: "" } : {}),
  };
  return new THREE.ShaderMaterial({
    uniforms,
    defines,
    vertexShader: paintVertex,
    fragmentShader: paintFragment,
    side: THREE.DoubleSide,
    transparent: glass,
    depthWrite: !glass,
    // As bodyMaterial: the edges draw on top.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 8,
  });
}

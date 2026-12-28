// How an imported material is lit (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Imported materials"), once in
// GLSL for the viewport and once in TypeScript for the software renderer; the two say the same. It grows out of the body
// shading (src/ui/viewport/materials.ts): the same key light and fill on sRGB values, so a painted body stands beside a
// plain one without looking lit from elsewhere. What a material adds: a shine as wide as it is rough, and what a surface
// mirrors, for which a bright sky over a dark ground stands in: little of it on paint or wood, most of it on metal, which
// has hardly a colour of its own under it.

export const SHADE_GLSL = /* glsl */ `
  // base: sRGB, 0 to 1; n, v: unit vectors; reach: how far light reaches in (occlusion).
  vec3 shadePaint(vec3 base, float metal, float rough, float reach, vec3 n, vec3 v, float ambient, vec3 key) {
    float diff = max(dot(n, key), 0.0), fill = max(dot(n, v), 0.0);
    float k = ambient + 0.38 * diff + 0.25 * fill;
    vec3 h = normalize(key + v);
    float r = clamp(rough, 0.05, 1.0), gloss = (1.0 - r) * (1.0 - r);
    vec3 f0 = mix(vec3(0.22), base, metal);
    float spec = pow(max(dot(n, h), 0.0), clamp(2.0 / (r * r * r * r) - 2.0, 2.0, 400.0)) * 0.9 * gloss;
    float up = reflect(-v, n).z, soft = 0.12 + 0.9 * r;
    float sky = mix(0.3, 1.05, smoothstep(-soft, soft, up));
    float rim = pow(1.0 - fill, 5.0) * (1.0 - r);
    vec3 mirrored = mix(vec3(0.04), base, metal) + (1.0 - mix(vec3(0.04), base, metal)) * rim * 0.6;
    vec3 lit = base * k * (1.0 - 0.62 * metal) + mirrored * sky * mix(1.0 - 0.7 * r, 0.62, metal);
    return lit * reach + spec * f0;
  }
`;

type V3 = readonly [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** SHADE_GLSL's shadePaint. */
export function shadePaint(base: V3, metal: number, rough: number, reach: number, n: V3, v: V3, ambient: number, key: V3): [number, number, number] {
  const diff = Math.max(dot(n, key), 0), fill = Math.max(dot(n, v), 0), k = ambient + 0.38 * diff + 0.25 * fill;
  const hx = key[0] + v[0], hy = key[1] + v[1], hz = key[2] + v[2], hl = Math.hypot(hx, hy, hz) || 1;
  const r = Math.max(0.05, Math.min(1, rough)), gloss = (1 - r) * (1 - r);
  const spec = Math.max((n[0] * hx + n[1] * hy + n[2] * hz) / hl, 0) ** Math.max(2, Math.min(400, 2 / r ** 4 - 2)) * 0.9 * gloss;
  const up = 2 * dot(n, v) * n[2] - v[2], soft = 0.12 + 0.9 * r;
  const sky = mix(0.3, 1.05, smoothstep(-soft, soft, up)), rim = (1 - Math.min(1, fill)) ** 5 * (1 - r);
  return [0, 1, 2].map((i) => {
    const f = mix(0.04, base[i]!, metal), mirrored = f + (1 - f) * rim * 0.6;
    return (base[i]! * k * (1 - 0.62 * metal) + mirrored * sky * mix(1 - 0.7 * r, 0.62, metal)) * reach + spec * mix(0.22, base[i]!, metal);
  }) as [number, number, number];
}

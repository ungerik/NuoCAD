// The faces that close a section's cuts, drawn with three.js in the viewport and in the 3D view of a chat.
// Adapted from solidcraft crates/viewport/src/hatch.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md): the body's own colour, unshaded; hatched, it goes a little toward
// the part's hatch colour, with darker lines a fixed distance apart on screen, along a direction fixed in the section
// plane. The colours and sizes are src/view/section.ts's, which the software renderer draws from too.

import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, ShaderMaterial, Vector3, type WebGLRenderer } from "three";
import { sectionHatchLine } from "../../ops/section.js";
import { capColour, HATCH_LINE, HATCH_PX, HATCH_SHADE, type SectionCap } from "../../view/section.js";

const VERTEX = /* glsl */ `
  uniform vec3 line; // the hatch lines' direction in the world
  varying vec2 vAcross;
  void main() {
    vec2 along = (viewMatrix * vec4(line, 0.0)).xy;
    float l = length(along);
    vAcross = l > 1e-6 ? vec2(along.y, -along.x) / l : vec2(1.0, 0.0);
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  }
`;
const FRAGMENT = /* glsl */ `
  uniform vec3 fill;
  uniform vec3 stripe;
  uniform float spacing; // between two lines, in the drawing buffer's pixels
  varying vec2 vAcross;
  void main() {
    float phase = fract(dot(gl_FragCoord.xy, vAcross) / spacing);
    gl_FragColor = vec4(phase < ${HATCH_LINE} ? stripe : fill, 1.0);
  }
`;

type RGB = readonly [number, number, number];

/** One cut face of a body drawn in `base` (sRGB, 0 to 1), hatched as part `hatch` of the section or plain (null). `free`
 *  it when it goes. */
export function capMesh(cap: Pick<SectionCap, "plane" | "normal" | "positions" | "indices">, base: RGB, hatch: number | null): { readonly mesh: Mesh; readonly free: () => void } {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(cap.positions, 3));
  geometry.setIndex(new BufferAttribute(cap.indices, 1));
  const of255 = base.map((c) => c * 255) as unknown as RGB;
  const fill = hatch === null ? of255 : capColour(of255, hatch), shade = hatch === null ? 1 : HATCH_SHADE;
  const material = new ShaderMaterial({
    uniforms: {
      line: { value: new Vector3(...sectionHatchLine(cap.normal, cap.plane, hatch !== null && hatch % 2 === 1)) },
      fill: { value: new Vector3(...fill).divideScalar(255) },
      stripe: { value: new Vector3(...fill).multiplyScalar(shade / 255) },
      spacing: { value: HATCH_PX },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: DoubleSide,
    // Pushed back as a body's faces are, so the cut's outline draws on top.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 8,
  });
  const mesh = new Mesh(geometry, material);
  // The lines are as far apart on every screen, whatever its pixels.
  mesh.onBeforeRender = (gl: WebGLRenderer) => {
    material.uniforms["spacing"]!.value = HATCH_PX * gl.getPixelRatio();
    material.uniformsNeedUpdate = true;
  };
  return { mesh, free: () => (geometry.dispose(), material.dispose()) };
}

// Points, vectors and frames as plain tuples (the porting guide §3: upstream's `geom` crate). No imports.

export type Vec3 = readonly [number, number, number];
export type Vec2 = readonly [number, number];

/** A sketch plane as an explicit frame. Named planes follow upstream (guide §5):
 *  XY: x=(1,0,0) y=(0,1,0) n=(0,0,1); XZ: x=(1,0,0) y=(0,0,-1) n=(0,1,0); YZ: x=(0,1,0) y=(0,0,1) n=(1,0,0). */
export interface Frame {
  readonly origin: Vec3;
  readonly xDir: Vec3;
  readonly yDir: Vec3;
  readonly normal: Vec3;
}

/** Which way a design faces (src/view/viewFrame.ts): unit vectors, square to each other. `front` points from the design
 *  toward whoever looks at it in the Front view, `top` toward whoever looks at it in the Top view, which is up in the
 *  Front view. */
export interface ViewFrame {
  readonly front: Vec3;
  readonly top: Vec3;
}

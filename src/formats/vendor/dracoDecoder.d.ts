/** The parts of Draco's decoder src/formats/gltf.ts calls. */
export interface DracoModule {
  readonly Decoder: new () => DracoDecoder;
  readonly Mesh: new () => DracoMesh;
  readonly HEAPF32: Float32Array;
  readonly HEAPU32: Uint32Array;
  readonly DT_FLOAT32: number;
  readonly DT_UINT32: number;
  _malloc(bytes: number): number;
  _free(at: number): void;
  destroy(x: object): void;
}
export interface DracoMesh {
  num_faces(): number;
  num_points(): number;
}
export interface DracoDecoder {
  DecodeArrayToMesh(bytes: Int8Array | Uint8Array, size: number, mesh: DracoMesh): { ok(): boolean; error_msg(): string };
  GetTrianglesUInt32Array(mesh: DracoMesh, bytes: number, at: number): boolean;
  GetAttributeByUniqueId(mesh: DracoMesh, id: number): { num_components(): number; normalized(): boolean };
  GetAttributeDataArrayForAllPoints(mesh: DracoMesh, attribute: object, type: number, bytes: number, at: number): boolean;
}
declare const load: (options?: object) => Promise<DracoModule>;
export default load;

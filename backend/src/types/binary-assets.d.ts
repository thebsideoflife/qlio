// esbuild's binary loader turns these imports into Uint8Array
declare module "*.ttf" {
  const bytes: Uint8Array;
  export default bytes;
}
declare module "*.wasm" {
  const bytes: Uint8Array;
  export default bytes;
}

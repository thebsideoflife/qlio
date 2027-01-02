/**
 * SVG to PNG in the Lambda with no native code: resvg compiled to WebAssembly,
 * with the Inter font bundled in (Lambda has no system fonts). The wasm and
 * fonts are inlined into the handler bundle by esbuild (binary loader).
 */
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import interRegular from "../../assets/fonts/Inter_400Regular.ttf";
import interMedium from "../../assets/fonts/Inter_500Medium.ttf";
import interSemiBold from "../../assets/fonts/Inter_600SemiBold.ttf";
import interBold from "../../assets/fonts/Inter_700Bold.ttf";

let ready: Promise<void> | null = null;

export async function svgToPng(svg: string): Promise<Buffer> {
  ready ??= initWasm(wasm);
  await ready;
  const r = new Resvg(svg, {
    font: {
      fontBuffers: [interRegular, interMedium, interSemiBold, interBold],
      loadSystemFonts: false,
      defaultFontFamily: "Inter",
    },
    fitTo: { mode: "original" },
  });
  return Buffer.from(r.render().asPng());
}

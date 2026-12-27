import { Muxer, ArrayBufferTarget } from "webm-muxer";
import { svgAtTime } from "./buildSvg.js";

/**
 * Renders a loop-mode animated SVG to a WebM video, frame by frame with exact timestamps
 * (WebCodecs + webm-muxer), so slow frames never make the video stutter.
 */

const CODECS = [
  { webcodecs: "vp09.00.10.08", mux: "V_VP9" },
  { webcodecs: "vp8", mux: "V_VP8" },
];

function loadImage(markup) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not render a frame")); };
    img.src = url;
  });
}

/**
 * @param {SVGSVGElement} svg loop-mode SVG from buildAnimatedSvg
 * @param {{width:number,height:number,durationMs:number,fps?:number,scale?:number,background?:string,
 *          onProgress?:(f:number)=>void, isCancelled?:()=>boolean}} opts
 * @returns {Promise<Uint8Array>}
 */
export async function exportWebM(svg, opts) {
  const { width, height, durationMs, fps = 30, scale = 2, background = "#ffffff", onProgress, isCancelled } = opts;
  if (typeof VideoEncoder === "undefined") throw new Error("Video encoding isn't available on this system.");

  // Even dimensions, capped at 4K, keep every encoder happy.
  const fit = Math.min(scale, 3840 / width, 2160 / height);
  const w = Math.max(2, Math.round((width * fit) / 2) * 2);
  const h = Math.max(2, Math.round((height * fit) / 2) * 2);

  let codec = null;
  for (const c of CODECS) {
    const cfg = { codec: c.webcodecs, width: w, height: h, bitrate: Math.min(12e6, w * h * 4), framerate: fps };
    const { supported } = await VideoEncoder.isConfigSupported(cfg);
    if (supported) { codec = { ...c, cfg }; break; }
  }
  if (!codec) throw new Error("No supported video codec (VP9/VP8) found.");

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: codec.mux, width: w, height: h, frameRate: fps },
  });
  let failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { failure = e; },
  });
  encoder.configure(codec.cfg);

  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const total = Math.max(1, Math.round((durationMs / 1000) * fps));
  const frameUs = 1e6 / fps;

  for (let i = 0; i < total; i++) {
    if (failure) throw failure;
    if (isCancelled?.()) { encoder.close(); throw new Error("Cancelled"); }
    const img = await loadImage(svgAtTime(svg, (i * 1000) / fps));
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const frame = new VideoFrame(canvas, { timestamp: Math.round(i * frameUs), duration: Math.round(frameUs) });
    encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 2));
    onProgress?.((i + 1) / total);
  }
  await encoder.flush();
  encoder.close();
  if (failure) throw failure;
  muxer.finalize();
  return new Uint8Array(muxer.target.buffer);
}

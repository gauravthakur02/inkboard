import { exportToSvg } from "@excalidraw/excalidraw";
import { resolveAnims, buildTimeline, DEFAULT_TIMING, isLinear } from "./model.js";

/**
 * Turns the scene into an SVG whose shapes animate with pure CSS (no scripts, no SMIL), so the
 * same file plays in browsers, GitHub READMEs, docs and our own presenter, and can be frozen at
 * any moment (for video export) by setting the `--t` custom property and pausing animations.
 *
 * mode "loop":  a self-playing timeline that loops (exported SVG, preview, video).
 * mode "steps": everything starts hidden; the presenter reveals steps by adding the class "on".
 */

const TAG = "https://inkboard.invalid/anim/";
const SVG_NS = "http://www.w3.org/2000/svg";
const EASE = "cubic-bezier(.2,.75,.3,1)";

const pct = (t, total) => `${Math.min(100, Math.max(0, (t / total) * 100)).toFixed(3)}%`;
const sec = (ms) => `${(ms / 1000).toFixed(3)}s`;

/** Where an element starts before its entrance (transforms live on a wrapper group). */
function fromTransform(enter) {
  switch (enter) {
    case "zoom": return "scale(.6)";
    case "slide-up": return "translateY(28px)";
    case "slide-left": return "translateX(-36px)";
    default: return "none";
  }
}

/** Samples an element's centre line (local coordinates) for the "moving dot" effect. */
function samplePath(el, count = 48) {
  let pts = el.points.map(([x, y]) => [x, y]);
  if (pts.length < 2) return pts;
  const curved = el.roundness && !el.elbowed && pts.length > 2;
  if (curved) {
    // Catmull-Rom through the points approximates Excalidraw's rounded lines.
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      for (let s = 0; s < 16; s++) {
        const t = s / 16, t2 = t * t, t3 = t2 * t;
        out.push([0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
      }
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  // Resample evenly by length so the dot moves at constant speed.
  const seg = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    seg.push(d);
    total += d;
  }
  const res = [];
  for (let k = 0; k <= count; k++) {
    let target = (total * k) / count, i = 0;
    while (i < seg.length - 1 && target > seg[i]) { target -= seg[i]; i++; }
    const f = seg[i] ? target / seg[i] : 0;
    res.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f]);
  }
  res.length_ = total;
  return res;
}

/**
 * @param {{elements: any[], appState: any, files: any}} scene
 * @param {{mode?: "loop"|"steps", timing?: object, padding?: number, background?: boolean, dark?: boolean}} opts
 * @returns {Promise<{svg: SVGSVGElement, timeline: object, width: number, height: number, animated: number}>}
 */
export async function buildAnimatedSvg(scene, opts = {}) {
  const { mode = "loop", timing = DEFAULT_TIMING, padding = 24, background = true, dark = false } = opts;
  const elements = scene.elements.filter((e) => !e.isDeleted);
  const anims = resolveAnims(elements);
  const timeline = buildTimeline(anims, timing);
  const byId = new Map(elements.map((e) => [e.id, e]));

  // Give every element a unique link so its SVG node can be found: the renderer wraps linked
  // elements in <a href>. Real links are put back afterwards.
  const tagged = elements.map((e) => ({ ...e, link: TAG + e.id }));
  const svg = await exportToSvg({
    elements: tagged,
    files: scene.files,
    appState: {
      ...scene.appState,
      exportBackground: background,
      exportWithDarkMode: dark,
      exportEmbedScene: false,
    },
    exportPadding: padding,
  });

  const css = [];
  const T = timeline.total;
  let n = 0;
  css.push(`svg{--t:0s}`);
  css.push(`.ia,.iae{transform-box:fill-box;transform-origin:center}`);

  for (const a of [...svg.querySelectorAll(`a[href^="${TAG}"]`)]) {
    const id = a.getAttribute("href").slice(TAG.length);
    const el = byId.get(id);
    const anim = anims.get(id);

    // Unwrap our marker link (keep a real link if the element had one).
    let content;
    if (el?.link) {
      a.setAttribute("href", el.link);
      content = a;
    } else {
      content = document.createElementNS(SVG_NS, "g");
      while (a.firstChild) content.appendChild(a.firstChild);
      a.replaceWith(content);
    }
    if (!el || !anim) continue;

    n += 1;
    const cls = `ia${n}`;
    const outer = document.createElementNS(SVG_NS, "g");
    const inner = document.createElementNS(SVG_NS, "g");
    outer.setAttribute("class", `ia ${cls}`);
    outer.setAttribute("data-step", String(anim.step));
    outer.setAttribute("data-anim-id", id);
    inner.setAttribute("class", "iae");
    content.replaceWith(outer);
    outer.appendChild(inner);
    inner.appendChild(content);

    const linear = isLinear(el);
    const paths = [...content.querySelectorAll("path")];
    let enter = anim.enter;
    // Drawing needs plain strokes: fall back to fading for text, images, dashed lines or flowing lines.
    const drawable = paths.filter((p) => !p.getAttribute("stroke-dasharray") && p.getAttribute("stroke") && p.getAttribute("stroke") !== "none");
    if (enter === "draw" && (el.type === "text" || el.type === "image" || anim.emphasis === "flow" || !drawable.length)) enter = "fade";
    if (enter === "draw") drawable.forEach((p) => { p.setAttribute("pathLength", "1"); p.classList.add("iad"); });

    const dur = enter === "none" ? 1 : anim.duration;
    const start = (timeline.starts.get(anim.step) ?? 0) + anim.delay;
    const appearEnd = start + dur;
    const from = fromTransform(enter);

    if (mode === "loop") {
      const fadeOut = T - 350;
      css.push(
        `@keyframes k${n}{0%,${pct(start, T)}{opacity:0;transform:${from};animation-timing-function:${EASE}}` +
        `${pct(enter === "draw" ? start + 1 : appearEnd, T)},${pct(fadeOut, T)}{opacity:1;transform:none}100%{opacity:0;transform:none}}`,
        `.${cls}{animation:k${n} ${sec(T)} linear infinite;animation-delay:calc(0s - var(--t))}`,
      );
      if (enter === "draw") {
        css.push(
          `@keyframes d${n}{0%,${pct(start, T)}{stroke-dasharray:1 1;stroke-dashoffset:1;fill-opacity:0;animation-timing-function:ease-in-out}` +
          `${pct(appearEnd, T)},100%{stroke-dasharray:1 1;stroke-dashoffset:0;fill-opacity:1}}`,
          `.${cls} .iad{animation:d${n} ${sec(T)} linear infinite;animation-delay:calc(0s - var(--t))}`,
        );
      }
    } else {
      // Steps mode: hidden until the presenter adds "on", then the entrance plays once.
      css.push(
        `.${cls}{opacity:0}`,
        `@keyframes k${n}{from{opacity:0;transform:${from}}to{opacity:1;transform:none}}`,
        `.${cls}.on{opacity:1;animation:k${n} ${sec(dur)} ${EASE} both;animation-delay:${sec(anim.delay)}}`,
      );
      if (enter === "draw") {
        css.push(
          `@keyframes d${n}{from{stroke-dasharray:1 1;stroke-dashoffset:1;fill-opacity:0}to{stroke-dasharray:1 1;stroke-dashoffset:0;fill-opacity:1}}`,
          `.${cls}.on .iad{animation:d${n} ${sec(dur)} ease-in-out backwards;animation-delay:${sec(anim.delay)}}`,
        );
      }
    }

    // Ongoing emphasis, starting once the element has appeared.
    const emDelay = mode === "loop" ? sec(appearEnd) : sec(anim.delay + dur);
    const on = mode === "loop" ? "" : ".on";
    const speed = Math.max(0.1, anim.speed || 1);
    const sw = el.strokeWidth || 2;

    if (anim.emphasis === "pulse") {
      css.push(`.${cls}${on} .iae{animation:ia-pulse ${sec(1600 / speed)} ease-in-out infinite;animation-delay:calc(${emDelay} - var(--t))}`);
    }
    if (anim.emphasis === "flow" && linear && paths[0]) {
      paths[0].classList.add("iaf");
      const dash = Math.max(4, sw * 4), gap = Math.max(3, sw * 3);
      css.push(
        `.${cls} .iaf{stroke-dasharray:${dash} ${gap}}`,
        `@keyframes f${n}{to{stroke-dashoffset:-${dash + gap}}}`,
        `.${cls}${on} .iaf{animation:f${n} ${sec(700 / speed)} linear infinite;animation-delay:calc(0s - var(--t))}`,
      );
    }
    if (anim.emphasis === "dot" && linear && paths[0] && el.points?.length > 1) {
      const pts = samplePath(el);
      const host = paths[0].parentNode; // same coordinate space as the drawn line
      const dot = document.createElementNS(SVG_NS, "circle");
      const r = Math.max(3.5, sw * 2.2);
      dot.setAttribute("r", String(r));
      dot.setAttribute("cx", "0");
      dot.setAttribute("cy", "0");
      dot.setAttribute("fill", el.strokeColor || "#1e1e1e");
      dot.setAttribute("class", `iadot iadot${n}`);
      host.appendChild(dot);
      const travel = Math.max(700, ((pts.length_ || 200) / (160 * speed)) * 1000);
      const frames = pts.map(([x, y], i) => `${((i / (pts.length - 1)) * 100).toFixed(2)}%{transform:translate(${x.toFixed(1)}px,${y.toFixed(1)}px)}`).join("");
      css.push(
        `@keyframes p${n}{${frames}}`,
        `.iadot${n}{transform:translate(${pts[0][0]}px,${pts[0][1]}px)${mode === "steps" ? ";opacity:0" : ""}}`,
        `${mode === "steps" ? `.${cls}.on ` : ""}.iadot${n}{opacity:1;animation:p${n} ${sec(travel)} linear infinite;animation-delay:calc(${emDelay} - var(--t))}`,
      );
    }
  }

  css.push(`@keyframes ia-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.07)}}`);
  const style = document.createElementNS(SVG_NS, "style");
  style.setAttribute("class", "inkboard-anim");
  style.textContent = css.join("\n");
  svg.insertBefore(style, svg.firstChild);
  svg.setAttribute("data-inkboard-anim", mode);

  const width = parseFloat(svg.getAttribute("width")) || 800;
  const height = parseFloat(svg.getAttribute("height")) || 600;
  return { svg, timeline, width, height, animated: n };
}

/** Freezes a loop-mode SVG at time `ms` (used for video frames). Returns SVG markup. */
export function svgAtTime(svg, ms) {
  const clone = svg.cloneNode(true);
  const style = document.createElementNS(SVG_NS, "style");
  style.textContent = `svg{--t:${sec(ms)} !important}*{animation-play-state:paused !important}`;
  clone.appendChild(style);
  return new XMLSerializer().serializeToString(clone);
}

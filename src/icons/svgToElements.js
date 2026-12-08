import { convertToExcalidrawElements } from "@excalidraw/excalidraw";

/**
 * Converts an SVG document into native, editable Excalidraw elements:
 * - circles/ellipses (without rotation/skew) → ellipse elements
 * - every other shape (path, rect, line, polyline, polygon) → line elements, sampled along the outline
 * Filled shapes become closed lines with a solid background. All elements share one group,
 * so the icon moves as one object but can still be ungrouped and edited.
 */

const SHAPES = "path,rect,line,polyline,polygon,circle,ellipse";
const SAMPLE_STEP_PX = 0.75; // sampling distance along outlines, in output pixels
const SIMPLIFY_EPS_PX = 0.25; // Ramer–Douglas–Peucker tolerance, in output pixels

const randomId = () => Math.random().toString(36).slice(2, 12);

function simplify(points, eps) {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points[points.length - 1];
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy);
  let maxD = -1, idx = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const d = len === 0
      ? Math.hypot(px - ax, py - ay)
      : Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= eps) return [points[0], points[points.length - 1]];
  return [...simplify(points.slice(0, idx + 1), eps).slice(0, -1), ...simplify(points.slice(idx), eps)];
}

function pointInPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const isNone = (c) => !c || c === "none" || c === "transparent" || /rgba\(.*,\s*0\)$/.test(c);

function toHex(color) {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return color;
  return "#" + m.slice(1, 4).map((n) => (+n).toString(16).padStart(2, "0")).join("");
}

/** Samples a geometry element into polylines (one per subpath) in root-SVG pixel coordinates. */
function samplePolylines(el, matrix, scale) {
  const total = el.getTotalLength();
  if (!total) return [];
  const stepUser = SAMPLE_STEP_PX / scale;
  const n = Math.max(2, Math.ceil(total / stepUser));
  const jump = stepUser * 4;
  const polylines = [];
  let current = [];
  let prev = null;
  const pt = new DOMPoint();
  for (let i = 0; i <= n; i++) {
    const p = el.getPointAtLength((total * i) / n);
    // A big jump between neighbouring samples means a "move to": start a new subpath.
    if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > jump) {
      polylines.push(current);
      current = [];
    }
    pt.x = p.x; pt.y = p.y;
    const t = pt.matrixTransform(matrix);
    current.push([t.x, t.y]);
    prev = p;
  }
  polylines.push(current);
  return polylines.filter((pl) => pl.length > 0);
}

/**
 * @param {string} svgText
 * @param {{ size?: number, color?: string, roughness?: number, background?: string }} opts
 * @returns {Array} Excalidraw elements positioned with their top-left at (0, 0)
 */
export function svgToElements(svgText, { size = 48, color = "#1e1e1e", roughness = 0, background = "#ffffff" } = {}) {
  const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
  const parsed = doc.documentElement;
  if (!parsed || parsed.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) {
    throw new Error("Not a valid SVG file");
  }

  // Render off-screen so the browser can compute geometry, transforms and inherited styles.
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-10000px;top:0;pointer-events:none;color:${color}`;
  const svg = document.importNode(parsed, true);
  host.appendChild(svg);
  document.body.appendChild(host);

  try {
    if (!svg.getAttribute("viewBox")) {
      const w = parseFloat(svg.getAttribute("width")), h = parseFloat(svg.getAttribute("height"));
      if (w && h) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      else {
        const b = svg.getBBox();
        svg.setAttribute("viewBox", `${b.x} ${b.y} ${b.width || 1} ${b.height || 1}`);
      }
    }
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);

    // Maps screen pixels to pixels relative to the SVG's top-left corner (viewBox scaling included).
    const box = svg.getBoundingClientRect();
    const toLocalPx = new DOMMatrix().translate(-box.left, -box.top);
    const groupId = randomId();
    const skeletons = [];

    for (const el of svg.querySelectorAll(SHAPES)) {
      if (el.closest("defs,clipPath,mask,symbol,marker,pattern")) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") continue;

      const matrix = toLocalPx.multiply(el.getScreenCTM());
      const scale = Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c)) || 1;
      const stroke = isNone(cs.stroke) ? null : toHex(cs.stroke);
      const fill = isNone(cs.fill) ? null : toHex(cs.fill);
      if (!stroke && !fill) continue;

      const strokeWidth = stroke ? Math.max(0.5, parseFloat(cs.strokeWidth || "1") * scale) : 0.5;
      const base = {
        strokeColor: stroke || fill,
        backgroundColor: fill || "transparent",
        fillStyle: "solid",
        strokeWidth,
        roughness,
        groupIds: [groupId],
      };

      // Plain circles/ellipses map to Excalidraw ellipses (only if not rotated or skewed).
      const tag = el.tagName.toLowerCase();
      if ((tag === "circle" || tag === "ellipse") && Math.abs(matrix.b) < 1e-6 && Math.abs(matrix.c) < 1e-6) {
        const cx = el.cx.baseVal.value, cy = el.cy.baseVal.value;
        const rx = tag === "circle" ? el.r.baseVal.value : el.rx.baseVal.value;
        const ry = tag === "circle" ? el.r.baseVal.value : el.ry.baseVal.value;
        const tl = new DOMPoint(cx - rx, cy - ry).matrixTransform(matrix);
        const br = new DOMPoint(cx + rx, cy + ry).matrixTransform(matrix);
        skeletons.push({ type: "ellipse", x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y, ...base });
        continue;
      }

      const polylines = samplePolylines(el, matrix, scale);
      const closedPolys = [];
      for (const raw of polylines) {
        const xs = raw.map((p) => p[0]), ys = raw.map((p) => p[1]);
        const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);

        // Tiny subpaths (e.g. "dot" strokes such as "M12 17h.01") become small filled dots.
        if (w < 1 && h < 1) {
          const d = Math.max(strokeWidth, 1.5);
          const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
          skeletons.push({ type: "ellipse", x: cx - d / 2, y: cy - d / 2, width: d, height: d, ...base,
            strokeWidth: 0.5, backgroundColor: stroke || fill });
          continue;
        }

        let pts = simplify(raw, SIMPLIFY_EPS_PX);
        const first = pts[0], last = pts[pts.length - 1];
        const closed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.75;
        if (closed) pts = [...pts.slice(0, -1), first];
        if (fill && !closed) pts = [...pts, first]; // fills always need a closed outline

        // Excalidraw can't punch holes: a subpath inside an earlier filled subpath of the
        // same shape is a hole, so paint it with the canvas background colour.
        let backgroundColor = base.backgroundColor;
        if (fill && closedPolys.some((poly) => pointInPolygon(pts[0], poly))) backgroundColor = background;
        if (fill) closedPolys.push(pts);

        const rel = pts.map(([x, y]) => [x - pts[0][0], y - pts[0][1]]);
        skeletons.push({
          type: "line",
          x: pts[0][0],
          y: pts[0][1],
          // Excalidraw expects width/height to match the points' extent.
          width: Math.max(...rel.map((p) => p[0])) - Math.min(...rel.map((p) => p[0])),
          height: Math.max(...rel.map((p) => p[1])) - Math.min(...rel.map((p) => p[1])),
          points: rel,
          ...base,
          backgroundColor,
          roundness: null,
        });
      }
    }

    if (!skeletons.length) throw new Error("No drawable shapes found in this SVG");
    return convertToExcalidrawElements(skeletons, { regenerateIds: true }).map((el) => ({
      ...el,
      groupIds: [groupId],
    }));
  } finally {
    host.remove();
  }
}

/** Builds an SVG string from Lucide's icon node data. */
export function lucideToSvg(nodes) {
  const children = nodes
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${children}</svg>`;
}

/** Real bounding box of an element (line points can extend left of / above x,y). */
function elementBox(e) {
  if (e.points?.length) {
    const xs = e.points.map((p) => p[0]), ys = e.points.map((p) => p[1]);
    return { minX: e.x + Math.min(...xs), minY: e.y + Math.min(...ys), maxX: e.x + Math.max(...xs), maxY: e.y + Math.max(...ys) };
  }
  return { minX: e.x, minY: e.y, maxX: e.x + e.width, maxY: e.y + e.height };
}

function bounds(elements) {
  const boxes = elements.map(elementBox);
  return {
    minX: Math.min(...boxes.map((b) => b.minX)),
    minY: Math.min(...boxes.map((b) => b.minY)),
    maxX: Math.max(...boxes.map((b) => b.maxX)),
    maxY: Math.max(...boxes.map((b) => b.maxY)),
  };
}

/** Moves a set of elements so their bounding box's top-left corner is at (x, y). */
export function placeElements(elements, x, y) {
  const { minX, minY } = bounds(elements);
  return elements.map((e) => ({ ...e, x: e.x - minX + x, y: e.y - minY + y }));
}

export function elementsBounds(elements) {
  const b = bounds(elements);
  return { width: b.maxX - b.minX, height: b.maxY - b.minY };
}

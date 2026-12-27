/**
 * Animation data model.
 *
 * Each animated element stores its settings in `element.customData.anim`, which Excalidraw
 * saves inside the .excalidraw file (excalidraw.com simply ignores it):
 *
 *   {
 *     step: 1,            // build step (1-based). Elements without a step are always visible.
 *     enter: "fade",      // entrance: none | fade | draw | zoom | slide-up | slide-left
 *     duration: 600,      // entrance length in ms
 *     delay: 0,           // extra delay inside the step, in ms
 *     emphasis: "none",   // ongoing motion after appearing: none | flow | dot | pulse
 *     speed: 1,           // emphasis speed multiplier
 *   }
 */

export const ENTRANCES = [
  ["none", "Appear"],
  ["fade", "Fade in"],
  ["draw", "Draw in"],
  ["zoom", "Zoom in"],
  ["slide-up", "Slide up"],
  ["slide-left", "Slide in from left"],
];

export const EMPHASES = [
  ["none", "None"],
  ["flow", "Flowing dashes"],
  ["dot", "Moving dot"],
  ["pulse", "Pulse"],
];

export const DEFAULT_ANIM = { step: 1, enter: "fade", duration: 600, delay: 0, emphasis: "none", speed: 1 };

/** Timing between steps and at the end of a loop, in ms. */
export const DEFAULT_TIMING = { stepGap: 400, endHold: 2500 };

export const isLinear = (el) => el.type === "arrow" || el.type === "line";

export function getAnim(el) {
  const a = el?.customData?.anim;
  return a && Number.isFinite(a.step) ? { ...DEFAULT_ANIM, ...a } : null;
}

/**
 * Resolves the animation each visible element actually uses:
 * text bound to a container or arrow follows that container unless it has its own settings.
 * @returns {Map<string, object>} element id → anim
 */
export function resolveAnims(elements) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const out = new Map();
  for (const el of elements) {
    if (el.isDeleted) continue;
    let a = getAnim(el);
    if (!a && el.type === "text" && el.containerId) {
      const parent = getAnim(byId.get(el.containerId));
      if (parent) a = { ...parent, emphasis: parent.emphasis === "pulse" ? "pulse" : "none" };
    }
    if (a) out.set(el.id, a);
  }
  return out;
}

/** Sorted list of step numbers in use. */
export function stepsInUse(elements) {
  const s = new Set();
  for (const el of elements) {
    const a = getAnim(el);
    if (a && !el.isDeleted) s.add(a.step);
  }
  return [...s].sort((a, b) => a - b);
}

/**
 * Builds the playback timeline.
 * Steps play one after another; a step lasts as long as its slowest entrance.
 * @returns {{ steps: {step:number,start:number,end:number}[], total:number, starts: Map<number,number> }}
 *          (times in ms; `total` includes the hold at the end of a loop)
 */
export function buildTimeline(anims, timing = DEFAULT_TIMING) {
  const lengths = new Map();
  for (const a of anims.values()) {
    const len = (a.enter === "none" ? 0 : a.duration) + a.delay;
    lengths.set(a.step, Math.max(lengths.get(a.step) ?? 0, len));
  }
  const order = [...lengths.keys()].sort((a, b) => a - b);
  const steps = [];
  const starts = new Map();
  let t = 300; // brief blank moment before the first step
  for (const step of order) {
    const len = Math.max(lengths.get(step), 150);
    steps.push({ step, start: t, end: t + len });
    starts.set(step, t);
    t += len + timing.stepGap;
  }
  return { steps, starts, total: t - timing.stepGap + timing.endHold };
}

/**
 * Assigns consecutive steps to the given elements by position
 * (reading order: top-to-bottom rows, left-to-right within a row, or pure left-to-right).
 * Elements in the same group share a step. Returns id → step.
 */
export function autoOrder(elements, direction = "ltr") {
  const units = new Map(); // group key → { ids, x, y }
  for (const el of elements) {
    if (el.isDeleted || (el.type === "text" && el.containerId)) continue;
    const key = el.groupIds?.length ? `g:${el.groupIds[el.groupIds.length - 1]}` : el.id;
    const u = units.get(key) || { ids: [], x: Infinity, y: Infinity };
    u.ids.push(el.id);
    u.x = Math.min(u.x, el.x);
    u.y = Math.min(u.y, el.y);
    units.set(key, u);
  }
  const list = [...units.values()];
  if (direction === "ttb") list.sort((a, b) => a.y - b.y || a.x - b.x);
  else list.sort((a, b) => a.x - b.x || a.y - b.y);
  const result = new Map();
  let step = 0;
  for (const u of list) {
    step += 1;
    for (const id of u.ids) result.set(id, step);
  }
  return result;
}

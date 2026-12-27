import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { newElementWith, sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
import { DEFAULT_ANIM, EMPHASES, ENTRANCES, autoOrder, getAnim, isLinear, stepsInUse } from "./model.js";
import "./anim.css";

/** Bound text follows its container, so it isn't edited on its own. */
const editable = (el) => !el.isDeleted && !(el.type === "text" && el.containerId);

function bounds(el) {
  if (el.points?.length) {
    const xs = el.points.map((p) => p[0]), ys = el.points.map((p) => p[1]);
    return { x: el.x + Math.min(...xs), y: el.y + Math.min(...ys) };
  }
  return { x: el.x, y: el.y };
}

/** Numbered badges on the canvas showing each shape's step (one per group). */
function StepBadges({ api, version }) {
  const badges = useMemo(() => {
    const st = api.getAppState();
    const units = new Map();
    for (const el of api.getSceneElements()) {
      const a = getAnim(el);
      if (!a || !editable(el)) continue;
      const key = el.groupIds?.length ? el.groupIds[el.groupIds.length - 1] : el.id;
      const b = bounds(el);
      const u = units.get(key);
      if (!u) units.set(key, { step: a.step, x: b.x, y: b.y, emphasis: a.emphasis });
      else { u.x = Math.min(u.x, b.x); u.y = Math.min(u.y, b.y); }
    }
    return [...units.entries()].map(([key, u]) => {
      const { x, y } = sceneCoordsToViewportCoords({ sceneX: u.x, sceneY: u.y }, st);
      return { key, step: u.step, x, y, emphasis: u.emphasis };
    });
  }, [api, version]);

  return createPortal(
    <div className="ib-badges" aria-hidden>
      {badges.map((b) => (
        <span key={b.key} className="ib-badge" style={{ left: b.x - 10, top: b.y - 10 }} title={`Step ${b.step}`}>
          {b.step}{b.emphasis !== "none" ? "∿" : ""}
        </span>
      ))}
    </div>,
    document.body,
  );
}

function Field({ label, children, hint }) {
  return (
    <label className="ib-field">
      <span className="ib-field__label">{label}{hint && <em>{hint}</em>}</span>
      {children}
    </label>
  );
}

export default function AnimatePanel({ api, onPreview, onPresent, onExportSvg, onExportVideo }) {
  const [version, setVersion] = useState(0);

  // Re-render on scene/selection/scroll changes (batched to one per frame).
  useEffect(() => {
    let raf = 0;
    const unsub = api.onChange(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; setVersion((v) => v + 1); });
    });
    return () => { unsub(); cancelAnimationFrame(raf); };
  }, [api]);

  const elements = api.getSceneElements();
  const selIds = api.getAppState().selectedElementIds;
  const selected = elements.filter((e) => selIds[e.id] && editable(e));
  const anims = selected.map(getAnim);
  const animated = anims.filter(Boolean);
  const first = animated[0] || null;
  const mixed = (k) => animated.some((a) => a[k] !== first?.[k]);
  const allLinear = selected.length > 0 && selected.every(isLinear);
  const steps = stepsInUse(elements);
  const maxStep = steps.length ? steps[steps.length - 1] : 0;

  /** Applies a change to elements (by id). `fn(el)` returns the new anim or null to remove it. */
  const apply = useCallback(
    (ids, fn) => {
      const set = new Set(ids);
      api.updateScene({
        elements: api.getSceneElementsIncludingDeleted().map((el) => {
          if (!set.has(el.id)) return el;
          const next = fn(el);
          const { anim, ...rest } = el.customData || {};
          return newElementWith(el, { customData: next ? { ...rest, anim: next } : Object.keys(rest).length ? rest : undefined });
        }),
        captureUpdate: "IMMEDIATELY",
      });
    },
    [api],
  );

  const selIdsList = selected.map((e) => e.id);
  const patch = (p) => apply(selIdsList, (el) => ({ ...(getAnim(el) || DEFAULT_ANIM), ...p }));
  const enable = () => apply(selIdsList, (el) => getAnim(el) || { ...DEFAULT_ANIM, step: maxStep + 1, enter: isLinear(el) ? "draw" : "fade" });
  const disable = () => apply(selIdsList, () => null);

  const selectStep = (step) => {
    const ids = Object.fromEntries(elements.filter((e) => getAnim(e)?.step === step && editable(e)).map((e) => [e.id, true]));
    api.updateScene({ appState: { selectedElementIds: ids, selectedGroupIds: {} } });
  };

  const moveStep = (step, dir) => {
    const i = steps.indexOf(step), other = steps[i + dir];
    if (other === undefined) return;
    apply(elements.filter((e) => [step, other].includes(getAnim(e)?.step)).map((e) => e.id),
      (el) => { const a = getAnim(el); return { ...a, step: a.step === step ? other : step }; });
  };

  const runAutoOrder = (direction) => {
    const pool = selected.length > 1 ? selected : elements.filter(editable);
    const order = autoOrder(pool, direction);
    apply([...order.keys()], (el) => {
      const a = getAnim(el);
      return { ...(a || { ...DEFAULT_ANIM, enter: isLinear(el) ? "draw" : "fade" }), step: order.get(el.id) };
    });
    api.setToast({ message: `Ordered ${new Set(order.values()).size} steps ${direction === "ttb" ? "top to bottom" : "left to right"}`, duration: 2000 });
  };

  const clearAll = () => {
    if (!window.confirm("Remove all animations from this drawing?")) return;
    apply(elements.filter((e) => getAnim(e)).map((e) => e.id), () => null);
  };

  const counts = steps.map((s) => [s, elements.filter((e) => getAnim(e)?.step === s && editable(e)).length]);

  return (
    <div className="ib-anim" onKeyDown={(e) => e.stopPropagation()}>
      <StepBadges api={api} version={version} />

      <div className="ib-anim__play">
        <button className="ib-btn ib-btn--primary" onClick={onPresent} disabled={!steps.length} title="Full screen, step by step (F5)">▶ Present</button>
        <button className="ib-btn" onClick={onPreview} disabled={!steps.length} title="Play the looping animation as it will be exported">Preview</button>
      </div>

      <section className="ib-anim__section">
        {selected.length === 0 ? (
          <p className="ib-anim__hint">
            Select shapes or arrows, then give them a build step. Shapes appear in step order, and arrows can keep moving to show flow.
          </p>
        ) : (
          <>
            <div className="ib-anim__selhead">
              <b>{selected.length} selected</b>
              {animated.length === 0 ? (
                <button className="ib-btn ib-btn--primary ib-btn--sm" onClick={enable}>+ Animate</button>
              ) : (
                <button className="ib-btn ib-btn--sm ib-btn--danger" onClick={disable}>Remove animation</button>
              )}
            </div>
            {animated.length > 0 && (
              <div className="ib-anim__form">
                <Field label="Step" hint={mixed("step") ? " (mixed)" : ""}>
                  <div className="ib-stepper">
                    <button onClick={() => apply(selIdsList, (el) => { const a = getAnim(el) || DEFAULT_ANIM; return { ...a, step: Math.max(1, a.step - 1) }; })}>−</button>
                    <input
                      type="number" min="1" value={first.step}
                      onChange={(e) => { const v = parseInt(e.target.value, 10); if (v >= 1) patch({ step: v }); }}
                    />
                    <button onClick={() => apply(selIdsList, (el) => { const a = getAnim(el) || DEFAULT_ANIM; return { ...a, step: a.step + 1 }; })}>+</button>
                    <button className="ib-stepper__new" onClick={() => patch({ step: maxStep + 1 })} title="Put the selection in a new last step">New step</button>
                  </div>
                </Field>
                <Field label="Entrance" hint={mixed("enter") ? " (mixed)" : ""}>
                  <select value={first.enter} onChange={(e) => patch({ enter: e.target.value })}>
                    {ENTRANCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Field>
                {first.enter !== "none" && (
                  <Field label="Duration" hint={` ${(first.duration / 1000).toFixed(2)} s`}>
                    <input type="range" min="150" max="3000" step="50" value={first.duration} onChange={(e) => patch({ duration: +e.target.value })} />
                  </Field>
                )}
                <Field label="Delay in step" hint={` ${(first.delay / 1000).toFixed(2)} s`}>
                  <input type="range" min="0" max="3000" step="50" value={first.delay} onChange={(e) => patch({ delay: +e.target.value })} />
                </Field>
                <Field label="Then keep moving" hint={mixed("emphasis") ? " (mixed)" : ""}>
                  <select value={first.emphasis} onChange={(e) => patch({ emphasis: e.target.value })}>
                    {EMPHASES.map(([v, l]) => (
                      <option key={v} value={v} disabled={(v === "flow" || v === "dot") && !allLinear}>
                        {l}{(v === "flow" || v === "dot") && !allLinear ? " (arrows & lines)" : ""}
                      </option>
                    ))}
                  </select>
                </Field>
                {first.emphasis !== "none" && (
                  <Field label="Speed" hint={` ${first.speed.toFixed(2)}×`}>
                    <input type="range" min="0.25" max="3" step="0.25" value={first.speed} onChange={(e) => patch({ speed: +e.target.value })} />
                  </Field>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <section className="ib-anim__section">
        <h4>Steps</h4>
        {counts.length === 0 && <p className="ib-anim__hint">No steps yet.</p>}
        <ol className="ib-steps">
          {counts.map(([s, c], i) => (
            <li key={s}>
              <button className="ib-steps__main" onClick={() => selectStep(s)} title="Select the shapes in this step">
                <span className="ib-badge ib-badge--inline">{s}</span>
                {c} shape{c === 1 ? "" : "s"}
              </button>
              <button className="ib-steps__mv" onClick={() => moveStep(s, -1)} disabled={i === 0} title="Play earlier">↑</button>
              <button className="ib-steps__mv" onClick={() => moveStep(s, 1)} disabled={i === counts.length - 1} title="Play later">↓</button>
            </li>
          ))}
        </ol>
        <div className="ib-anim__row">
          <button className="ib-btn ib-btn--sm" onClick={() => runAutoOrder("ltr")} title={selected.length > 1 ? "Order the selection" : "Order every shape"}>Auto-order ⇢</button>
          <button className="ib-btn ib-btn--sm" onClick={() => runAutoOrder("ttb")} title={selected.length > 1 ? "Order the selection" : "Order every shape"}>Auto-order ⇣</button>
          <button className="ib-btn ib-btn--sm ib-btn--danger" onClick={clearAll} disabled={!steps.length}>Clear</button>
        </div>
      </section>

      <section className="ib-anim__section">
        <h4>Export</h4>
        <div className="ib-anim__row">
          <button className="ib-btn" onClick={onExportSvg} disabled={!steps.length} title="Self-playing, looping SVG for web pages, docs and GitHub READMEs">Animated SVG…</button>
          <button className="ib-btn" onClick={onExportVideo} disabled={!steps.length} title="WebM video for slides and sharing">Video (WebM)…</button>
        </div>
        <p className="ib-anim__hint">Animations are saved in the .excalidraw file, locally or on GitHub.</p>
      </section>
    </div>
  );
}

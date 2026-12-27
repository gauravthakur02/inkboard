import { useCallback, useEffect, useRef, useState } from "react";
import { buildAnimatedSvg } from "./buildSvg.js";

/**
 * Full-window player.
 * - mode "present": steps are revealed one at a time (→ / Space / click), or automatically with Play.
 * - mode "preview": plays the looping timeline exactly as the exported SVG/video will.
 */
export default function Presenter({ api, mode, onClose }) {
  const host = useRef(null);
  const [info, setInfo] = useState(null); // { steps:number[], timeline }
  const [index, setIndex] = useState(0); // number of steps revealed
  const [playing, setPlaying] = useState(mode === "preview");
  const [error, setError] = useState("");
  const [chrome, setChrome] = useState(true);
  const hideTimer = useRef(null);

  const theme = api.getAppState().theme;
  const bg = theme === "dark" ? "#121212" : api.getAppState().viewBackgroundColor || "#ffffff";

  // Build the SVG once.
  useEffect(() => {
    let cancelled = false;
    buildAnimatedSvg(
      { elements: api.getSceneElements(), appState: api.getAppState(), files: api.getFiles() },
      { mode: mode === "preview" ? "loop" : "steps", dark: theme === "dark", padding: 40 },
    ).then(({ svg, timeline }) => {
      if (cancelled || !host.current) return;
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.style.width = "100%";
      svg.style.height = "100%";
      host.current.replaceChildren(svg);
      setInfo({ steps: timeline.steps.map((s) => s.step), timeline });
    }).catch((e) => setError(e.message));
    return () => { cancelled = true; };
  }, [api, mode, theme]);

  // Present mode: reflect the current step in the SVG.
  useEffect(() => {
    if (mode !== "present" || !info || !host.current) return;
    const visible = new Set(info.steps.slice(0, index));
    for (const g of host.current.querySelectorAll(".ia")) {
      g.classList.toggle("on", visible.has(Number(g.dataset.step)));
    }
  }, [index, info, mode]);

  const total = info?.steps.length ?? 0;
  const next = useCallback(() => setIndex((i) => Math.min(total, i + 1)), [total]);
  const prev = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  // Autoplay in present mode: advance when the current step has finished.
  useEffect(() => {
    if (mode !== "present" || !playing || !info) return;
    if (index >= total) { setPlaying(false); return; }
    const cur = info.timeline.steps[index - 1];
    const wait = index === 0 ? 400 : cur.end - cur.start + 700;
    const t = setTimeout(next, wait);
    return () => clearTimeout(t);
  }, [mode, playing, index, info, total, next]);

  // Preview mode: pause/resume the CSS timeline.
  useEffect(() => {
    if (mode !== "preview" || !host.current) return;
    host.current.classList.toggle("ib-paused", !playing);
  }, [playing, mode, info]);

  const restart = () => {
    if (mode === "present") { setIndex(0); setPlaying(false); return; }
    const svg = host.current?.querySelector("svg");
    if (svg) host.current.replaceChildren(svg); // re-inserting restarts CSS animations
    setPlaying(true);
  };

  useEffect(() => {
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") onClose();
      else if (mode === "present" && ["ArrowRight", "ArrowDown", " ", "PageDown", "Enter"].includes(e.key)) { e.preventDefault(); setPlaying(false); next(); }
      else if (mode === "present" && ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); setPlaying(false); prev(); }
      else if (e.key === "Home") restart();
      else if (e.key === "End" && mode === "present") setIndex(total);
      else if (e.key.toLowerCase() === "p") setPlaying((p) => !p);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [mode, next, prev, onClose, total]);

  useEffect(() => {
    if (mode === "present") document.documentElement.requestFullscreen?.().catch(() => {});
    return () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  }, [mode]);

  const poke = () => {
    setChrome(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setChrome(false), 2500);
  };
  useEffect(() => { poke(); return () => clearTimeout(hideTimer.current); }, []);

  return (
    <div className={`ib-presenter ${theme === "dark" ? "is-dark" : ""}`} style={{ background: bg }} onMouseMove={poke}>
      <div
        className="ib-presenter__stage"
        ref={host}
        onClick={() => { if (mode === "present") { setPlaying(false); next(); } }}
      />
      {error && <div className="ib-presenter__error">Could not build the animation: {error}</div>}
      {info && total === 0 && (
        <div className="ib-presenter__error">Nothing is animated yet. Open the Animate panel and give shapes a step.</div>
      )}
      <div className={`ib-presenter__bar ${chrome ? "" : "is-hidden"}`} onClick={(e) => e.stopPropagation()}>
        {mode === "present" && (
          <>
            <button onClick={() => { setPlaying(false); prev(); }} title="Previous step (←)" disabled={index === 0}>‹</button>
            <span className="ib-presenter__count">{index === 0 ? "Start" : `Step ${index} / ${total}`}</span>
            <button onClick={() => { setPlaying(false); next(); }} title="Next step (→ / Space / click)" disabled={index >= total}>›</button>
          </>
        )}
        <button onClick={() => setPlaying((p) => !p)} title="Play / pause (P)">{playing ? "❚❚ Pause" : "▶ Play"}</button>
        <button onClick={restart} title="Restart (Home)">↺ Restart</button>
        <button onClick={onClose} title="Close (Esc)">✕ Close</button>
      </div>
    </div>
  );
}

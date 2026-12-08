import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MIME_TYPES, serializeLibraryAsJSON } from "@excalidraw/excalidraw";
import { svgToElements, lucideToSvg, placeElements, elementsBounds } from "./svgToElements.js";
import "./icons.css";

const CUSTOM_KEY = "inkboard:custom-icons";
const MAX_SHOWN = 300;
const SIZES = { S: 32, M: 48, L: 96 };

const humanize = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d)/g, "$1 $2");
const newId = () => Math.random().toString(36).slice(2, 12);

function loadCustomIcons() {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_KEY)) || [];
  } catch {
    return [];
  }
}

function LucidePreview({ nodes }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {nodes.map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

const svgDataUrl = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export default function IconsPanel({ api }) {
  const [lucide, setLucide] = useState(null);
  const [custom, setCustom] = useState(loadCustomIcons);
  const [query, setQuery] = useState("");
  const [size, setSize] = useState("M");
  const [handDrawn, setHandDrawn] = useState(false);
  const fileInput = useRef(null);

  // The built-in icon set is large, so it is only loaded the first time the tab opens.
  useEffect(() => {
    import("lucide").then(({ icons }) => {
      setLucide(Object.entries(icons).map(([name, nodes]) => ({
        id: `lucide:${name}`,
        name: humanize(name),
        search: humanize(name).toLowerCase(),
        svg: null,
        nodes,
      })));
    });
  }, []);

  useEffect(() => {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
  }, [custom]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const terms = q.split(/\s+/).filter(Boolean);
    const match = (icon) => terms.every((t) => (icon.search || icon.name.toLowerCase()).includes(t));
    const customMatches = custom.filter(match);
    const lucideMatches = (lucide || []).filter(match);
    return { custom: customMatches, lucide: lucideMatches };
  }, [query, lucide, custom]);

  /** Converts an icon to Excalidraw elements using the current colour/size/style. */
  const toElements = useCallback(
    (icon) => {
      const appState = api.getAppState();
      return svgToElements(icon.svg || lucideToSvg(icon.nodes), {
        size: SIZES[size],
        color: appState.currentItemStrokeColor || "#1e1e1e",
        roughness: handDrawn ? 1 : 0,
        background: appState.viewBackgroundColor || "#ffffff",
      });
    },
    [api, size, handDrawn],
  );

  const toLibraryItem = useCallback(
    (icon) => ({
      id: newId(),
      status: "unpublished",
      created: Date.now(),
      name: icon.name,
      elements: placeElements(toElements(icon), 0, 0),
    }),
    [toElements],
  );

  const insert = useCallback(
    (icon) => {
      try {
        const els = toElements(icon);
        const { width, height } = elementsBounds(els);
        const s = api.getAppState();
        const cx = -s.scrollX + s.width / 2 / s.zoom.value;
        const cy = -s.scrollY + s.height / 2 / s.zoom.value;
        const placed = placeElements(els, cx - width / 2, cy - height / 2);
        api.updateScene({
          elements: [...api.getSceneElementsIncludingDeleted(), ...placed],
          appState: {
            selectedElementIds: Object.fromEntries(placed.map((e) => [e.id, true])),
            selectedGroupIds: { [placed[0].groupIds[0]]: true },
          },
          captureUpdate: "IMMEDIATELY",
        });
      } catch (err) {
        api.setToast({ message: `Could not insert icon: ${err.message}`, closable: true });
      }
    },
    [api, toElements],
  );

  const addToLibrary = useCallback(
    async (icons) => {
      try {
        await api.updateLibrary({ libraryItems: icons.map(toLibraryItem), merge: true, openLibraryMenu: false });
        api.setToast({
          message: icons.length === 1 ? `Added "${icons[0].name}" to your library` : `Added ${icons.length} icons to your library`,
          duration: 2000,
        });
      } catch (err) {
        api.setToast({ message: `Could not add to library: ${err.message}`, closable: true });
      }
    },
    [api, toLibraryItem],
  );

  const onDragStart = useCallback(
    (icon, e) => {
      try {
        e.dataTransfer.setData(MIME_TYPES.excalidrawlib, serializeLibraryAsJSON([toLibraryItem(icon)]));
        e.dataTransfer.effectAllowed = "copy";
      } catch {
        e.preventDefault();
      }
    },
    [toLibraryItem],
  );

  const importFiles = useCallback(
    async (files) => {
      const added = [];
      const failed = [];
      for (const file of files) {
        if (!/\.svg$/i.test(file.name) && file.type !== "image/svg+xml") {
          failed.push(file.name);
          continue;
        }
        const svg = await file.text();
        try {
          svgToElements(svg); // validate it converts before keeping it
          added.push({ id: `custom:${newId()}`, name: file.name.replace(/\.svg$/i, ""), svg });
        } catch {
          failed.push(file.name);
        }
      }
      if (added.length) setCustom((c) => [...added, ...c]);
      api.setToast({
        message: [
          added.length && `Imported ${added.length} icon${added.length > 1 ? "s" : ""}`,
          failed.length && `Skipped ${failed.length} (not usable SVG): ${failed.slice(0, 3).join(", ")}`,
        ].filter(Boolean).join(" · "),
        closable: true,
        duration: 4000,
      });
    },
    [api],
  );

  const removeCustom = (id) => setCustom((c) => c.filter((i) => i.id !== id));

  const tile = (icon, isCustom) => (
    <div
      key={icon.id}
      className="ib-icon"
      role="button"
      tabIndex={0}
      title={`${icon.name} — click to insert, drag onto the canvas`}
      draggable
      onDragStart={(e) => onDragStart(icon, e)}
      onClick={() => insert(icon)}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && insert(icon)}
    >
      {icon.svg ? <img src={svgDataUrl(icon.svg)} alt="" draggable={false} /> : <LucidePreview nodes={icon.nodes} />}
      <button
        className="ib-icon__action ib-icon__add"
        title="Add to library"
        onClick={(e) => { e.stopPropagation(); addToLibrary([icon]); }}
      >+</button>
      {isCustom && (
        <button
          className="ib-icon__action ib-icon__remove"
          title="Remove imported icon"
          onClick={(e) => { e.stopPropagation(); removeCustom(icon.id); }}
        >×</button>
      )}
    </div>
  );

  const shownLucide = results.lucide.slice(0, MAX_SHOWN);
  const addableCount = results.custom.length + results.lucide.length;

  return (
    <div
      className="ib-icons"
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        importFiles([...e.dataTransfer.files]);
      }}
    >
      <input
        className="ib-icons__search"
        type="search"
        placeholder={lucide ? `Search ${lucide.length + custom.length} icons…` : "Loading icons…"}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        autoFocus
      />
      <div className="ib-icons__options">
        <div className="ib-seg" role="group" aria-label="Icon size">
          {Object.keys(SIZES).map((s) => (
            <button key={s} className={s === size ? "is-active" : ""} onClick={() => setSize(s)} title={`${SIZES[s]}px`}>
              {s}
            </button>
          ))}
        </div>
        <label className="ib-check" title="Draw icons with Excalidraw's sketchy style">
          <input type="checkbox" checked={handDrawn} onChange={(e) => setHandDrawn(e.target.checked)} /> Hand-drawn
        </label>
      </div>
      <div className="ib-icons__actions">
        <button onClick={() => fileInput.current?.click()}>Import SVG icons…</button>
        <button
          disabled={!query.trim() || addableCount === 0 || addableCount > 100}
          title={addableCount > 100 ? "Narrow the search to 100 icons or fewer" : "Add every icon matching the search to your library"}
          onClick={() => addToLibrary([...results.custom, ...results.lucide])}
        >
          Add {query.trim() && addableCount <= 100 ? addableCount : "results"} to library
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".svg,image/svg+xml"
          multiple
          hidden
          onChange={(e) => { importFiles([...e.target.files]); e.target.value = ""; }}
        />
      </div>
      <p className="ib-icons__hint">
        Icons use the current stroke colour. Click to insert, drag onto the canvas, or press <b>+</b> to save to your library.
      </p>

      <div className="ib-icons__scroll">
        {results.custom.length > 0 && (
          <>
            <h4>My icons</h4>
            <div className="ib-icons__grid">{results.custom.map((i) => tile(i, true))}</div>
          </>
        )}
        {lucide && (
          <>
            {results.custom.length > 0 && <h4>Lucide</h4>}
            <div className="ib-icons__grid">{shownLucide.map((i) => tile(i, false))}</div>
            {results.lucide.length > MAX_SHOWN && (
              <p className="ib-icons__hint">Showing {MAX_SHOWN} of {results.lucide.length}. Type to search for more.</p>
            )}
            {addableCount === 0 && <p className="ib-icons__hint">No icons match “{query}”.</p>}
          </>
        )}
        <p className="ib-icons__credit">
          Built-in icons: <a href="https://lucide.dev" target="_blank" rel="noreferrer">Lucide</a> (ISC license).
          Drop .svg files here to import your own.
        </p>
      </div>
    </div>
  );
}

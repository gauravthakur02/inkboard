// Load Excalidraw fonts from the app bundle (public/fonts) instead of a CDN, so it works offline.
// Must be an absolute URL: under file:// a relative path would resolve against the "null" origin.
window.EXCALIDRAW_ASSET_PATH = new URL("./", window.location.href).href;

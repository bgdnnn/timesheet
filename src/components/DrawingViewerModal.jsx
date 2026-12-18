import React, { useEffect, useState, useRef, useCallback } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfjsWorker from "pdfjs-dist/build/pdf.worker.min.js?url";
import { 
  X, 
  ArrowLeft, 
  ZoomIn, 
  ZoomOut, 
  RotateCw, 
  Download, 
  ChevronLeft, 
  ChevronRight, 
  Maximize2, 
  Minimize2,
  FileText,
  AlertCircle,
  Loader2,
  Hand,
  Scan
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { getOfflineFile, saveDetailOffline, fetchBlobWithTimeout } from "@/utils/offlineStorage";
import { toast } from "sonner";

// Configure pdfjs worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const MIN_SCALE = 1.0; // 1.0 = whole drawing fits the screen
const MAX_SCALE = 24.0;
const MAX_CANVAS_PIXELS = 8_000_000; // keep the render buffer within mobile canvas memory limits
const DETAIL_MAX_PIXELS = 6_000_000; // budget for the sharp re-render of the visible area
// iPhones report "online" with one bar of signal or wifi without internet, and a fetch
// then hangs forever. Drawings saved on the device open straight away; downloads time out.
const OPEN_DOWNLOAD_TIMEOUT_MS = 30000; // drawing not saved on the device
const REFRESH_TIMEOUT_MS = 20000; // quiet background check of a saved drawing

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

export default function DrawingViewerModal({
  item,
  isOpen,
  onClose,
  isCached,
  onToggleOffline,
  fileUrl
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isPdf, setIsPdf] = useState(true);
  const [imageUrl, setImageUrl] = useState(null);
  
  // PDF Document & Page state
  const [pdfDoc, setPdfDoc] = useState(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [numPages, setNumPages] = useState(1);
  const [rotation, setRotation] = useState(0);

  // Zoom scale state for UI display
  const [scale, setScale] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  // Raw file bytes / blob for downloading
  const [fileBlob, setFileBlob] = useState(null);

  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const transformRef = useRef(null);
  const renderTaskRef = useRef(null);
  // Sharp "detail" layer: the visible area re-rendered at the current zoom
  const detailCanvasRef = useRef(null);
  const detailTaskRef = useRef(null);
  const detailTimerRef = useRef(null);
  const detailGenRef = useRef(0);
  // What the detail canvas currently shows: zoom/pan it was rendered at and the screen
  // centre in its own coordinates, so it can follow fingers until the next re-render.
  const detailStateRef = useRef(null); // { s, pan: {x, y}, ox, oy }
  const pageInfoRef = useRef(null); // { page, rotation, fitScale, cssW, cssH, baseDensity }
  const scheduleDetailRef = useRef(null);

  // Gesture state tracking (direct DOM transform for 60/120 FPS performance)
  const gestureStateRef = useRef({
    scale: 1.0,
    pan: { x: 0, y: 0 },
    isPinching: false,
    isPanning: false,
    initialDistance: 0,
    initialScale: 1.0,
    initialPan: { x: 0, y: 0 },
    initialMidpoint: { x: 0, y: 0 },
    lastTouch: { x: 0, y: 0 },
    lastTapTime: 0,
    lastTapPos: { x: 0, y: 0 },
  });

  // Geometry: container centre/size and the drawing's untransformed (fit) size.
  // The drawing layer is centred in the container and scaled around its own centre,
  // so a drawing point p (offset from the drawing centre, unscaled) is on screen at:
  //   containerCentre + pan + scale * p
  const getGeometry = useCallback(() => {
    const container = containerRef.current;
    const layer = transformRef.current;
    if (!container || !layer) return null;
    const rect = container.getBoundingClientRect();
    // Measure the sheet itself (canvas / image), not the padded layer, so a zoomed-in
    // edge lines up with the screen edge without a dark margin
    const sheet = layer.firstElementChild || layer;
    return {
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      cw: rect.width,
      ch: rect.height,
      w: sheet.offsetWidth || layer.offsetWidth,
      h: sheet.offsetHeight || layer.offsetHeight,
    };
  }, []);

  // Keep the drawing on screen: when zoomed, you can pan exactly to each edge and no further;
  // when it is smaller than the screen in a direction, it stays centred in that direction.
  const clampPan = useCallback((s, p) => {
    const g = getGeometry();
    if (!g) return p;
    const maxX = Math.max(0, (g.w * s - g.cw) / 2);
    const maxY = Math.max(0, (g.h * s - g.ch) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, p.x)),
      y: Math.min(maxY, Math.max(-maxY, p.y)),
    };
  }, [getGeometry]);

  // Write the transform straight to the DOM (no React re-render) — used on every finger move
  const setDomTransform = useCallback((s, p, animate = false) => {
    gestureStateRef.current.scale = s;
    gestureStateRef.current.pan = p;
    if (transformRef.current) {
      transformRef.current.style.transition = animate
        ? "transform 0.25s cubic-bezier(0.2, 0, 0, 1)"
        : "none";
      transformRef.current.style.transform = `translate3d(${p.x}px, ${p.y}px, 0px) scale(${s})`;
    }
    // The sharp detail canvas lives outside the zoomed layer (screen pixels): move it with
    // the drawing until it is re-rendered for the new zoom/pan.
    const dc = detailCanvasRef.current;
    const st = detailStateRef.current;
    if (dc && st && dc.style.display !== "none") {
      const r = s / st.s;
      const tx = p.x - r * st.pan.x;
      const ty = p.y - r * st.pan.y;
      dc.style.transition = animate ? "transform 0.25s cubic-bezier(0.2, 0, 0, 1)" : "none";
      dc.style.transformOrigin = `${st.ox}px ${st.oy}px`;
      dc.style.transform = `translate(${tx}px, ${ty}px) scale(${r})`;
    }
  }, []);

  // Apply a final (clamped) transform and sync React state for the % badge
  const applyTransform = useCallback((newScale, newPan, animate = false) => {
    const s = Math.min(Math.max(newScale, MIN_SCALE), MAX_SCALE);
    const p = clampPan(s, newPan);
    setDomTransform(s, p, animate);
    setScale(s);
    setPan(p);
    scheduleDetailRef.current?.(animate ? 320 : 160);
  }, [clampPan, setDomTransform]);

  // Zoom to newScale keeping the drawing point under screen position (fx, fy) fixed
  const zoomAt = useCallback((newScale, fx, fy, animate = false) => {
    const g = getGeometry();
    const { scale: s0, pan: p0 } = gestureStateRef.current;
    const s1 = Math.min(Math.max(newScale, MIN_SCALE), MAX_SCALE);
    if (!g) {
      applyTransform(s1, p0, animate);
      return;
    }
    const px = (fx - g.cx - p0.x) / s0;
    const py = (fy - g.cy - p0.y) / s0;
    applyTransform(s1, { x: fx - g.cx - s1 * px, y: fy - g.cy - s1 * py }, animate);
  }, [getGeometry, applyTransform]);

  const zoomAtCentre = useCallback((newScale, animate = true) => {
    const g = getGeometry();
    if (!g) return applyTransform(newScale, gestureStateRef.current.pan, animate);
    zoomAt(newScale, g.cx, g.cy, animate);
  }, [getGeometry, applyTransform, zoomAt]);

  // Close on Escape key or keyboard navigation
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") handlePrevPage();
      else if (e.key === "ArrowRight") handleNextPage();
      else if (e.key === "+" || e.key === "=") handleZoomIn();
      else if (e.key === "-") handleZoomOut();
      else if (e.key === "0") handleResetZoom();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, currentPage, numPages]);

  // Load drawing binary data (online-first if connected to fetch uncropped drawing, fallback to offline IndexedDB)
  useEffect(() => {
    if (!isOpen || !item) {
      setPdfDoc(null);
      setImageUrl(null);
      setFileBlob(null);
      setError(null);
      applyTransform(1.0, { x: 0, y: 0 }, false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setError(null);
    setCurrentPage(1);
    setRotation(0);
    applyTransform(1.0, { x: 0, y: 0 }, false);

    const isImageFile = item.filename?.match(/\.(jpe?g|png|webp|svg|gif|bmp)$/i) || 
                        item.mime_type?.startsWith("image/");
    setIsPdf(!isImageFile);

    const abortCtrl = new AbortController();
    let shownDoc = null;

    async function readBytes(blob) {
      return new Uint8Array(await blob.arrayBuffer());
    }

    // Shows a drawing from its bytes. Returns false if the bytes can't be read.
    async function showFile(blobData, bytes) {
      if (!isMounted) return;
      setFileBlob(blobData);
      if (isImageFile) {
        const imgObjectUrl = URL.createObjectURL(blobData);
        setImageUrl(imgObjectUrl);
        setLoading(false);
        return;
      }
      const doc = await pdfjsLib.getDocument({
        data: bytes || (await readBytes(blobData)),
        // Production build ships these files (vite-plugins/offlineShell.js) so
        // drawings open with no network; dev server uses the CDN.
        cMapUrl: import.meta.env.PROD
          ? "/pdfjs/cmaps/"
          : "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/",
        cMapPacked: true,
        standardFontDataUrl: import.meta.env.PROD
          ? "/pdfjs/standard_fonts/"
          : "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/",
      }).promise;
      if (!isMounted) {
        doc.destroy();
        return;
      }
      // A newer server copy replaces the saved one that is already showing
      const previousDoc = shownDoc;
      shownDoc = doc;
      setPdfDoc(doc);
      if (previousDoc) setTimeout(() => previousDoc.destroy(), 0);
      setNumPages(doc.numPages);
      setCurrentPage(1);
      setLoading(false);
    }

    const serverUrl = () =>
      fileUrl || `/construction-details/${encodeURIComponent(item.id)}/view?_t=${Date.now()}`;

    async function loadData() {
      try {
        // 1. Saved on this device: open it straight away, whatever the signal.
        let cachedBlob = null;
        let cachedBytes = null;
        let legacyBlob = false;
        try {
          const cached = await getOfflineFile(item.id);
          if (cached?.objectUrl) URL.revokeObjectURL(cached.objectUrl);
          if (cached?.blob && cached.blob.size > 0) {
            // Read the bytes now: on iOS a Blob read back from storage can fail here.
            cachedBytes = await readBytes(cached.blob);
            cachedBlob = cached.blob;
            legacyBlob = !!cached.fromLegacyBlob;
          }
        } catch (cErr) {
          console.warn("Could not read offline copy:", cErr);
          cachedBlob = null;
          cachedBytes = null;
        }

        if (cachedBlob) {
          await showFile(cachedBlob, cachedBytes.slice());
          // Re-save old-format (Blob) copies as plain bytes so they keep working on iOS.
          if (legacyBlob) {
            saveDetailOffline(item, null, new Blob([cachedBytes], { type: cachedBlob.type })).catch(() => {});
          }
          // With signal, quietly check the server for a newer version (e.g. a re-cropped
          // drawing) and swap it in. Never blocks the drawing that is already showing.
          if (navigator.onLine) {
            fetchBlobWithTimeout(serverUrl(), REFRESH_TIMEOUT_MS, abortCtrl.signal)
              .then(async (fresh) => {
                if (!isMounted || !fresh || fresh.size === 0 || fresh.size === cachedBlob.size) return;
                saveDetailOffline(item, null, fresh).catch(() => {});
                await showFile(fresh);
              })
              .catch((err) => console.debug("Background refresh skipped:", err?.message || err));
          }
          return;
        }

        // 2. Not saved on this device: download it (with a time limit).
        if (!navigator.onLine) {
          throw new Error("You are offline and this drawing is not saved on this device. Connect to the network or tap Cache.");
        }
        let blobData;
        try {
          blobData = await fetchBlobWithTimeout(serverUrl(), OPEN_DOWNLOAD_TIMEOUT_MS, abortCtrl.signal);
        } catch (err) {
          if (err?.status === 401) throw new Error("Please log in to view this drawing.");
          if (err?.timedOut) {
            throw new Error("No signal: the drawing didn't download. It isn't saved on this device yet — tap Cache next time you have signal.");
          }
          if (err?.status) throw err;
          throw new Error("Couldn't reach the server and this drawing isn't saved on this device. Connect to the network and try again.");
        }

        if (!isMounted) return;
        if (!blobData || blobData.size === 0) {
          throw new Error("This drawing has 0 bytes (corrupted upload). Please re-upload it.");
        }

        await showFile(blobData);
        // Keep a copy on the device (as before), using the bytes we already have
        saveDetailOffline(item, null, blobData).catch((err) => {
          console.debug("Background offline save skipped:", err);
        });
      } catch (err) {
        if (!isMounted) return;
        console.error("Failed to load drawing viewer data:", err);
        setError(err.message || "Failed to load drawing document");
        setLoading(false);
      }
    }

    loadData();

    return () => {
      isMounted = false;
      abortCtrl.abort();
      if (imageUrl) {
        URL.revokeObjectURL(imageUrl);
      }
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch (_) {}
      }
    };
  }, [isOpen, item?.id, fileUrl, applyTransform]);

  // ---------------------------------------------------------------
  // SHARP DETAIL LAYER: when zoomed in further than the base bitmap's resolution,
  // re-render only the visible part of the sheet at the exact zoom level and lay it
  // over the base canvas. Text and lines stay crisp at any zoom.
  // ---------------------------------------------------------------
  const hideDetail = useCallback(() => {
    detailGenRef.current += 1;
    if (detailTaskRef.current) {
      try { detailTaskRef.current.cancel(); } catch { /* already finished */ }
      detailTaskRef.current = null;
    }
    if (detailCanvasRef.current) detailCanvasRef.current.style.display = "none";
    detailStateRef.current = null;
  }, []);

  const renderDetail = useCallback(async () => {
    const info = pageInfoRef.current;
    const dc = detailCanvasRef.current;
    const container = containerRef.current;
    const gs = gestureStateRef.current;
    if (!info || !dc || !container) return;
    if (gs.isPinching || gs.isPanning) return; // re-scheduled when the gesture ends

    const s = gs.scale;
    const pan = { x: gs.pan.x, y: gs.pan.y };
    const dpr = Math.min(window.devicePixelRatio || 2, 3);
    // At fit the base canvas is drawn 1:1 (or denser) and is sharp. Once zoomed, render the
    // visible part at the screen's real resolution OUTSIDE the CSS-scaled layer: iOS Safari
    // rasterises a scaled (will-change: transform) layer once and stretches it, so anything
    // inside it goes blurry when zoomed, however many pixels the canvas has.
    if (s <= 1.01) {
      hideDetail();
      return;
    }

    // Sheet position on screen, in container coordinates
    const rect = container.getBoundingClientRect();
    const W = rect.width;
    const H = rect.height;
    const sheetX = W / 2 + pan.x - (s * info.cssW) / 2;
    const sheetY = H / 2 + pan.y - (s * info.cssH) / 2;
    // Visible part of the sheet (no white outside the drawing), snapped to device pixels
    const snap = (v) => Math.round(v * dpr) / dpr;
    const x0 = snap(Math.max(0, sheetX));
    const y0 = snap(Math.max(0, sheetY));
    const x1 = snap(Math.min(W, sheetX + s * info.cssW));
    const y1 = snap(Math.min(H, sheetY + s * info.cssH));
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 1 || rh <= 1) return hideDetail();

    // Device pixels per screen CSS px (a phone screen at 3x is ~3 MP, within budget)
    let k = dpr;
    if (rw * rh * k * k > DETAIL_MAX_PIXELS) k = Math.sqrt(DETAIL_MAX_PIXELS / (rw * rh));

    const gen = ++detailGenRef.current;
    if (detailTaskRef.current) {
      try { detailTaskRef.current.cancel(); } catch { /* already finished */ }
    }

    const off = document.createElement("canvas");
    off.width = Math.max(1, Math.round(rw * k));
    off.height = Math.max(1, Math.round(rh * k));
    const octx = off.getContext("2d", { alpha: false });
    if (!octx) return; // canvas memory exhausted (iOS): keep the base view
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, off.width, off.height);

    const viewport = info.page.getViewport({
      scale: info.fitScale * s * k,
      rotation: info.rotation,
      offsetX: (sheetX - x0) * k,
      offsetY: (sheetY - y0) * k,
    });

    try {
      const task = info.page.render({ canvasContext: octx, viewport });
      detailTaskRef.current = task;
      await task.promise;
    } catch (err) {
      if (err?.name !== "RenderingCancelledException") console.debug("Detail render failed:", err);
      off.width = off.height = 0;
      return;
    }
    const now = gestureStateRef.current;
    if (
      gen !== detailGenRef.current ||
      pageInfoRef.current !== info ||
      now.scale !== s || now.pan.x !== pan.x || now.pan.y !== pan.y ||
      now.isPinching || now.isPanning
    ) {
      off.width = off.height = 0;
      return; // superseded: the view moved while rendering (a new render is scheduled)
    }

    // Swap in the finished bitmap in one go (no blank flash while rendering)
    dc.width = off.width;
    dc.height = off.height;
    const dctx = dc.getContext("2d", { alpha: false });
    if (!dctx) return;
    dctx.drawImage(off, 0, 0);
    dc.style.transition = "none";
    dc.style.transform = "none";
    dc.style.left = x0 + "px";
    dc.style.top = y0 + "px";
    dc.style.width = rw + "px";
    dc.style.height = rh + "px";
    dc.style.display = "block";
    detailStateRef.current = { s, pan, ox: W / 2 - x0, oy: H / 2 - y0 };
    off.width = off.height = 0; // free memory
  }, [hideDetail]);

  useEffect(() => {
    scheduleDetailRef.current = (delay = 160) => {
      clearTimeout(detailTimerRef.current);
      detailTimerRef.current = setTimeout(() => renderDetail(), delay);
    };
    return () => {
      clearTimeout(detailTimerRef.current);
      scheduleDetailRef.current = null;
    };
  }, [renderDetail]);

  // Render PDF page to canvas: High-resolution rasterization, full uncropped sheet
  const renderPdfPage = useCallback(async () => {
    if (!pdfDoc || !canvasRef.current || !isOpen) return;

    try {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch (_) {}
      }

      const page = await pdfDoc.getPage(currentPage);
      const canvas = canvasRef.current;
      pageInfoRef.current = null;
      hideDetail();
      const ctx = canvas.getContext("2d", { alpha: false });

      // Respect intrinsic PDF page orientation (page.rotate) plus user manual 90° rotation
      const intrinsicRotation = page.rotate || 0;
      const effectiveRotation = (intrinsicRotation + rotation) % 360;

      // Get unscaled natural viewport
      const unscaledViewport = page.getViewport({ scale: 1.0, rotation: effectiveRotation });

      // Calculate container available space (subtract padding & margins)
      const container = containerRef.current;
      const availWidth = Math.max(280, (container?.clientWidth || window.innerWidth) - 16);
      const availHeight = Math.max(280, (container?.clientHeight || (window.innerHeight - 110)) - 16);

      // Fit-to-page scale: ensures 100% of the page fits on screen with zero cropping
      const scaleX = availWidth / unscaledViewport.width;
      const scaleY = availHeight / unscaledViewport.height;
      const fitScale = Math.min(scaleX, scaleY);

      // Render internal bitmap at high resolution (at least 2.0x scale or fitScale * 2.5)
      // This ensures that when the user pinches to zoom in by hand or double taps,
      // all architectural vectors, dimensions, and text remain razor-sharp!
      // Aim for full sharpness up to ~2.5x finger zoom, capped by a pixel budget for phones.
      const dpr = Math.min(window.devicePixelRatio || 2, 3);
      const desiredScale = Math.max(fitScale * dpr * 2.5, 2.0);
      const pixelCapScale = Math.sqrt(
        MAX_CANVAS_PIXELS / (unscaledViewport.width * unscaledViewport.height)
      );
      const renderScale = Math.max(Math.min(desiredScale, pixelCapScale), fitScale * dpr);

      const viewport = page.getViewport({ scale: renderScale, rotation: effectiveRotation });

      // Set canvas internal pixel resolution (crisp render buffer)
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      // Set canvas CSS display size (exact fit to screen)
      const displayWidth = unscaledViewport.width * fitScale;
      const displayHeight = unscaledViewport.height * fitScale;
      canvas.style.width = displayWidth + "px";
      canvas.style.height = displayHeight + "px";

      // The fit size may have changed (resize / rotation): keep the current view within bounds
      applyTransform(gestureStateRef.current.scale, gestureStateRef.current.pan, false);

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const renderContext = {
        canvasContext: ctx,
        viewport,
      };

      const task = page.render(renderContext);
      renderTaskRef.current = task;
      await task.promise;

      pageInfoRef.current = {
        page,
        rotation: effectiveRotation,
        fitScale,
        cssW: displayWidth,
        cssH: displayHeight,
        baseDensity: renderScale / fitScale, // base canvas pixels per CSS px
      };
      scheduleDetailRef.current?.(60);
    } catch (err) {
      if (err?.name !== "RenderingCancelledException") {
        console.error("Error rendering PDF page:", err);
      }
    }
  }, [pdfDoc, currentPage, rotation, isOpen, applyTransform, hideDetail]);

  useEffect(() => {
    if (pdfDoc && isPdf) {
      renderPdfPage();
    }
  }, [pdfDoc, currentPage, rotation, isPdf, renderPdfPage]);

  // Window resize handler to re-fit page
  useEffect(() => {
    if (!isOpen) return;
    const handleResize = () => {
      if (pdfDoc && isPdf) {
        renderPdfPage();
      }
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [isOpen, pdfDoc, isPdf, renderPdfPage]);

  // -----------------------------------------------------------------
  // NATIVE TOUCH GESTURE CONTROLLER: pinch zoom anchored at the fingers, pan, double-tap
  // -----------------------------------------------------------------

  const handleTouchStart = useCallback((e) => {
    const gs = gestureStateRef.current;
    if (e.touches.length >= 2) {
      // Two fingers: pinch-zoom (+ pan by moving both fingers)
      e.preventDefault();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const g = getGeometry();
      const midX = (t1.clientX + t2.clientX) / 2;
      const midY = (t1.clientY + t2.clientY) / 2;

      gs.isPinching = true;
      gs.isPanning = false;
      gs.lastTapTime = 0; // a pinch is never part of a double-tap
      gs.initialDistance = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      gs.initialScale = gs.scale;
      // The drawing point under the fingers' midpoint — it stays under the fingers while pinching
      gs.anchor = g
        ? { x: (midX - g.cx - gs.pan.x) / gs.scale, y: (midY - g.cy - gs.pan.y) / gs.scale }
        : { x: 0, y: 0 };
      if (transformRef.current) transformRef.current.style.transition = "none";
      return;
    }

    if (e.touches.length === 1) {
      // Let buttons inside the viewer area (e.g. on the error card) receive normal taps
      if (e.target?.closest?.("button, a")) return;
      const t = e.touches[0];
      const now = Date.now();
      const isDoubleTap =
        now - gs.lastTapTime < 320 &&
        Math.hypot(t.clientX - gs.lastTapPos.x, t.clientY - gs.lastTapPos.y) < 40;

      if (isDoubleTap) {
        e.preventDefault();
        gs.lastTapTime = 0;
        gs.isPanning = false;
        if (gs.scale > 1.2) {
          applyTransform(1.0, { x: 0, y: 0 }, true);
        } else {
          zoomAt(2.5, t.clientX, t.clientY, true);
        }
        return;
      }

      gs.lastTapTime = now;
      gs.lastTapPos = { x: t.clientX, y: t.clientY };
      gs.lastTouch = { x: t.clientX, y: t.clientY };
      gs.isPanning = true;
      gs.isPinching = false;
      if (transformRef.current) transformRef.current.style.transition = "none";
    }
  }, [getGeometry, applyTransform, zoomAt]);

  const handleTouchMove = useCallback((e) => {
    const gs = gestureStateRef.current;
    if (e.touches.length >= 2 && gs.isPinching) {
      e.preventDefault();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const g = getGeometry();
      if (!g || gs.initialDistance < 10) return;
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const midX = (t1.clientX + t2.clientX) / 2;
      const midY = (t1.clientY + t2.clientY) / 2;

      // Allow a little rubber-band below "fit" while the fingers are down; it snaps back on release
      const s = Math.min(Math.max(gs.initialScale * (dist / gs.initialDistance), MIN_SCALE * 0.85), MAX_SCALE);
      const raw = { x: midX - g.cx - s * gs.anchor.x, y: midY - g.cy - s * gs.anchor.y };
      setDomTransform(s, clampPan(Math.max(s, MIN_SCALE), raw));
      return;
    }

    if (e.touches.length === 1 && gs.isPanning) {
      e.preventDefault();
      const t = e.touches[0];
      const dx = t.clientX - gs.lastTouch.x;
      const dy = t.clientY - gs.lastTouch.y;
      gs.lastTouch = { x: t.clientX, y: t.clientY };
      if (Math.abs(t.clientX - gs.lastTapPos.x) + Math.abs(t.clientY - gs.lastTapPos.y) > 12) {
        gs.lastTapTime = 0; // it was a drag, not a tap
      }
      if (gs.scale > 1.01) {
        setDomTransform(gs.scale, clampPan(gs.scale, { x: gs.pan.x + dx, y: gs.pan.y + dy }));
      }
    }
  }, [getGeometry, clampPan, setDomTransform]);

  const handleTouchEnd = useCallback((e) => {
    const gs = gestureStateRef.current;
    if (e.touches.length === 0) {
      if (gs.isPinching || gs.isPanning) {
        gs.isPinching = false;
        gs.isPanning = false;
        // Snap back to fit if pinched below it; otherwise settle + sync the % badge
        if (gs.scale < 1.02) applyTransform(1.0, { x: 0, y: 0 }, true);
        else applyTransform(gs.scale, gs.pan, false);
      }
    } else if (e.touches.length === 1) {
      // Lifted one finger of a pinch: continue as a one-finger pan
      const t = e.touches[0];
      gs.isPinching = false;
      gs.isPanning = true;
      gs.lastTapTime = 0;
      gs.lastTouch = { x: t.clientX, y: t.clientY };
      gs.lastTapPos = { x: t.clientX, y: t.clientY };
    }
  }, [applyTransform]);

  // Desktop: mouse wheel / trackpad pinch zooms at the cursor
  const handleWheel = useCallback((e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * (e.ctrlKey || e.metaKey ? 0.01 : 0.0015));
    const next = gestureStateRef.current.scale * factor;
    if (next <= 1.02) applyTransform(1.0, { x: 0, y: 0 }, false);
    else zoomAt(next, e.clientX, e.clientY, false);
  }, [applyTransform, zoomAt]);

  // Attach native, non-passive listeners so preventDefault() works (React's touch/wheel
  // props are passive). Re-attach whenever the viewer opens: the container only exists then.
  useEffect(() => {
    if (!isOpen) return;
    const container = containerRef.current;
    if (!container) return;

    container.addEventListener("touchstart", handleTouchStart, { passive: false });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd, { passive: false });
    container.addEventListener("touchcancel", handleTouchEnd, { passive: false });
    container.addEventListener("wheel", handleWheel, { passive: false });

    return () => {
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
      container.removeEventListener("touchcancel", handleTouchEnd);
      container.removeEventListener("wheel", handleWheel);
    };
  }, [isOpen, item?.id, handleTouchStart, handleTouchMove, handleTouchEnd, handleWheel]);

  // Re-clamp after the screen size changes (rotation, keyboard, resize)
  useEffect(() => {
    if (!isOpen) return;
    const onResize = () => {
      const gs = gestureStateRef.current;
      applyTransform(gs.scale, gs.pan, false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [isOpen, applyTransform]);

  // Desktop Mouse Drag Panning
  const handleMouseDown = (e) => {
    if (gestureStateRef.current.scale > 1.01 && e.button === 0) {
      gestureStateRef.current.isPanning = true;
      gestureStateRef.current.lastTouch = { x: e.clientX, y: e.clientY };
      if (transformRef.current) transformRef.current.style.transition = "none";
    }
  };

  const handleMouseMove = (e) => {
    const gs = gestureStateRef.current;
    if (gs.isPanning && gs.scale > 1.01) {
      const dx = e.clientX - gs.lastTouch.x;
      const dy = e.clientY - gs.lastTouch.y;
      gs.lastTouch = { x: e.clientX, y: e.clientY };
      setDomTransform(gs.scale, clampPan(gs.scale, { x: gs.pan.x + dx, y: gs.pan.y + dy }));
    }
  };

  const handleMouseUp = () => {
    const gs = gestureStateRef.current;
    if (gs.isPanning) {
      gs.isPanning = false;
      setScale(gs.scale);
      setPan(gs.pan);
      scheduleDetailRef.current?.(160);
    }
  };

  if (!isOpen || !item) return null;

  // Page Navigation Handlers
  const handlePrevPage = () => {
    if (currentPage > 1) {
      setCurrentPage((p) => p - 1);
      applyTransform(1.0, { x: 0, y: 0 }, true);
    }
  };

  const handleNextPage = () => {
    if (currentPage < numPages) {
      setCurrentPage((p) => p + 1);
      applyTransform(1.0, { x: 0, y: 0 }, true);
    }
  };

  // Button Zoom Handlers
  const handleZoomIn = () => {
    zoomAtCentre(gestureStateRef.current.scale * 1.4, true);
  };

  const handleZoomOut = () => {
    const next = gestureStateRef.current.scale / 1.4;
    if (next <= 1.05) {
      applyTransform(1.0, { x: 0, y: 0 }, true);
    } else {
      zoomAtCentre(next, true);
    }
  };

  const handleResetZoom = () => {
    applyTransform(1.0, { x: 0, y: 0 }, true);
  };

  // Fit Width Handler (fills full mobile screen width for immediate readability)
  const handleFitWidth = () => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (container && canvas) {
      const containerWidth = container.clientWidth || window.innerWidth;
      const canvasDisplayWidth = parseFloat(canvas.style.width) || canvas.width;
      if (canvasDisplayWidth > 0) {
        const targetScale = Math.max(containerWidth / canvasDisplayWidth, 1.35);
        applyTransform(targetScale, { x: 0, y: 0 }, true);
        return;
      }
    }
    applyTransform(2.0, { x: 0, y: 0 }, true);
  };

  const handleRotate = () => {
    setRotation((r) => (r + 90) % 360);
    applyTransform(1.0, { x: 0, y: 0 }, true);
  };

  const handleDownload = () => {
    if (!fileBlob) return;
    try {
      const url = URL.createObjectURL(fileBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = item.filename || `${item.name}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("Download started");
    } catch (err) {
      console.error("Download failed:", err);
      toast.error("Failed to download file");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white select-none">
      {/* Top Header Bar */}
      <header className="flex items-center justify-between px-3 sm:px-4 py-2 bg-slate-900 border-b border-white/10 shrink-0 z-20 shadow-lg">
        {/* Left: Back button & Drawing Title */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="text-gray-300 hover:text-white hover:bg-white/10 rounded-xl px-2.5 sm:px-3 h-9 flex items-center gap-1.5 shrink-0"
            title="Back to Folders"
          >
            <ArrowLeft className="h-4 w-4 text-teal-400" />
            <span className="font-semibold text-xs sm:text-sm">Back</span>
          </Button>

          <div className="min-w-0 flex-1">
            <h1 className="font-bold text-xs sm:text-base text-white truncate" title={item.name}>
              {item.name}
            </h1>
            <div className="flex items-center gap-2 text-[10px] sm:text-[11px] text-gray-400 truncate">
              {item.folder_path && (
                <span className="text-teal-400 font-mono truncate max-w-[130px] sm:max-w-xs">
                  {item.folder_path}
                </span>
              )}
              {item.size_bytes > 0 && (
                <>
                  <span>•</span>
                  <span>{formatBytes(item.size_bytes)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Center / Right: Drawing Controls */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 ml-2">
          {/* Multi-page controls */}
          {isPdf && numPages > 1 && (
            <div className="flex items-center bg-white/5 border border-white/10 rounded-xl px-1 sm:px-2 py-0.5 mr-1">
              <Button
                variant="ghost"
                size="icon"
                disabled={currentPage <= 1}
                onClick={handlePrevPage}
                className="h-7 w-7 text-gray-300 hover:text-white disabled:opacity-30"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-xs font-mono font-semibold px-1 text-gray-200">
                {currentPage}/{numPages}
              </span>
              <Button
                variant="ghost"
                size="icon"
                disabled={currentPage >= numPages}
                onClick={handleNextPage}
                className="h-7 w-7 text-gray-300 hover:text-white disabled:opacity-30"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}

          {/* Desktop Zoom controls */}
          <div className="hidden sm:flex items-center bg-white/5 border border-white/10 rounded-xl p-0.5">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleZoomOut}
              disabled={scale <= 1.0}
              title="Zoom Out"
              className="h-7 w-7 text-gray-300 hover:text-white disabled:opacity-30"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <button
              type="button"
              onClick={handleResetZoom}
              title="Click to reset zoom & fit page"
              className="text-[11px] font-mono px-2 font-bold text-teal-300 hover:text-white"
            >
              {Math.round(scale * 100)}%
            </button>
            <Button
              variant="ghost"
              size="icon"
              onClick={handleZoomIn}
              disabled={scale >= MAX_SCALE}
              title="Zoom In"
              className="h-7 w-7 text-gray-300 hover:text-white disabled:opacity-30"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
          </div>

          {/* Fit Width button */}
          <Button
            variant="ghost"
            size="sm"
            onClick={handleFitWidth}
            title="Fit to Width (Fills screen width)"
            className="hidden sm:flex items-center gap-1 h-8 px-2 text-xs text-gray-300 hover:text-teal-300 rounded-xl"
          >
            <Scan className="h-3.5 w-3.5" />
            <span>Fit Width</span>
          </Button>

          {/* Rotate button */}
          {isPdf && (
            <Button
              variant="ghost"
              size="icon"
              onClick={handleRotate}
              title="Rotate 90°"
              className="h-8 w-8 text-gray-400 hover:text-white rounded-xl"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </Button>
          )}

          {/* Download button */}
          <Button
            variant="ghost"
            size="icon"
            onClick={handleDownload}
            disabled={!fileBlob}
            title="Download drawing"
            className="h-8 w-8 text-gray-400 hover:text-emerald-400 rounded-xl"
          >
            <Download className="h-4 w-4" />
          </Button>

          {/* Close button */}
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            title="Close Viewer"
            className="h-8 w-8 text-gray-400 hover:text-white hover:bg-white/10 rounded-xl ml-1"
          >
            <X className="h-5 w-5" />
          </Button>
        </div>
      </header>

      {/* Main Drawing Canvas / Viewer Area with Pinch-to-Zoom & Pan by Hand */}
      <div 
        ref={containerRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        className={`flex-1 overflow-hidden bg-slate-950 flex items-center justify-center relative select-none ${
          scale > 1.05 ? "cursor-grab active:cursor-grabbing" : "cursor-default"
        }`}
        style={{ touchAction: "none" }}
      >
        {loading && (
          <div className="flex flex-col items-center justify-center gap-3 p-8 text-center z-10">
            <Loader2 className="h-8 w-8 text-teal-400 animate-spin" />
            <p className="text-sm font-semibold text-gray-300">Loading drawing...</p>
            <p className="text-xs text-gray-500">Preparing high-resolution view</p>
          </div>
        )}

        {error && (
          <div className="flex flex-col items-center justify-center gap-3 p-6 max-w-md text-center bg-slate-900 border border-rose-500/30 rounded-2xl shadow-2xl z-10">
            <AlertCircle className="h-10 w-10 text-rose-400" />
            <h3 className="font-bold text-base text-white">Could not display drawing</h3>
            <p className="text-xs text-rose-200">{error}</p>
            <div className="flex items-center gap-2 pt-2">
              <Button
                size="sm"
                variant="outline"
                onClick={onClose}
                className="border-white/20 text-white hover:bg-white/10"
              >
                Back to Folders
              </Button>
            </div>
          </div>
        )}

        {/* Transform Layer for 60/120 FPS Pinch-to-Zoom & Drag Pan */}
        <div
          ref={transformRef}
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0px) scale(${scale})`,
            transformOrigin: "center center",
            willChange: "transform",
            visibility: loading || error ? "hidden" : "visible",
          }}
          className="flex items-center justify-center p-2"
        >
          {isPdf ? (
            <div className="relative shadow-2xl bg-white">
              <canvas ref={canvasRef} className="bg-white max-w-none block" />
            </div>
          ) : imageUrl ? (
            <img
              src={imageUrl}
              alt={item.name}
              style={{
                transform: `rotate(${rotation}deg)`,
                transformOrigin: "center center",
              }}
              className="max-w-[92vw] max-h-[82vh] object-contain rounded-lg shadow-2xl block"
            />
          ) : null}
        </div>

        {/* Sharp re-render of the visible area at the current zoom, in screen pixels
            (outside the CSS-scaled layer so iOS Safari can't stretch it blurry) */}
        {isPdf && (
          <canvas
            ref={detailCanvasRef}
            className="absolute max-w-none pointer-events-none"
            style={{ display: "none", left: 0, top: 0 }}
          />
        )}
      </div>

      {/* Mobile Bottom Quick-Zoom & Gesture Controls Bar */}
      <footer className="sm:hidden flex items-center justify-between px-2.5 py-1.5 bg-slate-900/95 backdrop-blur-md border-t border-white/10 shrink-0 z-20">
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={handleZoomOut}
            disabled={scale <= 1.0}
            className="h-8 px-2 text-xs text-gray-300"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <button
            type="button"
            onClick={handleResetZoom}
            className="text-xs font-mono font-bold text-teal-400 px-2 py-1 rounded-lg bg-white/5 active:bg-white/10"
            title="Reset to Fit Page"
          >
            {Math.round(scale * 100)}%
          </button>
          <Button
            size="sm"
            variant="ghost"
            onClick={handleZoomIn}
            disabled={scale >= MAX_SCALE}
            className="h-8 px-2 text-xs text-gray-300"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>

          {/* Mobile Fit Width quick button */}
          <Button
            size="sm"
            variant="ghost"
            onClick={handleFitWidth}
            className="h-8 px-2 text-xs text-teal-300 bg-teal-500/10 hover:bg-teal-500/20 rounded-lg ml-0.5"
            title="Fill mobile screen width"
          >
            <Scan className="h-3 w-3 mr-1" />
            Fit Width
          </Button>
        </div>

        {/* Multi-page controls if PDF has multiple pages */}
        {isPdf && numPages > 1 ? (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={currentPage <= 1}
              onClick={handlePrevPage}
              className="h-8 px-2 text-xs text-gray-300 disabled:opacity-30"
            >
              Prev
            </Button>
            <span className="text-xs font-mono font-bold px-1 text-gray-200">
              {currentPage}/{numPages}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={currentPage >= numPages}
              onClick={handleNextPage}
              className="h-8 px-2 text-xs text-gray-300 disabled:opacity-30"
            >
              Next
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={handleRotate}
              className="h-8 px-2 text-xs text-gray-300 hover:text-white"
              title="Rotate 90 degrees"
            >
              <RotateCw className="h-3.5 w-3.5 mr-1" />
              Rotate
            </Button>
          </div>
        )}
      </footer>
    </div>
  );
}

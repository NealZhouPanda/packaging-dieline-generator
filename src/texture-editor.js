import { pointBounds } from "./svg.js";
import { supportsBoxTopology } from "./box-topology.js";
import { isPdfFile, renderPdfFirstPage } from "./pdf-texture.js";

const INITIAL_CANVAS_WIDTH = 1280;
const INITIAL_CANVAS_HEIGHT = 480;

// Packmage's artwork editor probes a 4096px canvas and falls back to 2290px
// when that allocation cannot be read back. Its 3D texture is then resized to
// the editor's output canvas instead of staying at the renderer's initial
// 2048px size.
export const OFFICIAL_ARTWORK_MAX_SIZE = 4096;
export const OFFICIAL_ARTWORK_FALLBACK_SIZE = 2290;
const EDITOR_PREVIEW_MAX_SIZE = 2048;

// The editor camera is independent of artwork placement in millimetres.
export function zoomViewAt(view, factor, x = 0.5, y = 0.5) {
  const zoom = Math.min(8, Math.max(0.25, view.zoom * factor));
  const ratio = zoom / view.zoom;
  return { zoom, panX: (x - 0.5) * (1 - ratio) + view.panX * ratio,
    panY: (y - 0.5) * (1 - ratio) + view.panY * ratio };
}

export function editorViewTransformFor(bounds, width, height, view = { zoom: 1, panX: 0, panY: 0 }) {
  const base = canvasTransformFor(bounds, width, height);
  const scale = base.scale * view.zoom;
  const offsetX = width / 2 + (base.offsetX - width / 2) * view.zoom + view.panX * width;
  const offsetY = height / 2 + (base.offsetY - height / 2) * view.zoom + view.panY * height;
  return { scale, point: (x, y) => [offsetX + (x - bounds.minX) * scale, offsetY + (y - bounds.minY) * scale],
    unpoint: (x, y) => [bounds.minX + (x - offsetX) / scale, bounds.minY + (y - offsetY) / scale] };
}

export function artworkCanvasSizeFor(bounds, maxSize = OFFICIAL_ARTWORK_MAX_SIZE) {
  if (!bounds) return { width: INITIAL_CANVAS_WIDTH, height: INITIAL_CANVAS_HEIGHT };
  const netWidth = Math.max(1, bounds.maxX - bounds.minX);
  const netHeight = Math.max(1, bounds.maxY - bounds.minY);
  const longestEdge = Math.max(1, Number(maxSize) || OFFICIAL_ARTWORK_FALLBACK_SIZE);
  const scale = longestEdge / Math.max(netWidth, netHeight);
  return {
    width: Math.max(1, Math.floor(netWidth * scale)),
    height: Math.max(1, Math.floor(netHeight * scale)),
  };
}

export function detectArtworkMaxSize() {
  if (typeof document === "undefined") return OFFICIAL_ARTWORK_FALLBACK_SIZE;
  const probe = document.createElement("canvas");
  try {
    probe.width = OFFICIAL_ARTWORK_MAX_SIZE;
    probe.height = OFFICIAL_ARTWORK_MAX_SIZE;
    const context = probe.getContext("2d");
    if (!context) return OFFICIAL_ARTWORK_FALLBACK_SIZE;
    context.fillStyle = "#ff0000";
    context.fillRect(0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[0]
      ? OFFICIAL_ARTWORK_MAX_SIZE
      : OFFICIAL_ARTWORK_FALLBACK_SIZE;
  } catch {
    return OFFICIAL_ARTWORK_FALLBACK_SIZE;
  } finally {
    // 探测后立即释放 4096×4096 临时缓冲区，避免长期占用 ~64 MB 内存。
    probe.width = 0;
    probe.height = 0;
  }
}

/**
 * Return the exact net-to-canvas transform used by the texture editor.
 *
 * The 3D preview samples the same artwork canvas, so it must use this
 * transform instead of normalising raw dieline coordinates to [0, 1].
 */
export function canvasTransformFor(bounds, canvasWidth, canvasHeight, padding = 36) {
  if (!bounds) {
    return {
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      point: () => [0, 0],
      unpoint: () => [0, 0],
    };
  }
  const netWidth = Math.max(1, bounds.maxX - bounds.minX);
  const netHeight = Math.max(1, bounds.maxY - bounds.minY);
  const scale = Math.min(
    (canvasWidth - padding * 2) / netWidth,
    (canvasHeight - padding * 2) / netHeight,
  );
  const offsetX = (canvasWidth - netWidth * scale) / 2;
  const offsetY = (canvasHeight - netHeight * scale) / 2;
  return {
    scale,
    offsetX,
    offsetY,
    point: (x, y) => [offsetX + (x - bounds.minX) * scale, offsetY + (y - bounds.minY) * scale],
    unpoint: (x, y) => [bounds.minX + (x - offsetX) / scale, bounds.minY + (y - offsetY) / scale],
  };
}

export function layerAtPoint(layers, x, y) {
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index];
    if (
      x >= layer.x
      && x <= layer.x + layer.width
      && y >= layer.y
      && y <= layer.y + layer.height
    ) return layer;
  }
  return null;
}

function imageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("贴图文件无法读取"));
    image.src = url;
  });
}

function imageDimensions(image) {
  return {
    width: image?.naturalWidth || image?.videoWidth || image?.width || 1,
    height: image?.naturalHeight || image?.videoHeight || image?.height || 1,
  };
}

function releaseLayer(layer) {
  if (layer?.url) URL.revokeObjectURL(layer.url);
}

export function arcPointsForCanvas(element) {
  const [, , cx, cy, radius, start, end] = element;
  // svg.js renders arcs from -end to -start with sweep=1. Canvas uses a
  // clockwise positive direction in screen coordinates, so unwrap the
  // positive SVG sweep instead of walking from end back to start directly.
  const sweep = ((end - start) % 360 + 360) % 360;
  const startAngle = (-end * Math.PI) / 180;
  const steps = Math.max(8, Math.ceil(sweep / 8));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = startAngle + (sweep * Math.PI * index) / (180 * steps);
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

function drawGeometryLine(context, element, transform) {
  const [type, fold] = element;
  context.strokeStyle = fold === 1 ? "#ef3f3f" : "#005cff";
  context.lineWidth = fold === 1 ? 1.5 : 1.4;
  context.setLineDash(fold === 1 ? [7, 4] : []);
  context.beginPath();

  if (type === 0) {
    context.moveTo(...transform(element[2], element[3]));
    context.lineTo(...transform(element[4], element[5]));
  } else if (type === 1) {
    for (const [index, [x, y]] of arcPointsForCanvas(element).entries()) {
      const point = transform(x, y);
      if (index === 0) context.moveTo(...point);
      else context.lineTo(...point);
    }
  } else if (type === 2) {
    for (let index = 2; index < element.length; index += 2) {
      const point = transform(element[index], element[index + 1]);
      if (index === 2) context.moveTo(...point);
      else context.lineTo(...point);
    }
  }
  context.stroke();
}

export class TextureEditor {
  constructor({ canvas, fileInput, layerList, status, onChange, viewControls }) {
    this.canvas = canvas;
    this.fileInput = fileInput;
    this.layerList = layerList;
    this.status = status;
    this.onChange = onChange;
    this.geometry = null;
    this.bounds = null;
    this.layers = [];
    this.nextLayerId = 1;
    this.activeLayerId = null;
    this.dragState = null;
    this.view = { zoom: 1, panX: 0, panY: 0 };
    this.panMode = false;
    this.viewControls = viewControls;
    this.isActive = true;
    this.dirty = true;
    this.artworkMaxSize = null;
    this.artworkCanvas = document.createElement("canvas");
    this.artworkCanvas.width = 1;
    this.artworkCanvas.height = 1;
    this.canvas.width = INITIAL_CANVAS_WIDTH;
    this.canvas.height = INITIAL_CANVAS_HEIGHT;

    fileInput.addEventListener("change", () => this.importFiles(fileInput.files));
    canvas.tabIndex = 0;
    canvas.addEventListener("pointerdown", (event) => this.startDrag(event));
    canvas.addEventListener("pointermove", (event) => this.moveDrag(event));
    canvas.addEventListener("pointerup", (event) => this.endDrag(event));
    canvas.addEventListener("pointercancel", (event) => this.endDrag(event));
    canvas.addEventListener("lostpointercapture", (event) => this.endDrag(event));
    canvas.addEventListener("keydown", (event) => this.moveActiveLayerByKeyboard(event));
    canvas.addEventListener("wheel", (event) => {
      if (!this.bounds || this.dragState) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      this.zoomView(Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.003),
        (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    }, { passive: false });
    viewControls?.zoomIn.addEventListener("click", () => this.zoomView(1.25));
    viewControls?.zoomOut.addEventListener("click", () => this.zoomView(0.8));
    viewControls?.fit.addEventListener("click", () => this.resetView());
    viewControls?.pan.addEventListener("click", () => {
      this.panMode = !this.panMode;
      viewControls.pan.setAttribute("aria-pressed", String(this.panMode));
      canvas.classList.toggle("is-panning", this.panMode);
    });
    this.resizeObserver = new ResizeObserver(() => {
      const rect = canvas.getBoundingClientRect();
      if (this.isActive && rect.width && rect.height) this.render({ syncArtwork: false });
    });
    this.resizeObserver.observe(canvas.parentElement);
  }

  getArtworkMaxSize() {
    if (this.artworkMaxSize == null) {
      this.artworkMaxSize = detectArtworkMaxSize();
    }
    return this.artworkMaxSize;
  }

  hasArtwork() {
    return this.layers.length > 0;
  }

  setActive(active) {
    const next = Boolean(active);
    this.isActive = next;
    if (next && this.dirty) {
      this.render({ syncArtwork: false });
    }
  }

  zoomView(factor, x = 0.5, y = 0.5) {
    if (!this.bounds || this.dragState) return;
    this.view = zoomViewAt(this.view, factor, x, y);
    this.render({ syncArtwork: false });
  }

  resetView() {
    if (this.dragState) return;
    this.view = { zoom: 1, panX: 0, panY: 0 };
    this.render({ syncArtwork: false });
  }

  setGeometry(geometry) {
    const previousBounds = this.bounds;
    this.geometry = supportsBoxTopology(geometry?.meta?.boxId) ? geometry : null;
    this.bounds = this.geometry ? pointBounds(this.geometry.elements) : null;
    if (previousBounds && this.bounds && (previousBounds.maxX - previousBounds.minX !== this.bounds.maxX - this.bounds.minX || previousBounds.maxY - previousBounds.minY !== this.bounds.maxY - this.bounds.minY)) {
      for (const layer of this.layers) {
        layer.x = 0;
        layer.y = 0;
        layer.width = 0;
        layer.height = 0;
      }
    }
    this.dirty = true;
    if (this.isActive === false) return;
    this.render();
  }

  async importFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length) return;
    const unsupported = files.find(
      (file) => !file.type.startsWith("image/") && !/\.svg$/i.test(file.name) && !isPdfFile(file),
    );
    if (unsupported) {
      this.setStatus("支持 PNG、JPG、SVG 或 PDF 贴图文件。", true);
      this.fileInput.value = "";
      return;
    }

    try {
      for (const file of files) {
        let url = "";
        let image;
        let name = file.name;
        let physicalWidth = 0;
        let physicalHeight = 0;
        if (isPdfFile(file)) {
          this.setStatus(`正在解析 ${file.name} 的第 1 页…`);
          const pdfLayer = await renderPdfFirstPage(file, { maxSize: this.getArtworkMaxSize() });
          image = pdfLayer.canvas;
          physicalWidth = pdfLayer.physicalWidth;
          physicalHeight = pdfLayer.physicalHeight;
          if (pdfLayer.pageCount > 1) name = `${file.name}（第 1 页 / 共 ${pdfLayer.pageCount} 页）`;
        } else {
          url = URL.createObjectURL(file);
          image = await imageFromUrl(url);
        }
        const layer = {
          id: this.nextLayerId++,
          name,
          url,
          image,
          opacity: 1,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          physicalWidth,
          physicalHeight,
        };
        this.layers.push(layer);
        this.activeLayerId = layer.id;
      }
      this.fileInput.value = "";
      this.setStatus(`${this.layers.length} 个贴图图层，已同步到 3D 预览；PDF 默认导入第 1 页。`);
      this.render();
    } catch (reason) {
      this.setStatus(reason instanceof Error ? reason.message : "贴图导入失败", true);
    }
  }

  clear() {
    for (const layer of this.layers) releaseLayer(layer);
    this.layers = [];
    this.activeLayerId = null;
    this.setStatus("已清空贴图，3D 将恢复为纸张底色。");
    this.render();
  }

  reset() {
    for (const layer of this.layers) {
      layer.x = 0;
      layer.y = 0;
      layer.width = 0;
      layer.height = 0;
    }
    this.setStatus("贴图已恢复默认铺满刀模。");
    this.render();
  }

  removeLayer(id) {
    const index = this.layers.findIndex((layer) => layer.id === id);
    if (index < 0) return;
    releaseLayer(this.layers[index]);
    this.layers.splice(index, 1);
    if (this.activeLayerId === id) this.activeLayerId = this.layers.at(-1)?.id ?? null;
    this.setStatus("贴图图层已删除。");
    this.render();
  }

  setStatus(message, isError = false) {
    this.status.textContent = message;
    this.status.classList.toggle("is-error", isError);
  }

  canvasTransform() {
    return editorViewTransformFor(this.bounds, this.canvas.width, this.canvas.height, this.view).point;
  }

  pointerNetPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return [0, 0];
    const canvasX = (event.clientX - rect.left) * this.canvas.width / rect.width;
    const canvasY = (event.clientY - rect.top) * this.canvas.height / rect.height;
    return editorViewTransformFor(this.bounds, this.canvas.width, this.canvas.height, this.view).unpoint(canvasX, canvasY);
  }

  startDrag(event) {
    if (!this.bounds || (event.button !== 0 && event.button !== 1)) return;
    if (this.panMode || event.button === 1 || event.shiftKey) {
      this.dragState = { pointerId: event.pointerId, pan: true,
        clientX: event.clientX, clientY: event.clientY, ...this.view };
      this.canvas.setPointerCapture?.(event.pointerId);
      this.canvas.classList.add("is-dragging");
      this.canvas.focus({ preventScroll: true });
      event.preventDefault();
      return;
    }
    const [x, y] = this.pointerNetPoint(event);
    const layer = layerAtPoint(this.layers, x, y);
    if (!layer) return;
    this.activeLayerId = layer.id;
    this.dragState = {
      pointerId: event.pointerId,
      layerId: layer.id,
      startX: layer.x,
      startY: layer.y,
      pointerX: x,
      pointerY: y,
    };
    this.canvas.setPointerCapture?.(event.pointerId);
    this.canvas.classList.add("is-dragging");
    this.canvas.focus({ preventScroll: true });
    this.renderLayerList();
    event.preventDefault();
  }

  moveDrag(event) {
    if (!this.dragState || this.dragState.pointerId !== event.pointerId) return;
    if (this.dragState.pan) {
      const rect = this.canvas.getBoundingClientRect();
      this.view.panX = this.dragState.panX + (event.clientX - this.dragState.clientX) / rect.width;
      this.view.panY = this.dragState.panY + (event.clientY - this.dragState.clientY) / rect.height;
      this.render({ syncArtwork: false });
      event.preventDefault();
      return;
    }
    const layer = this.layers.find(({ id }) => id === this.dragState.layerId);
    if (!layer) return;
    const [x, y] = this.pointerNetPoint(event);
    layer.x = this.dragState.startX + x - this.dragState.pointerX;
    layer.y = this.dragState.startY + y - this.dragState.pointerY;
    // Keep pointer feedback light; the high-resolution 3D texture is synced
    // once the pointer is released, matching the reference editor's workflow.
    this.render({ syncArtwork: false });
    event.preventDefault();
  }

  endDrag(event) {
    if (!this.dragState || this.dragState.pointerId !== event.pointerId) return;
    const wasPan = this.dragState.pan;
    this.dragState = null;
    this.canvas.classList.remove("is-dragging");
    if (this.canvas.hasPointerCapture?.(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    if (!wasPan) this.setStatus("贴图位置已更新，并同步到 3D 预览。");
    if (wasPan) this.render({ syncArtwork: false });
    else this.render();
    event.preventDefault();
  }

  moveActiveLayerByKeyboard(event) {
    const delta = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    }[event.key];
    if (!delta) return;
    const layer = this.layers.find(({ id }) => id === this.activeLayerId);
    if (!layer) return;
    const step = event.shiftKey ? 5 : 1;
    layer.x += delta[0] * step;
    layer.y += delta[1] * step;
    this.setStatus(`贴图已移动 ${step} mm，并同步到 3D 预览。`);
    this.render();
    event.preventDefault();
  }

  prepareCanvas() {
    const rect = this.canvas.getBoundingClientRect();
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    const size = rect.width && rect.height
      ? { width: Math.max(1, Math.round(rect.width * ratio)), height: Math.max(1, Math.round(rect.height * ratio)) }
      : artworkCanvasSizeFor(this.bounds, EDITOR_PREVIEW_MAX_SIZE);
    this.canvas.width = size.width;
    this.canvas.height = size.height;
  }

  drawArtwork(context, { includePaper = false, padding = 36, viewTransform } = {}) {
    const targetCanvas = context.canvas;
    context.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
    if (includePaper) {
      context.fillStyle = "#d7b78e";
      context.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
    }
    if (!this.bounds) return;

    const transform = viewTransform || canvasTransformFor(
      this.bounds,
      targetCanvas.width,
      targetCanvas.height,
      padding,
    ).point;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";

    for (const layer of this.layers) {
      if (!layer.width || !layer.height) {
        const imageSize = imageDimensions(layer.image);
        if (layer.physicalWidth > 0 && layer.physicalHeight > 0) {
          // Keep PDF artwork at its real-world page size in the dieline's
          // millimetre coordinate space. Raster downsampling only controls
          // clarity/memory and must not shrink the placed artwork.
          layer.width = layer.physicalWidth;
          layer.height = layer.physicalHeight;
        } else {
          const imageRatio = imageSize.height / Math.max(1, imageSize.width);
          layer.width = this.bounds.maxX - this.bounds.minX;
          layer.height = layer.width * imageRatio;
          if (layer.height > this.bounds.maxY - this.bounds.minY) {
            layer.height = this.bounds.maxY - this.bounds.minY;
            layer.width = layer.height / Math.max(0.01, imageRatio);
          }
        }
        layer.x = this.bounds.minX + ((this.bounds.maxX - this.bounds.minX) - layer.width) / 2;
        layer.y = this.bounds.minY + ((this.bounds.maxY - this.bounds.minY) - layer.height) / 2;
      }
      const [x, y] = transform(layer.x, layer.y);
      const [x2, y2] = transform(layer.x + layer.width, layer.y + layer.height);
      context.globalAlpha = layer.opacity;
      context.drawImage(layer.image, x, y, x2 - x, y2 - y);
      context.globalAlpha = 1;
    }
  }

  getArtworkCanvas({ includePaper = false } = {}) {
    if (!this.layers.length && !includePaper) {
      if (this.artworkCanvas && (this.artworkCanvas.width !== 1 || this.artworkCanvas.height !== 1)) {
        this.artworkCanvas.width = 1;
        this.artworkCanvas.height = 1;
      }
      return null;
    }
    const size = artworkCanvasSizeFor(this.bounds, this.getArtworkMaxSize());
    if (this.artworkCanvas.width !== size.width || this.artworkCanvas.height !== size.height) {
      this.artworkCanvas.width = size.width;
      this.artworkCanvas.height = size.height;
    }
    // The visible editor keeps a small margin around the dieline, while the
    // 3D texture uses the complete canvas so no pixels are wasted on padding.
    this.drawArtwork(this.artworkCanvas.getContext("2d"), { includePaper, padding: 0 });
    return this.artworkCanvas;
  }

  render({ syncArtwork = true } = {}) {
    this.dirty = false;
    this.prepareCanvas();
    const context = this.canvas.getContext("2d");
    context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.drawArtwork(context, { viewTransform: this.bounds ? this.canvasTransform() : undefined });
    if (this.viewControls) this.viewControls.value.textContent = `${Math.round(this.view.zoom * 100)}%`;
    if (this.geometry && this.bounds) {
      const transform = this.canvasTransform();
      for (const element of this.geometry.elements) drawGeometryLine(context, element, transform);
      context.setLineDash([]);
    }
    this.renderLayerList();
    // The editor stays transparent like the reference web editor. The 3D
    // preview adds its own paper color before uploading this canvas as a map.
    if (syncArtwork) this.onChange?.(this.getArtworkCanvas());
  }

  renderLayerList() {
    this.layerList.replaceChildren();
    if (!this.layers.length) {
      const empty = document.createElement("p");
      empty.className = "texture-empty";
      empty.textContent = "尚未导入贴图";
      this.layerList.append(empty);
      return;
    }
    for (const layer of this.layers) {
      const row = document.createElement("div");
      row.className = "texture-layer";
      row.classList.toggle("is-active", layer.id === this.activeLayerId);
      row.addEventListener("click", () => {
        this.activeLayerId = layer.id;
        this.canvas.focus({ preventScroll: true });
        this.renderLayerList();
      });
      const name = document.createElement("span");
      name.textContent = layer.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "texture-layer-remove";
      remove.textContent = "删除";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        this.removeLayer(layer.id);
      });
      row.append(name, remove);
      this.layerList.append(row);
    }
  }
}

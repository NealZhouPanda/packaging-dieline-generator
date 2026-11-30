import { describe, expect, it, vi } from "vitest";
import { TextureEditor, editorViewTransformFor, zoomViewAt } from "../src/texture-editor.js";

const bounds = { minX: -25, minY: -100, maxX: 1075, maxY: 400 };

describe("artwork editor camera", () => {
  it("keeps the same dieline point under the mouse when zooming", () => {
    const view = { zoom: 1.5, panX: 0.12, panY: -0.08 };
    const before = editorViewTransformFor(bounds, 1200, 700, view);
    const after = editorViewTransformFor(bounds, 1200, 700, zoomViewAt(view, 2, 0.2, 0.7));
    expect(after.unpoint(240, 490)).toEqual(before.unpoint(240, 490));
  });

  it("round trips net coordinates after zoom and pan", () => {
    const transform = editorViewTransformFor(bounds, 1800, 900, { zoom: 6, panX: -0.7, panY: 0.4 });
    const point = transform.unpoint(...transform.point(350, 225));
    expect(point[0]).toBeCloseTo(350, 10);
    expect(point[1]).toBeCloseTo(225, 10);
  });

  it("clamps zoom while preserving mouse anchoring at the limits", () => {
    for (const factor of [0.001, 1000]) {
      const initial = { zoom: 1, panX: 0, panY: 0 };
      const next = zoomViewAt(initial, factor, 0.1, 0.9);
      expect(next.zoom).toBeGreaterThanOrEqual(0.25);
      expect(next.zoom).toBeLessThanOrEqual(8);
      const before = editorViewTransformFor(bounds, 1200, 600, initial);
      const after = editorViewTransformFor(bounds, 1200, 600, next);
      const point = after.unpoint(120, 540), original = before.unpoint(120, 540);
      expect(point[0]).toBeCloseTo(original[0], 10);
      expect(point[1]).toBeCloseTo(original[1], 10);
    }
  });

  it("does not alter physical artwork placement, exported mapping or 3D when navigating", () => {
    const editor = Object.create(TextureEditor.prototype);
    const makeCanvas = () => {
      const canvas = { width: 1200, height: 600,
        getBoundingClientRect: () => ({ left: 10, top: 20, width: 1200, height: 600 }),
        classList: { remove: vi.fn() } };
      const context = { canvas, clearRect: vi.fn(), drawImage: vi.fn() };
      canvas.getContext = () => context;
      return canvas;
    };
    Object.assign(editor, { canvas: makeCanvas(), artworkCanvas: makeCanvas(), bounds,
      geometry: null, artworkMaxSize: 4096, view: { zoom: 1, panX: 0, panY: 0 },
      layers: [{ id: 1, image: {}, x: -50, y: -120, width: 1200, height: 600, opacity: 1 }],
      onChange: vi.fn(), renderLayerList: vi.fn() });
    const layer = { ...editor.layers[0] };
    editor.getArtworkCanvas();
    const exportBefore = editor.artworkCanvas.getContext().drawImage.mock.lastCall;
    editor.zoomView(4, 0.2, 0.7);
    editor.dragState = { pan: true, pointerId: 1, panX: editor.view.panX, panY: editor.view.panY, clientX: 200, clientY: 100 };
    const event = { pointerId: 1, clientX: 350, clientY: 250, preventDefault: vi.fn() };
    editor.moveDrag(event);
    editor.endDrag(event);
    editor.getArtworkCanvas();
    expect(editor.artworkCanvas.getContext().drawImage.mock.lastCall).toEqual(exportBefore);
    expect(editor.layers[0]).toEqual(layer);
    expect(editor.onChange).not.toHaveBeenCalled();
    const before = editor.view;
    const map = editorViewTransformFor(bounds, editor.canvas.width, editor.canvas.height, before);
    const [x, y] = map.point(350, 225);
    expect(editor.pointerNetPoint({ clientX: x * 1200 / editor.canvas.width + 10, clientY: y * 600 / editor.canvas.height + 20 })[0]).toBeCloseTo(350, 10);
    editor.resetView();
    expect(editor.view).toEqual({ zoom: 1, panX: 0, panY: 0 });
    expect(editor.layers[0]).toEqual(layer);
    expect(editor.onChange).not.toHaveBeenCalled();
  });
});

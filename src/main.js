import { generate0202A } from "./generator0202a.js";
import { generate0206 } from "./generator0206.js";
import { generateT004C } from "./generatorT004C.js";
import { generate0421 } from "./generator0421.js";
import { generateK016A } from "./generatorK016A.js";
import { generate0201, generateC001GX, generateE005C } from "./generators-legacy.js";
import { supportsBoxTopology } from "./box-topology.js";
import { blanksPerSheet, containerLoadCount, netArea, PRACTICAL_LOAD_FACTOR, sideSumCm, supportsNetArea, volumetricWeightKg } from "./netarea.js";
import { detectFace, remapDimensions } from "./orientation.js";
import { geometryToPdf, exportFilename, stripExportExt } from "./pdf.js";
import { geometryToSvg } from "./svg.js";
import { whiteCardCalipersFor } from "./material-options.js";
import { TextureEditor } from "./texture-editor.js";
import { ThreePreview } from "./three-preview.js";

const inputs = {
  length: document.querySelector("#length"),
  width: document.querySelector("#width"),
  depth: document.querySelector("#depth"),
};
const boxTypeSelect = document.querySelector("#boxType");
const paperTypeSelect = document.querySelector("#paperType");
const generators = Object.freeze({
  "0201": generate0201,
  "0206": generate0206,
  T004C: generateT004C,
  "0202A": generate0202A,
  "0421": generate0421,
  K016A: generateK016A,
  E005C: generateE005C,
  C001GX: generateC001GX,
});

function generateBox(parameters) {
  const generator = generators[parameters.boxType || "0201"];
  if (!generator) throw new RangeError(`Unknown box type: ${parameters.boxType}`);
  return generator(parameters);
}
// 系统层限制：批量生产常见设备（1224 型水墨印刷开槽模切机）的最大进纸幅面。
// 不在界面显示；如供应商设备不同，改这里即可。
const SHEET_MAX = Object.freeze({ width: 1200, length: 2400 });
// 白卡纸按大度平板纸 889×1194mm 估算，与瓦楞纸的 1200×2400 机台幅面不同。
const SHEET_WHITE_CARD = Object.freeze({ width: 889, length: 1194 });
function sheetSizeFor(paperType) {
  return paperType === "white-card" ? SHEET_WHITE_CARD : SHEET_MAX;
}
const materialWarning = document.querySelector("#materialWarning");
const dimRatioSelect = document.querySelector("#dimRatio");
const sideSumLimitInput = document.querySelector("#sideSumLimit");
const fluteSelect = document.querySelector("#flute");
const fluteLabel = fluteSelect?.parentElement?.querySelector("span");
const customCaliperRow = document.querySelector("#customCaliperRow");
const customCaliperInput = document.querySelector("#caliper");
const c001gxTongueStyleRow = document.querySelector("#c001gxTongueStyleRow");
const c001gxTongueStyleSelect = document.querySelector("#c001gxTongueStyle");
const t004cTongueStyleRow = document.querySelector("#t004cTongueStyleRow");
const t004cTongueStyleSelect = document.querySelector("#t004cTongueStyle");
const preview = document.querySelector("#preview");
const error = document.querySelector("#error");
const downloadButton = document.querySelector("#download");
const downloadPdfButton = document.querySelector("#downloadPdf");
const filenameInput = document.querySelector("#filename");
const snapshotButton = document.querySelector("#threeSnapshot");
const containerTypeSelect = document.querySelector("#containerType");
const viewTabs = [...document.querySelectorAll("[data-view-tab]")];
const designViews = {
  structure: document.querySelector("#preview"),
  texture: document.querySelector("#textureView"),
  three: document.querySelector("#threeView"),
};
let currentView = "structure";

let currentGeometry = null;
let currentSvg = "";
let userEditedFilename = false;
const corrugatedFluteOptions = fluteSelect?.innerHTML || "";
let materialMode = paperTypeSelect?.value === "white-card" ? "white-card" : "corrugated";
let corrugatedFluteValue = fluteSelect?.value || "5";
let whiteCardCaliperValue = "0.5";
let threePreview = null;

function setDesignView(view) {
  const supported = supportsBoxTopology(currentGeometry?.parameters?.boxType);
  const nextView = view === "structure" || supported ? view : "structure";
  currentView = nextView;
  for (const tab of viewTabs) {
    const active = tab.dataset.viewTab === nextView;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const [key, node] of Object.entries(designViews)) node.hidden = key !== nextView;
  if (nextView === "three") {
    // 标签切换时再提交一次当前画布，避免贴图页已更新但 3D 仍停留在旧材质。
    threePreview?.setTextureCanvas(textureEditor.getArtworkCanvas());
    threePreview?.resize();
  }
}

function syncDesignTabs(boxType) {
  const supported = supportsBoxTopology(boxType);
  for (const tab of viewTabs) {
    const isDesignTab = tab.dataset.viewTab !== "structure";
    tab.disabled = isDesignTab && !supported;
    tab.title = isDesignTab && !supported ? "当前盒形尚未接入贴图与 3D" : "";
  }
  if (!supported && currentView !== "structure") setDesignView("structure");
}

for (const tab of viewTabs) tab.addEventListener("click", () => setDesignView(tab.dataset.viewTab));

const textureEditor = new TextureEditor({
  canvas: document.querySelector("#textureCanvas"),
  fileInput: document.querySelector("#textureFileInput"),
  layerList: document.querySelector("#textureLayers"),
  status: document.querySelector("#textureStatus"),
  viewControls: {
    zoomIn: document.querySelector("#textureZoomIn"),
    zoomOut: document.querySelector("#textureZoomOut"),
    fit: document.querySelector("#textureViewFit"),
    pan: document.querySelector("#textureViewPan"),
    value: document.querySelector("#textureZoomValue"),
  },
  onChange: (canvas) => threePreview?.setTextureCanvas(canvas),
});

document.querySelector("#textureImport").addEventListener("click", () => document.querySelector("#textureFileInput").click());
document.querySelector("#textureReset").addEventListener("click", () => textureEditor.reset());
document.querySelector("#textureClear").addEventListener("click", () => textureEditor.clear());

threePreview = new ThreePreview({
  host: document.querySelector("#threeHost"),
  rotationInput: document.querySelector("#threeRotation"),
  rotationValue: document.querySelector("#threeRotationValue"),
  foldInput: document.querySelector("#threeFold"),
  foldValue: document.querySelector("#threeFoldValue"),
  foldButton: document.querySelector("#threeFoldToggle"),
  resetButton: document.querySelector("#threeReset"),
  paperColorInput: document.querySelector("#threePaperColor"),
  light1Input: document.querySelector("#threeLight1"),
  light2Input: document.querySelector("#threeLight2"),
  edgeTextureButtons: [...document.querySelectorAll("[data-edge-texture]")],
});

snapshotButton?.addEventListener("click", async () => {
  snapshotButton.disabled = true;
  snapshotButton.textContent = "正在生成高清图片…";
  try {
    const filename = exportFilename(`${stripExportExt(filenameInput.value)}_3D`, "png");
    const { width, height } = await threePreview.downloadSnapshot(filename);
    snapshotButton.textContent = `已保存 ${width}×${height} PNG`;
  } catch (snapshotError) {
    console.error(snapshotError);
    snapshotButton.textContent = "保存失败，请重试";
  } finally {
    window.setTimeout(() => {
      snapshotButton.disabled = false;
      snapshotButton.textContent = "保存当前视角图片";
    }, 1800);
  }
});

function syncMaterialControls() {
  if (!fluteSelect || !paperTypeSelect) return;

  const isWhiteCard = paperTypeSelect.value === "white-card";
  if (isWhiteCard) {
    if (materialMode !== "white-card") corrugatedFluteValue = fluteSelect.value;
    const allowedCalipers = whiteCardCalipersFor(boxTypeSelect?.value);
    const selectedCaliper = allowedCalipers.includes(Number(whiteCardCaliperValue))
      ? Number(whiteCardCaliperValue)
      : 0.5;
    fluteSelect.innerHTML = allowedCalipers
      .map((caliper) => `<option value="${caliper}">${caliper.toFixed(1)}</option>`)
      .join("");
    fluteSelect.value = String(selectedCaliper);
    whiteCardCaliperValue = fluteSelect.value;
  } else if (!isWhiteCard && materialMode !== "corrugated") {
    whiteCardCaliperValue = fluteSelect.value;
    fluteSelect.innerHTML = corrugatedFluteOptions;
    fluteSelect.value = corrugatedFluteValue;
  }

  materialMode = isWhiteCard ? "white-card" : "corrugated";
  if (fluteLabel) fluteLabel.textContent = isWhiteCard ? "白卡纸厚度（mm）" : "瓦楞楞型";
  customCaliperRow.hidden = isWhiteCard || fluteSelect.value !== "custom";
}

function values() {
  const dimensions = Object.fromEntries(
    Object.entries(inputs).map(([key, input]) => [key, Number(input.value)]),
  );
  dimensions.caliper =
    paperTypeSelect?.value === "white-card"
      ? Number(fluteSelect.value)
      : fluteSelect.value === "custom"
        ? Number(customCaliperInput.value)
        : Number(fluteSelect.value);
  dimensions.boxType = boxTypeSelect.value;
  dimensions.paperType = paperTypeSelect?.value || "corrugated";
  dimensions.c001gxTongueStyle = Number(c001gxTongueStyleSelect?.value || 2);
  dimensions.t004cTongueStyle = Number(t004cTongueStyleSelect?.value || 2);
  if (t004cTongueStyleRow) t004cTongueStyleRow.hidden = dimensions.boxType !== "T004C";
  if (c001gxTongueStyleRow) c001gxTongueStyleRow.hidden = dimensions.boxType !== "C001GX";
  return dimensions;
}

function makeFilename(parameters) {
  const style = parameters.boxType === "C001GX" ? `_S${parameters.c001gxTongueStyle || 2}` : parameters.boxType === "T004C" ? `_S${parameters.t004cTongueStyle || 2}` : "";
  return `${parameters.boxType || "0201"}_L${parameters.length}_W${parameters.width}_D${parameters.depth}_C${parameters.caliper}${style}`;
}

function checkMaterial(blankWidth, blankHeight, paperType) {
  const { width: maxW, length: maxL } = sheetSizeFor(paperType);
  const fits =
    (blankWidth <= maxW && blankHeight <= maxL) || (blankWidth <= maxL && blankHeight <= maxW);
  materialWarning.hidden = fits;
  materialWarning.textContent = fits
    ? ""
    : `刀模展开 ${blankWidth}×${blankHeight}mm，超过材料幅面 ${maxW}×${maxL}mm：一张纸印不下，需与供应商确认分张或拼接方案。`;
}

/** 为三个开口方向分别计算面积与每张可切数量，显示在图标上。0202A 用校准过的净面积；其他箱型用展开包络估算。 */
function refreshFaceData(current) {
  const sheet = sheetSizeFor(current.paperType);
  for (const span of document.querySelectorAll("[data-face-data]")) {
    const face = span.dataset.faceData;
    try {
      const dims = remapDimensions(current, face);
      const geometry = generateBox({
        ...dims,
        caliper: current.caliper,
        boxType: current.boxType,
        paperType: current.paperType,
        t004cTongueStyle: current.t004cTongueStyle,
      });
      const area = supportsNetArea(current.boxType)
        ? netArea(geometry.elements)
        : geometry.meta.width * geometry.meta.height;
      const count = blanksPerSheet(
        geometry.meta.width,
        geometry.meta.height,
        sheet.width,
        sheet.length,
      );
      span.textContent =
        count > 0 ? `${(area / 1e6).toFixed(3)}m²\n${count}个/张` : "超幅面";
    } catch {
      span.textContent = "超范围";
    }
  }
}

/** 按当前货柜型号，为三个开口方向分别计算装柜数：主显实际估算（理论×0.88），小字附理论满载。 */
function refreshContainerData(current) {
  const key = containerTypeSelect?.value;
  for (const cell of document.querySelectorAll("[data-container-face]")) {
    const theory = cell.parentElement.querySelector("small");
    try {
      const dims = remapDimensions(current, cell.dataset.containerFace);
      const count = containerLoadCount(
        { ...dims, caliper: current.caliper, boxType: current.boxType },
        key,
      );
      cell.textContent = count > 0 ? `${Math.floor(count * PRACTICAL_LOAD_FACTOR)} 箱` : "放不下";
      if (theory) theory.textContent = count > 0 ? `理论 ${count}` : "";
    } catch {
      cell.textContent = "—";
      if (theory) theory.textContent = "";
    }
  }
}

function update() {
  try {
    const geometry = generateBox(values());
    currentGeometry = geometry;
    currentSvg = geometryToSvg(geometry); // 预览用纯净版，不带注意事项
    if (!userEditedFilename) filenameInput.value = makeFilename(geometry.parameters);

    preview.innerHTML = currentSvg.replace(/^<\?xml[^>]+>\s*/, "");
    textureEditor.setGeometry(geometry);
    threePreview.setGeometry(geometry);
    syncDesignTabs(geometry.parameters.boxType);
    document.querySelector("#sheetWidth").textContent = `${geometry.meta.width} mm`;
    document.querySelector("#sheetHeight").textContent = `${geometry.meta.height} mm`;
    const ratio = Number(dimRatioSelect.value);
    const sideSum = sideSumCm(geometry.parameters);
    const sideLimit = Number(sideSumLimitInput.value);
    const overLimit = Number.isFinite(sideLimit) && sideLimit > 0 && sideSum > sideLimit;
    // 未超抛时不显示抛重数值（按实际重量计费，抛重无意义）
    document.querySelector("#volWeightResult").hidden = !overLimit;
    if (overLimit) {
      document.querySelector("#volWeightNote").textContent =
        `已超抛（三边和 ${sideSum.toFixed(0)}cm > ${sideLimit}cm），抛重为：`;
      document.querySelector("#volWeight").textContent =
        `${volumetricWeightKg(geometry.parameters, ratio).toFixed(1)} kg`;
    }
    checkMaterial(geometry.meta.width, geometry.meta.height, geometry.parameters.paperType);
    refreshFaceData(geometry.parameters);
    refreshContainerData(geometry.parameters);
    error.hidden = true;
    downloadButton.disabled = false;
    downloadPdfButton.disabled = false;
  } catch (reason) {
    error.textContent = reason instanceof Error ? reason.message : "请输入有效的尺寸。";
    error.hidden = false;
    downloadButton.disabled = true;
    downloadPdfButton.disabled = true;
    preview.replaceChildren();
    textureEditor.setGeometry(null);
    threePreview.setGeometry(null);
  }
}

for (const input of Object.values(inputs)) input.addEventListener("input", update);

const dimensionInputs = [inputs.length, inputs.width, inputs.depth];
for (const [index, input] of dimensionInputs.entries()) {
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.repeat ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const nextInput = dimensionInputs[index + 1];
    if (!nextInput) return;
    event.preventDefault();
    nextInput.focus();
    nextInput.select();
  });
}

const faceButtons = [...document.querySelectorAll(".face-option")];
let currentFace = detectFace({
  length: Number(inputs.length.value),
  width: Number(inputs.width.value),
  depth: Number(inputs.depth.value),
});

function syncFaceUI() {
  for (const button of faceButtons) {
    const active = button.dataset.face === currentFace;
    button.classList.toggle("active", active);
    button.setAttribute("aria-checked", String(active));
  }
}

for (const button of faceButtons) {
  button.addEventListener("click", () => {
    currentFace = button.dataset.face;
    const remapped = remapDimensions(
      {
        length: Number(inputs.length.value),
        width: Number(inputs.width.value),
        depth: Number(inputs.depth.value),
      },
      currentFace,
    );
    inputs.length.value = remapped.length;
    inputs.width.value = remapped.width;
    inputs.depth.value = remapped.depth;
    syncFaceUI();
    update();
  });
}
syncFaceUI();

fluteSelect.addEventListener("change", () => {
  if (paperTypeSelect?.value === "white-card") whiteCardCaliperValue = fluteSelect.value;
  else corrugatedFluteValue = fluteSelect.value;
  syncMaterialControls();
  update();
});
customCaliperInput.addEventListener("input", update);
dimRatioSelect.addEventListener("change", update);
sideSumLimitInput.addEventListener("input", update);
containerTypeSelect?.addEventListener("change", update);
const boxDefaults = Object.freeze({
  "0201": { length: 350, width: 190, depth: 230, paperType: "corrugated", caliper: 5 },
  "0206": { length: 350, width: 190, depth: 230, paperType: "corrugated", caliper: 3 },
  T004C: { length: 120, width: 100, depth: 200, paperType: "white-card", caliper: 0.5 },
  "0421": { length: 350, width: 190, depth: 230, paperType: "corrugated", caliper: 5 },
  K016A: { length: 350, width: 190, depth: 230, paperType: "corrugated", caliper: 3 },
  E005C: { length: 350, width: 190, depth: 230, paperType: "corrugated", caliper: 3 },
  C001GX: { length: 350, width: 190, depth: 230, paperType: "white-card", caliper: 0.5 },
});

function applyBoxDefaults(boxType) {
  const defaults = boxDefaults[boxType];
  if (!defaults) return;
  for (const key of ["length", "width", "depth"]) inputs[key].value = defaults[key];
  paperTypeSelect.value = defaults.paperType;
  syncMaterialControls();
  fluteSelect.value = String(defaults.caliper);
  if (c001gxTongueStyleRow) c001gxTongueStyleRow.hidden = boxType !== "C001GX";
  if (t004cTongueStyleRow) t004cTongueStyleRow.hidden = boxType !== "T004C";
  userEditedFilename = false;
}

boxTypeSelect.addEventListener("change", () => {
  applyBoxDefaults(boxTypeSelect.value);
  update();
});
paperTypeSelect?.addEventListener("change", () => {
  syncMaterialControls();
  update();
});
c001gxTongueStyleSelect?.addEventListener("change", () => {
  userEditedFilename = false;
  update();
});
t004cTongueStyleSelect?.addEventListener("change", () => {
  userEditedFilename = false;
  update();
});

filenameInput.addEventListener("input", () => {
  userEditedFilename = true;
});

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function downloadName(extension) {
  return exportFilename(filenameInput.value, extension);
}

downloadButton.addEventListener("click", () => {
  // 下载版：底部加注意事项条带（页面预览不带）
  download(
    downloadName("svg"),
    geometryToSvg(currentGeometry, { withNote: true }),
    "image/svg+xml;charset=utf-8",
  );
});

downloadPdfButton.addEventListener("click", () => {
  download(
    downloadName("pdf"),
    geometryToPdf(currentGeometry, {
      filename: stripExportExt(filenameInput.value),
      ratio: Number(dimRatioSelect.value),
      sideLimit: Number(sideSumLimitInput.value),
    }),
    "application/pdf",
  );
});

syncMaterialControls();
update();
setDesignView("structure");

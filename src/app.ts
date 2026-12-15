import {
    vec2,
    identityTransform,
    createScene,
    createEditorState,
    findTopmostShapeAtPoint,
    findShapeById,
    CommandHistory,
    SelectShapeCommand,
    MoveShapesCommand,
    hitTestRectHandle,
    hitTestLineHandle,
    hitTestImageHandle,
    ReorderLayerCommand,
    ResizeImageCommand,
    ResizeLineCommand,
    ResizeRectCommand,
    ResizeEllipseCommand,
    serializeScene,
    deserializeScene,
    AddShapeCommand,
    generateId,
    DeleteShapesCommand,
    hitTestEllipseHandle,
    exportSceneToSvg,
    exportCanvasImage,
    type RasterFormat,
    type RectShape,
    type EllipseShape,
    type LineShape,
    type InteractionMode,
    type Tool,
    type ImageShape,
    type Vec2,
    type BrushShape,
    getShapesCenterWorld,
    setShapeRotationCenter,
    hitTestRotateHandle,
    RotateShapeCommand,
    applyInverseTransform,
    getShapeBoundsWorld,
    getGroupBoundsWorld,
    boundsIntersect,
    CanvasRenderer,
    getCanvasPointFromClient,
    setupHighDpiCanvas,
    makeSmoothBezierPath,
} from "./engine";

import { fitCubicLeastSquares } from "./engine/geometry/fitting/fitCubic";
import { evalCubicBezier } from "./engine/geometry/fitting/cubicBezier";
import { chordLengthParameters } from "./engine/geometry/fitting/parameterize";
import { calculateFittingError } from "./engine/geometry/fitting/fittingError";
import { fitBezierSegments } from "./engine/geometry/fitting/fitPath";
import { refineParameters } from "./engine/geometry/fitting/refineParameters";

import { identityViewport, screenToWorld } from "./engine/math/viewport";


function buildDemoScene() {
    // return createScene(); // -> use this for a blank canvas
    const scene = createScene();

    const rectTransform = identityTransform();
    rectTransform.position = vec2(100, 80);
    rectTransform.rotation = Math.PI / 12;

    const ellipseTransform = identityTransform();
    ellipseTransform.position = vec2(500, 250);
    ellipseTransform.rotation = Math.PI / 10;

    const rect: RectShape = {
        type: "rect",
        id: "rect1",
        origin: vec2(0, 0),
        width: 220,
        height: 120,
        transform: rectTransform,
        style: {
            fill: "rgb(70, 144, 229)",
            stroke: "#111111",
            strokeWidth: 2,
        },
    };

    const ellipse: EllipseShape = {
        type: "ellipse",
        id: "ellipse1",
        center: vec2(0, 0),
        radiusX: 90,
        radiusY: 55,
        transform: ellipseTransform,
        style: {
            fill: "rgb(0, 125, 27)",
            stroke: "rgb(0, 0, 0)",
            strokeWidth: 2,
        },
    };

    scene.nodes.push(
        { type: "shape", shape: rect },
        { type: "shape", shape: ellipse }
    );

    return scene;
}

function makeRectFromDrag(startPoint: { x: number; y: number }, endPoint: { x: number; y: number }, id: string): RectShape {
    const x = Math.min(startPoint.x, endPoint.x);
    const y = Math.min(startPoint.y, endPoint.y);
    const width = Math.abs(endPoint.x - startPoint.x);
    const height = Math.abs(endPoint.y - startPoint.y);

    return {
        type: "rect",
        id,
        origin: vec2(x, y),
        width,
        height,
        transform: identityTransform(),
        style: {
            fill: "#60a5fa55",
            stroke: "#2563eb",
            strokeWidth: 2,
        },
    };

    // function allows the drag to work in any direction
}

function makeEllipseFromDrag(
    startPoint: { x: number; y: number },
    endPoint: { x: number; y: number },
    id: string
): EllipseShape {
    const centerX = (startPoint.x + endPoint.x) / 2;
    const centerY = (startPoint.y + endPoint.y) / 2;
    const radiusX = Math.abs(endPoint.x - startPoint.x) / 2;
    const radiusY = Math.abs(endPoint.y - startPoint.y) / 2;

    return {
        type: "ellipse",
        id,
        center: vec2(centerX, centerY),
        radiusX,
        radiusY,
        transform: identityTransform(),
        style: {
            fill: "#fca5a555",
            stroke: "#5c1f1f",
            strokeWidth: 2,
        },
    };
}

function makeBoundsFromPoints(a: { x: number; y: number }, b: { x: number; y: number }) {
    return {
        min: {
            x: Math.min(a.x, b.x),
            y: Math.min(a.y, b.y),
        },
        max: {
            x: Math.max(a.x, b.x),
            y: Math.max(a.y, b.y),
        },
    };
}

function makeLineFromDrag(
    startPoint: { x: number; y: number },
    endPoint: { x: number; y: number },
    id: string,
    preview = false
): LineShape {
    return {
        type: "line",
        id,
        start: vec2(startPoint.x, startPoint.y),
        end: vec2(endPoint.x, endPoint.y),
        transform: identityTransform(),
        style: {
            stroke: preview ? "#7777" : "#000000",
            strokeWidth: preview ? 1 : 2,
        },
    };
}

function pointInsideBounds(
    point: { x: number; y: number },
    bounds: { min: { x: number; y: number }; max: { x: number; y: number } }
): boolean {
    return (
        point.x >= bounds.min.x &&
        point.x <= bounds.max.x &&
        point.y >= bounds.min.y &&
        point.y <= bounds.max.y
    )
}

function main(): void {
    const canvas = document.getElementById("editor-canvas") as HTMLCanvasElement;
    if (!canvas) {
        throw new Error("Canvas element #editor-canvas not found");
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) {
        throw new Error("2D canvas context could not be created");
    }

    // retina / high-dpi (sharper stroke) canvas:
    const {
        width: canvasWidth,
        height: canvasHeight,
    } = setupHighDpiCanvas(
        canvas,
        ctx
    );

    const viewport = identityViewport();
    const scene = buildDemoScene();
    const editorState = createEditorState(scene);
    const history = new CommandHistory();
    const renderer = new CanvasRenderer(ctx, () => render()); // callback is important because image loading is asynchronous

    function importImageFile(file: File, dropPoint?: Vec2): void {
        const allowedTypes = [
            "image/png",
            "image/jpeg",
            "image/webp",
        ];

        if (!allowedTypes.includes(file.type)) {
            console.error("Unsupported image type:", file.type);
            return;
        }

        const reader = new FileReader();

        reader.onload = () => {
            if (typeof reader.result !== "string") return;

            const src = reader.result;
            const image = new Image();

            image.onload = () => {
                const maxWidth = canvasWidth * 0.8;
                const maxHeight = canvasHeight * 0.8;

                const scale = Math.min(
                    1,
                    maxWidth / image.naturalWidth,
                    maxHeight / image.naturalHeight
                );

                const width = image.naturalWidth * scale;
                const height = image.naturalHeight * scale;

                const transform = identityTransform();

                if (dropPoint) {
                    transform.position = vec2(
                        dropPoint.x - width / 2,
                        dropPoint.y - height / 2
                    );
                } else {
                    transform.position = vec2(
                        (canvasWidth - width) / 2,
                        (canvasHeight - height) / 2
                    );
                }

                const imageShape: ImageShape = {
                    type: "image",
                    id: generateId("image"),
                    origin: vec2(0, 0),
                    width,
                    height,
                    src,
                    opacity: 1,
                    transform,

                };

                history.execute(
                    new AddShapeCommand(
                        editorState,
                        imageShape
                    )
                );

                editorState.selectedShapeId = imageShape.id;
                editorState.selectedShapeIds = [
                    imageShape.id,
                ];

                render();
            };

            image.src = src;
        };

        reader.readAsDataURL(file);
    }

    // mouse coordinates - into -> canvas-screen coordinates
    function getCanvasScreenPoint(
        clientX: number,
        clientY: number
    ): Vec2 {
        const rect = canvas.getBoundingClientRect();

        return {
            x: clientX - rect.left,
            y: clientY - rect.top,
        };
    }

    // mouse interactions helper. operates in world coordinates, not screen coordinates
    function getCanvasWorldPoint(
        clientX: number,
        clientY: number
    ): Vec2 {
        const screenPoint = getCanvasScreenPoint(
            clientX,
            clientY
        );

        return screenToWorld(
            screenPoint,
            viewport
        );
    }

    // zoom feature function
    function zoomAtPoint(
        screenPoint: Vec2,
        zoomFactor: number
    ): void {
        // dtermine world-space point that is currently beneath the cursor
        const worldPoint = screenToWorld(
            screenPoint,
            viewport
        );

        const nextZoom = Math.max(
            0.25,
            Math.min(
                8,
                viewport.zoom * zoomFactor
            )
        );

        viewport.zoom = nextZoom;

        // recalculate pan so that the world point remains beneath the mouse after zooming
        viewport.pan.x = screenPoint.x - worldPoint.x * viewport.zoom;

        viewport.pan.y = screenPoint.y - worldPoint.y * viewport.zoom;

        updateZoomLabel();
        render();
    }

    function updateZoomLabel(): void {

    }



    let activeTool: Tool = "select";

    /* a colon (after currentStyle) denotes the TYPE. semi colons are used to separate properties; 
       = assigns the properties of the OBJECT currentStyle. commas are used to separate */
    let currentStyle: {
        fill: string | undefined;
        stroke: string | undefined;
        strokeWidth: number;
    } = {
        fill: "rgb(70, 144, 229)",
        stroke: "rgb(0, 0, 0)",
        strokeWidth: 2,
    };

    const bringForwardButton = document.getElementById("bring-forward") as HTMLButtonElement | null;
    const bringFrontButton = document.getElementById("bring-front") as HTMLButtonElement | null;
    const brushToolButton = document.getElementById("brush-tool") as HTMLButtonElement | null;
    const ellipseToolButton = document.getElementById("ellipse-tool") as HTMLButtonElement | null;
    const eraserToolButton = document.getElementById("eraser-tool") as HTMLButtonElement | null;
    const exportButton = document.getElementById("export-button") as HTMLButtonElement | null;
    const exportFormat = document.getElementById("export-format") as HTMLSelectElement | null;
    const fillColorInput = document.getElementById("fill-color") as HTMLInputElement | null;
    const imageInput = document.getElementById("image-input") as HTMLInputElement | null;
    const layersList = document.getElementById("layers-list") as HTMLDivElement | null;
    const lineToolButton = document.getElementById("line-tool") as HTMLButtonElement | null;
    const loadButton = document.getElementById("load-scene") as HTMLButtonElement | null;
    const maskTraceToolButton = document.getElementById("mask-trace") as HTMLButtonElement | null;
    const multiSelectToolButton = document.getElementById("multi-select") as HTMLButtonElement | null;
    const noFillInput = document.getElementById("no-fill") as HTMLInputElement | null;
    const noStrokeInput = document.getElementById("no-stroke") as HTMLInputElement | null;
    const saveButton = document.getElementById("save-scene") as HTMLButtonElement | null;
    const selectToolButton = document.getElementById("tool-select") as HTMLButtonElement | null;
    const sendBackButton = document.getElementById("send-back") as HTMLButtonElement | null;
    const sendBackwardButton = document.getElementById("send-backward") as HTMLButtonElement | null;
    const strokeColorInput = document.getElementById("stroke-color") as HTMLInputElement | null;
    const strokeWidthInput = document.getElementById("stroke-width") as HTMLInputElement | null;
    const rectToolButton = document.getElementById("rect-tool") as HTMLButtonElement | null;


    if (
        !saveButton || !loadButton ||
        !exportButton || !selectToolButton ||
        !multiSelectToolButton || !rectToolButton ||
        !ellipseToolButton || !lineToolButton ||
        !fillColorInput || !strokeColorInput ||
        !strokeWidthInput || !imageInput ||
        !bringForwardButton || !bringFrontButton ||
        !sendBackButton || !sendBackwardButton ||
        !layersList || !noFillInput ||
        !noStrokeInput || !brushToolButton ||
        !eraserToolButton || !maskTraceToolButton
    ) {
        console.error("Save/load/export/etc buttons not found");
        return;
    }

    const fillColor = fillColorInput;
    const strokeColor = strokeColorInput;
    const strokeWidth = strokeWidthInput;
    const layers = layersList;
    const noFill = noFillInput;
    const noStroke = noStrokeInput;

    const testCurve = {
        p0: { x: 0, y: 0 },
        p1: { x: 0, y: 100 },
        p2: { x: 100, y: 100 },
        p3: { x: 100, y: 0 },
    };

    const actualParameters = [0, 0.25, 0.5, 0.75, 1];

    const samples = actualParameters.map(t => evalCubicBezier(testCurve, t));

    // deliberately inaccurate estimates
    let estimatedParams = [0, 0.35, 0.58, 0.82, 1];

    const initialError = calculateFittingError(
        samples,
        estimatedParams,
        testCurve
    );

    // perform five rounds of refinement
    for (let i = 0; i < 5; i++) {
        estimatedParams = refineParameters(
            samples,
            estimatedParams,
            testCurve
        );

        console.log(`Refinement ${i + 1}:`, estimatedParams);

    }

    const finalError = calculateFittingError(
        samples,
        estimatedParams,
        testCurve
    );

    console.log("Actual:", actualParameters);
    console.log("Refined:", estimatedParams);

    console.log("Initial squared error:", initialError.maxSquaredError);
    console.log("Final squared error:", finalError.maxSquaredError);

    console.assert(finalError.maxSquaredError < initialError.maxSquaredError, "expected refinement to reduce the error")

    function applyCurrentStyleToSelection(): void {
        const ids = editorState.selectedShapeIds.length > 0
            ? editorState.selectedShapeIds
            : editorState.selectedShapeId
                ? [editorState.selectedShapeId]
                : []
            ;

        for (const id of ids) {
            const shape = findShapeById(editorState.scene, id);
            if (!shape) continue;

            if (shape.type === "image") {
                continue;
            }

            if (shape.type !== "line") {
                shape.style.fill = currentStyle.fill;
            }

            shape.style.stroke = currentStyle.stroke;
            shape.style.strokeWidth = currentStyle.strokeWidth;
        }

        render();
    }

    function applyLayerOrder(
        visualShapeIds: string[]
    ): void {
        const beforeNodes = [...editorState.scene.nodes];

        /* Panel order: front -> back
           
           Scene order: back -> front

           Reverse the panel order before putting the shapes back into scene.nodes
        */
        const sceneOrderIds = [...visualShapeIds].reverse();

        const shapeNodesById = new Map(
            editorState.scene.nodes
                .filter((node) => node.type === "shape")
                .map((node) => [
                    node.shape.id,
                    node,
                ])
        );

        const reorderedShapeNodes = sceneOrderIds
            .map((id) => shapeNodesById.get(id))
            .filter((node) => node !== undefined);

        let shapeIndex = 0;

        const afterNodes = editorState.scene.nodes.map(
            (node) => {
                if (node.type !== "shape") {
                    return node;
                }

                const replacement = reorderedShapeNodes[shapeIndex];

                shapeIndex++;

                return replacement ?? node;
            }
        );

        history.execute(
            new ReorderLayerCommand(
                editorState,
                beforeNodes,
                afterNodes
            )
        );

        render();
    }

    function focusLayerRow(shapeId: string): void {
        const rows = layers.querySelectorAll<HTMLElement>(
            ".layer-row"
        );

        for (const row of Array.from(rows)) {
            if (row.dataset.layerId === shapeId) {
                row.focus();
                return;
            }
        }
    }

    function getSelectedShapeIndex(): number {
        if (!editorState.selectedShapeId) {
            return -1;
        }

        return editorState.scene.nodes.findIndex(
            (node) =>
                node.type === "shape" &&
                node.shape.id === editorState.selectedShapeId
        );
    }

    function renderLayersPanel(): void {
        layers.replaceChildren();

        const shapeNodes = editorState.scene.nodes
            .filter((node) => node.type === "shape");

        const visualNodes = [...shapeNodes].reverse();

        for (const node of visualNodes) {
            const shape = node.shape;

            const row = document.createElement('button');

            row.type = "button";
            row.className = "layer-row";
            row.draggable = true;
            row.dataset.layerId = shape.id;

            if (editorState.selectedShapeIds.includes(shape.id) || editorState.selectedShapeId === shape.id) {
                row.classList.add("selected");
            }

            if (shape.type === "rect") {
                row.textContent = "Rectangle";
            } else if (shape.type === "ellipse") {
                row.textContent = "Ellipse";
            } else if (shape.type === "line") {
                row.textContent = "Line";
            } else if (shape.type === "image") {
                row.textContent = "Image";
            }

            layers.appendChild(row);
        }
    }

    function syncActiveToolButtons(): void {
        selectToolButton?.classList.toggle("active-tool", activeTool === "select");

        multiSelectToolButton?.classList.toggle("active-tool", activeTool === "multi-select");

        rectToolButton?.classList.toggle("active-tool", activeTool === "rect");

        ellipseToolButton?.classList.toggle("active-tool", activeTool === "ellipse");

        lineToolButton?.classList.toggle("active-tool", activeTool === "line");

        brushToolButton?.classList.toggle("active-tool", activeTool === "eraser");

        eraserToolButton?.classList.toggle("activeTool", activeTool === "eraser");

        maskTraceToolButton?.classList.toggle("active-tool", activeTool === "mask-trace");

    }

    function syncPaletteToShape(shapeId: string): void {
        const selected = findShapeById(editorState.scene, shapeId);
        if (!selected) return;

        if (!selected || selected.type === "image") {
            return;
        }

        if (selected.type !== "line") {
            if (selected.style.fill) {
                fillColor.value = selected.style.fill;

                currentStyle.fill = selected.style.fill;

                noFill.checked = false;
                fillColor.disabled = false;
            } else {
                currentStyle.fill = undefined;

                noFill.checked = true;
                fillColor.disabled = true;
            }
        }

        if (selected.style.stroke) {
            strokeColor.value = selected.style.stroke;
            currentStyle.stroke = selected.style.stroke;

            noStroke.checked = false;
            strokeColor.disabled = false;
        } else {
            currentStyle.stroke = undefined;

            noStroke.checked = true;
            strokeColor.disabled = true;
        }

        if (selected.style.strokeWidth !== undefined) {
            strokeWidth.value = String(selected.style.strokeWidth);
            currentStyle.strokeWidth = selected.style.strokeWidth;
        }
    }

    bringForwardButton.addEventListener("click", () => {
        const index = getSelectedShapeIndex();

        if (index === -1 || index >= editorState.scene.nodes.length - 1) {
            return;
        }

        const beforeNodes = [...editorState.scene.nodes];
        const afterNodes = [...editorState.scene.nodes];

        [
            afterNodes[index],
            afterNodes[index + 1]
        ] = [
                afterNodes[index + 1],
                afterNodes[index]
            ];

        history.execute(
            new ReorderLayerCommand(
                editorState,
                beforeNodes,
                afterNodes
            )
        );

        render();
    });

    bringFrontButton.addEventListener("click", () => {
        const index = getSelectedShapeIndex();

        if (index === -1 || index === editorState.scene.nodes.length - 1) {
            return;
        }

        const beforeNodes = [...editorState.scene.nodes];
        const afterNodes = [...editorState.scene.nodes];

        const [node] = afterNodes.splice(index, 1);

        afterNodes.push(node); // pushes node to the very end (visually on top)

        history.execute(
            new ReorderLayerCommand(
                editorState,
                beforeNodes,
                afterNodes
            )
        );

        render();
    });

    brushToolButton.addEventListener("click", () => {
        activeTool = "brush";
        syncActiveToolButtons();
    });

    ellipseToolButton.addEventListener("click", () => {
        activeTool = "ellipse";

        syncActiveToolButtons();

        console.log("Active tool: ellipse");
    });

    eraserToolButton.addEventListener("click", () => {
        activeTool = "eraser";
        syncActiveToolButtons();
    });

    exportButton.addEventListener("click", () => {
        const format = exportFormat?.value;

        if (format === "svg") {
            exportSceneToSvg(
                editorState.scene,
                canvasWidth,
                canvasHeight
            );

            return;
        }

        if (
            format === "png" ||
            format === "jpeg" ||
            format === "webp"
        ) {
            renderSceneOnly();

            exportCanvasImage(
                canvas,
                format as RasterFormat
            );

            render();
        }
    });

    fillColorInput.addEventListener("input", () => {
        noFillInput.checked = false;
        fillColor.disabled = false;

        currentStyle.fill = fillColorInput.value;

        applyCurrentStyleToSelection();
    });

    imageInput.addEventListener("change", () => {
        const file = imageInput.files?.[0];

        if (!file) return;

        const allowedTypes = [
            "image/png",
            "image/jpeg",
            "image/webp",
        ];

        if (!allowedTypes.includes(file.type)) {
            console.error("Unsupported image type:", file.type);
            return;
        }

        const reader = new FileReader();

        reader.onload = () => {
            if (typeof reader.result !== "string") return;

            const src = reader.result;
            const image = new Image();

            image.onload = () => {
                const maxWidth = canvasWidth * 0.8;
                const maxHeight = canvasHeight * 0.8;

                const scale = Math.min(
                    1,
                    maxWidth / image.naturalWidth,
                    maxHeight / image.naturalHeight
                );

                const width = image.naturalWidth * scale;
                const height = image.naturalHeight * scale;

                const transform = identityTransform();

                transform.position = vec2(
                    (canvasWidth - width) / 2,
                    (canvasHeight - height) / 2
                );

                const imageShape: ImageShape = {
                    type: "image",
                    id: generateId("image"),
                    origin: vec2(0, 0),
                    width,
                    height,
                    src,
                    opacity: 1,
                    transform,
                };

                history.execute(
                    new AddShapeCommand(editorState, imageShape)
                );

                editorState.selectedShapeId = imageShape.id;
                editorState.selectedShapeIds = [imageShape.id];

                render();
            };

            image.src = src;
        };

        reader.readAsDataURL(file);
    });

    loadButton.addEventListener("click", () => {
        const json = localStorage.getItem("logo-editor-scene");

        if (!json) {
            console.log("No saved scene found");
            return;
        }

        const loadedScene = deserializeScene(json);
        editorState.scene.nodes = loadedScene.nodes;
        editorState.selectedShapeId = null;
        interaction = { type: "idle" };

        console.log("Scene loaded");
        render();
    });

    lineToolButton.addEventListener("click", () => {
        activeTool = "line";

        syncActiveToolButtons();

        console.log("Active tool: line")
    });

    maskTraceToolButton.addEventListener("click", () => {
        activeTool = "mask-trace";
        syncActiveToolButtons();
        console.log("Active tool: mask-trace");
    });

    multiSelectToolButton.addEventListener("click", () => {
        activeTool = "multi-select";

        syncActiveToolButtons();

        console.log("Active tool: multi-select");
    });

    noFillInput.addEventListener("change", () => {
        if (noFillInput.checked) {
            currentStyle.fill = undefined;
            fillColor.disabled = true;
        } else {
            currentStyle.fill = fillColor.value;
            fillColor.disabled = false;
        }

        applyCurrentStyleToSelection();
    });

    noStrokeInput.addEventListener("change", () => {
        if (noStrokeInput.checked) {
            currentStyle.stroke = undefined;
            strokeColor.disabled = true;
        } else {
            currentStyle.stroke = strokeColor.value;
            strokeColor.disabled = false;
        }

        applyCurrentStyleToSelection();
    });

    rectToolButton.addEventListener("click", () => {
        activeTool = "rect";

        syncActiveToolButtons();

        console.log("Active tool: rect");
    });

    saveButton.addEventListener("click", () => {
        const json = serializeScene(editorState.scene);
        localStorage.setItem("logo-editor-scene", json);
        console.log("Scene saved");
    });

    selectToolButton.addEventListener("click", () => {
        activeTool = "select";

        syncActiveToolButtons();

        console.log("Active tool: select");
    });

    sendBackwardButton.addEventListener("click", () => {
        const index = getSelectedShapeIndex();

        if (index <= 0) {
            return;
        }

        const beforeNodes = [...editorState.scene.nodes];
        const afterNodes = [...editorState.scene.nodes];

        [
            afterNodes[index],
            afterNodes[index - 1]
        ] = [
                afterNodes[index - 1],
                afterNodes[index]
            ];

        history.execute(
            new ReorderLayerCommand(
                editorState,
                beforeNodes,
                afterNodes
            )
        );

        render();
    });

    sendBackButton.addEventListener("click", () => {
        const index = getSelectedShapeIndex();

        if (index <= 0) return;

        const beforeNodes = [...editorState.scene.nodes];
        const afterNodes = [...editorState.scene.nodes];

        const [node] = afterNodes.splice(index, 1);

        afterNodes.unshift(node); // puts layer at 0 index, the furthest-back item

        history.execute(
            new ReorderLayerCommand(
                editorState,
                beforeNodes,
                afterNodes
            )
        );

        render();
    });

    strokeColorInput.addEventListener("input", () => {
        noStrokeInput.checked = false;
        strokeColor.disabled = false;

        currentStyle.stroke = strokeColorInput.value;

        applyCurrentStyleToSelection();
    });

    strokeWidthInput.addEventListener("input", () => {
        currentStyle.strokeWidth = Number(strokeWidthInput.value) || 0;
        applyCurrentStyleToSelection();
    });

    canvas.addEventListener("dragover", (event) => {
        event.preventDefault();

        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "copy";
        }
    });

    canvas.addEventListener("drop", (event) => {
        event.preventDefault();

        const files = event.dataTransfer?.files;

        if (!files || files.length === 0) {
            return;
        }

        const file = files[0];

        const dropPoint = getCanvasPointFromClient(
            canvas,
            event.clientX,
            event.clientY
        );

        importImageFile(file, dropPoint);
    });

    canvas.addEventListener("wheel", (event) => {
        // on Mac, option + scroll activates the canvas zoom
        if (!event.altKey) {
            return;
        }

        event.preventDefault();

        const screenPoint = getCanvasScreenPoint(
            event.clientX,
            event.clientY
        );

        const zoomFactor = Math.exp(
            -event.deltaY * 0.002
        );

        zoomAtPoint(
            screenPoint,
            zoomFactor
        );
    },
    { passive: false }
);

    let interaction: InteractionMode = { type: "idle" };

    function render(): void {
        if (!ctx) return;

        ctx.save();

        // apply viewport position
        ctx.translate(
            viewport.pan.x,
            viewport.pan.y
        );

        // apply viewport zoom
        ctx.scale(
            viewport.zoom,
            viewport.zoom
        )

        try {
            renderer.renderScene(editorState.scene);

            // Multi-selected shapes
            for (const selectedId of editorState.selectedShapeIds) {
                if (selectedId === editorState.selectedShapeId) continue;

                const shape = findShapeById(editorState.scene, selectedId);

                if (shape) {
                    renderer.renderBounds(shape, { color: "rgb(22, 163, 74)" });
                }
            }

            if (editorState.selectedShapeIds.length > 1) {
                const groupBounds = getGroupBoundsWorld(
                    editorState.scene,
                    editorState.selectedShapeIds
                );

                if (groupBounds) {
                    renderer.renderMarquee(groupBounds);
                }
            }

            // Primary selected shape
            if (editorState.selectedShapeId) {
                const shape = findShapeById(
                    editorState.scene,
                    editorState.selectedShapeId
                );

                if (shape) {
                    renderer.renderBounds(shape, { color: "#16a34a" });
                    renderer.renderRotateHandle(shape);

                    if (shape.type === "rect") {
                        renderer.renderRectHandles(shape);
                    }

                    if (shape.type === "ellipse") {
                        renderer.renderEllipseHandles(shape);
                    }

                    if (shape.type === "line") {
                        renderer.renderLineHandles(shape);
                    }

                    if (shape.type === "image") {
                        renderer.renderImageHandles(shape);
                    }
                }
            }

            if (
                editorState.hoveredShapeId &&
                editorState.hoveredShapeId !== editorState.selectedShapeId
            ) {
                const hoveredShape = findShapeById(
                    editorState.scene, editorState.hoveredShapeId
                );

                if (hoveredShape) {
                    renderer.renderBounds(hoveredShape, { color: "#94a3b8" })
                }
            }

            if (interaction.type === "marquee-selecting") {
                const marqueeBounds = makeBoundsFromPoints(
                    interaction.startPoint,
                    interaction.currentPoint
                );

                renderer.renderMarquee(marqueeBounds);
            }

            if (interaction.type === "creating-mask") {
                const image = findShapeById(
                    editorState.scene,
                    interaction.imageId
                );

                if (image && image.type === "image" && interaction.rawPoints.length >= 2) {
                    const previewPath = makeSmoothBezierPath(
                        interaction.rawPoints,
                        false,
                        2
                    );

                    renderer.renderMaskPreview(previewPath, image.transform);
                }
            }

        } finally {
            ctx.restore();
        }


        renderLayersPanel(); // every time scene changes, the layer panel says sync-ed
    }


    function renderSceneOnly(): void {
        renderer.renderScene(editorState.scene);
    }

    syncActiveToolButtons();

    canvas.addEventListener("mousedown", (event) => {
        const point = getCanvasWorldPoint(
            event.clientX,
            event.clientY
        );
        // const rect = canvas.getBoundingClientRect();

        // const point = vec2(
        //     event.clientX - rect.left,
        //     event.clientY - rect.top
        // );

        if (activeTool === "rect") {
            const previewShapeId = generateId("rect");

            const previewRect = makeRectFromDrag(point, point, previewShapeId);
            editorState.scene.nodes.push({ type: "shape", shape: previewRect });

            editorState.selectedShapeId = previewShapeId;
            interaction = {
                type: "creating-rect",
                startPoint: point,
                previewShapeId,
            };

            render();
            return;
        }

        if (activeTool === "ellipse") {
            const previewShapeId = generateId("ellipse");

            const previewEllipse = makeEllipseFromDrag(point, point, previewShapeId);
            editorState.scene.nodes.push({ type: "shape", shape: previewEllipse });
            interaction = {
                type: "creating-ellipse",
                startPoint: point,
                previewShapeId,
            };

            render();
            return;
        }

        if (activeTool === "line") {
            const previewShapeId = generateId("line");

            const previewLine = makeLineFromDrag(point, point, previewShapeId, true);
            editorState.scene.nodes.push({ type: "shape", shape: previewLine });

            editorState.selectedShapeId = previewShapeId;
            interaction = {
                type: "creating-line",
                startPoint: point,
                previewShapeId,
            };

            render();
            return;
        }

        if (activeTool === "brush") {
            const previewShapeId = generateId("brush");

            const rawPoints = [
                vec2(point.x, point.y),
            ]

            const brushShape: BrushShape = {
                type: "brush",
                id: previewShapeId,
                path: makeSmoothBezierPath(
                    rawPoints,
                    false,
                    2
                ),
                transform: identityTransform(),
                style: {
                    fill: undefined,
                    // brush color comes from the current fill color
                    stroke: currentStyle.fill ?? "rgb(0, 0, 0)",
                    strokeWidth: 6,

                },
            };

            editorState.scene.nodes.push({
                type: "shape",
                shape: brushShape,
            });

            interaction = {
                type: "creating-brush",
                previewShapeId,
                rawPoints,
                lastPointer: point,
            };

            render();
            return;
        }

        if (activeTool === "mask-trace") {
            if (!editorState.selectedShapeId) {
                console.warn("select an image before tracing a mask");

                return;
            }

            const image = findShapeById(
                editorState.scene,
                editorState.selectedShapeId
            );

            if (!image || image.type !== "image") {

                console.warn("Trace mask requires a selected image.");
                return;
            }

            const localPoint = applyInverseTransform(point, image.transform);

            interaction = {
                type: "creating-mask",
                imageId: image.id,
                rawPoints: [localPoint],
                lastPointer: point,
            };

            render();
            return;
        }

        if (editorState.selectedShapeId) {
            const selectedShape = findShapeById(editorState.scene, editorState.selectedShapeId);

            if (selectedShape && hitTestRotateHandle(point, selectedShape)) {
                const fixedWorldCenter = getShapesCenterWorld(selectedShape);
                const startPointerAngle = Math.atan2(point.y - fixedWorldCenter.y, point.x - fixedWorldCenter.x);

                interaction = {
                    type: "rotating",
                    shapeId: selectedShape.id,
                    fixedWorldCenter,
                    startPointerAngle,
                    startRotation: selectedShape.transform.rotation,
                };

                render();
                return;
            }
        }

        if (editorState.selectedShapeId) {
            const selectedShape = findShapeById(editorState.scene, editorState.selectedShapeId);

            if (selectedShape && selectedShape.type === "rect") {
                const handle = hitTestRectHandle(point, selectedShape);

                if (handle) {
                    interaction = {
                        type: "resizing-rect",
                        shapeId: selectedShape.id,
                        handle,
                        startPointer: point,
                        startLeft: selectedShape.origin.x,
                        startTop: selectedShape.origin.y,
                        startRight: selectedShape.origin.x + selectedShape.width,
                        startBottom: selectedShape.origin.y + selectedShape.height,
                    };

                    render();
                    return;
                }
            }

            if (selectedShape && selectedShape.type === "ellipse") {
                const handle = hitTestEllipseHandle(point, selectedShape);

                if (handle) {
                    interaction = {
                        type: "resizing-ellipse",
                        shapeId: selectedShape.id,
                        handle,
                        startPointer: point,
                        startCenter: { ...selectedShape.center },
                        startRadiusX: selectedShape.radiusX,
                        startRadiusY: selectedShape.radiusY,
                    };

                    render();
                    return;
                }
            }

            if (selectedShape && selectedShape.type === "line") {
                const handle = hitTestLineHandle(point, selectedShape);

                if (handle) {
                    interaction = {
                        type: "resizing-line",
                        shapeId: selectedShape.id,
                        handle,
                        startStart: { ...selectedShape.start },
                        startEnd: { ...selectedShape.end },
                    };

                    render();
                    return;
                }
            }

            if (selectedShape && selectedShape.type === "image") {
                const handle = hitTestImageHandle(
                    point,
                    selectedShape
                );

                if (handle) {
                    const left = selectedShape.origin.x;
                    const top = selectedShape.origin.y;
                    const right = selectedShape.origin.x + selectedShape.width;
                    const bottom = selectedShape.origin.y + selectedShape.height;

                    let fixedCorner: Vec2;

                    if (handle === "nw") {
                        fixedCorner = {
                            x: right,
                            y: bottom,
                        };
                    } else if (handle === "ne") {
                        fixedCorner = {
                            x: left,
                            y: bottom,
                        };
                    } else if (handle === "sw") {
                        fixedCorner = {
                            x: right,
                            y: top,
                        };
                    } else {
                        fixedCorner = {
                            x: left,
                            y: top,
                        };
                    }

                    interaction = {
                        type: "resizing-image",
                        shapeId: selectedShape.id,
                        handle,
                        startOrigin: {
                            ...selectedShape.origin,
                        },
                        startWidth: selectedShape.width,
                        startHeight: selectedShape.height,
                        fixedCorner,
                        aspectRatio:
                            selectedShape.width /
                            selectedShape.height,
                    };

                    render();
                    return;
                }
            }
        }

        const hit = findTopmostShapeAtPoint(point, editorState.scene);

        const groupBounds = editorState.selectedShapeIds.length > 1
            ? getGroupBoundsWorld(editorState.scene, editorState.selectedShapeIds)
            : null;

        const clickedInsideGroupBounds = groupBounds !== null && pointInsideBounds(point, groupBounds);

        if (hit && activeTool === "multi-select") {
            if (editorState.selectedShapeIds.includes(hit.id)) {
                editorState.selectedShapeIds = editorState.selectedShapeIds.filter(
                    (id) => id !== hit.id
                );
            } else {
                editorState.selectedShapeIds = [
                    ...editorState.selectedShapeIds,
                    hit.id
                ];
            }

            editorState.selectedShapeId =
                editorState.selectedShapeIds.length === 1
                    ? editorState.selectedShapeIds[0]
                    : null;

            interaction = { type: "idle" };
            render();
            return;
        }

        if (hit) {

            const clickedSelectedShape = editorState.selectedShapeIds.includes(hit.id);

            const shapeIds = clickedSelectedShape && editorState.selectedShapeIds.length > 1
                ? editorState.selectedShapeIds
                : [hit.id];

            if (!clickedSelectedShape) {
                editorState.selectedShapeIds = [hit.id];
                editorState.selectedShapeId = hit.id;
            }

            syncPaletteToShape(hit.id);

            interaction = {
                type: "dragging",
                shapeIds,
                dragStart: point,
                lastPointer: point,
            };
        } else if (clickedInsideGroupBounds) {
            interaction = {
                type: "dragging",
                shapeIds: [...editorState.selectedShapeIds],
                dragStart: point,
                lastPointer: point,
            };
        } else {
            editorState.selectedShapeId = null;
            editorState.selectedShapeIds = [];

            interaction = {
                type: "marquee-selecting",
                startPoint: point,
                currentPoint: point,
            };
        }

        render();
    });

    canvas.addEventListener("mousemove", (event) => {

        const point = getCanvasWorldPoint(
            event.clientX,
            event.clientY
        );

        // const rect = canvas.getBoundingClientRect();

        // const point = vec2(
        //     event.clientX - rect.left,
        //     event.clientY - rect.top
        // );

        if (interaction.type === "creating-brush") {
            const distance = Math.hypot(
                point.x - interaction.lastPointer.x,
                point.y - interaction.lastPointer.y
            );

            if (distance < 2) {
                return;
            }

            const rawPoints = [
                ...interaction.rawPoints,
                vec2(point.x, point.y),
            ];


            const shape = findShapeById(
                editorState.scene,
                interaction.previewShapeId
            );

            if (!shape || shape.type !== "brush") {
                return;
            }

            shape.path = makeSmoothBezierPath(
                rawPoints,
                false,
                2
            );

            interaction = {
                ...interaction,
                rawPoints,
                lastPointer: point,
            };

            // const lastPoint = shape.points[shape.points.length - 1];

            // if (distance >= 2) {    // prevents storing tons of nearly identical points for tiny mouse mvmts.
            //     shape.points.push(
            //         vec2(
            //             point.x,
            //             point.y
            //         )
            //     );
            // }

            render();
            return;
        }

        if (interaction.type === "creating-ellipse") {
            const shape = findShapeById(editorState.scene, interaction.previewShapeId);

            if (!shape || shape.type !== "ellipse") return;

            const preview = makeEllipseFromDrag(
                interaction.startPoint,
                point,
                interaction.previewShapeId
            );

            shape.center = preview.center;
            shape.radiusX = preview.radiusX;
            shape.radiusY = preview.radiusY;

            render();
            return;
        }

        if (interaction.type === "creating-line") {
            const shape = findShapeById(editorState.scene, interaction.previewShapeId);

            if (!shape || shape.type !== "line") return;

            const preview = makeLineFromDrag(
                interaction.startPoint,
                point,
                interaction.previewShapeId,
                true
            );

            shape.start = preview.start;
            shape.end = preview.end;

            render();
            return;
        }

        if (interaction.type === "creating-mask") {
            const distance = Math.hypot(
                point.x - interaction.lastPointer.x,
                point.y - interaction.lastPointer.y
            );

            if (distance < 2) {
                return;
            }

            const image = findShapeById(
                editorState.scene,
                interaction.imageId
            );

            if (!image || image.type !== "image") {
                return;
            }

            const localPoint = applyInverseTransform(
                point,
                image.transform
            );

            interaction = {
                ...interaction,
                rawPoints: [
                    ...interaction.rawPoints,
                    localPoint,
                ],
                lastPointer: point,
            };

            render();
            return;
        }

        if (interaction.type === "creating-rect") {
            const shape = findShapeById(editorState.scene, interaction.previewShapeId);

            if (!shape || shape.type !== "rect") return;

            const preview = makeRectFromDrag(
                interaction.startPoint,
                point,
                interaction.previewShapeId
            );

            shape.origin = preview.origin;
            shape.width = preview.width;
            shape.height = preview.height;

            render();
            return;
        }

        if (interaction.type === "dragging") {
            canvas.style.cursor = "grabbing";
        }

        if (interaction.type === "idle") {
            const hit = findTopmostShapeAtPoint(point, editorState.scene);
            editorState.hoveredShapeId = hit ? hit.id : null;

            canvas.style.cursor = hit ? "move" : "default";

            if (editorState.selectedShapeId) {
                const selectedShape = findShapeById(editorState.scene, editorState.selectedShapeId);

                if (selectedShape) {
                    if (hitTestRotateHandle(point, selectedShape)) {
                        canvas.style.cursor = "grab";
                    }

                    if (selectedShape.type === "rect" && hitTestRectHandle(point, selectedShape)) {
                        canvas.style.cursor = "nwse-resize";
                    }

                    if (selectedShape.type === "ellipse" && hitTestEllipseHandle(point, selectedShape)) {
                        canvas.style.cursor = "crosshair";
                    }

                    if (selectedShape.type === "line" && hitTestLineHandle(point, selectedShape)) {
                        canvas.style.cursor = "pointer";
                    }

                    if (selectedShape.type === "image") {
                        const imageHandle = hitTestImageHandle(
                            point,
                            selectedShape
                        );

                        if (imageHandle === "nw" || imageHandle === "se") {
                            canvas.style.cursor = "nwse-resize";
                        }

                        if (imageHandle === "ne" || imageHandle === "sw") {
                            canvas.style.cursor = "nesw-resize";
                        }
                    }
                }
            }

            render();
        }

        if (interaction.type === "marquee-selecting") {
            interaction = {
                ...interaction,
                currentPoint: point,
            };

            render();
            return;
        }

        if (interaction.type === "resizing-ellipse") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);
            if (!shape || shape.type !== "ellipse") return;

            const localPoint = applyInverseTransform(point, shape.transform);
            const minRadius = 5;

            let newRadiusX = interaction.startRadiusX;
            let newRadiusY = interaction.startRadiusY;

            if (interaction.handle === "e") {
                newRadiusX = Math.max(minRadius, localPoint.x - interaction.startCenter.x);
            } else if (interaction.handle === "w") {
                newRadiusX = Math.max(minRadius, interaction.startCenter.x - localPoint.x);
            } else if (interaction.handle === "s") {
                newRadiusY = Math.max(minRadius, localPoint.y - interaction.startCenter.y);
            } else if (interaction.handle === 'n') {
                newRadiusY = Math.max(minRadius, interaction.startCenter.y - localPoint.y);
            } else if (interaction.handle === "se") {
                newRadiusX = Math.max(minRadius, localPoint.x - interaction.startCenter.x);
                newRadiusY = Math.max(minRadius, localPoint.y - interaction.startCenter.y);
            } else if (interaction.handle === "sw") {
                newRadiusX = Math.max(minRadius, interaction.startCenter.x - localPoint.x);
                newRadiusY = Math.max(minRadius, localPoint.y - interaction.startCenter.y);
            } else if (interaction.handle === "ne") {
                newRadiusX = Math.max(minRadius, localPoint.x - interaction.startCenter.x);
                newRadiusY = Math.max(minRadius, interaction.startCenter.y - localPoint.y);
            } else if (interaction.handle === "nw") {
                newRadiusX = Math.max(minRadius, interaction.startCenter.x - localPoint.x);
                newRadiusY = Math.max(minRadius, interaction.startCenter.y - localPoint.y);
            }

            shape.center = { ...interaction.startCenter };
            shape.radiusX = newRadiusX;
            shape.radiusY = newRadiusY;

            render();
            return;
        }

        if (interaction.type === "resizing-image") {
            const shape = findShapeById(
                editorState.scene,
                interaction.shapeId
            );

            if (!shape || shape.type !== "image") {
                return;
            }

            const localPoint = applyInverseTransform(
                point,
                shape.transform
            );

            const fixed = interaction.fixedCorner;
            const ratio = interaction.aspectRatio;

            const rawWidth = Math.abs(
                localPoint.x - fixed.x
            );

            const rawHeight = Math.abs(
                localPoint.y - fixed.y
            );

            const minSize = 20;

            let width: number;
            let height: number;

            /* whichever mouse dimension has moved further
            relative to the image's aspect ratio controls the resize */
            if (rawHeight === 0 || rawWidth / rawHeight > ratio) {
                width = Math.max(minSize, rawWidth);
                height = width / ratio;
            } else {
                height = Math.max(
                    minSize / ratio,
                    rawHeight
                );

                width = height * ratio;

                if (width < minSize) {
                    width = minSize;
                    height = width / ratio;
                }
            }

            let movingX: number;
            let movingY: number;

            if (interaction.handle === "nw" || interaction.handle === "sw") {
                movingX = fixed.x - width;
            } else {
                movingX = fixed.x + width;
            }

            if (interaction.handle === "nw" || interaction.handle === "ne") {
                movingY = fixed.y - height;
            } else {
                movingY = fixed.y + height;
            }

            shape.origin = {
                x: Math.min(fixed.x, movingX),
                y: Math.min(fixed.y, movingY),
            };

            shape.width = width;
            shape.height = height;

            render();
            return;
        }

        if (interaction.type === "resizing-line") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);
            if (!shape || shape.type !== "line") return;

            // allows resizing to work correctly even if the line has been rotated:
            const localPoint = applyInverseTransform(point, shape.transform);

            if (interaction.handle === "start") {
                shape.start = localPoint;
            } else {
                shape.end = localPoint;
            }

            render();
            return;
        }

        if (interaction.type === "resizing-rect") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);
            if (!shape || shape.type !== "rect") return;

            const localPoint = applyInverseTransform(point, shape.transform);

            let left = interaction.startLeft;
            let top = interaction.startTop;
            let right = interaction.startRight;
            let bottom = interaction.startBottom;

            if (interaction.handle === "se") {
                right = localPoint.x;
                bottom = localPoint.y;
            } else if (interaction.handle === "sw") {
                left = localPoint.x;
                bottom = localPoint.y;
            } else if (interaction.handle === "ne") {
                right = localPoint.x;
                top = localPoint.y
            } else if (interaction.handle === "nw") {
                left = localPoint.x;
                top = localPoint.y;
            }

            const minSize = 10;

            if (right - left < minSize) {
                if (interaction.handle === "sw" || interaction.handle === "nw") {
                    left = right - minSize;
                } else {
                    right = left + minSize;
                }
            }

            if (bottom - top < minSize) {
                if (interaction.handle === "nw" || interaction.handle === "ne") {
                    top = bottom - minSize;
                } else {
                    bottom = top + minSize;
                }
            }

            shape.origin = { x: left, y: top };
            shape.width = right - left;
            shape.height = bottom - top;

            render();
            return;
        }

        if (interaction.type === "rotating") {
            canvas.style.cursor = "grabbing";

            const shape = findShapeById(editorState.scene, interaction.shapeId);
            if (!shape) return;

            const currentAngle = Math.atan2(
                point.y - interaction.fixedWorldCenter.y,
                point.x - interaction.fixedWorldCenter.x
            );

            const delta = currentAngle - interaction.startPointerAngle;
            const newRotation = interaction.startRotation + delta;
            // shape.transform.rotation = interaction.startRotation + delta;

            setShapeRotationCenter(
                shape,
                newRotation,
                interaction.fixedWorldCenter
            );

            render();
            return;
        }

        if (interaction.type !== "dragging") return;

        const dx = point.x - interaction.lastPointer.x;
        const dy = point.y - interaction.lastPointer.y;

        for (const id of interaction.shapeIds) {
            const shape = findShapeById(editorState.scene, id);
            if (!shape) continue;

            shape.transform.position.x += dx;
            shape.transform.position.y += dy;
        }

        interaction = {
            ...interaction,
            lastPointer: point,
        };

        render();
    });

    canvas.addEventListener("mouseup", (event) => {
        
        const point = getCanvasWorldPoint(
            event.clientX,
            event.clientY
        );
        // const rect = canvas.getBoundingClientRect();

        // const point = vec2(
        //     event.clientX - rect.left,
        //     event.clientY - rect.top
        // );

        if (interaction.type === "creating-brush") {
            const shape = findShapeById(
                editorState.scene,
                interaction.previewShapeId
            );

            const previewId = interaction.previewShapeId;

            if (shape && shape.type === "brush") {
                shape.path = makeSmoothBezierPath(
                    interaction.rawPoints,
                    false,
                    2
                );

                editorState.scene.nodes =
                    editorState.scene.nodes.filter(
                        (node) => !(
                            node.type === "shape" &&
                            node.shape.id === previewId
                        )
                    );

                if (shape.path.anchors.length >= 2) {
                    history.execute(
                        new AddShapeCommand(
                            editorState,
                            shape
                        )
                    );
                }
            }

            interaction = {
                type: "idle",
            };

            render();
            return;
        }

        if (interaction.type === "creating-ellipse") {
            const shape = findShapeById(editorState.scene, interaction.previewShapeId);
            const previewId = interaction.previewShapeId;

            if (shape && shape.type === "ellipse") {
                const finalEllipse = {
                    ...shape,
                    style: {
                        fill: currentStyle.fill,
                        stroke: currentStyle.stroke,
                        strokeWidth: currentStyle.strokeWidth,
                    },
                };

                editorState.scene.nodes = editorState.scene.nodes.filter((node) => {
                    return !(node.type === "shape" && node.shape.id === previewId);
                });

                if (finalEllipse.radiusX > 2 && finalEllipse.radiusY > 2) {
                    history.execute(new AddShapeCommand(editorState, finalEllipse));
                    editorState.selectedShapeId = finalEllipse.id;
                } else {
                    editorState.selectedShapeId = null;
                }
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "creating-line") {
            const shape = findShapeById(editorState.scene, interaction.previewShapeId);
            const previewId = interaction.previewShapeId;

            if (shape && shape.type === "line") {
                const drawnLine = makeLineFromDrag(
                    shape.start,
                    shape.end,
                    shape.id,
                    false
                );

                drawnLine.style = {
                    stroke: currentStyle.stroke,
                    strokeWidth: currentStyle.strokeWidth,
                }

                editorState.scene.nodes = editorState.scene.nodes.filter((node) => {
                    return !(node.type === "shape" && node.shape.id === previewId);
                });

                const dx = drawnLine.end.x - drawnLine.start.x;
                const dy = drawnLine.end.y - drawnLine.start.y;
                const length = Math.hypot(dx, dy);

                if (length > 2) {
                    history.execute(new AddShapeCommand(editorState, drawnLine));
                    editorState.selectedShapeId = drawnLine.id;
                } else {
                    editorState.selectedShapeId = null;
                }
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "creating-mask") {
            const image = findShapeById(
                editorState.scene,
                interaction.imageId
            );

            if (
                image &&
                image.type === "image" &&
                interaction.rawPoints.length >= 3
            ) {
                image.mask = {
                    path: makeSmoothBezierPath(
                        interaction.rawPoints,
                        true,
                        2
                    ),
                    inverted: false,
                };
            }

            interaction = {
                type: "idle",
            };

            render();
            return;
        }

        if (interaction.type === "creating-rect") {
            const shape = findShapeById(editorState.scene, interaction.previewShapeId);
            const previewId = interaction.previewShapeId;

            if (shape && shape.type === "rect") {
                const finalRect = {
                    ...shape,
                    style: {
                        fill: currentStyle.fill,
                        stroke: currentStyle.stroke,
                        strokeWidth: currentStyle.strokeWidth,
                    },
                };

                // remove preview node
                editorState.scene.nodes = editorState.scene.nodes.filter((node) => {
                    return !(node.type === "shape" && node.shape.id === previewId);
                });

                //only commit if it has visible size
                if (finalRect.width > 2 && finalRect.height > 2) {
                    history.execute(new AddShapeCommand(editorState, finalRect));
                    editorState.selectedShapeId = finalRect.id;
                } else {
                    editorState.selectedShapeId = null;
                }
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "marquee-selecting") {
            const marqueeBounds = makeBoundsFromPoints(
                interaction.startPoint,
                interaction.currentPoint
            );

            const selectedIds: string[] = [];

            for (const node of editorState.scene.nodes) {
                if (node.type !== "shape") continue;

                const shapeBounds = getShapeBoundsWorld(node.shape);

                if (boundsIntersect(marqueeBounds, shapeBounds)) {
                    selectedIds.push(node.shape.id);
                }
            }

            editorState.selectedShapeIds = selectedIds;
            editorState.selectedShapeId = selectedIds.length === 1 ? selectedIds[0] : null;

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "resizing-ellipse") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);
            if (shape && shape.type === "ellipse") {
                history.execute(
                    new ResizeEllipseCommand(
                        editorState,
                        interaction.shapeId,
                        interaction.startCenter,
                        interaction.startRadiusX,
                        interaction.startRadiusY,
                        { ...shape.center },
                        shape.radiusX,
                        shape.radiusY
                    )
                );
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "resizing-image") {
            const shape = findShapeById(
                editorState.scene,
                interaction.shapeId
            );

            if (shape && shape.type === "image") {
                history.execute(
                    new ResizeImageCommand(
                        editorState,
                        interaction.shapeId,
                        { ...interaction.startOrigin },
                        interaction.startWidth,
                        interaction.startHeight,
                        { ...shape.origin },
                        shape.width,
                        shape.height
                    )
                );
            }

            interaction = { type: "idle" };

            render();

            return;
        }

        if (interaction.type === "resizing-line") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);

            if (shape && shape.type === "line") {
                history.execute(
                    new ResizeLineCommand(
                        editorState,
                        interaction.shapeId,
                        interaction.startStart,
                        interaction.startEnd,
                        { ...shape.start },
                        { ...shape.end }
                    )
                );
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "resizing-rect") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);
            if (shape && shape.type === "rect") {
                history.execute(
                    new ResizeRectCommand(
                        editorState,
                        interaction.shapeId,
                        {
                            x: interaction.startLeft,
                            y: interaction.startTop,
                        },
                        interaction.startRight - interaction.startLeft,
                        interaction.startBottom - interaction.startTop,
                        { ...shape.origin },
                        shape.width,
                        shape.height
                    )
                );
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type === "rotating") {
            const shape = findShapeById(editorState.scene, interaction.shapeId);

            if (shape) {
                history.execute(
                    new RotateShapeCommand(
                        editorState,
                        interaction.shapeId,
                        interaction.startRotation,
                        shape.transform.rotation
                    )
                );
            }

            interaction = { type: "idle" };
            render();
            return;
        }

        if (interaction.type !== "dragging") return;

        const totalDelta = vec2(
            point.x - interaction.dragStart.x,
            point.y - interaction.dragStart.y
        );

        for (const id of interaction.shapeIds) {
            const shape = findShapeById(editorState.scene, id);

            if (!shape) continue;

            shape.transform.position.x -= totalDelta.x;
            shape.transform.position.y -= totalDelta.y;
        }

        // commit as a command
        history.execute(
            new MoveShapesCommand(
                editorState,
                [...interaction.shapeIds],
                totalDelta
            )
        );

        interaction = { type: "idle" };

        render();
    });

    canvas.addEventListener("mouseleave", () => {
        if (interaction.type === "creating-rect" ||
            interaction.type === "creating-ellipse" ||
            interaction.type === "creating-line"
        ) {
            const previewId = interaction.previewShapeId;

            editorState.scene.nodes = editorState.scene.nodes.filter((node) => {
                return !(node.type === "shape" && node.shape.id === previewId);
            });

            editorState.selectedShapeId = null;
        }

        interaction = { type: "idle" };
        render();
    });

    window.addEventListener("keydown", (event) => {
        const isMac = navigator.userAgent.toUpperCase().includes("MAC");
        const metaOrCtrl = isMac ? event.metaKey : event.ctrlKey;

        if (event.key === "Backspace" || event.key === "Delete") {
            const ids = editorState.selectedShapeIds.length > 0
                ? editorState.selectedShapeIds
                : editorState.selectedShapeId
                    ? [editorState.selectedShapeId]
                    : [];

            if (ids.length === 0) return;

            event.preventDefault();

            history.execute(
                new DeleteShapesCommand(editorState, [...ids])
            );

            interaction = { type: "idle" };
            render();
            return;
        }

        if (metaOrCtrl && event.key === "z" && !event.shiftKey) {
            history.undo();
            render();
        }

        if (
            metaOrCtrl &&
            (event.key === "y" || (event.key === "z" && event.shiftKey))
        ) {
            history.redo();
            render();
        }
    });

    layers.addEventListener("click", (event) => {
        const target = event.target;

        if (!(target instanceof HTMLElement)) {
            return;
        }

        const row = target.closest(".layer-row");

        if (!(row instanceof HTMLElement)) {
            return;
        }

        const shapeId = row.dataset.layerId;

        if (!shapeId) {
            return;
        }

        editorState.selectedShapeId = shapeId;
        editorState.selectedShapeIds = [shapeId];

        interaction = { type: "idle" };

        syncPaletteToShape(shapeId);

        render();

        focusLayerRow(shapeId);
    });

    layers.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
            return;
        }

        const target = event.target;

        if (!(target instanceof HTMLElement)) {
            return;
        }

        const shapeId = target.dataset.layerId;

        if (!shapeId) {
            return;
        }

        event.preventDefault();

        const visualIds = editorState.scene.nodes
            .filter((node) => node.type === "shape")
            .map((node) => node.shape.id)
            .reverse();

        const index = visualIds.indexOf(shapeId);

        if (index === -1) {
            return;
        }

        let newIndex = index;

        if (event.key === "ArrowUp") {
            newIndex = index - 1;
        }

        if (event.key === "ArrowDown") {
            newIndex = index + 1;
        }

        if (newIndex < 0 || newIndex >= visualIds.length) {
            return;
        }

        [
            visualIds[index],
            visualIds[newIndex],
        ] = [
                visualIds[newIndex],
                visualIds[index],
            ];

        applyLayerOrder(visualIds);

        focusLayerRow(shapeId);
    });

    let draggedLayerId: string | null = null;

    layers.addEventListener("dragstart", (event) => {
        const target = event.target;

        if (!(target instanceof HTMLElement)) {
            return;
        }

        const row = target.closest(".layer-row");

        if (!(row instanceof HTMLElement)) {
            return;
        }

        draggedLayerId = row.dataset.layerId ?? null;

        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
        }
    });

    layers.addEventListener("dragover", (event) => {
        event.preventDefault();

        const target = event.target;

        if (!(target instanceof HTMLElement)) {
            return;
        }

        const row = target.closest(".layer-row");

        if (!(row instanceof HTMLElement)) {
            return;
        }

        layers
            .querySelectorAll(".layer-row")
            .forEach((element) => {
                element.classList.remove(
                    "drag-above",
                    "drag-below"
                );
            });

        const rect = row.getBoundingClientRect();

        const above = event.clientY < rect.top + rect.height / 2;

        row.classList.add(above ? "drag-above" : "drag-below");
    });

    layers.addEventListener("drop", (event) => {
        event.preventDefault();

        if (!draggedLayerId) {
            return;
        }

        const target = event.target;

        if (!(target instanceof HTMLElement)) {
            return;
        }

        const row = target.closest(".layer-row");

        if (!(row instanceof HTMLElement)) {
            return;
        }

        const targetId = row.dataset.layerId;

        if (!targetId || targetId === draggedLayerId) {
            return;
        }

        const visualIds = editorState.scene.nodes
            .filter((node) => node.type === "shape")
            .map((node) => node.shape.id)
            .reverse();

        const draggedIndex = visualIds.indexOf(targetId);
        const targetIndex = visualIds.indexOf(targetId);

        if (draggedIndex === -1 || targetIndex === -1) {
            return;
        }

        const targetRect = row.getBoundingClientRect();

        const dropAbove = event.clientY < targetRect.top + targetRect.height / 2;

        const [movedId] = visualIds.splice(draggedIndex, 1);

        let insertionIndex = visualIds.indexOf(targetId);

        if (!dropAbove) {
            insertionIndex++
        }

        visualIds.splice(insertionIndex, 0, movedId);

        applyLayerOrder(visualIds);

        editorState.selectedShapeId = draggedLayerId;

        editorState.selectedShapeIds = [draggedLayerId,];

        focusLayerRow(draggedLayerId);

        draggedLayerId = null;
    });

    layers.addEventListener("dragend", () => {
        draggedLayerId = null;

        layers
            .querySelectorAll(".layer-row")
            .forEach((element) => {
                element.classList.remove(
                    "drag-above",
                    "drag-below"
                );
            });
    });

    render();
}

window.addEventListener("DOMContentLoaded", main);
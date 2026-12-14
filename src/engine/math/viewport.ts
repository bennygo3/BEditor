import type { Vec2 } from "./vec2";

export type Viewport = {
    zoom: number;
    pan: Vec2;
}

export function identityViewport(): Viewport {
    return {
        zoom: 1,
        pan: { x: 0, y: 0 },
    };
}

export function screenToWorld(
    point: Vec2,
    viewport: Viewport
): Vec2 {
    return {
        x: (point.x - viewport.pan.x) / viewport.zoom,
        y: (point.y - viewport.pan.y) / viewport.zoom,
    };
}

export function worldToScreen(
    point: Vec2,
    viewport: Viewport
): Vec2 {
    return {
        x: point.x * viewport.zoom + viewport.pan.x,
        y: point.y * viewport.zoom + viewport.pan.y,
    };
}
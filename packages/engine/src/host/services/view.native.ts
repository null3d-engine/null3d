// The scene-view host service, native side. Metrics and the per-attachment view token come from
// the native view hook group; without that hook group the neutral detached view is reported.

import { isNativeSceneCanvas } from '../canvas.ts';
import { nativeHostHooks } from '../native-hooks.ts';
import type { HostCanvasLike, HostView, HostViewInfo, NativeViewInfo } from '../types.ts';

function neutralInfo(): HostViewInfo {
	return {
		serial: 0,
		viewToken: 0,
		width: 0,
		height: 0,
		pixelRatio: 1,
		insets: { top: 0, right: 0, bottom: 0, left: 0 },
		orientation: 'portrait',
		visible: false,
		focused: false,
	};
}

function finiteNumber(value: unknown, fallback: number): number {
	const number = Number(value);
	return Number.isFinite(number) ? number : fallback;
}

function mapInfo(raw: NativeViewInfo): HostViewInfo {
	if (raw === null || typeof raw !== 'object') return neutralInfo();
	const insets = raw.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
	return {
		serial: Math.max(0, Math.trunc(finiteNumber(raw.serial, 0))),
		viewToken: Math.max(0, Math.trunc(finiteNumber(raw.viewToken, 0))),
		width: Math.max(0, finiteNumber(raw.width, 0)),
		height: Math.max(0, finiteNumber(raw.height, 0)),
		pixelRatio: (() => {
			const ratio = finiteNumber(raw.pixelRatio, 1);
			return ratio > 0 ? ratio : 1;
		})(),
		insets: {
			top: Math.max(0, finiteNumber(insets.top, 0)),
			right: Math.max(0, finiteNumber(insets.right, 0)),
			bottom: Math.max(0, finiteNumber(insets.bottom, 0)),
			left: Math.max(0, finiteNumber(insets.left, 0)),
		},
		orientation: raw.orientation === 'landscape' ? 'landscape' : 'portrait',
		visible: raw.visible === true,
		focused: raw.focused === true,
	};
}

function requireSceneToken(canvas: HostCanvasLike): number {
	const token = canvas.hostToken;
	if (!isNativeSceneCanvas(canvas) || token === undefined || token <= 0)
		throw new Error('null3D: only the native scene canvas has host view services in A2.');
	return token;
}

function sameInfo(a: HostViewInfo, b: HostViewInfo): boolean {
	return (
		a.serial === b.serial &&
		a.viewToken === b.viewToken &&
		a.width === b.width &&
		a.height === b.height &&
		a.pixelRatio === b.pixelRatio &&
		a.insets.top === b.insets.top &&
		a.insets.right === b.insets.right &&
		a.insets.bottom === b.insets.bottom &&
		a.insets.left === b.insets.left &&
		a.orientation === b.orientation &&
		a.visible === b.visible &&
		a.focused === b.focused
	);
}

/** Makes the native scene-view service over the native view hooks. */
export function createNativeViewService(): HostView {
	return {
		info(canvas?: HostCanvasLike): HostViewInfo {
			const token = canvas === undefined ? undefined : requireSceneToken(canvas);
			const hooks = nativeHostHooks()?.view;
			if (hooks === undefined) return neutralInfo();
			return mapInfo(hooks.info(token));
		},
		viewToken(canvas?: HostCanvasLike): number {
			const token = canvas === undefined ? undefined : requireSceneToken(canvas);
			const hooks = nativeHostHooks()?.view;
			if (hooks === undefined) return 0;
			return Math.max(0, Math.trunc(finiteNumber(hooks.viewToken(token), 0)));
		},
		observe(canvas: HostCanvasLike, listener: (info: HostViewInfo) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a view listener must be a function.');
			const token = requireSceneToken(canvas);
			const hooks = nativeHostHooks()?.view;
			if (hooks === undefined) {
				listener(neutralInfo());
				return () => {};
			}
			let last = mapInfo(hooks.info(token));
			listener(last);
			const unsubscribe = hooks.observe(token, (info) => {
				const next = mapInfo(info);
				if (sameInfo(last, next)) return;
				last = next;
				listener(next);
			});
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
	};
}

// The media host service, web side. It creates the video element that a video texture reads.

import type { HostMedia, HostVideoSourceLike } from '../types.ts';

interface BrowserDocument {
	createElement?(tag: string): unknown;
}

interface VideoElementLike {
	src?: string;
	muted?: boolean;
	loop?: boolean;
	playsInline?: boolean;
	removeAttribute?(name: string): void;
	load?(): void;
	play?(): Promise<void>;
	pause?(): void;
}

function browserDocument(): BrowserDocument | undefined {
	return (globalThis as { document?: BrowserDocument }).document;
}

/** Makes the web media service. */
export function createWebMediaService(): HostMedia {
	return {
		available(): boolean {
			return typeof browserDocument()?.createElement === 'function';
		},
		createVideoSource(url: string, options?: Record<string, unknown>): HostVideoSourceLike {
			const doc = browserDocument();
			if (typeof doc?.createElement !== 'function')
				throw new Error('null3D: video textures need a document on the web host.');
			const element = doc.createElement('video') as VideoElementLike;
			if (element === null || typeof element !== 'object')
				throw new Error('null3D: the document did not create a video element.');
			element.src = String(url);
			if (options?.muted === true) element.muted = true;
			if (options?.loop === true) element.loop = true;
			if (options?.playsInline === true) element.playsInline = true;
			return {
				element,
				async play(): Promise<void> {
					if (typeof element.play === 'function') await element.play();
				},
				pause(): void {
					element.pause?.();
				},
				close(): void {
					try {
						element.pause?.();
						element.removeAttribute?.('src');
						element.load?.();
					} catch {
						// A fake or already detached element needs no further cleanup.
					}
				},
			};
		},
	};
}

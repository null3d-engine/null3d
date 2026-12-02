// The native side of the integrated frame: the host installs these functions before it evaluates
// the bundle. One loop runs the scene update, the engine's replay, this packed bridge and a real
// Dawn submit, in that order, for each frame.

/** The reusable transfer buffers that the host reads during one call. */
export interface Transferred {
	packed: Uint32Array;
	handles: Uint32Array;
	handleCount: number;
	aux: Uint32Array;
	auxCount: number;
	data: Uint8Array;
	dataBytes: number;
}

interface IntegratedGlobals {
	__h2IntegratedNow?: () => number;
	__h2IntegratedBeginSetup?: () => number;
	__h2IntegratedSetupCall?: (
		op: number,
		packed: Uint32Array,
		handles: Uint32Array,
		handleCount: number,
		aux: Uint32Array,
		auxCount: number,
		data: Uint8Array,
		dataBytes: number,
	) => number;
	__h2IntegratedReset?: () => number;
	__h2IntegratedWaitGpu?: () => number;
	__h2IntegratedBeginDecode?: () => number;
	__h2IntegratedEndDecode?: () => number;
	__h2IntegratedBeginFrame?: () => number;
	__h2IntegratedFrameCall?: (
		op: number,
		packed: Uint32Array,
		handles: Uint32Array,
		handleCount: number,
		aux: Uint32Array,
		auxCount: number,
		data: Uint8Array,
		dataBytes: number,
	) => number;
	__h2IntegratedEndFrame?: () => number;
	__h2IntegratedFinish?: () => string;
}

function globals(): IntegratedGlobals {
	return globalThis as unknown as IntegratedGlobals;
}

/** True when a host installed the bridge, so a run can use the real device path. */
export function nativePresent(): boolean {
	return typeof globals().__h2IntegratedFrameCall === 'function';
}

/** The host's high-resolution clock in milliseconds; the date is the fallback for a plain run. */
export function now(): number {
	const installed = globals().__h2IntegratedNow;
	if (typeof installed === 'function') return installed();
	const performance = (globalThis as { performance?: { now?: () => number } }).performance;
	return typeof performance?.now === 'function' ? performance.now() : Date.now();
}

/**
 * Installs the `performance` object that the engine reads for its own phase timing. A bare
 * JavaScriptCore context has none; the host's clock backs it, with an origin that keeps
 * `timeOrigin + now()` on the epoch.
 */
export function installPerformance(): void {
	const scope = globalThis as { performance?: { timeOrigin: number; now: () => number } };
	const existing = scope.performance;
	if (existing !== undefined && typeof existing.now === 'function') return;
	const origin = Date.now() - now();
	// A host may define `performance` as a read-only accessor that answers undefined, so a plain
	// assignment would leave the engine's clock missing. Define the property outright.
	Object.defineProperty(globalThis, 'performance', {
		value: { timeOrigin: origin, now: () => now() },
		configurable: true,
		writable: true,
	});
}

/** One bridge, split into its setup and frame halves. */
export class NativeBridge {
	private readonly g = globals();

	present(): boolean {
		return typeof this.g.__h2IntegratedFrameCall === 'function';
	}

	beginSetup(): boolean {
		const call = this.g.__h2IntegratedBeginSetup;
		return typeof call === 'function' && call() !== 0;
	}

	setupCall(transferred: Transferred): number {
		const call = this.g.__h2IntegratedSetupCall;
		if (typeof call !== 'function') throw new Error('the host has no setup bridge');
		return call(
			transferred.packed[0] as number,
			transferred.packed,
			transferred.handles,
			transferred.handleCount,
			transferred.aux,
			transferred.auxCount,
			transferred.data,
			transferred.dataBytes,
		);
	}

	/** Drops the counters that the warm-up collected, before the measured frames. */
	resetStats(): void {
		this.g.__h2IntegratedReset?.();
	}

	/** Waits for the submitted work and returns the wait in milliseconds. */
	waitGpu(): number {
		return this.g.__h2IntegratedWaitGpu?.() ?? 0;
	}

	/** Starts the decode-only pass, which reads the calls without recording a command. */
	beginDecodePass(): void {
		this.g.__h2IntegratedBeginDecode?.();
	}

	endDecodePass(): void {
		this.g.__h2IntegratedEndDecode?.();
	}

	beginFrame(): void {
		this.g.__h2IntegratedBeginFrame?.();
	}

	frameCall(transferred: Transferred): number {
		const call = this.g.__h2IntegratedFrameCall;
		if (typeof call !== 'function') throw new Error('the host has no frame bridge');
		return call(
			transferred.packed[0] as number,
			transferred.packed,
			transferred.handles,
			transferred.handleCount,
			transferred.aux,
			transferred.auxCount,
			transferred.data,
			transferred.dataBytes,
		);
	}

	/** Ends the frame's recording and returns the submit time in nanoseconds. */
	endFrame(): number {
		return this.g.__h2IntegratedEndFrame?.() ?? 0;
	}

	/** Asks the host for its counters as JSON text. */
	finish(): string {
		return this.g.__h2IntegratedFinish?.() ?? '{}';
	}
}

// The address of the module that the current sketch runs. The sketch loader publishes it while the
// module loads, and the sketch's setup runs under the address it captured, so each sketch reads its
// own query through the URL host service.

const MODULE_ADDRESS_KEY = '__null3dModuleUrl';

/** Publishes the address of the sketch module that is about to run, and returns a function that restores the previous one. */
export function setModuleAddress(address: string | undefined): () => void {
	const globals = globalThis as Record<string, unknown>;
	const previous = globals[MODULE_ADDRESS_KEY];
	if (address === undefined) delete globals[MODULE_ADDRESS_KEY];
	else globals[MODULE_ADDRESS_KEY] = String(address);
	return () => {
		if (previous === undefined) delete globals[MODULE_ADDRESS_KEY];
		else globals[MODULE_ADDRESS_KEY] = previous;
	};
}

/** The published sketch address, or undefined when a sketch loader has not set one. */
export function moduleAddress(): string | undefined {
	const address = (globalThis as Record<string, unknown>)[MODULE_ADDRESS_KEY];
	return typeof address === 'string' ? address : undefined;
}

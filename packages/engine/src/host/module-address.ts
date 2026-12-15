// The address of the module that the current sketch runs. The sketch loader publishes it before
// importing the module, so a sketch can read its own query through the URL host service.

const MODULE_ADDRESS_KEY = '__null3dModuleUrl';

/** Publishes the address of the sketch module that is about to run. */
export function setModuleAddress(address: string): void {
	(globalThis as Record<string, unknown>)[MODULE_ADDRESS_KEY] = String(address);
}

/** The published sketch address, or undefined when a sketch loader has not set one. */
export function moduleAddress(): string | undefined {
	const address = (globalThis as Record<string, unknown>)[MODULE_ADDRESS_KEY];
	return typeof address === 'string' ? address : undefined;
}

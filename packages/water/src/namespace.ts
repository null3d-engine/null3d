// The water add-on's names, claimed once as the sketch's module loads. The water surface, the sea
// and the state grid each register features under this namespace.
import { declareAddonNamespace } from '@null3d/engine';

/** The add-on's names, claimed once as the sketch's module loads. */
export const NAMESPACE = declareAddonNamespace({
	name: 'water',
	package: '@null3d/water',
	errorCodes: [2200, 2299],
});

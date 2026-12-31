// The project's page: it starts the engine on its canvas with the project's sketch. It asks for
// MSAA, the mode of the picture references that the shot and test commands compare it with.
import { createEngine } from '@null3d/engine';

const canvas = document.querySelector('canvas');
if (!canvas) throw new Error('the page has no canvas');
await createEngine({
	canvas,
	sketch: new URL('./sketch.ts', import.meta.url),
	antialias: 'msaa',
});

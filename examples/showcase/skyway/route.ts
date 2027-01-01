// The route of Skyway's Auto camera. The plan of the bridges reads it too, so no bridge stands in the
// camera's way.
import type { Shot } from '../../lib/cinematic';

/**
 * The route: a circuit of four street canyons, climbing from the south entrance to the tower tops
 * and diving back down. It keeps to the streets of the plan, so it never enters a building, and it
 * crosses each sky lane between two levels, so no lane's car meets the camera.
 */
export const SHOTS: readonly Shot[] = [
	// The opening view holds, so a held frame lands on it: high over the south entrance, looking
	// down the canyon into the haze.
	{ position: [-525, 170, 520], target: [-525, 90, 200], seconds: 1.2, move: 'hold' },
	// The same pose, then the glide down the canyon: the repeat avoids a snap at the hold's end.
	{ position: [-525, 170, 520], target: [-525, 90, 200], seconds: 5 },
	{ position: [-525, 142, 430], target: [-525, 86, 260], seconds: 7 },
	{ position: [-525, 114, 300], target: [-525, 82, 150], seconds: 6 },
	{ position: [-525, 93, 180], target: [-525, 77, 20], seconds: 6 },
	{ position: [-525, 75, 30], target: [-524, 70, -50], seconds: 6 },
	{ position: [-524, 70, -52], target: [-512, 70, -78], seconds: 4 },
	{ position: [-505, 63, -75], target: [-420, 67, -75], seconds: 5 },
	{ position: [-380, 71, -75], target: [-240, 77, -75], seconds: 6 },
	{ position: [-190, 95, -75], target: [-50, 103, -75], seconds: 6 },
	{ position: [10, 108, -75], target: [150, 120, -75], seconds: 6 },
	{ position: [280, 143, -75], target: [400, 159, -75], seconds: 7 },
	{ position: [500, 164, -75], target: [522, 172, -84], seconds: 4 },
	{ position: [522, 179, -84], target: [524, 183, -110], seconds: 3 },
	{ position: [525, 186, -150], target: [525, 190, -270], seconds: 6 },
	{ position: [525, 192, -330], target: [525, 188, -450], seconds: 6 },
	{ position: [522, 178, -500], target: [512, 172, -522], seconds: 4 },
	{ position: [500, 168, -525], target: [420, 160, -525], seconds: 4 },
	{ position: [370, 159, -525], target: [230, 149, -525], seconds: 6 },
	{ position: [170, 132, -525], target: [30, 126, -525], seconds: 6 },
	{ position: [-60, 122, -525], target: [-200, 116, -525], seconds: 6 },
	{ position: [-320, 112, -525], target: [-460, 108, -525], seconds: 6 },
	{ position: [-500, 110, -525], target: [-524, 108, -512], seconds: 4 },
	{ position: [-524, 111, -500], target: [-525, 109, -420], seconds: 4 },
	{ position: [-525, 109, -340], target: [-525, 105, -220], seconds: 6 },
	{ position: [-525, 100, -140], target: [-525, 98, -20], seconds: 6 },
	{ position: [-525, 98, 40], target: [-525, 98, 160], seconds: 6 },
	{ position: [-525, 104, 240], target: [-525, 110, 360], seconds: 6 },
	{ position: [-525, 118, 420], target: [-525, 128, 480], seconds: 6 },
	{ position: [-525, 140, 490], target: [-525, 156, 512], seconds: 5 },
];

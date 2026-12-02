// The stages that build after the first frame, in the order they build. Each one is hidden until
// its pipelines are ready, so the visitor never sees a stage half made. The city comes first: every
// stop sees it. Each stage's code loads only when its turn comes, so the first frame downloads the
// hero stage alone.
import type { StageFactory } from '../stage.ts';

export const LATER_STAGES: readonly (() => Promise<StageFactory>)[] = [
	() => import('./city.ts').then((m) => m.createCity),
	() => import('./traffic.ts').then((m) => m.createTraffic),
	() => import('./street.ts').then((m) => m.createStreet),
	() => import('./park.ts').then((m) => m.createPark),
	() => import('./room.ts').then((m) => m.createRoom),
	() => import('./sky-fx.ts').then((m) => m.createSkyFx),
];

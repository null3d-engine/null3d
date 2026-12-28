// The island as a visitor opens it: its trees, its grass and its town arrive after the first frame,
// where a held picture has them all before it. A draw that arrives late can stop the frames, and
// only a live page shows that. Each case opens the scene on one way to draw, and waits until its
// loading card would leave.
import { testLiveDemo } from '../lib/live-demo.ts';

testLiveDemo('island');

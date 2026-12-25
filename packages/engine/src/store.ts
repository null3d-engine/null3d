// The entry point of the store that keeps a game's progress. It sits apart from the engine's main
// entry, so a page that saves nothing downloads none of its code.

export { openStore, type Store } from './store/store';

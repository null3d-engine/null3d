// The entry point of real lamps: it reads the files in which lamp makers publish how strongly a lamp
// shines in each direction. It sits apart from the engine's main entry, so a page that does not
// import it downloads none of its code.
export type { LampFile } from './lamp-file';
export { readLampFile } from './lamp-file';

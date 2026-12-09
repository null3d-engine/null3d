// What each scene object is to the lighting rules, as its `lightingRole` gives it. The scene sets
// the roles and the rules, which load on first use, read them. This module holds numbers alone, so
// the bundler copies them into both and the rules' file imports none of the scene's code.

/** An object that the lighting rules do not read. */
export const LIGHTING_NONE = 0;
/** A mesh object, which draws a mesh with a material. */
export const LIGHTING_MESH = 1;
/** A directional light: a view draws the first few that it shares a layer with. */
export const LIGHTING_DIRECTIONAL = 2;
/** A point or spot light, whose range limits the objects that it lights. */
export const LIGHTING_RANGE = 3;
/** A rectangle or tube light, whose range limits the objects that it lights. */
export const LIGHTING_AREA = 4;
/** An ambient or hemisphere light, which gives diffuse light alone. */
export const LIGHTING_FILL = 5;

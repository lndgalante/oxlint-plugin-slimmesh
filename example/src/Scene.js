// Example React Three Fiber / Three.js scene referencing local 3D models.
const HERO_MODEL = "/models/hero.glb";
const TINY_MODEL = "/models/tiny.glb";

export function loadModels(loader) {
  loader.load(HERO_MODEL);
  loader.load(TINY_MODEL);
}

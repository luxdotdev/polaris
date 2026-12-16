import { type Cover, cover } from "./geometry";
import { isSceneName, SCENES, type SceneMap } from "./map";

/** The map of the scene an element shows, by the theme's `--scene-kind`. */
export const sceneMapOf = (scene: HTMLElement): SceneMap | null => {
  const kind = getComputedStyle(scene).getPropertyValue("--scene-kind").trim();

  return isSceneName(kind) ? SCENES[kind] : null;
};

/** The scene's box (assets.css): the window less its `--scene-inset-x` (the sidebar) and `-y` (the bars). */
const inset = (style: CSSStyleDeclaration, name: string) =>
  Number.parseFloat(style.getPropertyValue(name)) || 0;

/** Where the art lands, in window coordinates: covering the scene's box from its foot, as assets.css places it. */
export const windowCover = (map: SceneMap, scene: HTMLElement): Cover => {
  const style = getComputedStyle(scene);
  const left = inset(style, "--scene-inset-x");
  const top = inset(style, "--scene-inset-y");
  const at = cover(window.innerWidth - left, window.innerHeight - top, map.width, map.height);

  return { scale: at.scale, x: at.x + left, y: at.y + top };
};

/**
 * Where the art lands, in window coordinates, for a scene that places its own background
 * (the site's skies): `--scene-place-w` wide, aligned by `-ax`/`-ay` and offset by `-ox`/`-oy` (assets.css).
 */
export const elementCover = (map: SceneMap, scene: HTMLElement): Cover => {
  const style = getComputedStyle(scene);
  const read = (name: string) => inset(style, `--scene-place-${name}`);
  const width = read("w");
  const scale = width / map.width;
  const box = scene.getBoundingClientRect();
  const x = (scene.clientWidth - width) * read("ax") + read("ox");
  const y = (scene.clientHeight - map.height * scale) * read("ay") + read("oy");

  return { scale, x: box.left + scene.clientLeft + x, y: box.top + scene.clientTop + y };
};

/**
 * The scene's art as background size and position for `target`, laid out as the scene's own
 * (pinned to the window). For an element that animates with transforms, which `bg-fixed` can't follow.
 */
export const windowArt = (scene: HTMLElement, target: HTMLElement) => {
  const map = sceneMapOf(scene);

  if (map === null) return null;
  const at = windowCover(map, scene);
  const box = target.getBoundingClientRect();

  return {
    image: getComputedStyle(scene).backgroundImage,
    size: `${map.width * at.scale}px ${map.height * at.scale}px`,
    position: `${at.x - box.left}px ${at.y - box.top}px`,
  };
};

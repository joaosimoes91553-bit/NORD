export type PanelColorTheme = 'slate' | 'nord-red';
export type ButtonStyleMode = 'nord' | 'matrix';

const redPlateCache = new Map<string, Promise<string>>();
const nordSpriteCache = new Map<string, Promise<string>>();

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const RUNTIME_ASSET_VERSION = Date.now();

/**
 * Transforms the baked Slate Matrix chassis plate into an authentic Nord Stage 4 Crimson Red
 * while keeping white silkscreen text, bone/cream subpanels, dark module headers, OLED cutouts,
 * and the 88-key ivory/black keybed crisp and sharp.
 */
export function getNordRedPlateUrl(_srcUrl: string): Promise<string> {
  return Promise.resolve(`/assets/baked/nord_red_panel.png?v=${RUNTIME_ASSET_VERSION}`);
}

/**
 * Resolves the authentic Nord Stage 4 button/knob sprite sheet from commit 6eea530.
 */
export function getNordSpritesUrl(_srcUrl: string): Promise<string> {
  return Promise.resolve(`/assets/baked/panel_sprites_nord.png?v=${RUNTIME_ASSET_VERSION}`);
}


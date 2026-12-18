export type PanelColorTheme =
  | 'nord-red'
  | 'light-blue'
  | 'white'
  | 'black'
  | 'orange'
  | 'green'
  | 'slate';

export type ButtonStyleMode = 'nord' | 'matrix';

export interface PanelThemeMeta {
  id: PanelColorTheme;
  label: string;
  plate2x: string;
  plate1x: string;
  frameBg: string;
  flankBg: string;
  flankGrad: string;
  flankStops: Array<[number, number, number]>;
  dividerGrad: string;
  cheekGrad: string;
  hoverBorder: string;
  hoverGlow: string;
  isLightSurface: boolean;
  isTexturedRed: boolean;
}

const RUNTIME_ASSET_VERSION = 'v4';

export const PANEL_THEME_ORDER: PanelColorTheme[] = [
  'nord-red',
  'light-blue',
  'white',
  'black',
  'orange',
  'green',
  'slate',
];

export const PANEL_THEME_META: Record<PanelColorTheme, PanelThemeMeta> = {
  'nord-red': {
    id: 'nord-red',
    label: 'Vermelho Nord',
    plate2x: `/assets/baked/nord_red_panel.png?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/nord_red_panel_1x.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#1A070A',
    flankBg: '#921E29',
    flankGrad: 'linear-gradient(180deg, #A72F39 0%, #9F252F 4%, #941F29 48%, #8D1D26 96%, #7F1922 100%)',
    flankStops: [
      [167, 47, 57],
      [148, 31, 41],
      [141, 29, 38],
    ],
    dividerGrad: 'linear-gradient(180deg, #160609 0%, #6B0E14 50%, #160609 100%)',
    cheekGrad: 'linear-gradient(90deg, #520A0E 0%, #8E1118 65%, #371015 100%)',
    hoverBorder: 'rgba(255,255,255,0.28)',
    hoverGlow: 'rgba(255,255,255,0.06)',
    isLightSurface: false,
    isTexturedRed: true,
  },
  'light-blue': {
    id: 'light-blue',
    label: 'Azul Claro',
    plate2x: `/assets/baked/panel_2x_light_blue.webp?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/panel_1x_light_blue.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#091B29',
    flankBg: '#3EA8E6',
    flankGrad: 'linear-gradient(180deg, #55B8F0 0%, #44ADE8 5%, #3BA4E0 50%, #2D8FCC 95%, #1F70A6 100%)',
    flankStops: [
      [85, 184, 240],
      [62, 168, 230],
      [42, 134, 194],
    ],
    dividerGrad: 'linear-gradient(180deg, #0B2233 0%, #2E95D1 50%, #0B2233 100%)',
    cheekGrad: 'linear-gradient(90deg, #1F6EA3 0%, #3EA8E6 65%, #1A4E73 100%)',
    hoverBorder: 'rgba(255,255,255,0.32)',
    hoverGlow: 'rgba(118,206,250,0.09)',
    isLightSurface: false,
    isTexturedRed: false,
  },
  white: {
    id: 'white',
    label: 'Branco',
    plate2x: `/assets/baked/panel_2x_white.webp?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/panel_1x_white.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#1C1F24',
    flankBg: '#E4E8EE',
    flankGrad: 'linear-gradient(180deg, #F1F4F8 0%, #E8ECF2 5%, #E0E5EC 50%, #D4DAE3 95%, #BFC7D2 100%)',
    flankStops: [
      [241, 244, 248],
      [228, 232, 238],
      [208, 214, 224],
    ],
    dividerGrad: 'linear-gradient(180deg, #98A1AE 0%, #E4E8EE 50%, #98A1AE 100%)',
    cheekGrad: 'linear-gradient(90deg, #B6BFC9 0%, #E8ECF2 65%, #9AA3B0 100%)',
    hoverBorder: 'rgba(24,28,36,0.38)',
    hoverGlow: 'rgba(255,255,255,0.12)',
    isLightSurface: true,
    isTexturedRed: false,
  },
  black: {
    id: 'black',
    label: 'Preto',
    plate2x: `/assets/baked/panel_2x_black.webp?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/panel_1x_black.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#07080A',
    flankBg: '#1C1F26',
    flankGrad: 'linear-gradient(180deg, #2A2E38 0%, #21242D 5%, #1B1E25 50%, #15171D 95%, #0D0F13 100%)',
    flankStops: [
      [42, 46, 56],
      [28, 31, 38],
      [18, 20, 25],
    ],
    dividerGrad: 'linear-gradient(180deg, #050608 0%, #2B303A 50%, #050608 100%)',
    cheekGrad: 'linear-gradient(90deg, #0E1014 0%, #252932 65%, #101217 100%)',
    hoverBorder: 'rgba(255,255,255,0.28)',
    hoverGlow: 'rgba(255,255,255,0.06)',
    isLightSurface: false,
    isTexturedRed: false,
  },
  orange: {
    id: 'orange',
    label: 'Laranja',
    plate2x: `/assets/baked/panel_2x_orange.webp?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/panel_1x_orange.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#1F0C04',
    flankBg: '#E05C16',
    flankGrad: 'linear-gradient(180deg, #F07830 0%, #E6641E 5%, #DC5914 50%, #C44A0E 95%, #9B3608 100%)',
    flankStops: [
      [240, 120, 48],
      [224, 92, 22],
      [188, 70, 14],
    ],
    dividerGrad: 'linear-gradient(180deg, #2B1004 0%, #C44E10 50%, #2B1004 100%)',
    cheekGrad: 'linear-gradient(90deg, #8F3306 0%, #E05C16 65%, #5C2105 100%)',
    hoverBorder: 'rgba(255,255,255,0.3)',
    hoverGlow: 'rgba(248,134,52,0.08)',
    isLightSurface: false,
    isTexturedRed: false,
  },
  green: {
    id: 'green',
    label: 'Verde',
    plate2x: `/assets/baked/panel_2x_green.webp?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/panel_1x_green.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#061A0E',
    flankBg: '#1A884A',
    flankGrad: 'linear-gradient(180deg, #2EA462 0%, #219152 5%, #1A8448 50%, #146E3B 95%, #0D502A 100%)',
    flankStops: [
      [46, 164, 98],
      [26, 136, 74],
      [18, 102, 54],
    ],
    dividerGrad: 'linear-gradient(180deg, #061C0F 0%, #1D7C45 50%, #061C0F 100%)',
    cheekGrad: 'linear-gradient(90deg, #0D522B 0%, #1A884A 65%, #0A381E 100%)',
    hoverBorder: 'rgba(255,255,255,0.28)',
    hoverGlow: 'rgba(56,178,106,0.08)',
    isLightSurface: false,
    isTexturedRed: false,
  },
  slate: {
    id: 'slate',
    label: 'Azul Matrix',
    plate2x: `/assets/baked/panel_plate_slate.png?v=${RUNTIME_ASSET_VERSION}`,
    plate1x: `/assets/baked/panel_plate_slate_1x.webp?v=${RUNTIME_ASSET_VERSION}`,
    frameBg: '#0D121B',
    flankBg: '#182233',
    flankGrad: 'linear-gradient(180deg, #101622 0%, #182233 5%, #1D293D 50%, #172031 95%, #0C111B 100%)',
    flankStops: [
      [16, 22, 34],
      [29, 41, 61],
      [12, 17, 27],
    ],
    dividerGrad: 'linear-gradient(180deg, #06090E 0%, #1F2B3D 50%, #06090E 100%)',
    cheekGrad: 'linear-gradient(90deg, #161E2B 0%, #243044 65%, #1F9AA2 100%)',
    hoverBorder: 'rgba(53,224,232,0.38)',
    hoverGlow: 'rgba(53,224,232,0.08)',
    isLightSurface: false,
    isTexturedRed: false,
  },
};

export function isValidPanelColorTheme(value: unknown): value is PanelColorTheme {
  return typeof value === 'string' && value in PANEL_THEME_META;
}

/**
 * Resolves the baked EN Stage IV Crimson Red chassis plate URL.
 */
export function getNordRedPlateUrl(_srcUrl: string): Promise<string> {
  return Promise.resolve(PANEL_THEME_META['nord-red'].plate2x);
}

/**
 * Resolves the authentic hardware button/knob sprite sheet.
 */
export function getNordSpritesUrl(_srcUrl: string): Promise<string> {
  return Promise.resolve(`/assets/baked/panel_sprites_nord.png?v=${RUNTIME_ASSET_VERSION}`);
}

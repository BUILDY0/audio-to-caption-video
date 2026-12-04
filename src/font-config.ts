export const VIDEO_FONT_STACK = '"Source Sans 3", "Noto Sans SC", sans-serif';
export const NUMBER_FONT_STACK = '"IBM Plex Mono", monospace';
export const VIDEO_FONTS = [
  { family: 'Source Sans 3', file: 'source-sans-3-variable.ttf', weight: '200 900' },
  { family: 'Noto Sans SC', file: 'noto-sans-sc-variable.ttf', weight: '100 900' },
  { family: 'IBM Plex Mono', file: 'ibm-plex-mono-medium.ttf', weight: '500' },
] as const;
export const needsCjkFont = (text: string) =>
  /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u.test(text);

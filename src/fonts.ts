import { useLayoutEffect, useState } from 'react';
import { loadFont } from '@remotion/fonts';
import { staticFile, useDelayRender } from 'remotion';
import { VIDEO_FONTS, needsCjkFont } from './font-config';
const requests = new Map<string, Promise<void>>();
function loadOnce(font: (typeof VIDEO_FONTS)[number]) {
  const url = staticFile('fonts/' + font.file);
  const key = font.family + url;
  let promise = requests.get(key);
  if (!promise) {
    promise = loadFont({
      family: font.family,
      url,
      weight: font.weight,
      style: 'normal',
      display: 'block',
    });
    requests.set(key, promise);
  }
  return promise;
}
export function useVideoFonts(text: string) {
  const cjk = needsCjkFont(text),
    key = cjk ? 'latin-cjk-numbers' : 'latin-numbers';
  const [loaded, setLoaded] = useState<string | null>(null);
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  useLayoutEffect(() => {
    let active = true;
    const handle = delayRender('Loading local podcast fonts');
    const selected = VIDEO_FONTS.filter((font) => cjk || font.family !== 'Noto Sans SC');
    void Promise.all(selected.map(loadOnce))
      .then(() => {
        if (active) setLoaded(key);
        continueRender(handle);
      })
      .catch((error) => {
        if (active) cancelRender(error);
      });
    return () => {
      active = false;
      continueRender(handle);
    };
  }, [key, cjk, delayRender, continueRender, cancelRender]);
  return loaded === key;
}

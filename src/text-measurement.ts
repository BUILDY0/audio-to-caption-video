// Visual width estimate only: never changes model text, segment boundaries or timestamps.
export const textUnits = (text: string) =>
  Array.from(text).reduce(
    (units, character) => units + (/[\u2e80-\u9fff\uf900-\ufaff]/u.test(character) ? 2 : 1),
    0,
  );

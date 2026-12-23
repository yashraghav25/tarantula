/** The project's own lettering, one stroked path per character, so the report needs no font file. Baseline at y=100. */
const BOWL = "M60 70A30 30 0 1 0 0 70A30 30 0 1 0 60 70";
const GLYPHS: Readonly<Record<string, readonly [width: number, path: string]>> = {
  a: [60, `${BOWL}M60 40V100`],
  b: [60, `${BOWL}M0 8V100`],
  c: [52, "M52 50A30 30 0 1 0 52 90"],
  d: [60, `${BOWL}M60 8V100`],
  e: [60, "M0 70H60A30 30 0 1 0 51 91"],
  f: [34, "M36 8H32A18 18 0 0 0 14 26V100M0 42H32"],
  g: [60, `${BOWL}M60 40V102A28 28 0 0 1 32 130H10`],
  h: [56, "M0 8V100M0 68A28 28 0 0 1 56 68V100"],
  i: [0, "M0 40V100M0 13V14"],
  k: [46, "M0 8V100M44 40L2 78M18 64L46 100"],
  l: [18, "M0 8V82A18 18 0 0 0 18 100"],
  m: [92, "M0 40V100M0 63A23 23 0 0 1 46 63V100M46 63A23 23 0 0 1 92 63V100"],
  n: [56, "M0 40V100M0 68A28 28 0 0 1 56 68V100"],
  o: [60, BOWL],
  p: [60, `${BOWL}M0 40V130`],
  r: [25, "M0 40V100M0 68A28 28 0 0 1 28 40H30"],
  s: [44, "M42 49C34 38 4 36 4 54C4 73 44 66 44 85C44 104 10 104 0 91"],
  t: [31, "M12 14V82A18 18 0 0 0 30 100H34M0 42H32"],
  u: [56, "M0 40V72A28 28 0 0 0 56 72V40M56 72V100"],
  v: [52, "M0 40L26 100L52 40"],
  w: [80, "M0 40L20 100L40 48L60 100L80 40"],
  y: [52, "M0 40L27 98M52 40L18 130"],
  " ": [22, ""],
  "0": [54, "M0 39A27 27 0 0 1 54 39V73A27 27 0 0 1 0 73Z"],
  "1": [54, "M12 30L32 12V100"],
  "2": [54, "M2 36A26 26 0 1 1 46 56L2 100H54"],
  "3": [54, "M6 12H50L26 45A27.500 27.500 0 1 1 2 86"],
  "4": [54, "M40 100V12L0 74H54"],
  "5": [54, "M50 12H11L7 49A28 28 0 1 1 3 88"],
  "6": [54, "M42 12L6 55M54 73A27 27 0 1 0 0 73A27 27 0 1 0 54 73"],
  "7": [54, "M0 12H54L20 100"],
  "8": [54, "M27 53A20.500 20.500 0 1 0 27 12A20.500 20.500 0 1 0 27 53A23.500 23.500 0 1 0 27 100A23.500 23.500 0 1 0 27 53"],
  "9": [54, "M48 57L12 100M54 39A27 27 0 1 0 0 39A27 27 0 1 0 54 39"],
};
const GAP = 27;
const STROKE = 15;
const EDGE = 8;

/** Text as an SVG in the project's lettering; a character without a glyph is an error, not a gap. */
export function lettering(text: string, className: string): string {
  let x = EDGE;
  const paths: string[] = [];
  for (const character of text) {
    const glyph = GLYPHS[character];
    if (glyph === undefined) throw new Error(`no lettering for "${character}"`);
    if (glyph[1] !== "") paths.push(`<path transform="translate(${x} 0)" d="${glyph[1]}"/>`);
    x += glyph[0] + GAP;
  }
  return `<svg class="${className}" viewBox="0 0 ${x - GAP + EDGE} 140" aria-hidden="true">${paths.join("")}</svg>`;
}

/** The clock's digits as symbols the page's script places with <use>. */
export function digitSymbols(): string {
  const symbols = [..."0123456789"].map((digit) => `<symbol id="digit-${digit}" viewBox="-8 0 70 108"><path d="${GLYPHS[digit]?.[1] ?? ""}"/></symbol>`);
  return `<svg class="symbols" width="0" height="0" aria-hidden="true">${symbols.join("")}</svg>`;
}

export const LETTERING_STROKE = STROKE;

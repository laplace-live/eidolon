// macOS virtual key codes for the keys Skydive names (its session lists them) and the characters a
// press can carry, as an ANSI (US) keyboard places them: Skydive says its keyboard is `en-US`.

export interface Key {
  readonly code: number;
  /** Whether shift makes it. */
  readonly shift: boolean;
  /** A modifier's CGEventFlags bit; 0 for any other key. */
  readonly flag: number;
}

export const SHIFT_FLAG = 0x20000;

const MODIFIERS: Readonly<Record<string, { readonly code: number; readonly flag: number }>> = {
  cmd: { code: 55, flag: 0x100000 },
  shift: { code: 56, flag: SHIFT_FLAG },
  option: { code: 58, flag: 0x80000 },
  ctrl: { code: 59, flag: 0x40000 },
  fn: { code: 63, flag: 0x800000 },
};

/** Skydive's names for the keys a press can name, beside the modifiers. */
const NAMED_KEYS: Readonly<Record<string, number>> = {
  enter: 36,
  tab: 48,
  space: 49,
  backspace: 51,
  escape: 53,
  delete: 117,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};

const CHARACTERS: Readonly<Record<string, number>> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  "=": 24,
  "9": 25,
  "7": 26,
  "-": 27,
  "8": 28,
  "0": 29,
  "]": 30,
  o: 31,
  u: 32,
  "[": 33,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  "'": 39,
  k: 40,
  ";": 41,
  "\\": 42,
  ",": 43,
  "/": 44,
  n: 45,
  m: 46,
  ".": 47,
  "`": 50,
};

/** What shift makes of a key on the ANSI layout: `!` is shift and `1`. */
const SHIFTED: Readonly<Record<string, string>> = {
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
  "~": "`",
};

/** What a key types with shift held, by the character it types without. */
export function shifted(character: string): string {
  const made = Object.keys(SHIFTED).find((each) => SHIFTED[each] === character);
  return made ?? character.toUpperCase();
}

/** The key Skydive names, or whose character it gives; null for one with no key here. */
export function keyOf(name: string): Key | null {
  const lower = name.toLowerCase();
  // Skydive names keys in its own words: `constructor` is every object's, and no key.
  const modifier = Object.hasOwn(MODIFIERS, lower) ? MODIFIERS[lower] : undefined;
  if (modifier !== undefined) return { ...modifier, shift: false };
  const named = Object.hasOwn(NAMED_KEYS, lower) ? NAMED_KEYS[lower] : undefined;
  if (named !== undefined) return { code: named, shift: false, flag: 0 };
  if ([...name].length !== 1) return null;
  const plain = CHARACTERS[name];
  if (plain !== undefined) return { code: plain, shift: false, flag: 0 };
  const base = SHIFTED[name] ?? (name !== lower ? lower : undefined);
  const code = base === undefined ? undefined : CHARACTERS[base];
  return code === undefined ? null : { code, shift: true, flag: 0 };
}

import { randomBytes } from './bytes';

/**
 * New passwords for items, and a rough measure of a master password.
 *
 * Everything random comes from the browser's CSPRNG (bytes.ts) - never
 * Math.random - and without modulo bias.
 */

/** A number 0 <= n < `below`, every one as likely (rejection sampling). */
export const randomBelow = (below: number): number => {
  if (!Number.isInteger(below) || below < 1 || below > 65536) {
    throw new RangeError('randomBelow: 1..65536');
  }
  const limit = 65536 - (65536 % below);
  for (;;) {
    const [high, low] = randomBytes(2);
    const value = high * 256 + low;
    if (value < limit) {
      return value % below;
    }
  }
};

export const CHARACTER_SETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!#$%&*+-=?@^_~.,:;',
} as const;

export type CharacterSet = keyof typeof CHARACTER_SETS;
export const CHARACTER_SET_NAMES = Object.keys(
  CHARACTER_SETS,
) as CharacterSet[];

export type GeneratorOptions = { length: number } & Record<
  CharacterSet,
  boolean
>;

export const GENERATOR_MIN_LENGTH = 8;
export const GENERATOR_MAX_LENGTH = 128;
export const GENERATOR_DEFAULT: GeneratorOptions = {
  length: 24,
  lower: true,
  upper: true,
  digits: true,
  symbols: true,
};

/**
 * A random password of the chosen kinds of characters - at least one of
 * each kind (sites ask for it), the rest from all of them, in random order.
 */
export const generatePassword = (
  options: GeneratorOptions = GENERATOR_DEFAULT,
): string => {
  const chosen = CHARACTER_SET_NAMES.filter((name) => options[name]);
  const sets = (chosen.length ? chosen : (['lower'] as CharacterSet[])).map(
    (name) => CHARACTER_SETS[name],
  );
  const length = Math.min(
    GENERATOR_MAX_LENGTH,
    Math.max(GENERATOR_MIN_LENGTH, Math.floor(options.length) || 0),
  );
  const all = sets.join('');
  const characters = sets.map((set) => set[randomBelow(set.length)]);
  while (characters.length < length) {
    characters.push(all[randomBelow(all.length)]);
  }
  // Fisher-Yates: the guaranteed ones are not always in front.
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const other = randomBelow(index + 1);
    [characters[index], characters[other]] = [
      characters[other],
      characters[index],
    ];
  }
  return characters.join('');
};

/** The least a master password has: everything in the vault rests on it. */
export const MASTER_MIN_LENGTH = 12;
const MASTER_MIN_BITS = 50;

export type Strength = {
  /** A rough upper estimate - it knows repeats and runs, no words. */
  bits: number;
  /** 0 weak, 1 fair, 2 good, 3 strong. */
  level: 0 | 1 | 2 | 3;
};

export const strengthOf = (password: string): Strength => {
  const characters = [...password.normalize('NFKC')];
  let pool = 0;
  if (characters.some((char) => /[a-z]/.test(char))) {
    pool += 26;
  }
  if (characters.some((char) => /[A-Z]/.test(char))) {
    pool += 26;
  }
  if (characters.some((char) => /[0-9]/.test(char))) {
    pool += 10;
  }
  if (characters.some((char) => /[^a-zA-Z0-9]/.test(char))) {
    pool += 33;
  }
  // A repeated character or one that continues a run (aaa, abc, 321) adds little.
  let counted = 0;
  characters.forEach((char, index) => {
    const step =
      index === 0
        ? null
        : char.codePointAt(0)! - characters[index - 1].codePointAt(0)!;
    counted += step !== null && Math.abs(step) <= 1 ? 0.25 : 1;
  });
  // Few different characters: no more than choosing among those.
  const distinct = new Set(characters).size;
  const perCharacter = Math.log2(Math.max(1, Math.min(pool, distinct * 4)));
  const bits = Math.round(counted * perCharacter);
  const level = bits < 60 ? 0 : bits < 80 ? 1 : bits < 100 ? 2 : 3;
  return { bits, level };
};

/** Why a text is no master password - null if it may be one. */
export const masterPasswordProblem = (
  password: string,
): 'short' | 'weak' | null => {
  if ([...password].length < MASTER_MIN_LENGTH) {
    return 'short';
  }
  return strengthOf(password).bits < MASTER_MIN_BITS ? 'weak' : null;
};

/** What the page and the worker say to each other, and the facts about a design that a page gets to see. */
import type { ErrorCode } from './errors.js';
import type { Artboard, Channels, Scene } from './scene.js';

/** What to draw: page point (x, top) lands on pixel (0, 0). */
export interface View {
  x: number;
  top: number;
  /** Device pixels per point. */
  scale: number;
  width: number;
  height: number;
}
export interface UsedColor {
  /** The press inks, or for a colour in named inks the mix of press inks that looks most like it. */
  channels: Channels;
  objects: number;
  /** The named inks in it, each with its amount from 0 to 1. */
  spots?: { name: string; amount: number }[];
}
export interface Coverage {
  /** Heaviest total ink in percent, ignoring specks. */
  max: number;
  /** Share of the inked area above 300%, from 0 to 1. */
  heavy: number;
}

/** Where the artwork sits on the page, as fractions of the picture from its top left. */
export interface ArtBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `incomplete`: the file stopped partway. `profile`: its press profile cannot be read, so another is used.
 * `given-profile`: the one the page gave for designs without a profile cannot be fetched or read, so a standard one is used. */
export type Warning = 'incomplete' | 'profile' | 'given-profile';

/** One plate of the press: an ink and how it looks on screen at full strength. */
export interface InkInfo {
  name: string;
  hex: string;
}
/**
 * A font file for live text whose font is not on the device. `name` is the name the design
 * gives the font, as `DesignInfo.fonts` lists it: for example `Inter-Bold`.
 */
export interface FontSource {
  name: string;
  /** An address, or the file itself. */
  source: string | ArrayBuffer | Blob;
}
export interface FontInfo {
  name: string;
  /** The family on this device that draws it. Missing when the font is not here and another stands in. */
  family?: string;
}
/** Ink amounts 0–1 under one point, in the order of `DesignInfo.inks`. */
export type Ink = [c: number, m: number, y: number, k: number, ...named: number[]];

/** A press profile (ICC, for CMYK): an address, or the file itself. */
export type ProfileSource = string | ArrayBuffer | Blob;

/** How far opening a design has come. */
export interface Opening {
  stage: 'reading' | 'building';
  /** Bytes read so far, out of the file's `size`. */
  bytesRead?: number;
  size?: number;
  /** About how many bytes will be read in all, once the file has told: mostly far fewer than its size. */
  needed?: number;
}

/** What the page needs to know about an opened design. */
export interface DesignInfo {
  format: 'AI' | 'EPS';
  /** Read from Illustrator's own data, rather than by running PostScript. */
  native: boolean;
  colorMode: Scene['colorMode'];
  creator?: string;
  artboards: Artboard[];
  layers: { name: string; visible: boolean; locked: boolean; color: string; objects: number }[];
  /** Names of the named inks the artwork uses. */
  spots: string[];
  /**
   * The plates the design prints on: cyan, magenta, yellow, black, then each named ink.
   * `Look.plates` and ink readings follow this order. Empty for an RGB document.
   */
  inks: InkInfo[];
  /** Fonts of the live text. */
  fonts: FontInfo[];
  /** The names of pictures and other files the design links to and does not hold whole. Each is shown as its stored preview, or as a crossed box. */
  links: string[];
  /** Name of the press profile inside the file, when it has one. */
  profile?: string;
  /** The press whose inks the colours on screen stand for, and whether the file names it, the page gave it or neither did. Missing for an RGB document. */
  press?: { name: string; from: 'file' | 'given' | 'standard' };
  counts: Scene['counts'];
  /** Most used flat colours, with how each looks on screen. */
  colors: (UsedColor & { hex: string })[];
  /** What was left out of the picture, and how often. */
  unsupported: Scene['unsupported'];
  /** Reasons not to trust the whole picture. */
  warnings: Warning[];
  /** Bytes read from the file, out of its full size. */
  bytesRead: number;
  size: number;
  openMs: number;
}
export interface Look {
  hidden: number[];
  overprint: boolean;
  outline: boolean;
  /** Which plates to show, in the order of `DesignInfo.inks`. One that is not listed is shown. */
  plates: readonly boolean[];
  inkLimit?: number;
}
/** The whole artboard at modest size, and the sharp cut of what is on screen. */
export type Target = 'overview' | 'detail';

export type ToWorker =
  /** `memory`: about how much the design may take, in megabytes. */
  | { type: 'open'; source: Blob | string; fonts: FontSource[]; memory?: number; profile?: ProfileSource }
  | { type: 'draw'; target: Target; seq: number; view: View; look: Look }
  | { type: 'ink'; x: number; y: number }
  /** Let go of the design. Answered with `closed`, and then another can be opened. */
  | { type: 'close' };

export type FromWorker =
  | ({ type: 'progress' } & Opening)
  | { type: 'opened'; info: DesignInfo }
  | { type: 'failed'; message: string; code: ErrorCode }
  | { type: 'frame'; target: Target; seq: number; bitmap: ImageBitmap; view: View; done: boolean; ms: number }
  | { type: 'measured'; coverage?: Coverage; art?: ArtBox }
  | { type: 'ink'; ink: Ink | null }
  | { type: 'closed' };

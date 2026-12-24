/** Everything an app needs to show a design. Reading and drawing happen in the worker. */
export { DesignSession } from './session.js';
export type { DesignOptions, DesignSource, DesignState, Frame } from './session.js';
export type { ErrorCode } from './errors.js';
export { prepare } from './start.js';
export type { WorkerLike } from './start.js';
export { ALL_PLATES, INK_LIMIT, defaultLook, toggleLayer, togglePlate } from './look.js';
export { boardMm, boardSize, cropTo, detailOf, overviewOf, placeOf, toCanvas, toPage } from './boards.js';
export * from './camera.js';
export type {
  ArtBox,
  Coverage,
  DesignInfo,
  FontInfo,
  FontSource,
  FromWorker,
  Ink,
  InkInfo,
  Look,
  Opening,
  ProfileSource,
  Target,
  ToWorker,
  UsedColor,
  View,
  Warning,
} from './protocol.js';
export type { Artboard, Channels, Unsupported } from './scene.js';

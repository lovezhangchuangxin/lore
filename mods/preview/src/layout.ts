export interface Size {
  readonly width: number;
  readonly height: number;
}

/** The mock body around the screen, in the phone's own (unscaled) pixels. */
export const FRAME = { bezel: 10, radius: 52 } as const;

/**
 * The fraction of its own size to lay a phone out at, so the whole body fits
 * the space the panel offers: 1 when it fits as is, 0 before the space is known.
 *
 * The phone is really laid out at that size, not shrunk with a CSS transform.
 * A transformed CodeMirror view estimates the lines outside its viewport in
 * scaled pixels but measures the ones on screen in real ones, so it cannot
 * scroll to a distant paragraph reliably. At a real size every measurement
 * agrees, and the text rewraps as it does on the phone.
 */
export function fitScale(available: Size, screen: Size, bezel: number = FRAME.bezel): number {
  const width = screen.width + bezel * 2;
  const height = screen.height + bezel * 2;
  if (width <= 0 || height <= 0 || available.width <= 0 || available.height <= 0) return 0;
  return Math.min(1, available.width / width, available.height / height);
}

/** True while an IME owns the keystroke (including legacy keyCode 229). */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

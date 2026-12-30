/** Whether a key goes to something someone writes in. */
export const writes = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, [contenteditable=true]") !== null

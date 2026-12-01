/** Listens to keydown and keyup on the window - and to the window losing
 * the focus (`onBlur`: a key released meanwhile sends no keyup). Returns
 * the cleanup, for an effect. */
export const listenWindowKeys = (
  onKeyDown: (event: KeyboardEvent) => void,
  onKeyUp: (event: KeyboardEvent) => void,
  onBlur: () => void,
) => {
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  };
};

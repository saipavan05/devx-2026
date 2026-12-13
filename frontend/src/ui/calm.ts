// Motion on the page plays for everyone. The operating system's reduced-motion setting is
// not used: on many machines it is switched on by a performance profile, not by the visitor,
// and the page's motion is part of how it explains the vault. `html.calm` is never set; the
// hooks and CSS rules keyed to it stay so a still mode can be added back in one place.
export function isCalm(): boolean {
  return false;
}

export function useCalm(): boolean {
  return false;
}

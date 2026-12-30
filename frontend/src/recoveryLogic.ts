export type RecoveryDirection = 'up' | 'down' | 'left' | 'right';

export function directionForKey(key: string): RecoveryDirection | undefined {
  switch (key) {
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    default:
      return undefined;
  }
}

/** Moves through the recovery controls in DOM order and wraps around to stay inside the page. */
export function nextFocusIndex(current: number, count: number, direction: RecoveryDirection): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return direction === 'up' || direction === 'left' ? count - 1 : 0;
  const step = direction === 'up' || direction === 'left' ? -1 : 1;
  return (current + step + count) % count;
}

export type TranslateFn = (key: string, options?: Record<string, unknown>) => unknown;

/** Uses i18n when it works and keeps the built-in English text otherwise. */
export function localizeText(
  translate: TranslateFn | undefined,
  key: string,
  fallback: string,
  params?: Record<string, string | number>,
): string {
  let text = fallback;
  if (translate) {
    try {
      // React escapes the text already.
      const value = translate(key, { defaultValue: fallback, ...params, interpolation: { escapeValue: false } });
      if (typeof value === 'string' && value.length > 0 && value !== key) text = value;
    } catch {
      // Fall back to the built-in English text.
    }
  }
  return params
    ? text.replace(/\{\{(\w+)\}\}/g, (match, name) => (name in params ? String(params[name]) : match))
    : text;
}

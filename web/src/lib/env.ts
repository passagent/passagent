export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
/** Where the front page stacks: plate on top, text below. landing.css uses the same words. */
export const stacked = () => matchMedia('(max-width: 720px), (max-aspect-ratio: 19/20)').matches
/** For scrolling on purpose. */
export const glide = (): ScrollBehavior => (reducedMotion() ? 'instant' : 'smooth')
export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ')

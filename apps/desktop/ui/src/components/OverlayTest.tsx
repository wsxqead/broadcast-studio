import { useRef, useState } from 'react';
import { useOcclusion } from '../app/occlusion';

/**
 * Diagnostics only (?overlayTest=1, dev server): kinds of floating UI that
 * the product UI does not use yet, to check each against the native preview
 * (docs/25): a native <select> drop-down, a native title tooltip, an HTML
 * popover that registers its rectangle, and one that does not (shows the
 * airspace problem). Text is not translated on purpose (test tool).
 */
export function OverlayTest() {
  const [pop, setPop] = useState<'registered' | 'unregistered' | null>(null);
  const popRef = useRef<HTMLDivElement>(null);
  useOcclusion(popRef, pop === 'registered');
  const longTitle = Array.from({ length: 12 }, (_, i) => `native title tooltip line ${i + 1}`).join('\n');
  return (
    <div className="overlay-test small" data-testid="overlay-test">
      <select aria-label="test select" defaultValue="1">
        {Array.from({ length: 16 }, (_, i) => (
          <option key={i} value={String(i + 1)}>
            select option {i + 1}
          </option>
        ))}
      </select>
      <button type="button" title={longTitle}>
        title tooltip
      </button>
      <button type="button" onClick={() => setPop(pop === 'registered' ? null : 'registered')}>
        popover (registered)
      </button>
      <button type="button" onClick={() => setPop(pop === 'unregistered' ? null : 'unregistered')}>
        popover (unregistered)
      </button>
      {pop && (
        <div className="overlay-test__pop" ref={popRef}>
          {pop === 'registered' ? 'HTML popover: rectangle registered (cut out of the preview)' : 'HTML popover: not registered (hidden behind the native preview)'}
        </div>
      )}
    </div>
  );
}

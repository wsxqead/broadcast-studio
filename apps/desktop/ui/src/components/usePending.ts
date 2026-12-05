import { useState } from 'react';

/** Disables a control while its request is in flight (UI-only state). */
export function usePending(): [boolean, (work: () => Promise<unknown>) => void] {
  const [pending, setPending] = useState(false);
  const wrap = (work: () => Promise<unknown>) => {
    setPending(true);
    void work().finally(() => setPending(false));
  };
  return [pending, wrap];
}

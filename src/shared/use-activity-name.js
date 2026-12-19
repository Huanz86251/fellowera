import { useEffect, useRef, useState } from 'react';

// Keep the latest resource visible without scrolling through a queue of files
// that may have finished seconds ago. Passing an empty name ends the phase.
export function useActivityName(name, interval = 2000) {
  const [shown, setShown] = useState(name);
  const changed = useRef(performance.now());
  useEffect(() => {
    if (!name) {
      setShown(name);
      return;
    }
    if (shown === name) return;
    const update = () => {
      changed.current = performance.now();
      setShown(name);
    };
    const delay = interval - (performance.now() - changed.current);
    if (!shown || delay <= 0) update();
    else {
      const timer = setTimeout(update, delay);
      return () => clearTimeout(timer);
    }
  }, [name, shown, interval]);
  return !name || !shown ? name : shown;
}

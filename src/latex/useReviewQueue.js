import { useEffect, useState, useSyncExternalStore } from 'react';
import { readAccountAiReviewInbox } from './accountAiTasks.js';

const absent = () => null;
const unsubscribe = () => () => {};

export function useReviewQueue(room, readEnabled = true) {
  const connection = room?.connection;
  const checkpoint = connection?.checkpoint;
  const status = useSyncExternalStore(connection?.subscribe ?? unsubscribe, connection?.getStatus ?? absent);
  const capability = useSyncExternalStore(checkpoint?.subscribe ?? unsubscribe, checkpoint?.getCapability ?? absent);
  const projectId = room?.project.id;
  const owner = status === 'synced' && !checkpoint?.hasSessionChanged?.() && capability?.checkpointOwner;
  const epoch = capability?.roomEpoch;
  const [queue, setQueue] = useState(null);

  useEffect(() => {
    if (!readEnabled || !owner || !epoch) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    let previous;
    let reading = false;
    let queued = false;
    let unavailable = false;
    async function read() {
      if (signal.aborted || unavailable) return;
      if (reading) { queued = true; return; }
      reading = true;
      try {
        const items = await readAccountAiReviewInbox(projectId, { checkpointOwner: owner, signal });
        if (signal.aborted) return;
        // A reconnect establishes a baseline. A later round can replace a pending item
        // without changing the total, while evidence and status updates do not.
        const arrivals = previous ? items.filter(({ id, round }) => round > (previous.get(id) ?? 0)) : [];
        previous = new Map(items.map(({ id, round }) => [id, round]));
        setQueue({ room, owner, epoch, supported: true, count: items.length, pending: previous, arrivals });
      } catch (error) {
        unavailable = error.status === 404;
        if (!signal.aborted) setQueue((current) => {
          const same = current?.room === room && current.owner === owner && current.epoch === epoch;
          const supported = same && current.supported && ![401, 403, 404, 409].includes(error.status);
          return { room, owner, epoch, supported, count: 0 };
        });
      } finally {
        reading = false;
        if (queued) { queued = false; schedule(); }
      }
    }
    function schedule() {
      if (signal.aborted || unavailable) return;
      clearTimeout(timer);
      timer = setTimeout(read, 90);
    }
    const dispose = checkpoint.subscribeAiTaskChange?.(schedule);
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      dispose?.();
    };
  }, [room, projectId, owner, epoch, checkpoint, readEnabled]);

  if (!owner || !epoch) return { count: 0 };
  if (queue?.room === room && queue.owner === owner && queue.epoch === epoch) return { ...queue, capability };
  return { checking: true, count: 0, capability };
}

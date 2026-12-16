export function serialWorkerBuilds(workerPlugins) {
  const queues = new WeakMap();
  return () => {
    let build;
    let release;
    function finish() {
      release?.();
      release = undefined;
    }
    return [{
      name: 'strata-serial-worker-builds',
      apply: 'build',
      configResolved(config) {
        // A parent worker can wait for a nested worker during its own transform.
        if (config.isWorker && config.bundleChain?.length === 1) build = config.mainConfig;
      },
      buildStart: {
        order: 'pre',
        sequential: true,
        async handler() {
          if (!build) return;
          const previous = queues.get(build);
          queues.set(build, new Promise((resolve) => { release = resolve; }));
          await previous;
        },
      },
      buildEnd(error) {
        if (error) finish();
      },
      closeBundle: finish,
    }, ...workerPlugins()];
  };
}

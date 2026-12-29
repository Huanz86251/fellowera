// Keep JSON imports in a module without dynamic imports. Vite's preload
// transform strips their attributes only in modules that load code lazily.
export { default as learnLabels } from './learn-labels.json' with { type: 'json' };
export { default as workbenchLabels } from './home-workbench-copy.json' with { type: 'json' };

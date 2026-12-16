// Small form copies can use the full edit history. Larger ones share the full-rewrite limit.
export const smallFormSnapshotBytes = 1024 * 1024;
export const formWorkingCopyBytes = 2 * smallFormSnapshotBytes;
export const formLayerWorkingCopyBytes = 3 * smallFormSnapshotBytes;
export const formLayerArtifactBytes = 64 * 1024;
export const editHistoryLimit = 40;

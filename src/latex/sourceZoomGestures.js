const wheelThresholds = [100, 3, 1];
const wheelPause = 200;

export function createSourceWheelGesture() {
  let distance = 0;
  let previousMode;
  let previousTime;

  return (event, enabled) => {
    const mode = event.deltaMode;
    const threshold = wheelThresholds[mode];
    const delta = event.deltaY;
    if (!enabled || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        !event.cancelable || event.defaultPrevented || !threshold || !Number.isFinite(delta) || delta === 0) {
      distance = 0;
      return 0;
    }

    event.preventDefault();
    if (mode !== previousMode || event.timeStamp - previousTime > wheelPause || Math.sign(distance) !== Math.sign(delta)) {
      distance = 0;
    }
    previousMode = mode;
    previousTime = event.timeStamp;
    distance += delta;
    if (Math.abs(distance) < threshold) return 0;

    distance = 0;
    return delta < 0 ? 1 : -1;
  };
}

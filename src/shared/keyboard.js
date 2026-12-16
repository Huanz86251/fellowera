// Some input methods report the first or last candidate key as 229
// while isComposing is still false. Leave that key to the input method.
export function isCompositionKey(event) {
  const native = event.nativeEvent ?? event;
  return event.isComposing || native.isComposing || event.keyCode === 229 || native.keyCode === 229;
}

export function fillMessage(text, values) {
  return values && typeof text === 'string' ? text.replace(/\{([a-z]+)\}/gu, (placeholder, key) =>
    Object.hasOwn(values, key) ? values[key] : placeholder) : text;
}

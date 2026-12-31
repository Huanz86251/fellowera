// Direct receivers in this codebase wait for an answer. Worker-side handlers
// on self, sockets and one-way broadcast notifications have different lifetimes.
function replyProperty(left) {
  if (left.type !== 'MemberExpression' || left.computed) return false;
  const { object } = left;
  return (object.type === 'Identifier' && /^(?:worker|port|rasterHost)$/u.test(object.name)) ||
    (object.type === 'MemberExpression' && !object.computed && /^port[12]$/u.test(object.property.name));
}

const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { missing: 'Handle unreadable replies on {{receiver}} with onmessageerror to release the waiting task.' },
  },
  create(context) {
    const scopes = new Map();
    return {
      AssignmentExpression(node) {
        const { left } = node;
        if (node.operator !== '=' || !replyProperty(left)) return;
        const key = left.property.name;
        if (key !== 'onmessage' && key !== 'onmessageerror') return;
        let value = node.right;
        while (value.type === 'AssignmentExpression') value = value.right;
        if ((value.type === 'Literal' && value.value === null) || (value.type === 'Identifier' && value.name === 'undefined')) return;
        const scope = context.sourceCode.getScope(node);
        const receiver = context.sourceCode.getText(left.object);
        if (!scopes.has(scope)) scopes.set(scope, new Map());
        const group = scopes.get(scope);
        if (!group.has(receiver)) group.set(receiver, {});
        group.get(receiver)[key] = left;
      },
      'Program:exit'() {
        for (const group of scopes.values()) {
          for (const [receiver, { onmessage, onmessageerror }] of group) {
            if (onmessage && !onmessageerror) {
              context.report({ node: onmessage, messageId: 'missing', data: { receiver } });
            }
          }
        }
      },
    };
  },
};

export default {
  files: ['src/**/*.{js,jsx}'],
  plugins: { replies: { rules: { 'require-error-handler': rule } } },
  rules: { 'replies/require-error-handler': 'error' },
};

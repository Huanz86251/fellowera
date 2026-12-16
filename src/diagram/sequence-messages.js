const sequenceMessages = {
  sequenceActivation: ['请让激活与结束激活配对。', 'Pair each end of an activation with a start.'],
  sequenceBranch: ['请将分支置于相应的时序片段内。', 'Place the branch in its matching sequence fragment.'],
  sequenceClose: ['请用 end 结束这个时序片段。', 'Close this sequence fragment with end.'],
  sequenceEmpty: ['请至少添加一条时序消息。', 'Add at least one sequence message.'],
  sequenceEnd: ['这行 end 没有对应的时序片段。', 'This end has no matching sequence fragment.'],
  sequenceFragment: ['请在时序片段内添加内容。', 'Add content to this sequence fragment.'],
  sequenceLayout: ['图形超出画布范围。可拆分源码后导入。', 'The drawing exceeds the canvas bounds. Split the source for import.'],
  sequenceNote: ['检查注释的位置、参与方和文字。', 'Check the note position, participants and text.'],
  sequenceNumbers: ['请检查自动编号的起始值和增量。', 'Check the start and increment of automatic numbering.'],
};

export const plantUmlMessages = {
  ...sequenceMessages,
  encoding: ['请将 PlantUML 文件另存为 UTF-8。', 'Save the PlantUML file as UTF-8.'],
  longLabel: ['请将名称或文字缩短到 160 个字符以内。', 'Shorten the name or label to at most 160 characters.'],
  sourceSize: ['PlantUML 源码过大，可拆分成几张图。', 'Split the PlantUML source into smaller drawings.'],
  plantUmlHeader: ['请以 @startuml 开始时序图。', 'Begin the sequence with @startuml.'],
  plantUmlEnd: ['请用 @enduml 结束时序图。', 'End the sequence with @enduml.'],
  plantUmlLifecycle: ['请检查参与方在这条消息之前是否已创建或销毁。', 'Check when this participant is created or destroyed.'],
  plantUmlReturn: ['return 需要对应一条仍在激活中的调用。', 'A return needs an active call to return from.'],
  plantUmlDirective: ['这条预处理指令需要在原 PlantUML 工程中展开。', 'Expand this preprocessor directive in the source PlantUML project.'],
  plantUmlSyntax: ['这行语法暂无法导入。可先试 A -> B: 发送。', 'This line is outside the supported sequence syntax. Try a message such as A -> B: Send.'],
};

const count = (value, one, many) => value + ' ' + (value === 1 ? one : many);

export function describeSequence(t, { nodeCount, edgeCount, fragmentCount }) {
  return t(nodeCount + ' 个参与方 · ' + edgeCount + ' 条消息 · ' + fragmentCount + ' 个片段',
    [count(nodeCount, 'participant', 'participants'), count(edgeCount, 'message', 'messages'),
      count(fragmentCount, 'fragment', 'fragments')].join(' · '));
}

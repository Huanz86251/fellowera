export const workflowDot = `// Local approval sample
digraph workflow {
  rankdir=LR
  subgraph cluster_route {
    label="处理"
    color="#007e87"
    subgraph cluster_entry {
      label="入口"
      intake [label="Arrivée" shape=Mdiamond]
    }
    registry [label="{<input> Eingang|{<pass> Aprobado|<review> 待审}}" shape=record]
  }
  outcome [label="مراجعة" shape=box color="#007e87" fontcolor="#1155aa" style=filled fillcolor="#e6faf8"]
  intake -> registry:input
  registry:pass -> outcome [label="Validé" style=dashed dir=both arrowtail=odot]
  outcome -> registry:review [label="重试"]
  outcome -> outcome [label="再核对"]
}`;

export const malformedDot = 'digraph {\n  input -> -> review;\n}';

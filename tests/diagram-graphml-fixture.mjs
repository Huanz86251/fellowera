const namespace = 'http://graphml.graphdrawing.org/xmlns';
const classicNamespace = 'http://www.yworks.com/xml/graphml';

export const legacyGraphml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<graphml xmlns="' + namespace + '" xmlns:y="' + classicNamespace + '">',
  '<key id="n" for="node" yfiles.type="nodegraphics"/><key id="e" for="edge" yfiles.type="edgegraphics"/>',
  '<graph id="G" edgedefault="directed">',
  ...[
    ['intake', '收件', 35, 130, 'rectangle'],
    ['review', 'Approved?', 280, 130, 'diamond'],
    ['done', '付款', 540, 54, 'rectangle'],
    ['return', '补材料', 540, 230, 'rectangle'],
  ].map(([id, name, x, y, shape]) => '<node id="' + id + '"><data key="n"><y:ShapeNode>' +
    '<y:Geometry x="' + x + '" y="' + y + '" width="146" height="62"/><y:Fill color="#edf5ee" transparent="false"/>' +
    '<y:BorderStyle color="#233d35" width="2" type="line"/><y:Shape type="' + shape + '"/>' +
    '<y:NodeLabel fontSize="14">' + name + '</y:NodeLabel></y:ShapeNode></data></node>'),
  ...[
    ['intake', 'review', '', 'line', 2, [73, 0], [-73, 0], []],
    ['review', 'done', 'Yes', 'line', 2, [36.5, -15.5], [-73, 0], [[460, 145.5], [460, 85]]],
    ['review', 'return', 'Return', 'dashed', 2, [36.5, 15.5], [-73, 0], [[470, 176.5], [470, 261]]],
    ['return', 'intake', 'Recheck', 'line', 4, [0, 31], [0, 31], [[613, 316], [400, 331], [108, 315]]],
  ].map(([from, to, name, line, width, [sx, sy], [tx, ty], bends], index) => '<edge id="e' + index + '" source="' +
    from + '" target="' + to + '"><data key="e"><y:PolyLineEdge>' +
    '<y:Path sx="' + sx + '" sy="' + sy + '" tx="' + tx + '" ty="' + ty + '">' +
    bends.map(([x, y]) => '<y:Point x="' + x + '" y="' + y + '"/>').join('') + '</y:Path>' +
    '<y:LineStyle color="#233d35" type="' + line + '" width="' + width + '"/><y:Arrows source="none" target="standard"/>' +
    (name ? '<y:EdgeLabel>' + name + '</y:EdgeLabel>' : '') + '</y:PolyLineEdge></data></edge>'),
  '</graph></graphml>',
].join('\n');

export const modernGraphml = [
  '<graphml xmlns="' + namespace + '" xmlns:y="http://www.yworks.com/xml/yfiles-common/3.0"',
  'xmlns:x="http://www.yworks.com/xml/yfiles-common/markup/3.0" xmlns:yjs="http://www.yworks.com/xml/yfiles-for-html/3.0/xaml"',
  'xmlns:yx="http://www.yworks.com/xml/yfiles-common/4.0">',
  ...[
    ['shared', 'graphml', 'SharedData'], ['geometry', 'node', 'NodeGeometry'], ['label', 'node', 'NodeLabels'],
    ['style', 'node', 'NodeStyle'], ['port', 'port', 'PortLocationParameter'], ['egeometry', 'edge', 'EdgeGeometry'],
    ['estyle', 'edge', 'EdgeStyle'], ['labels', 'edge', 'EdgeLabels'],
  ].map(([key, scope, name]) => '<key id="' + key + '" for="' + scope + '" attr.name="' + name + '"/>'),
  '<data key="shared"><y:SharedData><yjs:Color x:Key="2" value="#FFAFE7DD"/>',
  '<yjs:Color x:Key="3" value="#FF166558"/><yjs:Font x:Key="4" fontSize="16" fontStyle="ITALIC"/></y:SharedData></data>',
  '<graph id="G" edgedefault="directed">',
  '<node id="a"><data key="label"><x:List><y:Label Text="Vérifié？"><y:Label.Style>',
  '<yjs:LabelStyle font="{y:GraphMLReference 4}" textFill="{y:GraphMLReference 3}"/>',
  '</y:Label.Style></y:Label></x:List></data>',
  '<data key="geometry"><y:RectD X="-42.5" Y="28" Width="140" Height="80"/></data>',
  '<data key="style"><yjs:ShapeNodeStyle shape="DIAMOND" fill="{y:GraphMLReference 2}"><yjs:ShapeNodeStyle.stroke>',
  '<yjs:Stroke fill="{y:GraphMLReference 3}" thickness="2.5"/></yjs:ShapeNodeStyle.stroke></yjs:ShapeNodeStyle></data>',
  '<port name="out"><data key="port"><yx:FreeNodePortLocationModelParameter Ratio="1,0.5" Offset="-35,-20"/></data></port></node>',
  '<node id="b"><data key="label"><x:List><y:Label Text="付款"/></x:List></data>',
  '<data key="geometry"><y:RectD X="280" Y="28" Width="120" Height="70"/></data></node>',
  '<edge id="edge" source="a" target="b" sourceport="out">',
  '<data key="labels"><x:List><y:Label Text="Oui"/></x:List></data>',
  '<data key="egeometry"><x:List><y:Bend Location="140,48"/><y:Bend Location="185,140"/><y:Bend Location="240,64"/></x:List></data>',
  '<data key="estyle"><yjs:PolylineEdgeStyle><yjs:PolylineEdgeStyle.stroke>',
  '<yjs:Stroke fill="{y:GraphMLReference 3}" thickness="4"><yjs:Stroke.dashStyle><yjs:DashStyle dashes="6 2"/></yjs:Stroke.dashStyle></yjs:Stroke>',
  '</yjs:PolylineEdgeStyle.stroke><yjs:PolylineEdgeStyle.targetArrow><yjs:Arrow/></yjs:PolylineEdgeStyle.targetArrow>',
  '</yjs:PolylineEdgeStyle></data></edge>',
  '</graph></graphml>',
].join('\n');

export const groupedGraphml = [
  '<g:graphml xmlns:g="' + namespace + '">',
  '<g:key id="name" attr.name="label" for="node"><g:default>Étape</g:default></g:key>',
  '<g:key id="label" attr.name="label" for="edge"/>',
  '<g:graph id="root" edgedefault="undirected">',
  '<g:node id="intake"><g:data key="name">前处理</g:data><g:graph id="inner" edgedefault="directed">',
  '<g:node id="read"><g:data key="name">读取</g:data></g:node><g:node id="check"><g:data key="name">核对</g:data></g:node>',
  '<g:edge id="ix" source="read" target="check"/></g:graph></g:node>',
  '<g:node id="result"/>',
  '<g:edge id="out" source="check" target="result"><g:data key="label">Sortie</g:data></g:edge>',
  '</g:graph></g:graphml>',
].join('\n');

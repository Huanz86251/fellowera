export const approvalMindMap = '<?xml version="1.0" encoding="UTF-8"?>\n' + [
  '<map version="freeplane 1.13.4">',
  '<node ID="root" TEXT="Approval plan">',
  '  <node ID="sources" TEXT="Sources" POSITION="left" FOLDED="true" BACKGROUND_COLOR="#d7eddf" STYLE="bubble">',
  '    <font SIZE="20" BOLD="true"/>',
  '    <node ID="archive" TEXT="Archive méthode">',
  '      <richcontent TYPE="NOTE"><html><head/><body>',
  '        <p>前に <b>太字</b> 後ろ &amp; 終了。</p>',
  '        <p><a href="https://example.invalid/spec">Source guide</a><br/>Validation complete.</p>',
  '        <img src="https://example.invalid/asset.png" alt="Figure caption"/>',
  '      </body></html></richcontent>',
  '      <richcontent TYPE="DETAILS"><html><body><p>Détails de contrôle</p></body></html></richcontent>',
  '      <arrowlink DESTINATION="review" COLOR="#64308a" WIDTH="3" DASH="5 4" STARTARROW="NONE" ENDARROW="DEFAULT" MIDDLE_LABEL="Refer to review"/>',
  '    </node>',
  '    <node ID="protected" ENCRYPTED_CONTENT="protected-demo-bytes"/>',
  '  </node>',
  '  <node ID="review" POSITION="right" STYLE="oval" TEXT="Review 審査">',
  '    <arrowlink DESTINATION="sources" COLOR="#204080" STARTARROW="DEFAULT" ENDARROW="NONE"/>',
  '    <node TEXT="Publish"/>',
  '  </node>',
  '</node>',
  '</map>',
].join('\n');

export const archiveNote = '前に 太字 後ろ & 終了。' + '\n\n' +
  'Source guide\nValidation complete.\nFigure caption' + '\n\n' +
  'Détails de contrôle';

import React from 'react';
import { webLocale } from '../src/app/web-locales.js';

// Both readings were compiled as standalone documents in the browser.
const source = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Temperature}',
  'The mean is $ (12+16)/2=14 $.',
  '\\end{document}',
].join('\n');

const exercises = {
  zh: [
    '用两次测温记录写出第一份 PDF',
    '在新建的空白项目里打开 main.tex，用下面五行替换示例内容。如果正在写论文，先另建一个练习项目，以免改动原稿。',
    '编译后，PDF 里应该出现带编号的标题“1 Temperature”，下一行是两次测温的平均值。试着把第二次读数从 16 改成 18，再编译一次。为什么结果仍然是 14？',
    '核对公式和导出文件',
    'LaTeX 负责排版，公式里的结果也由你填写。把等号右边的 14 改成 15，重新编译，核对 PDF 里是否显示 (12 + 18)/2 = 15。若整行公式报错，先检查两端的美元符号是否成对。',
    '在文件菜单下载 PDF 给读者，再下载源码 ZIP 留作下次编辑。如果项目用到了图片或参考文献，重新打开 ZIP 后也要检查它们是否齐全。',
  ],
  ja: [
    '2 回の測定値から最初の PDF を作る',
    '練習用に空のプロジェクトを新しく作り、main.tex の内容を次の 5 行に置き換えます。執筆中の原稿がある場合は、別のプロジェクトで試してください。',
    'コンパイルすると、PDF に「1 Temperature」という見出しと平均値の式が表示されます。2 回目の測定値を 16 から 18 に変えて、もう一度コンパイルしてみましょう。平均値が 14 のままなのはなぜでしょうか。',
    '計算を確かめて原稿を保存する',
    'この数式では LaTeX は組版だけを行います。等号の右側も自分で 15 に直し、PDF に (12 + 18)/2 = 15 と表示されることを確かめます。数式の行でエラーが出たら、式の前後にドル記号があるか確認してください。',
    'ファイルメニューから、読む人に渡す PDF と、次に編集するときに使うソースの ZIP をダウンロードします。図や文献を追加したら、ZIP を開き直してリンク先のファイルもそろっているか確認しましょう。',
  ],
  de: [
    'Zwei Messwerte in einem ersten PDF',
    'Legen Sie zum Üben ein leeres Projekt an. Öffnen Sie main.tex und ersetzen Sie den Inhalt durch diese fünf Zeilen. So bleibt ein bereits angefangener Artikel unberührt.',
    'Kompilieren Sie die Datei. Unter der nummerierten Überschrift „1 Temperature“ steht jetzt der Mittelwert der zwei Messungen. Ersetzen Sie 16 durch 18 und kompilieren Sie erneut. Warum steht hinter dem Gleichheitszeichen immer noch 14?',
    'Die Rechnung prüfen und die Dateien sichern',
    'LaTeX setzt hier die Formel, die Rechnung erledigen Sie selbst. Ändern Sie das Ergebnis auf 15. Prüfen Sie nach dem Kompilieren, ob im PDF (12 + 18)/2 = 15 steht. Bei einer Fehlermeldung in dieser Zeile prüfen Sie zuerst, ob vor und nach der Formel ein Dollarzeichen steht.',
    'Laden Sie im Dateimenü das PDF zum Lesen und das ZIP mit den Quelldateien zum Weiterarbeiten herunter. Wenn Sie später Abbildungen oder ein Literaturverzeichnis ergänzen, öffnen Sie das ZIP noch einmal und prüfen Sie, ob alle Dateien enthalten sind.',
  ],
  nl: [
    'Maak een eerste pdf met twee metingen',
    'Maak een leeg oefenproject aan. Open main.tex en vervang de inhoud door de vijf regels hieronder. Gebruik een apart project zodat je een bestaand artikel niet per ongeluk overschrijft.',
    'Compileer het bestand. Onder de genummerde kop ‘1 Temperature’ staat nu het gemiddelde van de twee metingen. Verander de tweede meting van 16 in 18 en compileer opnieuw. Waarom staat er na het gelijkteken nog steeds 14?',
    'Controleer de berekening en bewaar de bronbestanden',
    'LaTeX verzorgt hier de opmaak van de formule. Je berekent het gemiddelde zelf. Vervang 14 door 15 en controleer na het compileren of er (12 + 18)/2 = 15 in de pdf staat. Krijg je een foutmelding op deze regel? Kijk dan of er zowel voor als na de formule een dollarteken staat.',
    'Download via het bestandsmenu de pdf om te delen en het zipbestand met de broncode om later verder te werken. Als je afbeeldingen of literatuurverwijzingen toevoegt, open het zipbestand dan opnieuw om te zien of alle bestanden meekomen.',
  ],
  'es-es': [
    'Crea tu primer PDF con dos mediciones',
    'Crea un proyecto en blanco para practicar. Abre main.tex y sustituye su contenido por las cinco líneas siguientes. Así podrás experimentar sin tocar el artículo en el que estás trabajando.',
    'Compila el documento. Debajo del título numerado «1 Temperature» aparecerá la media de las dos mediciones. Cambia la segunda temperatura de 16 a 18 y vuelve a compilar. ¿Por qué sigue apareciendo 14 después del signo igual?',
    'Comprueba la fórmula y guarda el proyecto',
    'En esta expresión, LaTeX se encarga de la composición tipográfica. El cálculo lo haces tú. Sustituye el resultado por 15, compila y comprueba que el PDF muestra (12 + 18)/2 = 15. Si aparece un error en esa línea, comprueba que haya un signo de dólar a cada lado de la fórmula.',
    'Desde el menú de archivo, descarga el PDF para compartirlo y el ZIP con los archivos fuente para seguir editando. Si añades figuras o bibliografía, vuelve a abrir el ZIP para comprobar que contiene todos los archivos.',
  ],
  'pt-br': [
    'Crie seu primeiro PDF com duas medições',
    'Crie um projeto em branco para praticar. Abra o arquivo main.tex e substitua o conteúdo pelas cinco linhas abaixo. Use um projeto separado para manter intacto o artigo em que você está trabalhando.',
    'Compile o documento. Logo abaixo do título numerado “1 Temperature” aparece a média das duas medições. Troque a segunda temperatura de 16 para 18 e compile de novo. Por que o número depois do sinal de igual ainda é 14?',
    'Confira a conta e guarde os arquivos',
    'Nesse exemplo, o LaTeX cuida da apresentação da fórmula. Quem faz a conta é você. Substitua 14 por 15, compile e confira se o PDF mostra (12 + 18)/2 = 15. Se houver um erro nessa linha, verifique se há um cifrão antes da fórmula e outro depois dela.',
    'No menu de arquivo, baixe o PDF para compartilhar e o ZIP com os arquivos de origem para continuar a edição. Se acrescentar figuras ou referências, abra o ZIP de novo para conferir se todos os arquivos estão lá.',
  ],
};

export function LatexStarter({ language }) {
  if (!exercises[language]) return null;
  const [title, start, question, check, answer, save] = exercises[language];
  return <article className="reading-guide" id="latex-quick-guide" data-language={language} lang={webLocale(language).tag}>
    <section><h2>{title}</h2><p>{start}</p><pre dir="ltr"><code>{source}</code></pre><p>{question}</p></section>
    <section><h2>{check}</h2><p>{answer}</p><p>{save}</p></section>
  </article>;
}

import java.io.File;
import java.util.Arrays;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.fdf.*;

class CheckXfdf {
    private static void check(boolean result, String message) {
        if (!result) throw new AssertionError(message);
    }

    private static void fields(File directory) throws Exception {
        try (var document = Loader.loadXFDF(new File(directory, "fields.xfdf"))) {
            var fields = document.getCatalog().getFDF().getFields();
            check(fields.size() == 4, "Unexpected fields, including a possible export of protected values");
            var account = fields.get(0);
            check("Account".equals(account.getPartialFieldName()) && account.getKids().size() == 1, "Field hierarchy");
            var reference = account.getKids().get(0);
            check("reference".equals(reference.getPartialFieldName()) && "000071".equals(reference.getValue()), "Identifier");
            check("Line 1\n東京 & café".equals(fields.get(1).getValue()), "Unicode text");
            check("Approved".equals(fields.get(2).getValue()), "Checkbox export token");
            check("".equals(fields.get(3).getValue()), "Blank answer");
            reference.setValue("000072");
            document.saveXFDF(new File(directory, "edited.xfdf"));
        }
    }

    // PDFBox 3.0.8 keeps only the last value when loading an XFDF list.
    // Inspect the complete sequence with a separate namespace-aware XML reader.
    private static void choices(File directory) throws Exception {
        var factory = DocumentBuilderFactory.newNSInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        var xml = factory.newDocumentBuilder().parse(new File(directory, "choices.xfdf"));
        String ns = "http://ns.adobe.com/xfdf/";
        var fields = xml.getElementsByTagNameNS(ns, "field");
        check(fields.getLength() == 1 && "Berths".equals(fields.item(0).getAttributes().getNamedItem("name").getNodeValue()), "List field");
        var values = xml.getElementsByTagNameNS(ns, "value");
        String[] expected = {"B", "B", "N"};
        check(values.getLength() == expected.length, "List length");
        for (int i = 0; i < expected.length; i++) {
            check(values.item(i).getParentNode() == fields.item(0) &&
                expected[i].equals(values.item(i).getTextContent()), "List item " + i);
        }
    }

    private static void notes(File directory) throws Exception {
        try (var document = Loader.loadXFDF(new File(directory, "notes.xfdf"))) {
            var notes = document.getCatalog().getFDF().getAnnotations();
            check(notes.size() == 5, "Annotation count");
            for (int i = 0; i < notes.size(); i++) {
                var note = notes.get(i);
                var rect = note.getRectangle();
                check(note.getPage() == i && ("C" + i).equals(note.getName()), "Annotation location " + i);
                check(rect.getLowerLeftX() == 10 && rect.getLowerLeftY() == 20 &&
                    rect.getUpperRightX() == 30 && rect.getUpperRightY() == 40, "Bounds " + i);
                check("Müller & Co".equals(note.getTitle()) && "Bölüm 東京 & Αθήνα".equals(note.getContents()), "Text " + i);
            }
            check(notes.get(0) instanceof FDFAnnotationText && notes.get(4) instanceof FDFAnnotationSquare, "Note types");
            var mark = (FDFAnnotationHighlight) notes.get(1);
            check(Arrays.equals(mark.getCoords(), new float[]{10,40,30,40,10,20,30,20}), "Highlight quad");
            var strokes = ((FDFAnnotationInk) notes.get(2)).getInkList();
            check(strokes.size() == 2 && Arrays.equals(strokes.get(0), new float[]{10,21,12,22,13,24}) &&
                Arrays.equals(strokes.get(1), new float[]{21,33,28,24}), "Ink paths");
            var line = (FDFAnnotationLine) notes.get(3);
            check(Arrays.equals(line.getLine(), new float[]{10,20,30,40}) &&
                "OpenArrow".equals(line.getEndPointEndingStyle()), "Line endpoints");
        }
    }

    public static void main(String[] args) throws Exception {
        File directory = new File(args[0]);
        fields(directory);
        choices(directory);
        notes(directory);
        System.out.println("Apache PDFBox verified XFDF fields and five annotation types. XML verified repeated list values.");
    }
}

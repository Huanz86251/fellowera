// Read only the synthetic worksheet's numeric cells and the display masks used by the fixture.
import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.util.HashMap;
import java.util.Locale;
import java.util.zip.ZipInputStream;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;

class Amounts {
    public static void main(String[] args) throws Exception {
        String[] masks = {"0.00", "#,##0.00", "0.00%", "0.0000%"};
        boolean plain = args.length == 1 && args[0].equals("plain");
        var factory = DocumentBuilderFactory.newInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        var reader = factory.newDocumentBuilder();
        var files = new HashMap<String, Document>();
        try (var zip = new ZipInputStream(System.in)) {
            for (var entry = zip.getNextEntry(); entry != null; entry = zip.getNextEntry()) {
                String name = entry.getName();
                if (name.equals("xl/styles.xml") || name.equals("xl/worksheets/sheet1.xml")) {
                    files.put(name, reader.parse(new ByteArrayInputStream(zip.readNBytes(65536))));
                }
            }
        }
        var styles = files.get("xl/styles.xml");
        var codes = new HashMap<String, String>();
        var formats = styles.getElementsByTagName("numFmt");
        for (int i = 0; i < formats.getLength(); i++) {
            var format = (Element) formats.item(i);
            codes.put(format.getAttribute("numFmtId"), format.getAttribute("formatCode"));
        }
        var fields = ((Element) styles.getElementsByTagName("cellXfs").item(0)).getElementsByTagName("xf");
        var cells = files.get("xl/worksheets/sheet1.xml").getElementsByTagName("c");
        for (int i = 0; i < cells.getLength(); i++) {
            var cell = (Element) cells.item(i);
            if (cell.getAttribute("t").equals("inlineStr")) continue;
            var field = (Element) fields.item(Integer.parseInt(cell.getAttribute("s")));
            String code = codes.get(field.getAttribute("numFmtId"));
            String address = cell.getAttribute("r");
            int column = address.charAt(0) - 'A';
            String expected = plain ? masks[column] : column == 5 ? "0.00###########%" : "\"" + "$€£¥₹".charAt(column) + "\"#,##0.00";
            if (!expected.equals(code)) throw new IllegalArgumentException(address + " unexpected format " + code);
            // DecimalFormat quotes literal prefixes with apostrophes. XLSX uses double quotes.
            var format = new DecimalFormat(code.replace('"', '\''), DecimalFormatSymbols.getInstance(Locale.US));
            format.setRoundingMode(RoundingMode.HALF_UP);
            var value = new BigDecimal(cell.getElementsByTagName("v").item(0).getTextContent());
            System.out.println(address + "\t" + value.toPlainString() + "\t" + format.format(value));
        }
    }
}

import java.io.FileOutputStream;
import java.util.Set;
import org.openpdf.text.pdf.PdfReader;
import org.openpdf.text.pdf.PdfStamper;

class RefillForm {
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        try (var reader = new PdfReader("fixed.pdf");
             var out = new FileOutputStream("refill.pdf");
             var writer = new PdfStamper(reader, out)) {
            var fields = writer.getAcroFields();
            check(fields.getAllFields().keySet().equals(Set.of("Reference")), "Unexpected surviving fields");
            check("REF-417".equals(fields.getField("Reference")), "Missing original value");
            check(fields.getFieldItem("Reference").size() == 4, "Expected four linked widgets");
            check(!fields.setField("Shipment", "VOID"), "A fixed field was still editable");
            check(fields.setField("Reference", "REF-975"), "Could not refill the retained field");
        }
        try (var reader = new PdfReader("refill.pdf")) {
            var fields = reader.getAcroFields();
            check(reader.getNumberOfPages() == 4, "Unexpected page count after refill");
            check(fields.getFieldItem("Reference").size() == 4, "Lost a linked widget");
            check("REF-975".equals(fields.getField("Reference")), "Refill did not persist");
        }
    }
}

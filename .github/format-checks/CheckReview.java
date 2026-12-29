import java.io.File;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.text.PDFTextStripper;

class CheckReview {
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        try (var source = Loader.loadPDF(new File(args[0], "discussion.pdf"))) {
            var notes = source.getPage(0).getAnnotations();
            var mark = notes.stream().filter(a -> "Highlight".equals(a.getSubtype())).findFirst().orElseThrow();
            var message = notes.stream().filter(a -> "Margin confirmed.".equals(a.getContents())).findFirst().orElseThrow();
            var closed = notes.stream().filter(a -> "Completed".equals(a.getCOSObject().getString(COSName.STATE)))
                .findFirst().orElseThrow();
            check("Renée Li".equals(mark.getCOSObject().getString(COSName.T)), "Source author");
            check("Leave 12 mm clear.".equals(mark.getContents()), "Source text");
            check("D:20261221140200Z".equals(mark.getCOSObject().getString(COSName.CREATION_DATE)), "Original date");
            check("D:20261222170500Z".equals(message.getModifiedDate()), "Reply date");
            check(message.getCOSObject().getDictionaryObject(COSName.IRT) == mark.getCOSObject(), "Reply thread");
            check(closed.getCOSObject().getDictionaryObject(COSName.IRT) == message.getCOSObject(), "Reply status");
        }
        try (var copy = Loader.loadPDF(new File(args[0], "proof.pdf"))) {
            check(copy.getNumberOfPages() == 4, "Expected one summary");
            check(copy.getPage(0).getAnnotations().stream().noneMatch(a -> "Highlight".equals(a.getSubtype())), "Fixed mark");
            check(copy.getPage(1).getAnnotations().stream().anyMatch(a -> "Ink".equals(a.getSubtype())), "Unselected mark");
            var reader = new PDFTextStripper();
            reader.setStartPage(4);
            String text = reader.getText(copy).replaceAll("\\s+", " ");
            for (String value : new String[]{"Renée Li", "Lin", "2026-12-21", "2026-12-22", "Leave 12 mm clear.",
                    "Margin confirmed.", "Resolved"}) {
                check(text.contains(value), "Missing in printed summary: " + value);
            }
            check(!text.contains("The recipient should fill"), "An unselected thread was copied");
        }
        System.out.println("PDFBox verified the original discussion and read the selected thread on the printed page.");
    }
}

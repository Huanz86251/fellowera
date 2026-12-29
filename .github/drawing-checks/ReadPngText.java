import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import javax.imageio.ImageIO;
import org.w3c.dom.Node;

// Read text through the PNG reader's native metadata tree, independent of Pillow.
class ReadPngText {
    static String read(File file) throws Exception {
        var reader = ImageIO.getImageReadersByFormatName("png").next();
        try (var input = ImageIO.createImageInputStream(file)) {
            reader.setInput(input);
            Node root = reader.getImageMetadata(0).getAsTree("javax_imageio_png_1.0");
            String found = null;
            for (Node group = root.getFirstChild(); group != null; group = group.getNextSibling()) {
                String type = group.getNodeName();
                if (!(type.equals("tEXt") || type.equals("zTXt") || type.equals("iTXt"))) continue;
                for (Node item = group.getFirstChild(); item != null; item = item.getNextSibling()) {
                    var fields = item.getAttributes();
                    String key = fields.getNamedItem("keyword").getNodeValue();
                    if (!(key.equals("mxfile") || key.equals("application/vnd.excalidraw+json"))) continue;
                    if (found != null) throw new AssertionError("Duplicate drawing in " + file.getName());
                    found = fields.getNamedItem(type.equals("tEXt") ? "value" : "text").getNodeValue();
                }
            }
            return found;
        } finally {
            reader.dispose();
        }
    }

    public static void main(String[] args) throws Exception {
        for (String path : args) {
            String value = read(new File(path));
            System.out.println(value == null ? "-" :
                Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8)));
        }
    }
}

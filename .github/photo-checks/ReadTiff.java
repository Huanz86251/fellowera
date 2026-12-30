import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.Scanner;
import javax.imageio.ImageIO;

// Compare native bands. Converting CMYK to sRGB would test a color profile instead.
class ReadTiff {
    static int[] samples(String hex) throws Exception {
        var image = ImageIO.read(new ByteArrayInputStream(HexFormat.of().parseHex(hex)));
        if (image.getWidth() != 37 || image.getHeight() != 19) throw new AssertionError("Wrong scan size");
        return image.getRaster().getPixels(0, 0, 37, 19, (int[]) null);
    }

    public static void main(String[] args) throws Exception {
        ImageIO.setUseCache(false);
        var input = new Scanner(System.in, StandardCharsets.US_ASCII);
        for (int i = 1; i <= 6; i++) {
            if (!Arrays.equals(samples(input.next()), samples(input.next()))) {
                throw new AssertionError("JPEG bands changed with FillOrder in pair " + i);
            }
        }
    }
}

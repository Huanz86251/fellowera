// Read each original and saved CSV independently. Base64 keeps the embedded
// record breaks and tabs separate from the line protocol used by this check.
import java.io.BufferedReader;
import java.io.InputStreamReader;
import static java.nio.charset.StandardCharsets.UTF_8;
import java.util.Base64;
import java.util.stream.Collectors;
import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVParser;

class LongNotes {
    public static void main(String[] args) throws Exception {
        var input = new BufferedReader(new InputStreamReader(System.in, UTF_8));
        String line;
        while ((line = input.readLine()) != null) {
            var format = CSVFormat.RFC4180.builder().setDelimiter(line.charAt(0)).build();
            var text = new String(Base64.getDecoder().decode(line.substring(1)), UTF_8);
            try (var parser = CSVParser.parse(text, format)) {
                System.out.println(parser.stream().map(row -> row.stream()
                    .map(value -> Base64.getEncoder().encodeToString(value.getBytes(UTF_8)))
                    .collect(Collectors.joining(","))).collect(Collectors.joining(";")));
            }
        }
    }
}

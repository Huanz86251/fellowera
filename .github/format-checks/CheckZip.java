import java.io.BufferedInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashSet;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;

// A directory-based reader can recover sizes that a streaming reader needs up front.
class CheckZip {
    public static void main(String[] args) throws Exception {
        if (args.length == 0) throw new IllegalArgumentException("No synthetic archives");
        for (String file : args) {
            Path path = Path.of(file);
            try (var directory = new ZipFile(file);
                 var stream = new ZipInputStream(new BufferedInputStream(Files.newInputStream(path)))) {
                var seen = new HashSet<String>();
                for (var entry = stream.getNextEntry(); entry != null; entry = stream.getNextEntry()) {
                    String name = entry.getName();
                    var reference = directory.getEntry(name);
                    if (!seen.add(name) || reference == null) throw new AssertionError(name);
                    try (var input = directory.getInputStream(reference)) {
                        if (!Arrays.equals(input.readAllBytes(), stream.readAllBytes())) {
                            throw new AssertionError("Inconsistent content in " + name);
                        }
                    }
                }
                if (seen.isEmpty() || seen.size() != directory.size()) throw new AssertionError("Missing entries");
                System.out.println("Java streamed " + seen.size() + " entries in " + path.getFileName());
            }
        }
    }
}

import java.time.OffsetDateTime;
import java.time.YearMonth;
import java.time.format.DateTimeFormatterBuilder;
import java.time.format.DateTimeParseException;

class CaptureTimes {
    public static void main(String[] args) {
        var utc = new DateTimeFormatterBuilder().appendInstant(3).toFormatter();
        String[] times = {"T00:01:00.001+14:00", "T23:59:59.7-03:30", "T12:05:06.01Z", "T16:24:07-08:00"};
        int index = 0;
        for (int year = 1800; year < 2200; year++) {
            for (int month = 1; month <= 12; month++) {
                var date = YearMonth.of(year, month);
                int last = date.lengthOfMonth();
                for (int day : new int[]{1, last, last + 1}) {
                    var stamp = date + "-" + (day == 1 ? "01" : day) + times[index++ % times.length];
                    try {
                        System.out.println(stamp + " " + utc.format(OffsetDateTime.parse(stamp)));
                    } catch (DateTimeParseException invalid) {
                        System.out.println(stamp + " invalid");
                    }
                }
            }
        }
    }
}

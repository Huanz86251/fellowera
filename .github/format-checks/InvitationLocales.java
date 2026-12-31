import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Locale;

class InvitationLocales {
    public static void main(String[] args) {
        // Include a date crossing into leap day and one crossing the year boundary.
        String[] moments = {"2032-02-28T21:33:07.946-02:30", "2031-01-01T01:59:58.123+02:00"};
        for (String tag : args) {
            var locale = new Locale.Builder().setLanguageTag(tag).build();
            var canonical = locale.toLanguageTag();
            var extended = new Locale.Builder().setLocale(locale)
                .setUnicodeLocaleKeyword("ca", "gregory").build().toLanguageTag();
            for (String input : new String[]{canonical, canonical.toUpperCase(Locale.ROOT), extended}) {
                for (String moment : moments) {
                    var time = OffsetDateTime.parse(moment).withOffsetSameInstant(ZoneOffset.UTC);
                    System.out.println(canonical + " " + input + " " + time.toInstant().toEpochMilli() + " " + time);
                }
            }
        }
    }
}

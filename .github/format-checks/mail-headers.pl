use strict;
use warnings;
use Encode qw(decode FB_CROAK);
use JSON::PP qw(decode_json);
use MIME::Base64 qw(decode_base64);

# RFC 2047 sections 2 and 5. A forgiving reader can silently accept both
# overlong physical lines and a character split between two encoded words.
sub read_subject {
    my ($field) = @_;
    my $body = $field;
    $body =~ s/^Subject: // or die "Missing Subject field\n";
    if ($body =~ /^=\?/) {
        for my $line (split /\r\n/, $field) {
            die "Encoded line exceeds 76 columns\n" if length($line) > 76;
            $line =~ /^(?:Subject:)? =\?UTF-8\?B\?([^?]+)\?=\z/ or die "Unexpected folding\n";
            my $bytes = decode_base64($1);
            decode('UTF-8', $bytes, FB_CROAK);
        }
    }
    return decode('MIME-Header', $body);
}

for my $bad ('Subject: =?UTF-8?B?' . ('YWFh' x 14) . '?=',
             "Subject: =?UTF-8?B?ww==?=\r\n =?UTF-8?B?qQ==?=") {
    die "Accepted an invalid control\n" if eval { read_subject($bad); 1 };
}
my $cases = decode_json(do { local $/; <STDIN> });
for my $case (@$cases) {
    die "Changed subject text\n" unless read_subject($case->[0]) eq $case->[1];
}
print "Read ", scalar(@$cases), " subjects with Perl Encode and rejected both controls.\n";

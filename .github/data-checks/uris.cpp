// Parse synthetic ASCII references against RFC 3986 without resolving a URL.
#include <iostream>
#include <string>
#include <uriparser/Uri.h>

int main() {
    std::string text;
    while (std::getline(std::cin, text, '\0')) {
        UriUriA uri{};
        const int code = uriParseSingleUriA(&uri, text.c_str(), nullptr);
        if (code == URI_SUCCESS) {
            std::cout << (uri.scheme.first ? "absolute" : "relative") << '\n';
            uriFreeUriMembersA(&uri);
        } else if (code == URI_ERROR_SYNTAX) {
            std::cout << "invalid\n";
        } else {
            return 1;
        }
    }
    return std::cin.bad() ? 1 : 0;
}

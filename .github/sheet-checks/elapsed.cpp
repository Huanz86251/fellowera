// Round signed microseconds before asking the standard library for clock fields.
#include <chrono>
#include <cstdint>
#include <iomanip>
#include <iostream>

using namespace std::chrono;

template <typename Tick>
void display(char unit, microseconds elapsed) {
    const auto rounded = round<Tick>(elapsed);
    const hh_mm_ss clock(rounded);
    if (clock.is_negative()) std::cout << '-';
    if (unit == 'h') {
        std::cout << clock.hours().count() << ':' << std::setw(2) << clock.minutes().count() << ':';
    } else if (unit == 'm') {
        std::cout << duration_cast<minutes>(abs(rounded)).count() << ':';
    }
    if (unit == 's') std::cout << duration_cast<seconds>(abs(rounded)).count();
    else std::cout << std::setw(2) << clock.seconds().count();
    if (clock.fractional_width) {
        std::cout << '.' << std::setw(clock.fractional_width) << clock.subseconds().count();
    }
    std::cout << '\n';
}

int main() {
    char unit;
    int places;
    std::int64_t micros;
    std::cout << std::setfill('0');
    while (std::cin >> unit >> places >> micros) {
        switch (places) {
            case 0: display<seconds>(unit, microseconds(micros)); break;
            case 1: display<duration<std::int64_t, std::deci>>(unit, microseconds(micros)); break;
            case 2: display<duration<std::int64_t, std::centi>>(unit, microseconds(micros)); break;
            case 3: display<milliseconds>(unit, microseconds(micros)); break;
            default: return 1;
        }
    }
}

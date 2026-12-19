#include "TextUtil.h"

#include <algorithm>
#include <cctype>
#include <cmath>

namespace sx::detail
{
    namespace
    {
        bool isDigit (char c) { return c >= '0' && c <= '9'; }
        std::string_view trimView (std::string_view s)
        {
            while (! s.empty() && std::isspace (static_cast<unsigned char> (s.front()))) s.remove_prefix (1);
            while (! s.empty() && std::isspace (static_cast<unsigned char> (s.back())))  s.remove_suffix (1);
            return s;
        }
    }

    std::string trim (std::string_view s) { return std::string (trimView (s)); }

    std::string toLower (std::string_view s)
    {
        std::string r (s);
        std::transform (r.begin(), r.end(), r.begin(),
                        [] (unsigned char c) { return static_cast<char> (std::tolower (c)); });
        return r;
    }

    bool parseDouble (std::string_view sv, double& out)
    {
        const auto s = trimView (sv);
        if (s.empty()) return false;

        std::size_t i = 0;
        bool neg = false;
        if (s[i] == '+' || s[i] == '-') { neg = (s[i] == '-'); ++i; }

        double mant = 0.0;
        int exp10 = 0;
        bool any = false;
        int sigDigits = 0;

        while (i < s.size() && isDigit (s[i]))
        {
            if (sigDigits < 18) { mant = mant * 10.0 + (s[i] - '0'); if (mant > 0) ++sigDigits; }
            else ++exp10;
            ++i; any = true;
        }
        if (i < s.size() && s[i] == '.')
        {
            ++i;
            while (i < s.size() && isDigit (s[i]))
            {
                if (sigDigits < 18) { mant = mant * 10.0 + (s[i] - '0'); if (mant > 0) ++sigDigits; --exp10; }
                ++i; any = true;
            }
        }
        if (! any) return false;

        if (i < s.size() && (s[i] == 'e' || s[i] == 'E'))
        {
            ++i;
            bool eneg = false;
            if (i < s.size() && (s[i] == '+' || s[i] == '-')) { eneg = (s[i] == '-'); ++i; }
            int e = 0; bool anyE = false;
            while (i < s.size() && isDigit (s[i])) { e = std::min (e * 10 + (s[i] - '0'), 400); ++i; anyE = true; }
            if (! anyE) return false;
            exp10 += eneg ? -e : e;
        }
        if (i != s.size()) return false;

        double v = mant;
        if (exp10 < 0)      v = mant / std::pow (10.0, -exp10);
        else if (exp10 > 0) v = mant * std::pow (10.0, exp10);
        out = neg ? -v : v;
        return true;
    }

    bool parseInt64 (std::string_view sv, std::int64_t& out)
    {
        const auto s = trimView (sv);
        if (s.empty()) return false;
        std::size_t i = 0;
        bool neg = false;
        if (s[i] == '+' || s[i] == '-') { neg = (s[i] == '-'); ++i; }
        if (i >= s.size()) return false;
        std::int64_t v = 0;
        for (; i < s.size(); ++i)
        {
            if (! isDigit (s[i])) return false;
            if (v > (INT64_MAX - 9) / 10) return false;
            v = v * 10 + (s[i] - '0');
        }
        out = neg ? -v : v;
        return true;
    }

    std::optional<int> parseKey (std::string_view sv)
    {
        const auto s = trimView (sv);
        if (s.empty()) return std::nullopt;

        const bool startsNumeric = isDigit (s[0])
            || ((s[0] == '-' || s[0] == '+') && s.size() > 1 && isDigit (s[1]));
        if (startsNumeric)
        {
            std::int64_t v = 0;
            if (! parseInt64 (s, v)) return std::nullopt;
            return static_cast<int> (std::clamp<std::int64_t> (v, 0, 127));
        }

        int base = 0;
        switch (std::tolower (static_cast<unsigned char> (s[0])))
        {
            case 'c': base = 0;  break;  case 'd': base = 2;  break;  case 'e': base = 4;  break;
            case 'f': base = 5;  break;  case 'g': base = 7;  break;  case 'a': base = 9;  break;
            case 'b': base = 11; break;
            default: return std::nullopt;
        }
        std::size_t i = 1;
        int accidental = 0;
        if (i < s.size() && s[i] == '#') { accidental = 1; ++i; }
        else if (i + 1 < s.size() && s[i] == 'b' && (isDigit (s[i + 1]) || s[i + 1] == '-')) { accidental = -1; ++i; }

        std::int64_t octave = 0;
        if (i >= s.size() || ! parseInt64 (s.substr (i), octave)) return std::nullopt;
        const std::int64_t midi = (octave + 1) * 12 + base + accidental;
        if (midi < 0 || midi > 127) return std::nullopt;
        return static_cast<int> (midi);
    }

    std::string toHex (const std::uint8_t* data, std::size_t size)
    {
        static const char* digits = "0123456789abcdef";
        std::string r;
        r.reserve (size * 3);
        for (std::size_t i = 0; i < size; ++i)
        {
            if (i) r.push_back (' ');
            r.push_back (digits[data[i] >> 4]);
            r.push_back (digits[data[i] & 0xF]);
        }
        return r;
    }
}

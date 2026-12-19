#include "sx/NordProbe.h"
#include "TextUtil.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <sstream>

namespace fs = std::filesystem;

namespace sx
{
namespace
{
    struct Sig { const char* name; std::vector<std::uint8_t> bytes; };

    const std::vector<Sig>& knownSignatures()
    {
        static const std::vector<Sig> s = {
            { "ZIP (PK)",  { 0x50, 0x4B, 0x03, 0x04 } },
            { "GZIP",      { 0x1F, 0x8B, 0x08 } },
            { "RIFF",      { 'R', 'I', 'F', 'F' } },
            { "OggS",      { 'O', 'g', 'g', 'S' } },
            { "fLaC",      { 'f', 'L', 'a', 'C' } },
            { "7z",        { '7', 'z', 0xBC, 0xAF, 0x27, 0x1C } },
            { "XZ",        { 0xFD, '7', 'z', 'X', 'Z', 0x00 } },
            { "zstd",      { 0x28, 0xB5, 0x2F, 0xFD } },
        };
        return s;
    }

    double entropy (const std::uint8_t* d, std::size_t n)
    {
        if (n == 0) return 0.0;
        std::array<std::uint64_t, 256> c {};
        for (std::size_t i = 0; i < n; ++i) ++c[d[i]];
        double e = 0.0;
        for (auto v : c)
            if (v) { const double p = static_cast<double> (v) / static_cast<double> (n); e -= p * std::log2 (p); }
        return e;
    }

    std::vector<std::uint8_t> readBlock (std::ifstream& f, std::uint64_t off, std::size_t size)
    {
        std::vector<std::uint8_t> b (size);
        f.clear();
        f.seekg (static_cast<std::streamoff> (off));
        f.read (reinterpret_cast<char*> (b.data()), static_cast<std::streamsize> (size));
        b.resize (static_cast<std::size_t> (f.gcount()));
        return b;
    }

    std::string kindFromExtension (const std::string& ext)
    {
        if (ext == ".npno")  return "Nord Piano Library (.npno)";
        if (ext == ".nsmp")  return "Nord Sample Library (.nsmp)";
        if (ext == ".nsmp3") return "Nord Sample Library (.nsmp3)";
        if (ext == ".nsmp4") return "Nord Sample Library (.nsmp4)";
        if (ext == ".ns4p")  return "Nord Stage 4 Program (.ns4p)";
        return "desconhecido";
    }

    bool isNordExtension (const std::string& ext)
    {
        return ext == ".npno" || ext == ".nsmp" || ext == ".nsmp3" || ext == ".nsmp4" || ext == ".ns4p";
    }
}

    NordReport probeNordFile (const std::string& path, std::uint64_t maxScanBytes)
    {
        NordReport r;
        r.path = path;
        r.extension = detail::toLower (fs::path (path).extension().string());
        r.kind = kindFromExtension (r.extension);

        std::error_code ec;
        r.fileSize = fs::is_regular_file (path, ec) ? static_cast<std::uint64_t> (fs::file_size (path, ec)) : 0;
        std::ifstream f (path, std::ios::binary);
        if (! f || r.fileSize == 0) { r.error = "não foi possível abrir (ou arquivo vazio): " + path; return r; }
        r.readable = true;

        // cabeçalho
        const auto head = readBlock (f, 0, 64 * 1024);
        r.headerHex = detail::toHex (head.data(), std::min<std::size_t> (head.size(), 64));
        for (std::size_t i = 0; i < std::min<std::size_t> (head.size(), 64); ++i)
            r.headerAscii.push_back (head[i] >= 32 && head[i] < 127 ? static_cast<char> (head[i]) : '.');

        // entropia no início, meio e fim
        r.entropyStart = entropy (head.data(), head.size());
        if (r.fileSize > 128 * 1024)
        {
            const auto mid = readBlock (f, r.fileSize / 2, 64 * 1024);
            const auto end = readBlock (f, r.fileSize - 64 * 1024, 64 * 1024);
            r.entropyMiddle = entropy (mid.data(), mid.size());
            r.entropyEnd = entropy (end.data(), end.size());
            r.hasMiddleEnd = true;
        }

        // strings legíveis (ASCII e UTF-16LE) no início
        {
            std::string cur;
            for (std::size_t i = 0; i <= head.size(); ++i)
            {
                const bool pr = i < head.size() && head[i] >= 32 && head[i] < 127;
                if (pr) cur.push_back (static_cast<char> (head[i]));
                else
                {
                    if (cur.size() >= 6 && r.asciiStrings.size() < 40) r.asciiStrings.push_back (cur.substr (0, 80));
                    cur.clear();
                }
            }
            std::string cur16;
            for (std::size_t i = 0; i + 1 <= head.size(); i += 1)
            {
                const bool pr = i + 1 < head.size() && head[i] >= 32 && head[i] < 127 && head[i + 1] == 0;
                if (pr) { cur16.push_back (static_cast<char> (head[i])); ++i; }
                else
                {
                    if (cur16.size() >= 6 && r.utf16Strings.size() < 40) r.utf16Strings.push_back (cur16.substr (0, 80));
                    cur16.clear();
                }
            }
        }

        // varredura de assinaturas conhecidas (contêineres/mídia embutidos)
        {
            std::size_t maxLen = 0;
            for (auto& s : knownSignatures()) maxLen = std::max (maxLen, s.bytes.size());
            const std::size_t chunk = 4u * 1024 * 1024;
            std::vector<std::uint8_t> buf;
            std::size_t carry = 0;
            std::uint64_t pos = 0;
            std::array<int, 16> hits {};
            const std::uint64_t limit = std::min<std::uint64_t> (r.fileSize, maxScanBytes);

            f.clear();
            f.seekg (0);
            while (pos < limit)
            {
                const std::size_t want = static_cast<std::size_t> (std::min<std::uint64_t> (chunk, limit - pos));
                std::vector<std::uint8_t> next (want);
                f.read (reinterpret_cast<char*> (next.data()), static_cast<std::streamsize> (want));
                next.resize (static_cast<std::size_t> (f.gcount()));
                if (next.empty()) break;

                std::vector<std::uint8_t> work;
                work.reserve (carry + next.size());
                work.insert (work.end(), buf.end() - static_cast<std::ptrdiff_t> (carry), buf.end());
                work.insert (work.end(), next.begin(), next.end());
                const std::uint64_t base = pos - carry;

                for (std::size_t si = 0; si < knownSignatures().size(); ++si)
                {
                    const auto& sig = knownSignatures()[si];
                    auto it = work.begin();
                    while ((it = std::search (it, work.end(), sig.bytes.begin(), sig.bytes.end())) != work.end())
                    {
                        const auto idx = static_cast<std::size_t> (it - work.begin());
                        if (idx + sig.bytes.size() > carry && hits[si] < 8)
                        {
                            r.signatures.push_back ({ sig.name, base + idx });
                            ++hits[si];
                        }
                        ++it;
                    }
                }
                pos += next.size();
                buf = std::move (work);
                carry = std::min (buf.size(), maxLen - 1);
            }
            r.scannedBytes = pos;
            std::sort (r.signatures.begin(), r.signatures.end(),
                       [] (const NordReport::Signature& a, const NordReport::Signature& b) { return a.offset < b.offset; });
        }

        // leitura orientativa (heurística, sem afirmar nada sobre o formato)
        const bool sigAtZero = ! r.signatures.empty() && r.signatures.front().offset == 0;
        if (sigAtZero)                  r.verdict = "assinatura conhecida no início do arquivo: " + r.signatures.front().name;
        else if (r.entropyStart > 7.9)  r.verdict = "entropia ~8 bits/byte no início: dados comprimidos ou criptografados (sem cabeçalho legível)";
        else if (r.entropyStart < 6.0)  r.verdict = "início com estrutura/campos de baixa entropia: provável cabeçalho binário próprio";
        else                            r.verdict = "estrutura binária própria; precisa de arquivos de referência para mapear os campos";
        return r;
    }

    std::string formatReport (const NordReport& r)
    {
        std::ostringstream o;
        o << "== Relatório de sonda Nord ==\n";
        if (! r.readable) { o << "erro: " << r.error << "\n"; return o.str(); }
        o << "arquivo      : " << fs::path (r.path).filename().string() << "\n"
          << "tipo (ext.)  : " << r.kind << "\n"
          << "tamanho      : " << r.fileSize << " bytes\n"
          << "varrido      : " << r.scannedBytes << " bytes\n"
          << std::fixed << std::setprecision(3)
          << "entropia     : início " << r.entropyStart;
        if (r.hasMiddleEnd) o << " | meio " << r.entropyMiddle << " | fim " << r.entropyEnd << " (bits/byte)\n";
        else                o << " | meio/fim n/d (arquivo < 128 KiB) (bits/byte)\n";
        o << "cabeçalho hex: " << r.headerHex << "\n"
          << "cabeçalho asc: " << r.headerAscii << "\n";
        o << "assinaturas conhecidas (máx. 8 por tipo; curtas podem ser falsos positivos):\n";
        if (r.signatures.empty()) o << "  (nenhuma)\n";
        for (const auto& s : r.signatures) o << "  " << s.name << " @ " << s.offset << "\n";
        o << "strings ASCII no início:\n";
        if (r.asciiStrings.empty()) o << "  (nenhuma)\n";
        for (const auto& s : r.asciiStrings) o << "  \"" << s << "\"\n";
        o << "strings UTF-16 no início:\n";
        if (r.utf16Strings.empty()) o << "  (nenhuma)\n";
        for (const auto& s : r.utf16Strings) o << "  \"" << s << "\"\n";
        o << "leitura      : " << r.verdict << "\n";
        return o.str();
    }

    bool NordBankLoader::canLoad (const std::string& path, const std::uint8_t*, std::size_t) const
    {
        return isNordExtension (detail::toLower (fs::path (path).extension().string()));
    }

    LoadResult NordBankLoader::load (const std::string& path) const
    {
        LoadResult res;
        const auto ext = detail::toLower (fs::path (path).extension().string());
        res.error = "Formato Nord (" + ext + ") reconhecido pela extensão, mas o parser ainda não foi implementado: "
                    "faltam arquivos de referência. Gere o relatório com: sx_bankdump --report <arquivo>";
        return res;
    }
}

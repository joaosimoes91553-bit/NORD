// sx_npnodump <arquivo.npno> <pasta_saida>
// Escreve index.json (campos do índice) e stroke_<i>_L.f32 / _R.f32 (PCM float32 little-endian).
// Usado para validação cruzada com o decodificador TypeScript de referência.
#include "sx/NpnoFormat.h"

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>

static std::string esc (const std::string& s)
{
    std::string o;
    for (char c : s) { if (c == '"' || c == '\\') o.push_back ('\\'); o.push_back (c); }
    return o;
}

int main (int argc, char** argv)
{
    if (argc < 3) { std::cerr << "uso: sx_npnodump <arquivo.npno> <pasta>\n"; return 1; }
    std::ifstream f (argv[1], std::ios::binary);
    if (! f) { std::cerr << "não abriu\n"; return 1; }
    std::vector<std::uint8_t> bytes ((std::istreambuf_iterator<char> (f)), std::istreambuf_iterator<char>());

    const auto pr = sx::npno::parseIndex (bytes.data(), bytes.size(), bytes.size());
    if (! pr.ok) { std::cerr << "erro: " << pr.error << "\n"; return 2; }
    const auto& ix = pr.index;
    const std::filesystem::path out (argv[2]);
    std::filesystem::create_directories (out);

    std::ostringstream j;
    char buf[64];
    j << "{\"generation\":" << ix.generation << ",\"streamVersion\":" << ix.streamVersion << ",\"libraryVersion\":" << ix.libraryVersion
      << ",\"channels\":" << ix.channels << ",\"strokeCount\":" << ix.strokeCount << ",\"name\":\"" << esc (ix.name) << "\",\"variant\":\"" << esc (ix.variant)
      << "\",\"longName\":\"" << esc (ix.longName) << "\",\"description\":\"" << esc (ix.description) << "\",\"libGainTenths\":" << ix.libGainTenths;
    j << ",\"keyMap\":["; for (int i = 0; i < 128; ++i) j << (i ? "," : "") << int (ix.keyMap[i]);
    j << "],\"fineTuneCents\":["; for (int i = 0; i < 128; ++i) { std::snprintf (buf, sizeof buf, "%.6f", double (ix.fineTuneCents[i])); j << (i ? "," : "") << buf; }
    j << "],\"roots\":["; for (std::size_t i = 0; i < ix.roots.size(); ++i) j << (i ? "," : "") << int (ix.roots[i]);
    j << "],\"coveredRoots\":["; for (std::size_t i = 0; i < ix.coveredRoots.size(); ++i) j << (i ? "," : "") << ix.coveredRoots[i];
    j << "],\"strokes\":[";
    for (std::size_t i = 0; i < ix.strokes.size(); ++i)
    {
        const auto& s = ix.strokes[i];
        std::snprintf (buf, sizeof buf, "%.9g", s.gainLinear);
        const std::string gain = buf;
        std::snprintf (buf, sizeof buf, "%.9g", s.decayDbPerSec);
        j << (i ? "," : "") << "{\"strokeIndex\":" << s.strokeIndex << ",\"recordIndex\":" << s.recordIndex << ",\"rootMidi\":" << s.rootMidi
          << ",\"audioOffsetInBody\":" << s.audioOffsetInBody << ",\"layer\":" << s.layer << ",\"frames\":" << s.frames << ",\"blocks\":" << s.blocks
          << ",\"loopStartFrame\":" << s.loopStartFrame << ",\"loopLenFrames\":" << s.loopLenFrames << ",\"decayRaw\":" << s.decayRaw
          << ",\"decayDbPerSec\":" << buf << ",\"trimRaw\":" << s.trimRaw << ",\"thresholdRaw\":" << s.thresholdRaw
          << ",\"effectiveThreshold\":" << s.effectiveThreshold << ",\"gainLinear\":" << gain << ",\"velMin\":" << s.velMin << ",\"velMax\":" << s.velMax << "}";
    }
    j << "],\"picks\":[";
    bool first = true;
    for (int note = 0; note < 128; ++note)
        for (int vel : { 1, 20, 40, 64, 80, 100, 127 })
        {
            const auto root = sx::npno::resolveRoot (ix, note);
            if (! root) continue;
            const auto it = ix.strokesByRoot.find (*root);
            if (it == ix.strokesByRoot.end() || it->second.empty()) continue;
            std::size_t chosen = it->second.front();
            bool found = false;
            for (auto si : it->second) if (vel >= ix.strokes[si].velMin && vel <= ix.strokes[si].velMax) { chosen = si; found = true; break; }
            if (! found)
            {
                double best = 1e18;
                for (auto si : it->second)
                {
                    const double mid = (ix.strokes[si].velMin + ix.strokes[si].velMax) * 0.5, d = std::abs (vel - mid);
                    if (d < best) { best = d; chosen = si; }
                }
            }
            j << (first ? "" : ",") << "[" << note << "," << vel << "," << *root << "," << chosen << "]";
            first = false;
        }
    j << "]}";
    std::ofstream (out / "index.json") << j.str();

    for (std::size_t i = 0; i < ix.strokes.size(); ++i)
    {
        sx::npno::Pcm pcm; std::string err;
        if (! sx::npno::decodeStroke (bytes.data(), bytes.size(), ix, i, 0, pcm, err)) { std::cerr << err << "\n"; return 3; }
        std::ofstream (out / ("stroke_" + std::to_string (i) + "_L.f32"), std::ios::binary)
            .write (reinterpret_cast<const char*> (pcm.left.data()), std::streamsize (pcm.left.size() * sizeof (float)));
        if (! pcm.right.empty())
            std::ofstream (out / ("stroke_" + std::to_string (i) + "_R.f32"), std::ios::binary)
                .write (reinterpret_cast<const char*> (pcm.right.data()), std::streamsize (pcm.right.size() * sizeof (float)));
    }
    return 0;
}

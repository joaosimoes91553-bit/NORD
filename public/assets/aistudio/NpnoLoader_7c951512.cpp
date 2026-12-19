#include "sx/NpnoLoader.h"
#include "TextUtil.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>

namespace fs = std::filesystem;

namespace sx
{
    NpnoSampleProvider::NpnoSampleProvider (std::shared_ptr<const npno::Index> index, std::string path)
        : index_ (std::move (index)), path_ (std::move (path)) {}

    bool NpnoSampleProvider::decode (const std::string& ref, DecodedSample& out, std::string& error) const
    {
        if (ref.rfind ("npno:", 0) != 0) { error = "referência inválida: " + ref; return false; }
        std::int64_t n = 0;
        if (! detail::parseInt64 (std::string_view (ref).substr (5), n) || n < 0) { error = "referência inválida: " + ref; return false; }
        const auto strokeIndex = static_cast<std::size_t> (n);
        if (strokeIndex >= index_->strokes.size()) { error = "stroke inexistente: " + ref; return false; }

        const auto& s = index_->strokes[strokeIndex];
        const std::uint64_t off = npno::strokeAudioOffset (*index_, s);
        const std::uint64_t len = npno::strokeAudioBytes (*index_, s);

        std::ifstream f (path_, std::ios::binary);
        if (! f) { error = "não foi possível abrir: " + path_; return false; }
        f.seekg (0, std::ios::end);
        const auto fileSize = static_cast<std::uint64_t> (f.tellg());
        if (off >= fileSize) { error = "áudio do stroke fora do arquivo: " + ref; return false; }
        const auto avail = static_cast<std::size_t> (std::min<std::uint64_t> (len, fileSize - off));

        std::vector<std::uint8_t> slice (avail);
        f.seekg (static_cast<std::streamoff> (off));
        f.read (reinterpret_cast<char*> (slice.data()), static_cast<std::streamsize> (avail));
        slice.resize (static_cast<std::size_t> (f.gcount()));

        npno::Pcm pcm;
        if (! npno::decodeStroke (slice.data(), slice.size(), *index_, strokeIndex, off, pcm, error)) return false;

        out.channels = pcm.channels;
        out.sampleRate = pcm.sampleRate;
        out.frames = pcm.frames;
        out.left = std::move (pcm.left);
        out.right = std::move (pcm.right);
        return true;
    }

    bool NpnoBankLoader::canLoad (const std::string& path, const std::uint8_t*, std::size_t) const
    {
        return detail::toLower (fs::path (path).extension().string()) == ".npno";
    }

    LoadResult NpnoBankLoader::load (const std::string& path) const
    {
        LoadResult res;
        std::ifstream f (path, std::ios::binary);
        if (! f) { res.error = "não foi possível abrir: " + path; return res; }
        f.seekg (0, std::ios::end);
        const auto size = static_cast<std::uint64_t> (f.tellg());
        f.seekg (0);

        // Cabeçalho + diretório de strokes cabem em ~7,7 MiB (65535 registros de 118 bytes).
        const auto prefixLen = static_cast<std::size_t> (std::min<std::uint64_t> (size, 8ull * 1024 * 1024 + 4096));
        std::vector<std::uint8_t> prefix (prefixLen);
        f.read (reinterpret_cast<char*> (prefix.data()), static_cast<std::streamsize> (prefixLen));
        prefix.resize (static_cast<std::size_t> (f.gcount()));

        auto parsed = npno::parseIndex (prefix.data(), prefix.size(), size);
        if (! parsed.ok) { res.error = ".npno inválido: " + parsed.error; return res; }
        auto index = std::make_shared<const npno::Index> (std::move (parsed.index));

        auto bank = std::make_unique<Bank>();
        bank->name = index->name;
        bank->sourcePath = path;
        bank->format = "npno v" + std::to_string (index->libraryVersion);
        bank->description = index->isV6 ? (index->longName.empty() ? index->description : index->longName) : index->variant;

        for (int key = 0; key < 128; ++key)
        {
            const auto root = npno::resolveRoot (*index, key);
            if (! root) continue;
            const auto it = index->strokesByRoot.find (*root);
            if (it == index->strokesByRoot.end()) continue;

            for (const std::size_t si : it->second)
            {
                const auto& s = index->strokes[si];
                Zone z;
                z.loKey = z.hiKey = static_cast<std::uint8_t> (key);
                z.rootKey = static_cast<std::uint8_t> (*root);
                z.loVel = static_cast<std::uint8_t> (s.velMin);
                z.hiVel = static_cast<std::uint8_t> (s.velMax);
                z.tuneCents = index->fineTuneCents[key];
                z.gainDb = static_cast<float> (20.0 * std::log10 (s.gainLinear));
                z.sample.path = "npno:" + std::to_string (s.strokeIndex);
                if (s.loopLenFrames > 0)
                {
                    z.loopMode = LoopMode::loopContinuous;
                    z.loopStart = s.loopStartFrame;
                    z.loopEnd = std::int64_t (s.loopStartFrame) + std::int64_t (s.loopLenFrames);
                    z.loopDecayDbPerSec = static_cast<float> (s.decayDbPerSec);
                }
                z.ampEnv.attack = 0.003f;
                z.ampEnv.release = 0.24f;
                bank->zones.push_back (std::move (z));
            }
        }
        bank->finalize();
        for (const auto& w : bank->warnings) res.warnings.push_back (w);
        if (bank->zones.empty()) { res.error = "nenhum stroke jogável em " + path; return res; }

        res.sampleProvider = std::make_shared<NpnoSampleProvider> (index, path);
        res.bank = std::move (bank);
        return res;
    }
}

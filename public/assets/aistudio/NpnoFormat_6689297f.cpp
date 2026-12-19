#include "sx/NpnoFormat.h"

#include <algorithm>
#include <cmath>

namespace sx::npno
{
namespace
{
    constexpr int kReachMed[21] = { 127, 105, 99, 91, 83, 75, 67, 61, 55, 51, 47, 43, 39, 37, 31, 29, 25, 21, 17, 15, 11 };

    inline std::uint32_t be16 (const std::uint8_t* b, std::uint64_t o) { return (std::uint32_t (b[o]) << 8) | b[o + 1]; }
    inline std::int32_t  beI16 (const std::uint8_t* b, std::uint64_t o) { auto u = static_cast<std::int32_t> (be16 (b, o)); return u >= 0x8000 ? u - 0x10000 : u; }
    inline std::uint32_t be32 (const std::uint8_t* b, std::uint64_t o)
    {
        return (std::uint32_t (b[o]) << 24) | (std::uint32_t (b[o + 1]) << 16) | (std::uint32_t (b[o + 2]) << 8) | b[o + 3];
    }
    inline std::uint32_t le32 (const std::uint8_t* b, std::uint64_t o)
    {
        return b[o] | (std::uint32_t (b[o + 1]) << 8) | (std::uint32_t (b[o + 2]) << 16) | (std::uint32_t (b[o + 3]) << 24);
    }
    inline int i8 (std::uint8_t v) { return v >= 128 ? int (v) - 256 : int (v); }

    // ASCII imprimível até o primeiro NUL, como no decodificador de referência.
    std::string readAscii (const std::uint8_t* b, std::size_t size, std::uint64_t start, std::uint64_t end)
    {
        std::string out;
        const std::uint64_t limit = std::min<std::uint64_t> (size, end);
        for (std::uint64_t i = start; i < limit; ++i)
        {
            if (b[i] == 0) break;
            if (b[i] >= 32 && b[i] <= 126) out.push_back (static_cast<char> (b[i]));
        }
        const auto first = out.find_first_not_of (" \t\r\n");
        if (first == std::string::npos) return {};
        const auto last = out.find_last_not_of (" \t\r\n");
        return out.substr (first, last - first + 1);
    }

    int thresholdToTopVelocity (int threshold)
    {
        const int clamped = std::max (0, std::min (200, threshold));
        const int step = clamped / 10;
        const int low  = step < 21 ? kReachMed[step] : 11;
        const int high = (step + 1) < 21 ? kReachMed[step + 1] : low;
        const int rem = clamped % 10;
        return low - ((low - high) * rem + 9) / 10;      // ceil((low-high)*rem/10), valores não negativos
    }

    ParseResult fail (std::string msg) { ParseResult r; r.error = std::move (msg); return r; }
}

    ParseResult parseIndex (const std::uint8_t* bytes, std::size_t size, std::uint64_t totalFileSize)
    {
        const std::uint64_t effectiveLen = totalFileSize ? totalFileSize : size;
        if (size < 0x800 || effectiveLen < 0x800) return fail ("Arquivo .npno muito pequeno ou truncado.");

        if (readAscii (bytes, size, 0, 4) != "CBIN")
            return fail ("Assinatura CBIN inválida (esperado o contêiner CBIN).");

        Index ix;
        ix.generation = le32 (bytes, 4);
        if (ix.generation != 0 && ix.generation != 1)
            return fail ("Geração CBIN não suportada: " + std::to_string (ix.generation) + " (esperado 0 ou 1).");
        if (readAscii (bytes, size, 8, 12) != "npno") return fail ("Tag de contêiner inválida, esperado \"npno\".");

        ix.bodyStart = ix.generation == 0 ? 0x18 : 0x2c;
        ix.bodyEnd   = ix.generation == 0 ? effectiveLen - 2 : effectiveLen;
        if (ix.bodyEnd <= ix.bodyStart + 0x732) return fail ("Corpo CNSP truncado no arquivo .npno.");
        const std::uint64_t bs = ix.bodyStart;
        if (bs + 0x732 > size) return fail ("Prefixo lido é menor que o cabeçalho CNSP.");

        if (readAscii (bytes, size, bs, bs + 4) != "CNSP") return fail ("Assinatura interna CNSP inválida.");

        ix.streamVersion = be16 (bytes, bs + 0x04);
        if (ix.streamVersion < 0x300 || ix.streamVersion > 0x4ff)
            return fail ("Versão CNSP não suportada: " + std::to_string (ix.streamVersion));
        ix.libraryVersion = ix.streamVersion >= 0x464 ? 6 : ix.streamVersion >= 0x450 ? 5 : 4;
        ix.isV6 = ix.libraryVersion == 6;

        const auto rawChannels = be16 (bytes, bs + 0x61e);
        if (rawChannels != 1 && rawChannels != 2) return fail ("Número de canais inválido: " + std::to_string (rawChannels));
        ix.channels = static_cast<int> (rawChannels);
        ix.strokeCount = be16 (bytes, bs + 0x620);

        const std::string combined = readAscii (bytes, size, bs + 0x1c, bs + 0x3c);
        const auto hash = combined.find ('#');
        auto trimmed = [] (std::string s)
        {
            const auto a = s.find_first_not_of (' '); if (a == std::string::npos) return std::string();
            return s.substr (a, s.find_last_not_of (' ') - a + 1);
        };
        ix.name = trimmed (hash != std::string::npos ? combined.substr (0, hash) : combined);
        if (ix.name.empty()) ix.name = "Nord Piano";
        ix.variant = hash != std::string::npos ? trimmed (combined.substr (hash + 1)) : std::string();
        if (ix.isV6)
        {
            ix.longName    = readAscii (bytes, size, bs + 0x3c, bs + 0x5c);
            ix.description = readAscii (bytes, size, bs + 0x5c, bs + 0x7c);
        }

        for (int i = 0; i < 128; ++i)
        {
            ix.keyMap[i] = bytes[bs + 0x8c + i];
            ix.fineTuneCents[i] = static_cast<float> (i8 (bytes[bs + 0x18c + i]) * 0.7);
        }
        ix.libGainTenths = i8 (bytes[bs + 0x40c]);

        ix.roots.assign (ix.strokeCount, 0);
        std::size_t rootCursor = 0;
        for (int note = 0; note < 128 && rootCursor < ix.strokeCount; ++note)
        {
            const auto cnt = be16 (bytes, bs + 0x622 + std::uint64_t (note) * 2);
            for (std::uint32_t k = 0; k < cnt && rootCursor < ix.strokeCount; ++k)
                ix.roots[rootCursor++] = static_cast<std::uint8_t> (note);
        }

        const std::uint64_t dirStart = bs + 0x732;
        const std::uint64_t limit = std::min<std::uint64_t> (size, ix.bodyEnd);
        const std::uint64_t availableDir = limit > dirStart ? limit - dirStart : 0;
        const std::uint64_t maxRecords = std::min<std::uint64_t> (ix.strokeCount, availableDir / kRecordSize);

        for (std::uint64_t i = 0; i < maxRecords; ++i)
        {
            const std::uint64_t rec = dirStart + i * kRecordSize;
            const int bank = bytes[rec + 0x04];
            if (bank != 0) continue;

            StrokeMeta s;
            s.strokeIndex = ix.strokes.size();
            s.recordIndex = static_cast<std::size_t> (i);
            s.rootMidi = i < rootCursor ? ix.roots[i] : 60;
            s.audioOffsetInBody = be32 (bytes, rec + 0x00);
            s.bank = bank;
            s.layer = bytes[rec + 0x05];
            s.frames = be32 (bytes, rec + 0x06);
            s.blocks = be16 (bytes, rec + 0x0a);
            for (int j = 0; j < 4; ++j)
            {
                s.seeds[0][j] = static_cast<std::int16_t> (beI16 (bytes, rec + 0x0c + j * 2));
                s.seeds[1][j] = static_cast<std::int16_t> (beI16 (bytes, rec + 0x14 + j * 2));
            }
            s.loopStartFrame = be32 (bytes, rec + 0x1c);
            s.loopLenFrames  = be32 (bytes, rec + 0x20);
            s.decayRaw       = be32 (bytes, rec + 0x2e);
            s.trimRaw        = beI16 (bytes, rec + 0x34);
            s.thresholdRaw   = bytes[rec + 0x74];
            s.effectiveThreshold = s.thresholdRaw;

            double gainDb = ix.libGainTenths / 10.0;
            if (ix.isV6) gainDb = std::min (10.8, gainDb + -s.trimRaw * 0.1);
            else if (s.trimRaw < 0) gainDb = -120.0;
            else gainDb -= s.trimRaw;
            if (gainDb > -90.0) gainDb = std::max (-18.0, std::min (12.0, gainDb));
            s.gainLinear = gainDb <= -90.0 ? 0.0001 : std::pow (10.0, gainDb / 20.0);

            s.decayDbPerSec = (s.loopLenFrames > 0 && s.decayRaw > 0 && s.decayRaw < kLadderUnity)
                                  ? (double (kLadderUnity) - double (s.decayRaw)) * kDecayPerUnit : 0.0;

            ix.strokesByRoot[s.rootMidi].push_back (s.strokeIndex);
            ix.strokes.push_back (s);
        }

        // Janelas de velocity por raiz.
        const int scale = ix.isV6 ? 1 : 5;
        for (auto& kv : ix.strokesByRoot)
        {
            auto& list = kv.second;
            std::stable_sort (list.begin(), list.end(), [&] (std::size_t a, std::size_t b) { return ix.strokes[a].layer < ix.strokes[b].layer; });

            if (list.size() == 1)
            {
                auto& s = ix.strokes[list[0]];
                s.effectiveThreshold = 0; s.velMin = 0; s.velMax = 127;
                continue;
            }

            int prevLouderLayer = 0;
            for (auto idx : list)
            {
                auto& s = ix.strokes[idx];
                const int eff = (ix.isV6 && s.thresholdRaw > 0) ? s.thresholdRaw
                                                                : (prevLouderLayer * scale + s.layer * scale + 1) / 2;   // ceil(x/2)
                s.effectiveThreshold = eff;
                prevLouderLayer = s.layer;
            }

            std::stable_sort (list.begin(), list.end(), [&] (std::size_t a, std::size_t b) { return ix.strokes[a].effectiveThreshold < ix.strokes[b].effectiveThreshold; });
            std::vector<int> topVels;
            for (auto idx : list) topVels.push_back (thresholdToTopVelocity (ix.strokes[idx].effectiveThreshold));

            for (std::size_t k = 0; k < list.size(); ++k)
            {
                const int topVel = topVels[k];
                const int velMax = k == 0 ? 127 : std::max (1, topVel);
                const int nextTop = k + 1 < list.size() ? topVels[k + 1] : 0;
                const int velMin = k + 1 < list.size() ? std::min (velMax, nextTop + 1) : 0;
                ix.strokes[list[k]].velMax = velMax;
                ix.strokes[list[k]].velMin = velMin;
            }
        }

        for (const auto& kv : ix.strokesByRoot) ix.coveredRoots.push_back (kv.first);   // std::map já é ordenado

        ParseResult r;
        r.ok = true;
        r.index = std::move (ix);
        return r;
    }

    std::optional<int> resolveRoot (const Index& ix, int midiNote)
    {
        const int m = std::max (0, std::min (127, midiNote));
        const int direct = ix.keyMap[m];
        if (direct != 0xff && ix.strokesByRoot.count (direct)) return direct;
        std::optional<int> best;
        int bestDist = 1 << 30;
        for (int r : ix.coveredRoots)
        {
            const int d = std::abs (r - m);
            if (d < bestDist) { bestDist = d; best = r; }
        }
        return best;
    }

    std::uint64_t strokeAudioOffset (const Index& ix, const StrokeMeta& s) { return ix.bodyStart + s.audioOffsetInBody; }
    std::uint64_t strokeAudioBytes  (const Index& ix, const StrokeMeta& s)
    {
        return std::uint64_t (s.blocks) * kBlockWords * 2 * std::uint64_t (ix.channels);
    }

    bool decodeStroke (const std::uint8_t* fileBytes, std::size_t fileLen, const Index& ix,
                       std::size_t strokeIndex, std::uint64_t sliceBase, Pcm& out, std::string& error)
    {
        if (strokeIndex >= ix.strokes.size()) { error = "stroke inexistente: " + std::to_string (strokeIndex); return false; }
        const StrokeMeta& s = ix.strokes[strokeIndex];
        const int ch = ix.channels;
        const std::int64_t total = s.frames;

        out = Pcm {};
        out.channels = ch;
        out.sampleRate = kSampleRate;
        out.frames = total;
        out.left.assign (static_cast<std::size_t> (total), 0.0f);
        if (ch == 2) out.right.assign (static_cast<std::size_t> (total), 0.0f);
        if (total == 0 || s.blocks == 0) return true;

        const int blockBytes = kBlockWords * 2 * ch;
        const std::int64_t baseOffset = std::int64_t (ix.bodyStart) + std::int64_t (s.audioOffsetInBody) - std::int64_t (sliceBase);

        std::int32_t hist[2][4] = {};
        for (int c = 0; c < ch; ++c)
            for (int j = 0; j < 4; ++j) hist[c][j] = s.seeds[c][3 - j];

        const int maxBlockFrames = 8 * (blockBytes - 2) + 8;
        std::vector<std::int32_t> blockBuf[2] = { std::vector<std::int32_t> (maxBlockFrames), std::vector<std::int32_t> (ch == 2 ? maxBlockFrames : 0) };

        std::int64_t emitted = 0;
        for (std::uint32_t b = 0; b < s.blocks && emitted < total; ++b)
        {
            const std::int64_t rawOffset = baseOffset + std::int64_t (b) * blockBytes;
            if (rawOffset < 0 || rawOffset + 2 > std::int64_t (fileLen)) break;

            const std::uint32_t headerWord = be16 (fileBytes, std::uint64_t (rawOffset));
            const int width = std::max (1, std::min (16, int (headerWord & 0x1f)));
            const int order = std::min (kMaxOrder, int ((headerWord >> 5) & 0x7));

            const int blockFrames = (8 * (blockBytes - 2)) / (width * ch);
            const int owned = std::max (0, blockFrames - kOverlap);
            if (owned <= 0) break;

            const std::int64_t blockLimit = std::min<std::int64_t> (std::int64_t (fileLen), rawOffset + blockBytes);
            std::int64_t bytePos = rawOffset + 2;
            std::uint32_t bitBuf = 0;
            int bitsInBuf = 0;
            const std::uint32_t widthMask = (1u << width) - 1u;
            const std::uint32_t signBit = 1u << (width - 1);
            const std::int64_t signSub = std::int64_t (1) << width;

            for (int f = 0; f < blockFrames; ++f)
            {
                for (int c = 0; c < ch; ++c)
                {
                    while (bitsInBuf < width)
                    {
                        const std::uint32_t nextWord = (bytePos + 1 < blockLimit) ? be16 (fileBytes, std::uint64_t (bytePos)) : 0u;
                        bytePos += 2;
                        bitBuf |= nextWord << bitsInBuf;
                        bitsInBuf += 16;
                    }
                    const std::uint32_t u = bitBuf & widthMask;
                    bitBuf >>= width;
                    bitsInBuf -= width;

                    const std::int64_t residual = (u & signBit) ? std::int64_t (u) - signSub : std::int64_t (u);

                    std::int32_t* h = hist[c];
                    std::int64_t pred = 0;
                    if      (order == 1) pred = h[0];
                    else if (order == 2) pred = 2 * std::int64_t (h[0]) - h[1];
                    else if (order == 3) pred = 3 * std::int64_t (h[0]) - 3 * std::int64_t (h[1]) + h[2];
                    else if (order == 4) pred = 4 * std::int64_t (h[0]) - 6 * std::int64_t (h[1]) + 4 * std::int64_t (h[2]) - h[3];

                    // Int32Array do original: atribuição faz wrap módulo 2^32.
                    const std::int32_t sample = static_cast<std::int32_t> (static_cast<std::uint32_t> (static_cast<std::uint64_t> (pred + residual)));
                    h[3] = h[2]; h[2] = h[1]; h[1] = h[0]; h[0] = sample;
                    blockBuf[c][static_cast<std::size_t> (f)] = sample;
                }
            }

            for (int c = 0; c < ch; ++c)
                for (int j = 0; j < 4; ++j)
                {
                    const int idx = owned - 1 - j;
                    hist[c][j] = idx >= 0 ? blockBuf[c][static_cast<std::size_t> (idx)] : 0;
                }

            const std::int64_t toEmit = std::min<std::int64_t> (owned, total - emitted);
            for (std::int64_t f = 0; f < toEmit; ++f)
            {
                auto conv = [] (std::int32_t v) { return static_cast<float> (std::max (-32768, std::min (32767, int (v))) / 32768.0); };
                out.left[static_cast<std::size_t> (emitted + f)] = conv (blockBuf[0][static_cast<std::size_t> (f)]);
                if (ch == 2) out.right[static_cast<std::size_t> (emitted + f)] = conv (blockBuf[1][static_cast<std::size_t> (f)]);
            }
            emitted += toEmit;
        }
        return true;
    }
}

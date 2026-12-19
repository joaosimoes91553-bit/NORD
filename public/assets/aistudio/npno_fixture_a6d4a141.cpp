// Gera arquivos .npno sintéticos para validação cruzada (C++ x decodificador TypeScript).
//   sx_npno_fixture <pasta_saida>
#include "npno_synth.h"

#include <filesystem>
#include <fstream>
#include <iostream>

static void save (const std::filesystem::path& p, const std::vector<std::uint8_t>& b)
{
    std::ofstream f (p, std::ios::binary);
    f.write (reinterpret_cast<const char*> (b.data()), static_cast<std::streamsize> (b.size()));
}

int main (int argc, char** argv)
{
    if (argc < 2) { std::cerr << "uso: sx_npno_fixture <pasta>\n"; return 1; }
    const std::filesystem::path dir (argv[1]);
    std::filesystem::create_directories (dir);

    auto mk = [] (int root, int layer, int thr, unsigned seed, double freq, std::uint32_t frames)
    {
        sxtest::SynthStroke s; s.root = root; s.layer = layer; s.threshold = thr; s.seed = seed; s.freq = freq; s.frames = frames;
        for (int c = 0; c < 2; ++c) for (int j = 0; j < 4; ++j) s.seeds[c][j] = std::int16_t ((seed * 37 + c * 11 + j * 5) % 90 - 45);
        return s;
    };

    { // v6, estéreo, geração 1, 3 camadas em C4 + decoy bank 1
        sxtest::SynthSpec sp; sp.channels = 2; sp.libGainTenths = -15;
        sp.strokes = { mk (36, 1, 0, 1, 65.4, 9000), mk (60, 1, 20, 2, 261.6, 12000), mk (60, 2, 60, 3, 261.6, 12000),
                       mk (60, 3, 100, 4, 261.6, 12000), mk (84, 1, 0, 5, 1046.5, 7000) };
        sp.strokes[1].loopStart = 3000; sp.strokes[1].loopLen = 4000; sp.strokes[1].decayRaw = 0x00700000; sp.strokes[1].trimRaw = 7;
        sp.strokes[3].trimRaw = -4;
        sxtest::SynthStroke decoy; decoy.root = 60; decoy.bank = 1; sp.strokes.insert (sp.strokes.begin() + 2, decoy);
        save (dir / "v6_stereo.npno", sxtest::buildSyntheticNpno (sp).bytes);
    }
    { // v5, mono, geração 0 (2 bytes finais), camadas pelo limiar calculado
        sxtest::SynthSpec sp; sp.generation = 0; sp.streamVersion = 0x450; sp.channels = 1; sp.leaveHighKeysUnmapped = true;
        sp.strokes = { mk (48, 1, 0, 6, 130.8, 8000), mk (48, 2, 0, 7, 130.8, 8000), mk (48, 3, 0, 8, 130.8, 8000), mk (72, 2, 0, 9, 523.3, 8000) };
        sp.strokes[0].trimRaw = 3;
        save (dir / "v5_mono_gen0.npno", sxtest::buildSyntheticNpno (sp).bytes);
    }
    { // v4, mono, geração 1, trim negativo (muda o ganho para -120 dB)
        sxtest::SynthSpec sp; sp.streamVersion = 0x400; sp.channels = 1;
        sp.strokes = { mk (60, 1, 0, 10, 261.6, 6000), mk (60, 2, 0, 11, 261.6, 6000) };
        sp.strokes[1].trimRaw = -1;
        save (dir / "v4_mono.npno", sxtest::buildSyntheticNpno (sp).bytes);
    }
    return 0;
}

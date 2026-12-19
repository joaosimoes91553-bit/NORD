// sx_bankdump: carrega um banco e imprime o resumo; com --report gera o relatório de sonda Nord.
//   sx_bankdump banco.sfz
//   sx_bankdump --report arquivo.nsmp4     (relatório de diagnóstico para engenharia reversa)
#include "sx/BankLoader.h"
#include "sx/NordProbe.h"

#include <cstdio>
#include <cstring>
#include <iostream>

static const char* loopName (sx::LoopMode m)
{
    switch (m) { case sx::LoopMode::noLoop: return "no_loop"; case sx::LoopMode::oneShot: return "one_shot";
                 case sx::LoopMode::loopContinuous: return "loop_cont"; case sx::LoopMode::loopSustain: return "loop_sust"; }
    return "?";
}

int main (int argc, char** argv)
{
    if (argc < 2) { std::cerr << "uso: sx_bankdump [--report] <arquivo>\n"; return 1; }

    if (std::strcmp (argv[1], "--report") == 0)
    {
        if (argc < 3) { std::cerr << "uso: sx_bankdump --report <arquivo>\n"; return 1; }
        std::cout << sx::formatReport (sx::probeNordFile (argv[2]));
        return 0;
    }

    const auto registry = sx::BankLoaderRegistry::withDefaults();
    const auto res = registry.load (argv[1]);
    for (const auto& w : res.warnings) std::cerr << "aviso: " << w << "\n";
    if (! res) { std::cerr << "erro: " << res.error << "\n"; return 2; }

    const auto& b = *res.bank;
    std::printf ("banco: %s  formato: %s  zonas: %zu  samples únicos: %zu\n",
                 b.name.c_str(), b.format.c_str(), b.zones.size(), b.samplePaths.size());
    std::printf ("%4s %-9s %-7s %4s %7s %6s %5s %-9s  %s\n", "#", "teclas", "vel", "root", "tune", "gain", "pan", "loop", "sample");
    for (std::size_t i = 0; i < b.zones.size(); ++i)
    {
        const auto& z = b.zones[i];
        std::printf ("%4zu %3d-%-5d %3d-%-3d %4d %7.1f %6.1f %5.2f %-9s  %s\n", i, z.loKey, z.hiKey, z.loVel, z.hiVel,
                     z.rootKey, z.tuneCents, z.gainDb, z.pan, loopName (z.loopMode), z.sample.path.c_str());
    }
    return 0;
}

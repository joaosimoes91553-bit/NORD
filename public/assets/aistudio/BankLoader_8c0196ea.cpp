#include "sx/BankLoader.h"
#include "sx/NordProbe.h"
#include "sx/NpnoLoader.h"
#include "sx/SfzLoader.h"

#include <fstream>

namespace sx
{
    void BankLoaderRegistry::add (std::unique_ptr<IBankLoader> loader)
    {
        if (loader) loaders_.push_back (std::move (loader));
    }

    BankLoaderRegistry BankLoaderRegistry::withDefaults()
    {
        BankLoaderRegistry r;
        r.add (std::make_unique<SfzLoader>());
        r.add (std::make_unique<NpnoBankLoader>());
        r.add (std::make_unique<NordBankLoader>());
        return r;
    }

    LoadResult BankLoaderRegistry::load (const std::string& path) const
    {
        LoadResult res;
        std::ifstream f (path, std::ios::binary);
        if (! f) { res.error = "não foi possível abrir: " + path; return res; }

        std::uint8_t head[512] = {};
        f.read (reinterpret_cast<char*> (head), sizeof (head));
        const auto got = static_cast<std::size_t> (f.gcount());
        f.close();

        for (const auto& l : loaders_)
            if (l->canLoad (path, head, got))
                return l->load (path);

        res.error = "formato não reconhecido: " + path;
        return res;
    }
}

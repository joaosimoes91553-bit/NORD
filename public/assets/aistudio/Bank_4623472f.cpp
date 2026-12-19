#include "sx/Bank.h"

#include <algorithm>
#include <cmath>
#include <unordered_map>

namespace sx
{
    void Bank::finalize()
    {
        std::vector<Zone> valid;
        valid.reserve (zones.size());

        for (auto z : zones)
        {
            if (z.sample.path.empty()) { warnings.push_back ("zona sem sample descartada"); continue; }
            z.loKey = std::min<std::uint8_t> (z.loKey, 127);  z.hiKey = std::min<std::uint8_t> (z.hiKey, 127);
            z.loVel = std::min<std::uint8_t> (z.loVel, 127);  z.hiVel = std::min<std::uint8_t> (z.hiVel, 127);
            z.rootKey = std::min<std::uint8_t> (z.rootKey, 127);
            if (z.loKey > z.hiKey) std::swap (z.loKey, z.hiKey);
            if (z.loVel > z.hiVel) std::swap (z.loVel, z.hiVel);
            if (z.seqLength < 1)   z.seqLength = 1;
            if (z.seqPosition < 1 || z.seqPosition > z.seqLength) z.seqPosition = 1;
            valid.push_back (std::move (z));
        }

        std::stable_sort (valid.begin(), valid.end(), [] (const Zone& a, const Zone& b)
        {
            if (a.loKey != b.loKey) return a.loKey < b.loKey;
            return a.loVel < b.loVel;
        });
        zones = std::move (valid);

        samplePaths.clear();
        std::unordered_map<std::string, std::uint32_t> ids;
        for (auto& z : zones)
        {
            auto [it, inserted] = ids.try_emplace (z.sample.path, static_cast<std::uint32_t> (samplePaths.size()));
            if (inserted) samplePaths.push_back (z.sample.path);
            z.sampleId = it->second;
        }

        for (auto& v : keyIndex_) v.clear();
        for (std::uint32_t i = 0; i < zones.size(); ++i)
            for (int k = zones[i].loKey; k <= zones[i].hiKey; ++k)
                keyIndex_[static_cast<std::size_t> (k)].push_back (i);

        finalized_ = true;
    }

    std::size_t Bank::findZones (int key, int velocity, Trigger trigger,
                                 const Zone** out, std::size_t maxOut) const noexcept
    {
        if (! finalized_ || key < 0 || key > 127 || out == nullptr) return 0;
        velocity = std::clamp (velocity, 1, 127);

        const bool wantAttack = (trigger == Trigger::attack || trigger == Trigger::first || trigger == Trigger::legato);
        std::size_t n = 0;
        for (const std::uint32_t idx : keyIndex_[static_cast<std::size_t> (key)])
        {
            const Zone& z = zones[idx];
            const bool zoneIsAttack = (z.trigger != Trigger::release);
            if (wantAttack != zoneIsAttack) continue;
            if (velocity < z.loVel || velocity > z.hiVel) continue;
            if (n >= maxOut) break;
            out[n++] = &z;
        }
        return n;
    }

    const Zone* Bank::findNearestVelocityZone (int key, int velocity, Trigger trigger) const noexcept
    {
        if (! finalized_ || key < 0 || key > 127) return nullptr;
        velocity = std::clamp (velocity, 1, 127);
        const bool wantAttack = (trigger == Trigger::attack || trigger == Trigger::first || trigger == Trigger::legato);

        const Zone* best = nullptr;
        double bestDist = 1e18;
        for (const std::uint32_t idx : keyIndex_[static_cast<std::size_t> (key)])
        {
            const Zone& z = zones[idx];
            if (wantAttack != (z.trigger != Trigger::release)) continue;
            const double mid = (z.loVel + z.hiVel) * 0.5;
            const double d = std::abs (velocity - mid);
            if (d < bestDist) { bestDist = d; best = &z; }
        }
        return best;
    }
}

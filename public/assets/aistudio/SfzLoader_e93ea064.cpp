#include "sx/SfzLoader.h"
#include "TextUtil.h"

#include <algorithm>
#include <cctype>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#include <unordered_map>

namespace fs = std::filesystem;

namespace sx
{
namespace
{
    using OpList = std::vector<std::pair<std::string, std::string>>;   // ordem do arquivo importa

    bool readTextFile (const fs::path& p, std::string& out)
    {
        std::ifstream f (p, std::ios::binary);
        if (! f) return false;
        std::ostringstream ss;
        ss << f.rdbuf();
        out = ss.str();
        if (out.size() >= 3 && static_cast<unsigned char> (out[0]) == 0xEF
            && static_cast<unsigned char> (out[1]) == 0xBB && static_cast<unsigned char> (out[2]) == 0xBF)
            out.erase (0, 3);
        return true;
    }

    std::string stripComments (const std::string& s)
    {
        std::string out;
        out.reserve (s.size());
        for (std::size_t i = 0; i < s.size();)
        {
            if (s[i] == '/' && i + 1 < s.size() && s[i + 1] == '/')
            {
                while (i < s.size() && s[i] != '\n') ++i;
            }
            else if (s[i] == '/' && i + 1 < s.size() && s[i + 1] == '*')
            {
                i += 2;
                while (i + 1 < s.size() && ! (s[i] == '*' && s[i + 1] == '/')) ++i;
                i = std::min (i + 2, s.size());
                out.push_back (' ');
            }
            else out.push_back (s[i++]);
        }
        return out;
    }

    void replaceAll (std::string& s, const std::string& from, const std::string& to)
    {
        if (from.empty()) return;
        for (std::size_t pos = 0; (pos = s.find (from, pos)) != std::string::npos; pos += to.size())
            s.replace (pos, from.size(), to);
    }

    struct PreprocessCtx
    {
        std::unordered_map<std::string, std::string> defines;
        std::vector<std::string>* warnings = nullptr;
    };

    bool preprocess (const fs::path& file, int depth, PreprocessCtx& ctx, std::string& out)
    {
        std::string text;
        if (! readTextFile (file, text))
        {
            ctx.warnings->push_back ("não foi possível abrir: " + file.string());
            return false;
        }
        text = stripComments (text);

        std::istringstream in (text);
        std::string line;
        while (std::getline (in, line))
        {
            const std::string t = detail::trim (line);

            if (t.rfind ("#define", 0) == 0)
            {
                const std::string rest = detail::trim (std::string_view (t).substr (7));
                const auto sp = rest.find_first_of (" \t");
                const std::string name  = (sp == std::string::npos) ? rest : rest.substr (0, sp);
                const std::string value = (sp == std::string::npos) ? std::string() : detail::trim (std::string_view (rest).substr (sp));
                if (! name.empty()) ctx.defines[name] = value;
                continue;
            }
            if (t.rfind ("#include", 0) == 0)
            {
                const auto q1 = t.find ('"');
                const auto q2 = t.rfind ('"');
                if (q1 != std::string::npos && q2 != std::string::npos && q2 > q1)
                {
                    std::string inc = t.substr (q1 + 1, q2 - q1 - 1);
                    std::replace (inc.begin(), inc.end(), '\\', '/');
                    if (depth >= 8) ctx.warnings->push_back ("#include aninhado demais: " + inc);
                    else preprocess (file.parent_path() / inc, depth + 1, ctx, out);
                }
                continue;
            }

            std::string l = line;
            if (! ctx.defines.empty() && l.find ('$') != std::string::npos)
            {
                std::vector<std::string> names;
                for (auto& kv : ctx.defines) names.push_back (kv.first);
                std::sort (names.begin(), names.end(), [] (const std::string& a, const std::string& b) { return a.size() > b.size(); });
                for (auto& n : names) replaceAll (l, n, ctx.defines[n]);
            }
            out += l;
            out += '\n';
        }
        return true;
    }

    bool looksLikeOpcodeStart (const std::string& t, std::size_t p)
    {
        std::size_t q = p;
        while (q < t.size() && (std::isalnum (static_cast<unsigned char> (t[q])) || t[q] == '_' || t[q] == '$')) ++q;
        return q > p && q < t.size() && t[q] == '=';
    }

    class Parser
    {
    public:
        Parser (const fs::path& dir, Bank& bank, std::vector<std::string>& warnings)
            : sfzDir_ (dir), bank_ (bank), warnings_ (warnings) {}

        void parse (const std::string& t)
        {
            std::size_t i = 0;
            const std::size_t n = t.size();
            while (i < n)
            {
                if (std::isspace (static_cast<unsigned char> (t[i]))) { ++i; continue; }

                if (t[i] == '<')
                {
                    const auto j = t.find ('>', i);
                    if (j == std::string::npos) { warn ("cabeçalho sem '>' no fim do arquivo"); break; }
                    handleHeader (detail::toLower (detail::trim (std::string_view (t).substr (i + 1, j - i - 1))));
                    i = j + 1;
                    continue;
                }

                const auto eq = t.find ('=', i);
                if (eq == std::string::npos) break;
                const std::string name = t.substr (i, eq - i);
                if (name.find_first_of (" \t\r\n<") != std::string::npos)
                {
                    while (i < n && ! std::isspace (static_cast<unsigned char> (t[i]))) ++i;   // descarta token solto
                    continue;
                }

                const std::size_t vstart = eq + 1;
                std::size_t k = vstart;
                while (k < n)
                {
                    if (std::isspace (static_cast<unsigned char> (t[k])))
                    {
                        std::size_t p = k;
                        while (p < n && std::isspace (static_cast<unsigned char> (t[p]))) ++p;
                        if (p >= n || t[p] == '<' || looksLikeOpcodeStart (t, p)) { break; }
                        k = p;      // espaço faz parte do valor (ex.: sample=meu piano c4.wav)
                    }
                    else ++k;
                }
                handleOpcode (detail::toLower (name), detail::trim (std::string_view (t).substr (vstart, k - vstart)));
                i = k;
            }
            finishRegion();
        }

    private:
        enum class Level { none, control, global, master, group, region, ignored };

        void warn (const std::string& m) { warnings_.push_back (m); }

        void handleHeader (const std::string& h)
        {
            finishRegion();
            if      (h == "region")  { region_.clear(); inRegion_ = true; cur_ = Level::region; }
            else if (h == "group")   { group_.clear(); cur_ = Level::group; }
            else if (h == "master")  { master_.clear(); group_.clear(); cur_ = Level::master; }
            else if (h == "global")  { global_.clear(); master_.clear(); group_.clear(); cur_ = Level::global; }
            else if (h == "control") { cur_ = Level::control; }
            else
            {
                cur_ = Level::ignored;
                if (warnedHeaders_.insert (h).second) warn ("cabeçalho ignorado: <" + h + ">");
            }
        }

        void handleOpcode (const std::string& name, const std::string& value)
        {
            switch (cur_)
            {
                case Level::control: control_.emplace_back (name, value); break;
                case Level::global:  global_.emplace_back (name, value);  break;
                case Level::master:  master_.emplace_back (name, value);  break;
                case Level::group:   group_.emplace_back (name, value);   break;
                case Level::region:  region_.emplace_back (name, value);  break;
                default: break;
            }
        }

        void finishRegion()
        {
            if (! inRegion_) return;
            inRegion_ = false;
            buildZone();
            region_.clear();
        }

        void apply (Zone& z, std::string& sample, const std::string& k, const std::string& v)
        {
            double d = 0.0;
            auto num = [&]() -> bool
            {
                if (detail::parseDouble (v, d)) return true;
                warn ("valor inválido: " + k + "=" + v);
                return false;
            };
            auto note = [&]() -> std::optional<int>
            {
                auto r = detail::parseKey (v);
                if (! r) warn ("tecla inválida: " + k + "=" + v);
                return r;
            };
            auto u8 = [] (int x) { return static_cast<std::uint8_t> (std::clamp (x, 0, 127)); };

            if (k == "sample") { sample = v; }
            else if (k == "key")      { if (auto r = note()) z.loKey = z.hiKey = z.rootKey = u8 (*r); }
            else if (k == "lokey")    { if (auto r = note()) z.loKey = u8 (*r); }
            else if (k == "hikey")    { if (auto r = note()) z.hiKey = u8 (*r); }
            else if (k == "pitch_keycenter") { if (auto r = note()) z.rootKey = u8 (*r); }
            else if (k == "lovel")    { if (num()) z.loVel = u8 (static_cast<int> (d)); }
            else if (k == "hivel")    { if (num()) z.hiVel = u8 (static_cast<int> (d)); }
            else if (k == "tune")      { if (num()) tune_ = static_cast<float> (d); }
            else if (k == "transpose") { if (num()) transpose_ = static_cast<float> (d); }
            else if (k == "volume")   { if (num()) z.gainDb = static_cast<float> (d); }
            else if (k == "pan")      { if (num()) z.pan = std::clamp (static_cast<float> (d) / 100.0f, -1.0f, 1.0f); }
            else if (k == "amp_veltrack") { if (num()) z.velTrack = std::clamp (static_cast<float> (d) / 100.0f, 0.0f, 1.0f); }
            else if (k == "loop_mode" || k == "loopmode")
            {
                const auto m = detail::toLower (v);
                if      (m == "no_loop")         z.loopMode = LoopMode::noLoop;
                else if (m == "one_shot")        z.loopMode = LoopMode::oneShot;
                else if (m == "loop_continuous") z.loopMode = LoopMode::loopContinuous;
                else if (m == "loop_sustain")    z.loopMode = LoopMode::loopSustain;
                else warn ("loop_mode desconhecido: " + v);
            }
            else if (k == "loop_start" || k == "loopstart") { if (num()) z.loopStart = static_cast<std::int64_t> (d); }
            else if (k == "loop_end"   || k == "loopend")   { if (num()) z.loopEnd   = static_cast<std::int64_t> (d); }
            else if (k == "offset")   { if (num()) z.sample.offset = static_cast<std::int64_t> (d); }
            else if (k == "end")      { if (num()) z.sample.end    = static_cast<std::int64_t> (d); }
            else if (k == "ampeg_delay")   { if (num()) z.ampEnv.delay   = static_cast<float> (d); }
            else if (k == "ampeg_attack")  { if (num()) z.ampEnv.attack  = static_cast<float> (d); }
            else if (k == "ampeg_hold")    { if (num()) z.ampEnv.hold    = static_cast<float> (d); }
            else if (k == "ampeg_decay")   { if (num()) z.ampEnv.decay   = static_cast<float> (d); }
            else if (k == "ampeg_sustain") { if (num()) z.ampEnv.sustain = std::clamp (static_cast<float> (d) / 100.0f, 0.0f, 1.0f); }
            else if (k == "ampeg_release") { if (num()) z.ampEnv.release = static_cast<float> (d); }
            else if (k == "trigger")
            {
                const auto m = detail::toLower (v);
                if      (m == "attack")  z.trigger = Trigger::attack;
                else if (m == "release") z.trigger = Trigger::release;
                else if (m == "first")   z.trigger = Trigger::first;
                else if (m == "legato")  z.trigger = Trigger::legato;
                else warn ("trigger desconhecido: " + v);
            }
            else if (k == "group")        { if (num()) z.group = static_cast<int> (d); }
            else if (k == "off_by")       { if (num()) z.offBy = static_cast<int> (d); }
            else if (k == "seq_length")   { if (num()) z.seqLength = static_cast<int> (d); }
            else if (k == "seq_position") { if (num()) z.seqPosition = static_cast<int> (d); }
            else if (k == "lochan" || k == "hichan") { /* canal MIDI: ignorado em silêncio */ }
            else if (warnedOpcodes_.insert (k).second) warn ("opcode ignorado: " + k);
        }

        void buildZone()
        {
            Zone z;
            std::string sample;
            tune_ = 0.0f; transpose_ = 0.0f;

            for (const OpList* level : { &global_, &master_, &group_, &region_ })
                for (const auto& kv : *level)
                    apply (z, sample, kv.first, kv.second);
            z.tuneCents = tune_ + transpose_ * 100.0f;

            if (sample.empty()) { warn ("região sem 'sample' ignorada"); return; }
            if (sample[0] == '*') { warn ("gerador não suportado: " + sample); return; }

            std::string defaultPath;
            for (const auto& kv : control_)
                if (kv.first == "default_path") defaultPath = kv.second;
            std::replace (defaultPath.begin(), defaultPath.end(), '\\', '/');
            std::replace (sample.begin(), sample.end(), '\\', '/');

            const fs::path full = (sfzDir_ / fs::path (defaultPath) / fs::path (sample)).lexically_normal();
            z.sample.path = full.generic_string();

            std::error_code ec;
            if (! fs::exists (full, ec)) warn ("sample não encontrado: " + z.sample.path);

            bank_.zones.push_back (std::move (z));
        }

        fs::path sfzDir_;
        Bank& bank_;
        std::vector<std::string>& warnings_;
        OpList control_, global_, master_, group_, region_;
        Level cur_ = Level::none;
        bool inRegion_ = false;
        float tune_ = 0.0f, transpose_ = 0.0f;
        std::set<std::string> warnedOpcodes_, warnedHeaders_;
    };
}

    bool SfzLoader::canLoad (const std::string& path, const std::uint8_t*, std::size_t) const
    {
        return detail::toLower (fs::path (path).extension().string()) == ".sfz";
    }

    LoadResult SfzLoader::load (const std::string& path) const
    {
        LoadResult res;
        const fs::path p (path);
        std::error_code ec;
        if (! fs::is_regular_file (p, ec)) { res.error = "arquivo não encontrado: " + path; return res; }

        PreprocessCtx ctx;
        ctx.warnings = &res.warnings;
        std::string text;
        if (! preprocess (p, 0, ctx, text)) { res.error = "falha ao ler: " + path; return res; }

        auto bank = std::make_unique<Bank>();
        bank->name = p.stem().string();
        bank->sourcePath = path;
        bank->format = "SFZ";

        Parser parser (p.parent_path(), *bank, res.warnings);
        parser.parse (text);
        bank->finalize();
        for (const auto& w : bank->warnings) res.warnings.push_back (w);

        if (bank->zones.empty()) { res.error = "nenhuma região válida em " + path; return res; }
        res.bank = std::move (bank);
        return res;
    }
}

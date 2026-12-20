#include "video_rules.hpp"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <numeric>

namespace video_rules {
namespace {

void add(obs_data_array_t *out, const char *level, const char *code, const std::string &a = "", const std::string &b = "")
{
	OBSDataAutoRelease f = obs_data_create();
	obs_data_set_string(f, "level", level);
	obs_data_set_string(f, "code", code);
	if (!a.empty())
		obs_data_set_string(f, "a", a.c_str());
	if (!b.empty())
		obs_data_set_string(f, "b", b.c_str());
	obs_data_array_push_back(out, f);
}

std::string dims(long long w, long long h)
{
	return std::to_string(w) + "x" + std::to_string(h);
}

} // namespace

std::string size_problem(long long w, long long h, bool canvas)
{
	const long long lo = canvas ? kCanvasMinDim : kOutputMinDim;
	if (w < lo || h < lo || w > kMaxDim || h > kMaxDim)
		return "size_range";
	if (w % 2 || h % 2)
		return "size_odd";
	if (w * h > kMaxPixels)
		return "size_pixels";
	return "";
}

const char *orientation(long long w, long long h)
{
	if (w <= 0 || h <= 0)
		return "landscape";
	if (std::llabs(w - h) * 100 <= std::min(w, h))
		return "square";
	return w > h ? "landscape" : "portrait";
}

std::string ratio_text(long long w, long long h)
{
	if (w <= 0 || h <= 0)
		return "";
	static const struct {
		int a, b;
	} known[] = {{16, 9}, {9, 16}, {1, 1}, {4, 3}, {3, 4}, {21, 9}, {9, 21}, {32, 9}, {16, 10}};
	const double r = static_cast<double>(w) / static_cast<double>(h);
	for (const auto &k : known)
		if (std::fabs(r - static_cast<double>(k.a) / k.b) / r < 0.03)
			return std::to_string(k.a) + ":" + std::to_string(k.b);
	const long long g = std::gcd(w, h);
	return std::to_string(w / g) + ":" + std::to_string(h / g);
}

obs_data_array_t *check(long long bw, long long bh, long long ow, long long oh, long long fps, const std::string &encoder)
{
	obs_data_array_t *out = obs_data_array_create();
	if (ow <= 0 || oh <= 0) {
		ow = bw;
		oh = bh;
	}
	if (const std::string p = size_problem(bw, bh, true); !p.empty())
		add(out, "error", p.c_str(), "canvas", dims(bw, bh));
	if (const std::string p = size_problem(ow, oh, false); !p.empty())
		add(out, "error", p.c_str(), "output", dims(ow, oh));
	if (std::string(orientation(bw, bh)) != "landscape")
		add(out, "info", orientation(bw, bh), ratio_text(bw, bh));
	// A different aspect ratio stretches the picture (libobs scales without cropping).
	const double ra = static_cast<double>(bw) / std::max<long long>(1, bh);
	const double rb = static_cast<double>(ow) / std::max<long long>(1, oh);
	if (std::fabs(ra - rb) / ra > 0.01)
		add(out, "warn", "aspect_mismatch", ratio_text(bw, bh), ratio_text(ow, oh));
	if (ow > bw || oh > bh)
		add(out, "info", "upscale", dims(bw, bh), dims(ow, oh));
	if (bw != ow || bh != oh)
		add(out, "info", "extra_scale");
	// Estimates only (hardware performance is not measured here).
	const double mpx_s = static_cast<double>(bw) * static_cast<double>(bh) * static_cast<double>(std::max<long long>(1, fps)) / 1e6;
	if (mpx_s > 3840.0 * 2160.0 * 30.0 / 1e6)
		add(out, "warn", "load_high", std::to_string(static_cast<long long>(mpx_s)));
	if (encoder == "x264" && static_cast<double>(ow) * static_cast<double>(oh) * static_cast<double>(fps) > 1920.0 * 1080.0 * 60.0)
		add(out, "warn", "x264_heavy", dims(ow, oh));
	return out;
}

int self_test()
{
	int failures = 0;
	const auto check_that = [&failures](bool ok, const char *what) {
		if (!ok) {
			std::printf("video_rules selftest FAIL: %s\n", what);
			++failures;
		}
	};
	check_that(size_problem(1920, 1080, true).empty(), "1920x1080 canvas ok");
	check_that(size_problem(1080, 1920, true).empty(), "1080x1920 portrait ok");
	check_that(size_problem(2160, 3840, false).empty(), "2160x3840 output ok");
	check_that(size_problem(3440, 1440, true).empty(), "3440x1440 ultrawide ok");
	check_that(size_problem(1081, 1920, true) == "size_odd", "odd rejected");
	check_that(size_problem(8192, 4320, true) == "size_range", "too big rejected");
	check_that(size_problem(4096, 4096, false) == "size_pixels", "pixel cap rejected");
	check_that(size_problem(100, 100, false) == "size_range", "too small rejected");
	check_that(std::string(orientation(1080, 1920)) == "portrait", "portrait");
	check_that(std::string(orientation(1080, 1080)) == "square", "square");
	check_that(ratio_text(1920, 1080) == "16:9" && ratio_text(1080, 1920) == "9:16" && ratio_text(3440, 1440) == "21:9" &&
			   ratio_text(1440, 1080) == "4:3",
		   "ratio text");
	OBSDataArrayAutoRelease f = check(1920, 1080, 1080, 1920, 60, "nvenc");
	bool mismatch = false;
	for (size_t i = 0; i < obs_data_array_count(f); ++i) {
		OBSDataAutoRelease it = obs_data_array_item(f, i);
		mismatch = mismatch || std::string(obs_data_get_string(it, "code")) == "aspect_mismatch";
	}
	check_that(mismatch, "aspect mismatch reported");
	return failures;
}

} // namespace video_rules

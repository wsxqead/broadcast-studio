#include "screenshot.hpp"

#include <obs.hpp>
#include <graphics/graphics.h>

#include <windows.h>
#include <wincodec.h>
#include <wrl/client.h>

#include <cstring>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace screenshot {
namespace {

constexpr uint32_t kMaxSide = 8192; // at most 256 MiB of pixels

// BGRA rows of the picture. Graphics work happens between obs_enter_graphics and obs_leave_graphics.
bool render(obs_source_t *source, uint32_t width, uint32_t height, std::vector<uint8_t> &pixels)
{
	bool ok = false;
	pixels.resize(static_cast<size_t>(width) * height * 4); // before the graphics lock: this can throw
	obs_enter_graphics();
	gs_texrender_t *target = gs_texrender_create(GS_BGRA, GS_ZS_NONE);
	gs_stagesurf_t *stage = gs_stagesurface_create(width, height, GS_BGRA);
	if (target && stage && gs_texrender_begin(target, width, height)) {
		vec4 clear;
		vec4_zero(&clear);
		gs_clear(GS_CLEAR_COLOR, &clear, 0.0f, 0);
		gs_ortho(0.0f, static_cast<float>(width), 0.0f, static_cast<float>(height), -100.0f, 100.0f);
		gs_blend_state_push();
		gs_blend_function(GS_BLEND_ONE, GS_BLEND_INVSRCALPHA);
		if (source) {
			obs_source_inc_showing(source);
			obs_source_video_render(source);
			obs_source_dec_showing(source);
		} else {
			obs_render_main_texture();
		}
		gs_blend_state_pop();
		gs_texrender_end(target);
		gs_stage_texture(stage, gs_texrender_get_texture(target));
		uint8_t *data = nullptr;
		uint32_t line = 0;
		if (gs_stagesurface_map(stage, &data, &line)) {
			for (uint32_t y = 0; y < height; ++y)
				memcpy(pixels.data() + static_cast<size_t>(y) * width * 4, data + static_cast<size_t>(y) * line,
				       static_cast<size_t>(width) * 4);
			gs_stagesurface_unmap(stage);
			ok = true;
		}
	}
	gs_stagesurface_destroy(stage);
	gs_texrender_destroy(target);
	obs_leave_graphics();
	return ok;
}

// COM is initialised on the main thread.
bool write_png(const std::filesystem::path &file, uint32_t width, uint32_t height, std::vector<uint8_t> &pixels)
{
	ComPtr<IWICImagingFactory> factory;
	ComPtr<IWICStream> stream;
	ComPtr<IWICBitmapEncoder> encoder;
	ComPtr<IWICBitmapFrameEncode> frame;
	WICPixelFormatGUID format = GUID_WICPixelFormat32bppBGRA;
	return SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))) &&
	       SUCCEEDED(factory->CreateStream(&stream)) &&
	       SUCCEEDED(stream->InitializeFromFilename(file.c_str(), GENERIC_WRITE)) &&
	       SUCCEEDED(factory->CreateEncoder(GUID_ContainerFormatPng, nullptr, &encoder)) &&
	       SUCCEEDED(encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache)) &&
	       SUCCEEDED(encoder->CreateNewFrame(&frame, nullptr)) && SUCCEEDED(frame->Initialize(nullptr)) &&
	       SUCCEEDED(frame->SetSize(width, height)) && SUCCEEDED(frame->SetPixelFormat(&format)) &&
	       IsEqualGUID(format, GUID_WICPixelFormat32bppBGRA) &&
	       SUCCEEDED(frame->WritePixels(height, width * 4, static_cast<UINT>(pixels.size()), pixels.data())) &&
	       SUCCEEDED(frame->Commit()) && SUCCEEDED(encoder->Commit());
}

} // namespace

bool save(const std::string &source_name, const std::filesystem::path &folder, std::filesystem::path &file,
	  std::string &error)
{
	OBSSourceAutoRelease source;
	uint32_t width = 0, height = 0;
	if (source_name.empty()) {
		obs_video_info info{};
		if (obs_get_video_info(&info)) {
			width = info.base_width;
			height = info.base_height;
		}
	} else {
		source = obs_get_source_by_name(source_name.c_str());
		if (source) {
			width = obs_source_get_width(source);
			height = obs_source_get_height(source);
		}
	}
	std::vector<uint8_t> pixels;
	if (!width || !height || width > kMaxSide || height > kMaxSide || !render(source, width, height, pixels)) {
		error = "no_picture|";
		return false;
	}
	if (source_name.empty()) // the Program picture is opaque
		for (size_t i = 3; i < pixels.size(); i += 4)
			pixels[i] = 255;

	SYSTEMTIME now;
	GetLocalTime(&now);
	wchar_t stem[64];
	swprintf_s(stem, L"Screenshot %04u-%02u-%02u %02u-%02u-%02u", now.wYear, now.wMonth, now.wDay, now.wHour,
		   now.wMinute, now.wSecond);
	std::error_code ec;
	std::filesystem::create_directories(folder, ec);
	file = folder / (std::wstring(stem) + L".png");
	for (int n = 2; std::filesystem::exists(file, ec) && n < 1000; ++n)
		file = folder / (std::wstring(stem) + L" (" + std::to_wstring(n) + L").png");
	if (std::filesystem::exists(file, ec) || !write_png(file, width, height, pixels)) {
		error = "write_failed|";
		return false;
	}
	return true;
}

} // namespace screenshot

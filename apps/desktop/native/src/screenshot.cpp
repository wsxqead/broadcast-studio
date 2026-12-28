#include "screenshot.hpp"

#include <obs.hpp>
#include <graphics/graphics.h>

#include <windows.h>
#include <shlwapi.h>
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

// Scales the BGRA rows and encodes them in memory.
bool encode_pixels(uint32_t width, uint32_t height, std::vector<uint8_t> &pixels, uint32_t out_w, uint32_t out_h, bool jpeg,
		   int quality, std::vector<uint8_t> &bytes)
{
	ComPtr<IWICImagingFactory> factory;
	ComPtr<IWICBitmap> bitmap;
	ComPtr<IWICBitmapScaler> scaler;
	ComPtr<IWICFormatConverter> converter;
	ComPtr<IStream> stream;
	ComPtr<IWICBitmapEncoder> encoder;
	ComPtr<IWICBitmapFrameEncode> frame;
	ComPtr<IPropertyBag2> options;
	stream.Attach(SHCreateMemStream(nullptr, 0));
	WICPixelFormatGUID format = jpeg ? GUID_WICPixelFormat24bppBGR : GUID_WICPixelFormat32bppBGRA;
	const WICPixelFormatGUID wanted = format;
	if (!stream || FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))) ||
	    FAILED(factory->CreateBitmapFromMemory(width, height, GUID_WICPixelFormat32bppBGRA, width * 4,
						   static_cast<UINT>(pixels.size()), pixels.data(), &bitmap)) ||
	    FAILED(factory->CreateBitmapScaler(&scaler)) ||
	    FAILED(scaler->Initialize(bitmap.Get(), out_w, out_h, WICBitmapInterpolationModeFant)) ||
	    FAILED(factory->CreateFormatConverter(&converter)) ||
	    FAILED(converter->Initialize(scaler.Get(), wanted, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom)) ||
	    FAILED(factory->CreateEncoder(jpeg ? GUID_ContainerFormatJpeg : GUID_ContainerFormatPng, nullptr, &encoder)) ||
	    FAILED(encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache)) || FAILED(encoder->CreateNewFrame(&frame, &options)))
		return false;
	if (jpeg && quality >= 0) {
		PROPBAG2 name{};
		wchar_t key[] = L"ImageQuality";
		name.pstrName = key;
		VARIANT value;
		VariantInit(&value);
		value.vt = VT_R4;
		value.fltVal = static_cast<float>(quality) / 100.0f;
		options->Write(1, &name, &value);
	}
	if (FAILED(frame->Initialize(options.Get())) || FAILED(frame->SetSize(out_w, out_h)) ||
	    FAILED(frame->SetPixelFormat(&format)) || !IsEqualGUID(format, wanted) ||
	    FAILED(frame->WriteSource(converter.Get(), nullptr)) || FAILED(frame->Commit()) || FAILED(encoder->Commit()))
		return false;
	STATSTG stat{};
	const LARGE_INTEGER start{};
	ULONG read = 0;
	if (FAILED(stream->Stat(&stat, STATFLAG_NONAME)) || FAILED(stream->Seek(start, STREAM_SEEK_SET, nullptr)))
		return false;
	bytes.resize(static_cast<size_t>(stat.cbSize.QuadPart));
	return SUCCEEDED(stream->Read(bytes.data(), static_cast<ULONG>(bytes.size()), &read)) && read == bytes.size();
}

std::string base64(const std::vector<uint8_t> &in)
{
	static const char *const t = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	std::string out;
	out.reserve((in.size() + 2) / 3 * 4);
	for (size_t i = 0; i < in.size(); i += 3) {
		const size_t left = in.size() - i;
		const uint32_t v = static_cast<uint32_t>(in[i]) << 16 | (left > 1 ? in[i + 1] << 8 : 0) | (left > 2 ? in[i + 2] : 0);
		out += t[v >> 18 & 63];
		out += t[v >> 12 & 63];
		out += left > 1 ? t[v >> 6 & 63] : '=';
		out += left > 2 ? t[v & 63] : '=';
	}
	return out;
}

} // namespace

bool encode(const std::string &source_name, uint32_t width, uint32_t height, const std::string &format, int quality,
	    std::string &data_url, std::string &error)
{
	OBSSourceAutoRelease source = obs_get_source_by_name(source_name.c_str());
	const uint32_t w = source ? obs_source_get_width(source) : 0, h = source ? obs_source_get_height(source) : 0;
	const bool jpeg = format == "jpg" || format == "jpeg";
	if (!jpeg && format != "png") {
		error = "unsupported image format";
		return false;
	}
	std::vector<uint8_t> pixels, bytes;
	const uint32_t out_w = width ? width : w, out_h = height ? height : h;
	if (!w || !h || w > kMaxSide || h > kMaxSide || out_w > kMaxSide || out_h > kMaxSide || !render(source, w, h, pixels) ||
	    !encode_pixels(w, h, pixels, out_w, out_h, jpeg, quality, bytes)) {
		error = "no picture";
		return false;
	}
	data_url = std::string("data:image/") + (jpeg ? "jpeg" : "png") + ";base64," + base64(bytes);
	return true;
}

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

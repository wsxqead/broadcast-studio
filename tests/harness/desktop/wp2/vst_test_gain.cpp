// Test-only VST 2.x effect for vst.mjs: multiplies every sample by its gain, 0.25 (-12 dB)
// unless restored otherwise. The gain is the internal state (program chunk), so saving and restoring it can be
// checked: a chunk may be given as a bare float and is always returned as "BSG1" + float. Not part of the product.
// Built by vst.mjs with the VeSTige header that ships with OBS (obs-vst/vst_header).
#include <cstring>
#include "aeffectx.h"

static float gain = 0.25f;
static unsigned char chunk[8];

static void process(AEffect *, float **in, float **out, int frames)
{
	for (int c = 0; c < 2; ++c)
		for (int i = 0; i < frames; ++i)
			out[c][i] = in[c][i] * gain;
}

static intptr_t dispatch(AEffect *, int op, int, intptr_t value, void *ptr, float)
{
	if (op == effGetChunk && ptr) {
		std::memcpy(chunk, "BSG1", 4);
		std::memcpy(chunk + 4, &gain, 4);
		*static_cast<void **>(ptr) = chunk;
		return sizeof(chunk);
	}
	if (op == effSetChunk && ptr && (value == 4 || value == 8))
		std::memcpy(&gain, static_cast<unsigned char *>(ptr) + (value - 4), 4);
	if ((op == effGetEffectName || op == effGetVendorString) && ptr)
		std::strcpy(static_cast<char *>(ptr), "bs test gain");
	return 0;
}

static float get_parameter(AEffect *, int)
{
	return 0.0f;
}

static void set_parameter(AEffect *, int, float) {}

extern "C" __declspec(dllexport) AEffect *VSTPluginMain(audioMasterCallback)
{
	static AEffect e = {};
	e.magic = kEffectMagic;
	e.dispatcher = dispatch;
	e.getParameter = get_parameter;
	e.setParameter = set_parameter;
	e.numInputs = 2;
	e.numOutputs = 2;
	e.flags = effFlagsCanReplacing | effFlagsProgramChunks;
	e.processReplacing = process;
	return &e;
}

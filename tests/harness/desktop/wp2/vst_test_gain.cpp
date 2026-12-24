// Test-only VST 2.x effect for vst.mjs: multiplies every sample by 0.25 (-12 dB). Not part of the product.
// Built by vst.mjs with the VeSTige header that ships with OBS (obs-vst/vst_header).
#include <cstring>
#include "aeffectx.h"

static void process(AEffect *, float **in, float **out, int frames)
{
	for (int c = 0; c < 2; ++c)
		for (int i = 0; i < frames; ++i)
			out[c][i] = in[c][i] * 0.25f;
}

static intptr_t dispatch(AEffect *, int op, int, intptr_t, void *ptr, float)
{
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
	e.flags = effFlagsCanReplacing;
	e.processReplacing = process;
	return &e;
}

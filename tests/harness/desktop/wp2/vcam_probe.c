/* Test-only (vcam.mjs): "queue" reads the virtual camera's shared memory; "filter <dll> <clsid>" loads the
 * DirectShow filter without registering it and asks it for an object of that class. Built from the same
 * generated sources as the product, so the names are Onframe's. */
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "shared-memory-queue.h"
#include "tiny-nv12-scale.h"

typedef HRESULT(WINAPI *get_class_fn)(REFCLSID, REFIID, void **);

int wmain(int argc, wchar_t **argv)
{
	if (argc == 4 && wcscmp(argv[1], L"filter") == 0) {
		static const GUID iid_factory = {1, 0, 0, {0xC0, 0, 0, 0, 0, 0, 0, 0x46}};
		static const GUID iid_unknown = {0, 0, 0, {0xC0, 0, 0, 0, 0, 0, 0, 0x46}};
		CLSID clsid;
		IClassFactory *factory = NULL;
		IUnknown *object = NULL;
		HMODULE dll;
		get_class_fn get;
		CoInitialize(NULL);
		dll = LoadLibraryW(argv[2]);
		if (!dll || CLSIDFromString(argv[3], &clsid) != S_OK)
			return 2;
		get = (get_class_fn)GetProcAddress(dll, "DllGetClassObject");
		if (!get || get(&clsid, &iid_factory, (void **)&factory) != S_OK) {
			printf("no-class\n");
			return 0;
		}
		if (factory->lpVtbl->CreateInstance(factory, NULL, &iid_unknown, (void **)&object) != S_OK) {
			printf("no-object\n");
			return 0;
		}
		printf("object\n");
		return 0;
	}
	video_queue_t *vq = video_queue_open();
	uint32_t cx = 0, cy = 0;
	uint64_t interval = 0;
	if (!vq) {
		printf("closed\n");
		return 0;
	}
	video_queue_get_info(vq, &cx, &cy, &interval);
	if (argc == 2 && wcscmp(argv[1], L"pixel") == 0) {
		/* the luma in the middle of the newest frame; asking the state first maps the frames */
		video_queue_state(vq);
		nv12_scale_t scale = {0};
		uint8_t *frame = (uint8_t *)calloc(1, (size_t)cx * cy * 3 / 2);
		uint64_t ts = 0;
		nv12_scale_init(&scale, TARGET_FORMAT_NV12, (int)cx, (int)cy, (int)cx, (int)cy);
		if (frame && video_queue_read(vq, &scale, frame, &ts))
			printf("luma=%d\n", frame[(size_t)cx * (cy / 2) + cx / 2]);
		else
			printf("luma=none\n");
		free(frame);
	} else {
		printf("state=%d %ux%u interval=%llu\n", (int)video_queue_state(vq), cx, cy, (unsigned long long)interval);
	}
	video_queue_close(vq);
	return 0;
}

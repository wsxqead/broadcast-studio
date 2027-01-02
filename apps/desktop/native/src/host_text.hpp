// Texts the host itself puts on screen: names of the things it creates and the preview window title.
// Generated from the UI translations; the columns are ko, en, ja, zh-CN, zh-TW.
#pragma once

#include <cstring>
#include <string>

namespace host_text {

struct Row {
	const char *key;
	const char *text[5];
};

inline constexpr Row kRows[] = {
	{"seed.sceneCollection", {"새 장면 컬렉션", "New scene collection", "新しいシーンコレクション", "新场景集合", "新場景集合"}},
	{"seed.profile", {"새 프로필", "New profile", "新しいプロファイル", "新配置文件", "新設定檔"}},
	{"seed.streamPreset", {"새 송출 대상", "New stream target", "新しい配信先", "新推流目标", "新串流目標"}},
	{"seed.recordingPreset", {"새 녹화 설정", "New recording settings", "新しい録画設定", "新录制设置", "新錄影設定"}},
	{"seed.audioPreset", {"새 오디오 설정", "New audio settings", "新しい音声設定", "新音频设置", "新音訊設定"}},
	{"seed.workspace", {"새 작업 공간", "New workspace", "新しいワークスペース", "新工作区", "新工作區"}},
	{"seed.background", {"배경", "Background", "背景", "背景", "背景"}},
	{"seed.scene1", {"장면 1", "Scene 1", "シーン 1", "场景 1", "場景 1"}},
	{"seed.copySuffix", {" 복사본", " copy", " のコピー", " 副本", " 複本"}},
	{"seed.importedCollection", {"가져온 장면 컬렉션", "Imported scene collection", "インポートしたシーンコレクション", "导入的场景集合", "匯入的場景集合"}},
	{"seed.importedProfile", {"가져온 프로필", "Imported profile", "インポートしたプロファイル", "导入的配置文件", "匯入的設定檔"}},
	{"tray.show", {"창 열기", "Show window", "ウィンドウを表示", "显示窗口", "顯示視窗"}},
	{"tray.hide", {"창 숨기기", "Hide window", "ウィンドウを隠す", "隐藏窗口", "隱藏視窗"}},
	{"tray.startStream", {"송출 시작", "Start streaming", "配信を開始", "开始推流", "開始串流"}},
	{"tray.stopStream", {"송출 중지", "Stop streaming", "配信を停止", "停止推流", "停止串流"}},
	{"tray.startRecord", {"녹화 시작", "Start recording", "録画を開始", "开始录制", "開始錄影"}},
	{"tray.stopRecord", {"녹화 중지", "Stop recording", "録画を停止", "停止录制", "停止錄影"}},
	{"tray.quit", {"종료", "Quit", "終了", "退出", "結束"}},
	{"preview.windowTitle", {"미리보기", "Preview", "プレビュー", "预览", "預覽"}},
	{"seed.myScene", {"내 장면", "My scene", "マイシーン", "我的场景", "我的場景"}},
	{"seed.defaultRecording", {"기본 녹화", "Default recording", "標準録画", "默认录制", "預設錄影"}},
	{"seed.defaultAudio", {"기본 오디오", "Default audio", "標準音声", "默认音频", "預設音訊"}},
	{"seed.myProfile", {"내 방송", "My broadcast", "マイ配信", "我的直播", "我的直播"}},
	{"seed.default", {"기본", "Default", "標準", "默认", "預設"}},
};

inline std::string get(const std::string &lang, const char *key)
{
	const int column = lang == "en" ? 1 : lang == "ja" ? 2 : lang == "zh-CN" ? 3 : lang == "zh-TW" ? 4 : 0;
	for (const auto &row : kRows)
		if (std::strcmp(row.key, key) == 0)
			return row.text[column];
	return key;
}

} // namespace host_text

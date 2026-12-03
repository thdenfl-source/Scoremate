package com.scoremate.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OmrNativePlugin.class); // 오선 악보 인식을 폰의 여러 코어로 빠르게
        registerPlugin(DeviceSavePlugin.class); // 사진첩·내 파일(다운로드)에 바로 저장
        if (BuildConfig.YT_CAPTURE) registerPlugin(AudioCapturePlugin.class); // 유튜브 틀면서 받아 적기 (직접 설치판만)
        super.onCreate(savedInstanceState);
    }
}

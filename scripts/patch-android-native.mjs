import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const androidDir = path.join(root, 'android');
const appMainDir = path.join(androidDir, 'app', 'src', 'main');
const javaPkgDir = path.join(appMainDir, 'java', 'com', 'nordstage4', 'workstation');
const manifestPath = path.join(appMainDir, 'AndroidManifest.xml');

if (!fs.existsSync(appMainDir)) {
  console.error('[patch-android-native] android/app/src/main not found; run npx cap add android first.');
  process.exit(1);
}

// 1. Patch AndroidManifest.xml
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  if (!manifest.includes('android:largeHeap=')) {
    manifest = manifest.replace('<application', '<application android:largeHeap="true"');
  }
  if (!manifest.includes('android:screenOrientation=')) {
    manifest = manifest.replace('<activity', '<activity android:screenOrientation="sensorLandscape"');
  }
  if (!manifest.includes('MODIFY_AUDIO_SETTINGS')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />\n</manifest>'
    );
  }
  if (!manifest.includes('android.hardware.usb.host')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-feature android:name="android.hardware.usb.host" android:required="false" />\n</manifest>'
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('[patch-android-native] Patched AndroidManifest.xml');
}

// 2. Write AudioRouterPlugin.java (USB Audio Interface detection & automatic USAGE_MEDIA routing)
fs.mkdirSync(javaPkgDir, { recursive: true });
const audioRouterJava = `package com.nordstage4.workstation;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "NativeAudioRouter")
public class AudioRouterPlugin extends Plugin {
    private AudioManager audioManager;
    private AudioDeviceCallback deviceCallback;
    private AudioFocusRequest focusRequest;
    private int lastPrimedDeviceId = -1;
    private boolean hasAudioFocus = false;

    private static boolean isUsbType(int type) {
        return type == AudioDeviceInfo.TYPE_USB_DEVICE
            || type == AudioDeviceInfo.TYPE_USB_ACCESSORY
            || type == 22; // AudioDeviceInfo.TYPE_USB_HEADSET (API 26+)
    }

    private static boolean isWiredType(int type) {
        return type == AudioDeviceInfo.TYPE_WIRED_HEADSET
            || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
            || type == AudioDeviceInfo.TYPE_LINE_ANALOG
            || type == AudioDeviceInfo.TYPE_LINE_DIGITAL
            || type == AudioDeviceInfo.TYPE_AUX_LINE;
    }

    private static boolean isBluetoothType(int type) {
        return type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
            || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
            || type == 26 // AudioDeviceInfo.TYPE_BLE_HEADSET (API 31+)
            || type == 27; // AudioDeviceInfo.TYPE_BLE_SPEAKER (API 31+)
    }

    private static String getTypeLabel(int type) {
        if (isUsbType(type)) return "USB Audio";
        if (isWiredType(type)) return "Cabo P2 / Linha";
        if (isBluetoothType(type)) return "Bluetooth";
        if (type == AudioDeviceInfo.TYPE_HDMI || type == AudioDeviceInfo.TYPE_HDMI_ARC) return "HDMI";
        if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return "Alto-falante Interno";
        return "Saida de Audio";
    }

    private JSObject serializeDevice(AudioDeviceInfo info) {
        JSObject obj = new JSObject();
        int type = info.getType();
        CharSequence prodName = info.getProductName();
        String rawName = prodName != null ? prodName.toString().trim() : "";
        String typeLabel = getTypeLabel(type);
        String name = rawName.isEmpty() ? typeLabel : rawName;
        if (isUsbType(type) && !name.toLowerCase().contains("usb")) {
            name = name + " (USB Audio)";
        }

        obj.put("id", info.getId());
        obj.put("name", name);
        obj.put("type", type);
        obj.put("typeLabel", typeLabel);
        obj.put("isUsb", isUsbType(type));
        obj.put("isWired", isWiredType(type));
        obj.put("isBluetooth", isBluetoothType(type));

        JSArray rates = new JSArray();
        int[] sr = info.getSampleRates();
        if (sr != null) {
            for (int r : sr) rates.put(r);
        }
        obj.put("sampleRates", rates);

        JSArray chans = new JSArray();
        int[] cc = info.getChannelCounts();
        if (cc != null) {
            for (int c : cc) chans.put(c);
        }
        obj.put("channelCounts", chans);
        return obj;
    }

    private List<AudioDeviceInfo> getAllOutputs() {
        List<AudioDeviceInfo> list = new ArrayList<>();
        if (audioManager == null) return list;
        AudioDeviceInfo[] devs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
        if (devs == null) return list;
        for (AudioDeviceInfo d : devs) {
            int t = d.getType();
            if (t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE || t == AudioDeviceInfo.TYPE_TELEPHONY) {
                continue;
            }
            list.add(d);
        }
        return list;
    }

    private JSObject buildDevicesPayload() {
        JSArray arr = new JSArray();
        JSObject activeUsb = null;
        for (AudioDeviceInfo info : getAllOutputs()) {
            JSObject serialized = serializeDevice(info);
            arr.put(serialized);
            if (activeUsb == null && isUsbType(info.getType())) {
                activeUsb = serialized;
            }
        }
        JSObject res = new JSObject();
        res.put("devices", arr);
        if (activeUsb != null) {
            res.put("activeUsb", activeUsb);
        }
        return res;
    }

    @SuppressWarnings("deprecation")
    private void requestMediaFocusAndMode() {
        if (audioManager == null) return;
        try {
            // Never allow WebView or Android to stay stuck in MODE_IN_COMMUNICATION (earpiece / 16kHz distortion)
            if (audioManager.getMode() != AudioManager.MODE_NORMAL) {
                audioManager.setMode(AudioManager.MODE_NORMAL);
            }
            if (audioManager.isBluetoothScoOn()) {
                audioManager.stopBluetoothSco();
                audioManager.setBluetoothScoOn(false);
            }
            if (Build.VERSION.SDK_INT >= 31) {
                audioManager.clearCommunicationDevice();
            }
            audioManager.setSpeakerphoneOn(false);

            if (Build.VERSION.SDK_INT >= 26) {
                if (focusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                    focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setAcceptsDelayedFocusGain(true)
                        .setWillPauseWhenDucked(false)
                        .build();
                }
                if (!hasAudioFocus) {
                    int granted = audioManager.requestAudioFocus(focusRequest);
                    hasAudioFocus = (granted == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
                }
            } else if (!hasAudioFocus) {
                int granted = audioManager.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
                hasAudioFocus = (granted == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
            }
        } catch (Throwable ignored) {
        }
    }

    private void primeUsbMediaRoute(AudioDeviceInfo target, boolean force) {
        if (target == null) return;
        if (!force && target.getId() == lastPrimedDeviceId) return;
        lastPrimedDeviceId = target.getId();
        AudioTrack track = null;
        try {
            int sampleRate = 48000;
            int minBuf = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_STEREO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int bufBytes = Math.max(minBuf, 2048);
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
            AudioFormat fmt = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                .build();

            AudioTrack.Builder builder = new AudioTrack.Builder()
                .setAudioAttributes(attrs)
                .setAudioFormat(fmt)
                .setBufferSizeInBytes(bufBytes)
                .setTransferMode(AudioTrack.MODE_STREAM);
            if (Build.VERSION.SDK_INT >= 26) {
                builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY);
            }
            track = builder.build();
            track.setPreferredDevice(target);
            byte[] silence = new byte[Math.min(bufBytes, 1024)];
            track.play();
            track.write(silence, 0, silence.length);
            track.stop();
        } catch (Throwable ignored) {
        } finally {
            if (track != null) {
                try {
                    track.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    @Override
    public void load() {
        audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        requestMediaFocusAndMode();

        if (audioManager != null) {
            deviceCallback = new AudioDeviceCallback() {
                @Override
                public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                    AudioDeviceInfo addedUsb = null;
                    if (addedDevices != null) {
                        for (AudioDeviceInfo d : addedDevices) {
                            if (d.isSink() && isUsbType(d.getType())) {
                                addedUsb = d;
                                break;
                            }
                        }
                    }
                    requestMediaFocusAndMode();
                    if (addedUsb != null) {
                        primeUsbMediaRoute(addedUsb, true);
                    }
                    notifyListeners("audioDevicesChanged", buildDevicesPayload());
                }

                @Override
                public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                    lastPrimedDeviceId = -1;
                    requestMediaFocusAndMode();
                    notifyListeners("audioDevicesChanged", buildDevicesPayload());
                }
            };
            audioManager.registerAudioDeviceCallback(
                deviceCallback,
                new Handler(Looper.getMainLooper())
            );
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (audioManager != null && deviceCallback != null) {
            try {
                audioManager.unregisterAudioDeviceCallback(deviceCallback);
            } catch (Throwable ignored) {
            }
        }
        if (audioManager != null && Build.VERSION.SDK_INT >= 26 && focusRequest != null) {
            try {
                audioManager.abandonAudioFocusRequest(focusRequest);
            } catch (Throwable ignored) {
            }
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getOutputDevices(PluginCall call) {
        call.resolve(buildDevicesPayload());
    }

    @PluginMethod
    public void ensureMediaRouting(PluginCall call) {
        Integer requestedId = call.getInt("deviceId");
        requestMediaFocusAndMode();

        AudioDeviceInfo target = null;
        AudioDeviceInfo firstUsb = null;
        for (AudioDeviceInfo d : getAllOutputs()) {
            if (isUsbType(d.getType()) && firstUsb == null) {
                firstUsb = d;
            }
            if (requestedId != null && d.getId() == requestedId) {
                target = d;
            }
        }
        if (target == null) {
            target = firstUsb;
        }
        if (target != null) {
            primeUsbMediaRoute(target, false);
        }

        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("mode", audioManager != null ? audioManager.getMode() : AudioManager.MODE_NORMAL);
        if (target != null) {
            JSObject serialized = serializeDevice(target);
            ret.put("activeDeviceId", target.getId());
            ret.put("activeDeviceName", serialized.getString("name"));
            ret.put("isUsb", isUsbType(target.getType()));
        } else {
            ret.put("activeDeviceId", JSObject.NULL);
            ret.put("activeDeviceName", JSObject.NULL);
            ret.put("isUsb", false);
        }
        call.resolve(ret);
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'AudioRouterPlugin.java'), audioRouterJava, 'utf8');
console.log('[patch-android-native] Wrote AudioRouterPlugin.java');

// 3. Write / update MainActivity.java (register plugin, enable autoplay for MIDI controllers, immersive cutout & STREAM_MUSIC)
const mainActivityJava = `package com.nordstage4.workstation;

import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AudioRouterPlugin.class);
        super.onCreate(savedInstanceState);

        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        applyImmersiveFullscreen();

        try {
            WebView webView = getBridge() != null ? getBridge().getWebView() : null;
            if (webView != null) {
                WebSettings settings = webView.getSettings();
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setDomStorageEnabled(true);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveFullscreen() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                getWindow().setDecorFitsSystemWindows(true);
                WindowInsetsController controller = getWindow().getInsetsController();
                if (controller != null) {
                    controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                }
            } else {
                View decorView = getWindow().getDecorView();
                decorView.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                );
            }
        } catch (Throwable ignored) {
        }
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'MainActivity.java'), mainActivityJava, 'utf8');
console.log('[patch-android-native] Wrote MainActivity.java');

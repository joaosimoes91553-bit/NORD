import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const androidDir = path.join(root, 'android');
const appMainDir = path.join(androidDir, 'app', 'src', 'main');
const javaPkgDir = path.join(appMainDir, 'java', 'com', 'nordstage4', 'workstation');
const resXmlDir = path.join(appMainDir, 'res', 'xml');
const manifestPath = path.join(appMainDir, 'AndroidManifest.xml');

if (!fs.existsSync(appMainDir)) {
  console.error('[patch-android-native] android/app/src/main not found; run npx cap add android first.');
  process.exit(1);
}

fs.mkdirSync(resXmlDir, { recursive: true });
fs.mkdirSync(javaPkgDir, { recursive: true });

// 0. Write res/xml/usb_device_filter.xml (USB Audio Class + USB MIDI Class + major audio/MIDI vendors)
const usbDeviceFilterXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <!-- Any USB Audio Class device (Interfaces de audio USB, DACs, Mixers) -->
    <usb-device class="1" />
    <!-- Any USB MIDI Streaming device (Controladores, Teclados, Adaptadores DIN-USB) -->
    <usb-device class="1" subclass="3" />
    <!-- Major USB MIDI / Audio interface vendors (vendor-specific fallbacks) -->
    <usb-device vendor-id="1410" /> <!-- Roland (0x0582) -->
    <usb-device vendor-id="1177" /> <!-- Yamaha (0x0499) -->
    <usb-device vendor-id="2372" /> <!-- Korg (0x0944) -->
    <usb-device vendor-id="1891" /> <!-- M-Audio (0x0763) -->
    <usb-device vendor-id="4661" /> <!-- Focusrite (0x1235) -->
    <usb-device vendor-id="5015" /> <!-- Behringer (0x1397) -->
    <usb-device vendor-id="6479" /> <!-- PreSonus (0x194F) -->
    <usb-device vendor-id="2628" /> <!-- Steinberg (0x0A44) -->
    <usb-device vendor-id="6092" /> <!-- Native Instruments (0x17CC) -->
    <usb-device vendor-id="7285" /> <!-- Arturia (0x1C75) -->
    <usb-device vendor-id="4662" /> <!-- Novation (0x1236) -->
    <usb-device vendor-id="2536" /> <!-- Akai (0x09E8) -->
    <usb-device vendor-id="5042" /> <!-- Alesis (0x13B2) -->
    <usb-device vendor-id="5862" /> <!-- Zoom (0x1686) -->
    <usb-device vendor-id="2045" /> <!-- MOTU (0x07FD) -->
    <usb-device vendor-id="4092" /> <!-- Nord / Clavia (0x0FFC) -->
    <usb-device vendor-id="1032" /> <!-- Edirol -->
    <usb-device vendor-id="9048" /> <!-- CME / WIDI -->
    <usb-device vendor-id="1999" /> <!-- Casio (0x07CF) -->
    <usb-device vendor-id="4130" /> <!-- IK Multimedia -->
    <usb-device vendor-id="3581" /> <!-- Audient (0x2708) -->
    <usb-device vendor-id="9992" /> <!-- Audient -->
    <usb-device vendor-id="9444" /> <!-- SSL / Solid State Logic -->
    <usb-device vendor-id="11149" /> <!-- Universal Audio (0x2B8D) -->
    <usb-device vendor-id="5824" /> <!-- Generic Class-compliant Arduino/Teensy MIDI -->
</resources>
`;
fs.writeFileSync(path.join(resXmlDir, 'usb_device_filter.xml'), usbDeviceFilterXml, 'utf8');
console.log('[patch-android-native] Wrote res/xml/usb_device_filter.xml');

// 0b. Write res/xml/network_security_config.xml (permit cleartext strictly on 127.0.0.1 loopback for low-latency PCM stream)
const networkSecurityXml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config cleartextTrafficPermitted="true">
        <domain includeSubdomains="false">127.0.0.1</domain>
        <domain includeSubdomains="false">localhost</domain>
    </domain-config>
</network-security-config>
`;
fs.writeFileSync(path.join(resXmlDir, 'network_security_config.xml'), networkSecurityXml, 'utf8');
console.log('[patch-android-native] Wrote res/xml/network_security_config.xml');

// 1. Patch AndroidManifest.xml
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  if (!manifest.includes('android:largeHeap=')) {
    manifest = manifest.replace('<application', '<application android:largeHeap="true"');
  }
  if (!manifest.includes('android:networkSecurityConfig=')) {
    manifest = manifest.replace(
      '<application',
      '<application android:networkSecurityConfig="@xml/network_security_config"'
    );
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
  if (!manifest.includes('android.software.midi')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-feature android:name="android.software.midi" android:required="false" />\n</manifest>'
    );
  }
  if (!manifest.includes('android.hardware.usb.action.USB_DEVICE_ATTACHED')) {
    manifest = manifest.replace(
      '</activity>',
      `            <intent-filter>
                <action android:name="android.hardware.usb.action.USB_DEVICE_ATTACHED" />
            </intent-filter>
            <meta-data
                android:name="android.hardware.usb.action.USB_DEVICE_ATTACHED"
                android:resource="@xml/usb_device_filter" />
        </activity>`
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('[patch-android-native] Patched AndroidManifest.xml');
}

// 2. Write AudioRouterPlugin.java (USB Audio Interface detection, Pro Audio probing & real low-latency AudioTrack loopback stream)
const audioRouterJava = `package com.nordstage4.workstation;

import android.content.Context;
import android.content.pm.PackageManager;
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
import android.os.Process;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedOutputStream;
import java.io.EOFException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "NativeAudioRouter")
public class AudioRouterPlugin extends Plugin {
    private AudioManager audioManager;
    private AudioDeviceCallback deviceCallback;
    private AudioFocusRequest focusRequest;
    private int lastPrimedDeviceId = -1;
    private boolean hasAudioFocus = false;

    // Direct low-latency loopback PCM stream (127.0.0.1 WebSocket -> THREAD_PRIORITY_URGENT_AUDIO -> AudioTrack)
    private final AtomicBoolean streamRunning = new AtomicBoolean(false);
    private ServerSocket streamServerSocket;
    private Socket streamClientSocket;
    private Thread streamThread;
    private AudioTrack activeAudioTrack;
    private int activeStreamDeviceId = -1;
    private int activeStreamSampleRate = 48000;
    private int activeStreamBufferFrames = 128;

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

    private boolean hasLowLatencyFeature() {
        try {
            return getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_AUDIO_LOW_LATENCY);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean hasProAudioFeature() {
        try {
            if (Build.VERSION.SDK_INT >= 23) {
                return getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_AUDIO_PRO);
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private int getNativeSampleRate() {
        if (audioManager == null) return 48000;
        try {
            String sr = audioManager.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE);
            if (sr != null) {
                int parsed = Integer.parseInt(sr);
                if (parsed >= 8000 && parsed <= 192000) return parsed;
            }
        } catch (Throwable ignored) {
        }
        return 48000;
    }

    private int getNativeFramesPerBuffer() {
        if (audioManager == null) return 192;
        try {
            String fpb = audioManager.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER);
            if (fpb != null) {
                int parsed = Integer.parseInt(fpb);
                if (parsed >= 32 && parsed <= 4096) return parsed;
            }
        } catch (Throwable ignored) {
        }
        return 192;
    }

    private JSObject buildHardwareInfo() {
        JSObject info = new JSObject();
        info.put("nativeSampleRate", getNativeSampleRate());
        info.put("framesPerBuffer", getNativeFramesPerBuffer());
        info.put("lowLatency", hasLowLatencyFeature());
        info.put("proAudio", hasProAudioFeature());
        info.put("streamActive", streamRunning.get());
        info.put("streamSampleRate", activeStreamSampleRate);
        info.put("streamBufferFrames", activeStreamBufferFrames);
        info.put("streamDeviceId", activeStreamDeviceId > 0 ? activeStreamDeviceId : JSObject.NULL);
        return info;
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

    private AudioDeviceInfo findOutputDevice(Integer requestedId, boolean preferUsb) {
        AudioDeviceInfo requested = null;
        AudioDeviceInfo firstUsb = null;
        for (AudioDeviceInfo d : getAllOutputs()) {
            if (isUsbType(d.getType()) && firstUsb == null) {
                firstUsb = d;
            }
            if (requestedId != null && d.getId() == requestedId) {
                requested = d;
            }
        }
        if (requested != null) return requested;
        return preferUsb ? firstUsb : null;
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
        res.put("hardwareInfo", buildHardwareInfo());
        if (activeUsb != null) {
            res.put("activeUsb", activeUsb);
        }
        return res;
    }

    @SuppressWarnings("deprecation")
    private void requestMediaFocusAndMode() {
        if (audioManager == null) return;
        try {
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
        if (target == null || streamRunning.get()) return;
        if (!force && target.getId() == lastPrimedDeviceId) return;
        lastPrimedDeviceId = target.getId();
        AudioTrack track = null;
        try {
            int sampleRate = getNativeSampleRate();
            int minBuf = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_STEREO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int bufBytes = Math.max(minBuf, 1024);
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

    private int chooseOptimalSampleRate(AudioDeviceInfo target, int requestedSr) {
        int[] supported = target != null ? target.getSampleRates() : null;
        if (requestedSr > 0) {
            if (supported == null || supported.length == 0) return requestedSr;
            for (int r : supported) {
                if (r == requestedSr) return requestedSr;
            }
        }
        int nativeSr = getNativeSampleRate();
        if (supported != null && supported.length > 0) {
            for (int r : supported) {
                if (r == nativeSr) return nativeSr;
            }
            for (int r : supported) {
                if (r == 48000) return 48000;
            }
            for (int r : supported) {
                if (r == 44100) return 44100;
            }
            return supported[0];
        }
        return nativeSr > 0 ? nativeSr : 48000;
    }

    private synchronized void stopStreamInternal() {
        streamRunning.set(false);
        activeStreamDeviceId = -1;
        try {
            if (streamClientSocket != null) {
                streamClientSocket.close();
                streamClientSocket = null;
            }
        } catch (Throwable ignored) {
        }
        try {
            if (streamServerSocket != null) {
                streamServerSocket.close();
                streamServerSocket = null;
            }
        } catch (Throwable ignored) {
        }
        if (streamThread != null) {
            streamThread.interrupt();
            streamThread = null;
        }
        if (activeAudioTrack != null) {
            try {
                activeAudioTrack.pause();
                activeAudioTrack.flush();
                activeAudioTrack.stop();
            } catch (Throwable ignored) {
            }
            try {
                activeAudioTrack.release();
            } catch (Throwable ignored) {
            }
            activeAudioTrack = null;
        }
    }

    private static void readFully(InputStream in, byte[] buf, int off, int len) throws Exception {
        int total = 0;
        while (total < len) {
            int n = in.read(buf, off + total, len - total);
            if (n < 0) throw new EOFException("WebSocket closed");
            total += n;
        }
    }

    private void runDirectStreamServer(final ServerSocket server, final AudioTrack track) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
        byte[] header = new byte[2];
        byte[] extLen = new byte[8];
        byte[] mask = new byte[4];
        byte[] payload = new byte[16384];
        try {
            Socket client = server.accept();
            client.setTcpNoDelay(true);
            client.setReceiveBufferSize(32768);
            streamClientSocket = client;

            InputStream rawIn = client.getInputStream();
            OutputStream rawOut = client.getOutputStream();

            // Perform HTTP Upgrade handshake reading line-by-line from raw stream so we don't lose buffered binary bytes
            StringBuilder reqBuf = new StringBuilder();
            int cur;
            while ((cur = rawIn.read()) != -1) {
                reqBuf.append((char) cur);
                if (reqBuf.length() >= 4
                    && reqBuf.charAt(reqBuf.length() - 4) == '\\r'
                    && reqBuf.charAt(reqBuf.length() - 3) == '\\n'
                    && reqBuf.charAt(reqBuf.length() - 2) == '\\r'
                    && reqBuf.charAt(reqBuf.length() - 1) == '\\n') {
                    break;
                }
                if (reqBuf.length() > 8192) return;
            }
            String wsKey = null;
            for (String hdr : reqBuf.toString().split("\\r\\n")) {
                int colon = hdr.indexOf(':');
                if (colon > 0 && hdr.substring(0, colon).trim().equalsIgnoreCase("sec-websocket-key")) {
                    wsKey = hdr.substring(colon + 1).trim();
                    break;
                }
            }
            if (wsKey == null) return;
            MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
            String accept = Base64.encodeToString(
                sha1.digest((wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)),
                Base64.NO_WRAP
            );
            String resp = "HTTP/1.1 101 Switching Protocols\\r\\n"
                + "Upgrade: websocket\\r\\n"
                + "Connection: Upgrade\\r\\n"
                + "Sec-WebSocket-Accept: " + accept + "\\r\\n\\r\\n";
            rawOut.write(resp.getBytes(StandardCharsets.US_ASCII));
            rawOut.flush();

            track.play();
            BufferedOutputStream pongOut = new BufferedOutputStream(rawOut);

            while (streamRunning.get()) {
                readFully(rawIn, header, 0, 2);
                int opcode = header[0] & 0x0F;
                boolean masked = (header[1] & 0x80) != 0;
                long len = header[1] & 0x7F;
                if (len == 126) {
                    readFully(rawIn, extLen, 0, 2);
                    len = ((extLen[0] & 0xFF) << 8) | (extLen[1] & 0xFF);
                } else if (len == 127) {
                    readFully(rawIn, extLen, 0, 8);
                    len = 0;
                    for (int i = 0; i < 8; i++) {
                        len = (len << 8) | (extLen[i] & 0xFF);
                    }
                }
                if (masked) {
                    readFully(rawIn, mask, 0, 4);
                }
                if (opcode == 0x08) {
                    break; // Close frame
                }
                if (len > 262144) {
                    break; // Guard against corrupt frame
                }
                int ilen = (int) len;
                if (ilen > payload.length) {
                    payload = new byte[ilen];
                }
                if (ilen > 0) {
                    readFully(rawIn, payload, 0, ilen);
                    if (masked) {
                        for (int i = 0; i < ilen; i++) {
                            payload[i] = (byte) (payload[i] ^ mask[i & 3]);
                        }
                    }
                }
                if (opcode == 0x09) {
                    // Ping -> Pong
                    pongOut.write(0x8A);
                    pongOut.write(Math.min(125, ilen));
                    if (ilen > 0) pongOut.write(payload, 0, Math.min(125, ilen));
                    pongOut.flush();
                } else if (opcode == 0x02 && ilen > 0) {
                    // Binary PCM Int16 interleaved stereo -> write immediately to AudioTrack
                    track.write(payload, 0, ilen);
                }
            }
        } catch (Throwable ignored) {
        } finally {
            stopStreamInternal();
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
                    if (removedDevices != null && activeStreamDeviceId > 0) {
                        for (AudioDeviceInfo d : removedDevices) {
                            if (d.getId() == activeStreamDeviceId) {
                                stopStreamInternal();
                                break;
                            }
                        }
                    }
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
        stopStreamInternal();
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
    public void getHardwareInfo(PluginCall call) {
        call.resolve(buildHardwareInfo());
    }

    @PluginMethod
    public void ensureMediaRouting(PluginCall call) {
        Integer requestedId = call.getInt("deviceId");
        requestMediaFocusAndMode();

        AudioDeviceInfo target = findOutputDevice(requestedId, true);
        if (target != null) {
            primeUsbMediaRoute(target, false);
        }

        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("mode", audioManager != null ? audioManager.getMode() : AudioManager.MODE_NORMAL);
        ret.put("hardwareInfo", buildHardwareInfo());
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

    @PluginMethod
    public void startDirectUsbStream(PluginCall call) {
        Integer requestedId = call.getInt("deviceId");
        Integer requestedSrObj = call.getInt("sampleRate");
        Integer requestedBufObj = call.getInt("bufferFrames");
        int requestedSr = requestedSrObj != null ? requestedSrObj : 0;
        int requestedFrames = requestedBufObj != null ? requestedBufObj : 0;

        requestMediaFocusAndMode();
        AudioDeviceInfo target = findOutputDevice(requestedId, true);
        if (target == null) {
            JSObject fail = new JSObject();
            fail.put("ok", false);
            fail.put("message", "Nenhuma placa de audio USB conectada.");
            call.resolve(fail);
            return;
        }

        stopStreamInternal();

        try {
            int sampleRate = chooseOptimalSampleRate(target, requestedSr);
            int minBufBytes = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_STEREO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int bytesPerFrame = 4; // Stereo Int16
            int desiredFrames = requestedFrames > 0 ? requestedFrames : Math.min(256, getNativeFramesPerBuffer());
            int minFrames = Math.max(64, (minBufBytes + bytesPerFrame - 1) / bytesPerFrame);
            // Keep tight low-latency buffer (never over-allocate 4x!) while respecting HAL floor
            int actualFrames = Math.max(desiredFrames, minFrames);
            // Double-buffer only when ultra-small (< 192 frames) for glitch-free USB Audio Class transfers
            int bufBytes = actualFrames * bytesPerFrame;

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

            AudioTrack track = builder.build();
            if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                track.release();
                throw new IllegalStateException("AudioTrack nao inicializado");
            }
            track.setPreferredDevice(target);

            // Bind ephemeral loopback server strictly to 127.0.0.1
            ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
            int port = server.getLocalPort();

            activeAudioTrack = track;
            streamServerSocket = server;
            activeStreamDeviceId = target.getId();
            activeStreamSampleRate = sampleRate;
            activeStreamBufferFrames = Build.VERSION.SDK_INT >= 23 ? track.getBufferSizeInFrames() : actualFrames;
            streamRunning.set(true);

            streamThread = new Thread(
                () -> runDirectStreamServer(server, track),
                "ENStageIV-UsbAudioDirect"
            );
            streamThread.setPriority(Thread.MAX_PRIORITY);
            streamThread.start();

            JSObject serialized = serializeDevice(target);
            double estLatencyMs = Math.round((activeStreamBufferFrames * 1000.0 / sampleRate) * 10.0) / 10.0;

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("wsUrl", "ws://127.0.0.1:" + port + "/pcm");
            ret.put("sampleRate", sampleRate);
            ret.put("bufferFrames", activeStreamBufferFrames);
            ret.put("estimatedLatencyMs", estLatencyMs);
            ret.put("deviceId", target.getId());
            ret.put("deviceName", serialized.getString("name"));
            ret.put("isUsb", isUsbType(target.getType()));
            ret.put("lowLatency", hasLowLatencyFeature());
            ret.put("proAudio", hasProAudioFeature());
            call.resolve(ret);
        } catch (Throwable ex) {
            stopStreamInternal();
            JSObject fail = new JSObject();
            fail.put("ok", false);
            fail.put("message", "Falha ao abrir stream USB direto: " + ex.getMessage());
            call.resolve(fail);
        }
    }

    @PluginMethod
    public void stopDirectUsbStream(PluginCall call) {
        stopStreamInternal();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'AudioRouterPlugin.java'), audioRouterJava, 'utf8');
console.log('[patch-android-native] Wrote AudioRouterPlugin.java');

// 3. Write UsbMidiPlugin.java (Dual-engine Android MidiManager + Direct UsbManager USB-MIDI Class driver, like Audio Evolution Mobile)
const usbMidiJava = `package com.nordstage4.workstation;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiInputPort;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "NativeUsbMidi")
public class UsbMidiPlugin extends Plugin {
    private static final String ACTION_USB_PERMISSION = "com.nordstage4.workstation.USB_MIDI_PERMISSION";
    private static final int USB_SUBCLASS_MIDISTREAMING = 3;

    private MidiManager midiManager;
    private MidiManager.DeviceCallback midiDeviceCallback;
    private UsbManager usbManager;
    private BroadcastReceiver usbEventReceiver;
    private BroadcastReceiver usbPermReceiver;
    private Handler mainHandler;

    // Android MidiManager active ports
    private final Map<Integer, MidiDevice> openMidiDevices = new ConcurrentHashMap<>();
    private final Map<String, MidiOutputPort> midiOutPorts = new ConcurrentHashMap<>();
    private final Map<String, MidiInputPort> midiInPorts = new ConcurrentHashMap<>();
    private final Set<String> midiInNames = ConcurrentHashMap.newKeySet();
    private final Set<String> midiOutNames = ConcurrentHashMap.newKeySet();

    // Direct UsbManager USB-MIDI Class driver sessions (fallback for hubs/keyboards not exposed by MidiManager)
    private static class DirectUsbMidiSession {
        final String key;
        final String name;
        final UsbDeviceConnection connection;
        final UsbInterface usbInterface;
        final UsbEndpoint inEndpoint;
        final UsbEndpoint outEndpoint;
        volatile boolean running = true;
        Thread readerThread;

        DirectUsbMidiSession(
            String key,
            String name,
            UsbDeviceConnection connection,
            UsbInterface usbInterface,
            UsbEndpoint inEndpoint,
            UsbEndpoint outEndpoint
        ) {
            this.key = key;
            this.name = name;
            this.connection = connection;
            this.usbInterface = usbInterface;
            this.inEndpoint = inEndpoint;
            this.outEndpoint = outEndpoint;
        }
    }

    private final Map<String, DirectUsbMidiSession> usbSessions = new ConcurrentHashMap<>();
    private final Set<String> requestedPermissions = ConcurrentHashMap.newKeySet();

    private void emitMidiMessage(String deviceName, byte[] data, int offset, int length) {
        if (length <= 0) return;
        JSArray arr = new JSArray();
        for (int i = 0; i < length; i++) {
            arr.put(data[offset + i] & 0xFF);
        }
        JSObject payload = new JSObject();
        payload.put("deviceName", deviceName);
        payload.put("data", arr);
        notifyListeners("midiMessage", payload);
    }

    private static int getExpectedDataBytes(int status) {
        int type = status & 0xF0;
        if (type == 0xC0 || type == 0xD0) return 1;
        if (type == 0x80 || type == 0x90 || type == 0xA0 || type == 0xB0 || type == 0xE0) return 2;
        if (status == 0xF1 || status == 0xF3) return 1;
        if (status == 0xF2) return 2;
        return 0;
    }

    private void parseAndDispatchRawMidi(String deviceName, byte[] msg, int offset, int count) {
        int end = offset + count;
        int i = offset;
        int runningStatus = 0;
        byte[] packet = new byte[3];

        while (i < end) {
            int b = msg[i] & 0xFF;
            if (b >= 0xF8) {
                // Real-time single byte (skip Clock 0xF8 spam for bridge performance; forward Start/Stop/Reset)
                if (b != 0xF8 && b != 0xFE) {
                    packet[0] = (byte) b;
                    emitMidiMessage(deviceName, packet, 0, 1);
                }
                i++;
                continue;
            }
            if (b == 0xF0) {
                // Skip SysEx until 0xF7
                i++;
                while (i < end && (msg[i] & 0xFF) != 0xF7) i++;
                if (i < end) i++;
                runningStatus = 0;
                continue;
            }
            if ((b & 0x80) != 0) {
                runningStatus = b;
                i++;
            }
            if (runningStatus == 0) {
                i++;
                continue;
            }
            int need = getExpectedDataBytes(runningStatus);
            if (need == 0 || i + need > end) {
                break;
            }
            packet[0] = (byte) runningStatus;
            packet[1] = msg[i];
            if (need == 2) packet[2] = msg[i + 1];
            emitMidiMessage(deviceName, packet, 0, 1 + need);
            i += need;
        }
    }

    private String getMidiDeviceDisplayName(MidiDeviceInfo info) {
        Bundle props = info.getProperties();
        String name = props != null ? props.getString(MidiDeviceInfo.PROPERTY_NAME) : null;
        if (name == null || name.trim().isEmpty()) {
            String mfg = props != null ? props.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER) : "";
            String prod = props != null ? props.getString(MidiDeviceInfo.PROPERTY_PRODUCT) : "";
            name = (mfg + " " + prod).trim();
        }
        if (name.isEmpty()) {
            name = "Controlador MIDI #" + info.getId();
        }
        return name;
    }

    private boolean isNameCoveredByMidiManager(String usbName) {
        String lower = usbName.toLowerCase();
        for (String existing : midiInNames) {
            String ex = existing.toLowerCase();
            if (ex.equals(lower) || ex.contains(lower) || lower.contains(ex)) {
                return true;
            }
        }
        return false;
    }

    private void openMidiManagerDevice(final MidiDeviceInfo info) {
        if (midiManager == null || openMidiDevices.containsKey(info.getId())) return;
        final String displayName = getMidiDeviceDisplayName(info);
        midiManager.openDevice(info, device -> {
            if (device == null) return;
            openMidiDevices.put(info.getId(), device);

            // Note: Android MidiDevice OUTPUT ports SEND MIDI from the hardware controller INTO our app
            for (int p = 0; p < info.getOutputPortCount(); p++) {
                final String portName = info.getOutputPortCount() > 1
                    ? displayName + " [" + (p + 1) + "]"
                    : displayName;
                MidiOutputPort outPort = device.openOutputPort(p);
                if (outPort != null) {
                    outPort.connect(new MidiReceiver() {
                        @Override
                        public void onSend(byte[] msg, int offset, int count, long timestamp) {
                            parseAndDispatchRawMidi(portName, msg, offset, count);
                        }
                    });
                    midiOutPorts.put(portName, outPort);
                    midiInNames.add(portName);
                }
            }

            // Android MidiDevice INPUT ports RECEIVE MIDI from our app (MIDI Thru / Out)
            for (int p = 0; p < info.getInputPortCount(); p++) {
                final String portName = info.getInputPortCount() > 1
                    ? displayName + " [" + (p + 1) + "]"
                    : displayName;
                MidiInputPort inPort = device.openInputPort(p);
                if (inPort != null) {
                    midiInPorts.put(portName, inPort);
                    midiOutNames.add(portName);
                }
            }

            // Avoid duplicate direct USB polling if Android MidiManager already covers this keyboard
            for (Map.Entry<String, DirectUsbMidiSession> e : new ArrayList<>(usbSessions.entrySet())) {
                if (isNameCoveredByMidiManager(e.getValue().name)) {
                    closeUsbSession(e.getKey());
                }
            }
            emitDevicesChanged();
        }, mainHandler);
    }

    private void closeMidiManagerDevice(int id) {
        MidiDevice dev = openMidiDevices.remove(id);
        if (dev == null) return;
        String baseName = getMidiDeviceDisplayName(dev.getInfo());
        for (String name : new ArrayList<>(midiOutPorts.keySet())) {
            if (name.equals(baseName) || name.startsWith(baseName + " [")) {
                MidiOutputPort p = midiOutPorts.remove(name);
                if (p != null) {
                    try { p.close(); } catch (Throwable ignored) {}
                }
                midiInNames.remove(name);
            }
        }
        for (String name : new ArrayList<>(midiInPorts.keySet())) {
            if (name.equals(baseName) || name.startsWith(baseName + " [")) {
                MidiInputPort p = midiInPorts.remove(name);
                if (p != null) {
                    try { p.close(); } catch (Throwable ignored) {}
                }
                midiOutNames.remove(name);
            }
        }
        try { dev.close(); } catch (Throwable ignored) {}
        emitDevicesChanged();
    }

    private static UsbInterface findMidiStreamingInterface(UsbDevice device) {
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface intf = device.getInterface(i);
            if (intf.getInterfaceClass() == UsbConstants.USB_CLASS_AUDIO
                && intf.getInterfaceSubclass() == USB_SUBCLASS_MIDISTREAMING) {
                return intf;
            }
        }
        return null;
    }

    private static String getUsbDeviceDisplayName(UsbDevice device) {
        String prod = null;
        String mfg = null;
        if (Build.VERSION.SDK_INT >= 21) {
            try { prod = device.getProductName(); } catch (Throwable ignored) {}
            try { mfg = device.getManufacturerName(); } catch (Throwable ignored) {}
        }
        String label = ((mfg != null ? mfg.trim() : "") + " " + (prod != null ? prod.trim() : "")).trim();
        if (label.isEmpty()) {
            label = String.format("USB MIDI %04X:%04X", device.getVendorId(), device.getProductId());
        }
        return label;
    }

    private void requestUsbPermissionIfNeeded(UsbDevice device) {
        if (usbManager == null || device == null) return;
        if (findMidiStreamingInterface(device) == null) return;
        String key = device.getDeviceName();
        String name = getUsbDeviceDisplayName(device);
        if (isNameCoveredByMidiManager(name)) return;
        if (usbSessions.containsKey(key)) return;

        if (usbManager.hasPermission(device)) {
            openDirectUsbMidiDevice(device);
            return;
        }
        if (requestedPermissions.contains(key)) return;
        requestedPermissions.add(key);
        try {
            Intent intent = new Intent(ACTION_USB_PERMISSION);
            intent.setPackage(getContext().getPackageName());
            int flags = Build.VERSION.SDK_INT >= 31
                ? PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
                : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pi = PendingIntent.getBroadcast(getContext(), device.getDeviceId(), intent, flags);
            usbManager.requestPermission(device, pi);
        } catch (Throwable ignored) {
            requestedPermissions.remove(key);
        }
    }

    private void openDirectUsbMidiDevice(UsbDevice device) {
        if (usbManager == null || device == null) return;
        String key = device.getDeviceName();
        if (usbSessions.containsKey(key)) return;
        String name = getUsbDeviceDisplayName(device);
        if (isNameCoveredByMidiManager(name)) return;

        UsbInterface midiIntf = findMidiStreamingInterface(device);
        if (midiIntf == null) return;

        UsbEndpoint inEp = null;
        UsbEndpoint outEp = null;
        for (int i = 0; i < midiIntf.getEndpointCount(); i++) {
            UsbEndpoint ep = midiIntf.getEndpoint(i);
            if (ep.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK
                || ep.getType() == UsbConstants.USB_ENDPOINT_XFER_INT) {
                if (ep.getDirection() == UsbConstants.USB_DIR_IN && inEp == null) {
                    inEp = ep;
                } else if (ep.getDirection() == UsbConstants.USB_DIR_OUT && outEp == null) {
                    outEp = ep;
                }
            }
        }
        if (inEp == null) return;

        UsbDeviceConnection conn = usbManager.openDevice(device);
        if (conn == null) return;
        if (!conn.claimInterface(midiIntf, true)) {
            conn.close();
            return;
        }

        final DirectUsbMidiSession session = new DirectUsbMidiSession(key, name, conn, midiIntf, inEp, outEp);
        usbSessions.put(key, session);

        session.readerThread = new Thread(() -> {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
            byte[] buf = new byte[Math.max(64, inEp.getMaxPacketSize())];
            byte[] msg = new byte[3];
            while (session.running) {
                int read = conn.bulkTransfer(inEp, buf, buf.length, 40);
                if (read >= 4) {
                    for (int i = 0; i + 3 < read; i += 4) {
                        int cin = buf[i] & 0x0F;
                        if (cin == 0x0) continue; // padding
                        int b0 = buf[i + 1] & 0xFF;
                        int b1 = buf[i + 2] & 0xFF;
                        int b2 = buf[i + 3] & 0xFF;
                        if (cin == 0x8 || cin == 0x9 || cin == 0xA || cin == 0xB || cin == 0xE) {
                            msg[0] = (byte) b0;
                            msg[1] = (byte) b1;
                            msg[2] = (byte) b2;
                            emitMidiMessage(session.name, msg, 0, 3);
                        } else if (cin == 0xC || cin == 0xD) {
                            msg[0] = (byte) b0;
                            msg[1] = (byte) b1;
                            emitMidiMessage(session.name, msg, 0, 2);
                        } else if (cin == 0xF && b0 != 0xF8 && b0 != 0xFE) {
                            msg[0] = (byte) b0;
                            emitMidiMessage(session.name, msg, 0, 1);
                        }
                    }
                }
            }
        }, "ENStageIV-UsbMidi-" + name);
        session.readerThread.setPriority(Thread.MAX_PRIORITY);
        session.readerThread.start();
        emitDevicesChanged();
    }

    private void closeUsbSession(String key) {
        DirectUsbMidiSession s = usbSessions.remove(key);
        if (s == null) return;
        s.running = false;
        if (s.readerThread != null) s.readerThread.interrupt();
        try { s.connection.releaseInterface(s.usbInterface); } catch (Throwable ignored) {}
        try { s.connection.close(); } catch (Throwable ignored) {}
        requestedPermissions.remove(key);
        emitDevicesChanged();
    }

    private void scanAllMidiDevices() {
        if (midiManager != null) {
            try {
                MidiDeviceInfo[] infos = midiManager.getDevices();
                if (infos != null) {
                    for (MidiDeviceInfo info : infos) {
                        openMidiManagerDevice(info);
                    }
                }
            } catch (Throwable ignored) {
            }
        }
        if (usbManager != null) {
            try {
                HashMap<String, UsbDevice> list = usbManager.getDeviceList();
                if (list != null) {
                    for (UsbDevice dev : list.values()) {
                        requestUsbPermissionIfNeeded(dev);
                    }
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private JSObject buildStatusPayload() {
        JSArray inputs = new JSArray();
        JSArray outputs = new JSArray();
        Set<String> seenIn = new HashSet<>();
        Set<String> seenOut = new HashSet<>();

        for (String name : midiInNames) {
            if (seenIn.add(name)) inputs.put(name);
        }
        for (String name : midiOutNames) {
            if (seenOut.add(name)) outputs.put(name);
        }
        int directCount = 0;
        for (DirectUsbMidiSession s : usbSessions.values()) {
            directCount++;
            if (seenIn.add(s.name)) inputs.put(s.name);
            if (s.outEndpoint != null && seenOut.add(s.name)) outputs.put(s.name);
        }

        JSObject res = new JSObject();
        res.put("available", midiManager != null || usbManager != null);
        res.put("backend", directCount > 0 ? "USB MIDI Nativo" : "Android MIDI Nativo");
        res.put("inputs", inputs);
        res.put("outputs", outputs);
        res.put("usbMidiCount", inputs.length());
        return res;
    }

    private void emitDevicesChanged() {
        notifyListeners("midiDevicesChanged", buildStatusPayload());
    }

    @Override
    public void load() {
        mainHandler = new Handler(Looper.getMainLooper());
        midiManager = (MidiManager) getContext().getSystemService(Context.MIDI_SERVICE);
        usbManager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);

        if (midiManager != null) {
            midiDeviceCallback = new MidiManager.DeviceCallback() {
                @Override
                public void onDeviceAdded(MidiDeviceInfo device) {
                    openMidiManagerDevice(device);
                }

                @Override
                public void onDeviceRemoved(MidiDeviceInfo device) {
                    closeMidiManagerDevice(device.getId());
                }
            };
            midiManager.registerDeviceCallback(midiDeviceCallback, mainHandler);
        }

        usbPermReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!ACTION_USB_PERMISSION.equals(intent.getAction())) return;
                UsbDevice device = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class)
                    : intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                if (device != null && granted) {
                    openDirectUsbMidiDevice(device);
                } else if (device != null) {
                    requestedPermissions.remove(device.getDeviceName());
                }
            }
        };

        usbEventReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent.getAction();
                UsbDevice device = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class)
                    : intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                if (UsbManager.ACTION_USB_DEVICE_ATTACHED.equals(action) && device != null) {
                    requestUsbPermissionIfNeeded(device);
                    mainHandler.postDelayed(() -> scanAllMidiDevices(), 550);
                } else if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(action) && device != null) {
                    closeUsbSession(device.getDeviceName());
                }
            }
        };

        IntentFilter permFilter = new IntentFilter(ACTION_USB_PERMISSION);
        IntentFilter eventFilter = new IntentFilter();
        eventFilter.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
        eventFilter.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);

        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(usbPermReceiver, permFilter, Context.RECEIVER_NOT_EXPORTED);
            getContext().registerReceiver(usbEventReceiver, eventFilter, Context.RECEIVER_EXPORTED);
        } else {
            getContext().registerReceiver(usbPermReceiver, permFilter);
            getContext().registerReceiver(usbEventReceiver, eventFilter);
        }

        scanAllMidiDevices();
    }

    @Override
    protected void handleOnDestroy() {
        if (midiManager != null && midiDeviceCallback != null) {
            try { midiManager.unregisterDeviceCallback(midiDeviceCallback); } catch (Throwable ignored) {}
        }
        try { if (usbPermReceiver != null) getContext().unregisterReceiver(usbPermReceiver); } catch (Throwable ignored) {}
        try { if (usbEventReceiver != null) getContext().unregisterReceiver(usbEventReceiver); } catch (Throwable ignored) {}
        for (Integer id : new ArrayList<>(openMidiDevices.keySet())) {
            closeMidiManagerDevice(id);
        }
        for (String key : new ArrayList<>(usbSessions.keySet())) {
            closeUsbSession(key);
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        scanAllMidiDevices();
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void refreshPorts(PluginCall call) {
        requestedPermissions.clear();
        scanAllMidiDevices();
        call.resolve(buildStatusPayload());
    }

    @PluginMethod
    public void sendOutput(PluginCall call) {
        String deviceName = call.getString("deviceName");
        JSArray dataArr = call.getArray("data");
        if (deviceName == null || dataArr == null || dataArr.length() == 0) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        try {
            List<Byte> bytesList = new ArrayList<>();
            for (int i = 0; i < dataArr.length(); i++) {
                bytesList.add((byte) (dataArr.getInt(i) & 0xFF));
            }
            byte[] bytes = new byte[bytesList.size()];
            for (int i = 0; i < bytesList.size(); i++) bytes[i] = bytesList.get(i);

            MidiInputPort port = midiInPorts.get(deviceName);
            if (port != null) {
                port.send(bytes, 0, bytes.length);
                call.resolve(new JSObject().put("ok", true));
                return;
            }
            for (DirectUsbMidiSession s : usbSessions.values()) {
                if (s.name.equals(deviceName) && s.outEndpoint != null) {
                    int status = bytes[0] & 0xFF;
                    int cin = (status >> 4) & 0x0F;
                    byte[] pkt = new byte[4];
                    pkt[0] = (byte) cin;
                    pkt[1] = bytes[0];
                    if (bytes.length > 1) pkt[2] = bytes[1];
                    if (bytes.length > 2) pkt[3] = bytes[2];
                    s.connection.bulkTransfer(s.outEndpoint, pkt, 4, 20);
                    call.resolve(new JSObject().put("ok", true));
                    return;
                }
            }
        } catch (Throwable ignored) {
        }
        call.resolve(new JSObject().put("ok", false));
    }
}
`;

fs.writeFileSync(path.join(javaPkgDir, 'UsbMidiPlugin.java'), usbMidiJava, 'utf8');
console.log('[patch-android-native] Wrote UsbMidiPlugin.java');

// 4. Write / update MainActivity.java (register AudioRouterPlugin + UsbMidiPlugin, immersive cutout & STREAM_MUSIC)
const mainActivityJava = `package com.nordstage4.workstation;

import android.content.Intent;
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
        registerPlugin(UsbMidiPlugin.class);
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
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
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

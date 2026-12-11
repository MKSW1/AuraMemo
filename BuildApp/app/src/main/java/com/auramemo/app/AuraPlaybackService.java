package com.auramemo.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

/**
 * AuraMemo 的前台播放保活服务。
 *
 * WebView 本身没有 AudioService，Activity 退到后台后 Chromium 的音频线程仍可能
 * 存活，但系统随时可能回收进程。这里用 mediaPlayback 类型的前台服务 + 常驻
 * 通知 + MediaSession 把进程优先级固定在“正在播放”档，并让锁屏/耳机按键
 * 可以通过 MediaSession 回传播放控制。
 *
 * 真正的音频仍由 WebView 的 <audio>/AudioContext 输出；服务只负责保活、
 * 通知和跨进程控制，不复制第二套音频，避免双声道。
 */
public class AuraPlaybackService extends Service {

    public static final String ACTION_SYNC = "com.auramemo.app.action.SYNC";
    public static final String ACTION_COMMAND = "com.auramemo.app.action.COMMAND";
    public static final String ACTION_CONTROL = "com.auramemo.app.action.CONTROL";
    public static final String ACTION_STOP = "com.auramemo.app.action.STOP";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_ARTIST = "artist";
    public static final String EXTRA_PLAYING = "playing";
    public static final String EXTRA_COMMAND = "command";
    public static final String EXTRA_COVER = "cover";
    public static final String EXTRA_DURATION = "duration";
    public static final String EXTRA_POSITION = "position";

    private static final String TAG = "AuraPlayback";
    private static final String CHANNEL_ID = "auramemo_playback";
    private static final int NOTIFICATION_ID = 0x41;

    private static volatile boolean running = false;

    private MediaSession session;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private PowerManager.WakeLock wakeLock;
    private boolean playing = false;
    private long playingStartedAt = 0;
    private String title = "AuraMemo";
    private String artist = "";
    private String cover = "";
    private long durationMs = 0;
    private long positionMs = 0;

    public static boolean isRunning() {
        return running;
    }

    /** 从 Activity 的 JS 桥接调用；只在已经播放过或正在播放时启动前台服务。 */
    public static void sync(Context context, String title, String artist, boolean playing,
                            String cover, double durationSec, double positionSec) {
        if (!playing && !running) return;
        Intent intent = new Intent(context, AuraPlaybackService.class);
        intent.setAction(ACTION_SYNC);
        intent.putExtra(EXTRA_TITLE, title == null ? "" : title);
        intent.putExtra(EXTRA_ARTIST, artist == null ? "" : artist);
        intent.putExtra(EXTRA_PLAYING, playing);
        intent.putExtra(EXTRA_COVER, cover == null ? "" : cover);
        intent.putExtra(EXTRA_DURATION, (long) Math.max(0, durationSec * 1000));
        intent.putExtra(EXTRA_POSITION, (long) Math.max(0, positionSec * 1000));
        startCompat(context, intent);
    }

    public static void stop(Context context) {
        Intent intent = new Intent(context, AuraPlaybackService.class);
        intent.setAction(ACTION_STOP);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (Exception ignored) {
        }
    }

    private static void startCompat(Context context, Intent intent) {
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (Exception e) {
            Log.w(TAG, "start foreground service failed: " + e.getMessage());
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createChannel();

        session = new MediaSession(this, "AuraMemo");
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { handleCommand("play"); }
            @Override public void onPause() { handleCommand("pause"); }
            @Override public void onSkipToNext() { handleCommand("next"); }
            @Override public void onSkipToPrevious() { handleCommand("prev"); }
            @Override public void onSeekTo(long pos) { sendControl("seek", pos); }
            @Override public void onStop() { handleCommand("pause"); }
        });
        session.setSessionActivity(contentIntent());
        session.setActive(true);

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AuraMemo:Playback");
        wakeLock.setReferenceCounted(false);

        updateSession();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String action = intent.getAction();
            if (ACTION_STOP.equals(action)) {
                setPlaying(false);
                stopSelf();
                return START_NOT_STICKY;
            }
            if (ACTION_COMMAND.equals(action)) {
                handleCommand(intent.getStringExtra(EXTRA_COMMAND));
            } else {
                String nextTitle = intent.getStringExtra(EXTRA_TITLE);
                String nextArtist = intent.getStringExtra(EXTRA_ARTIST);
                if (nextTitle != null && nextTitle.length() > 0) title = nextTitle;
                if (nextArtist != null) artist = nextArtist;
                String nextCover = intent.getStringExtra(EXTRA_COVER);
                if (nextCover != null) cover = nextCover;
                if (intent.hasExtra(EXTRA_DURATION)) durationMs = intent.getLongExtra(EXTRA_DURATION, durationMs);
                if (intent.hasExtra(EXTRA_POSITION)) positionMs = intent.getLongExtra(EXTRA_POSITION, positionMs);
                if (intent.hasExtra(EXTRA_PLAYING)) setPlaying(intent.getBooleanExtra(EXTRA_PLAYING, false));
            }
        }
        ensureForeground();
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        try { if (session != null) session.setActive(false); } catch (Exception ignored) { }
        try { if (session != null) session.release(); } catch (Exception ignored) { }
        releaseWakeLock();
        abandonFocus();
        super.onDestroy();
    }

    /* ————————————————————————— 播放状态 ————————————————————————— */

    private void handleCommand(String command) {
        if (command == null) return;
        if ("toggle".equals(command)) {
            boolean next = !playing;
            setPlaying(next);
            sendControl("toggle");
            return;
        }
        if ("play".equals(command)) {
            setPlaying(true);
            sendControl("play");
            return;
        }
        if ("pause".equals(command)) {
            /* 只把“正在播放 -> 暂停”当成有效控制。部分 ROM 在服务刚创建、
               MediaSession 激活时就会回调一次 onPause；如果无条件转播，
               网页端会把刚点开的歌立刻暂停。 */
            if (!playing) {
                updateSession();
                return;
            }
            /* MediaSession 在部分 ROM 上会在激活/刷新通知的瞬间回调 onPause。
               起播 1.2 秒内的非用户暂停先忽略；真正的锁屏/通知栏暂停在稳定
               播放后仍然生效，网页自己的暂停按钮也不受影响。 */
            if (SystemClock.uptimeMillis() - playingStartedAt < 1200) {
                Log.w(TAG, "ignore pause during startup");
                updateSession();
                return;
            }
            setPlaying(false);
            sendControl("pause");
            return;
        }
        if ("next".equals(command) || "prev".equals(command)) {
            setPlaying(true);
            sendControl(command);
        }
    }

    private void setPlaying(boolean value) {
        if (playing == value) {
            updateSession();
            return;
        }
        playing = value;
        if (playing) {
            playingStartedAt = SystemClock.uptimeMillis();
            acquireWakeLock();
            /* 真正出声的是 WebView 自己的 <audio>/MediaPlayer，它已经会向系统
               申请音频焦点。这个前台服务只是保活和通知，绝不能再用 AUDIOFOCUS_GAIN
               和浏览器抢焦点：vivo 等 ROM 会在抢焦点/触摸音的瞬间向服务回调
               AUDIOFOCUS_LOSS_TRANSIENT，服务再把 pause 广播回网页，表现就是
               “按下播放后立刻暂停”。焦点交给网页媒体元素管理。 */
        } else {
            releaseWakeLock();
        }
        updateSession();
        if (running) ensureForeground();
    }

    private void sendControl(String command) {
        sendControl(command, -1);
    }

    private void sendControl(String command, long positionMs) {
        Intent intent = new Intent(ACTION_CONTROL);
        intent.setPackage(getPackageName());
        intent.putExtra(EXTRA_COMMAND, command);
        if (positionMs >= 0) intent.putExtra(EXTRA_POSITION, positionMs / 1000.0);
        sendBroadcast(intent);
    }

    /* ————————————————————————— 音频焦点 / WakeLock ————————————————————————— */

    private final AudioManager.OnAudioFocusChangeListener focusListener =
            new AudioManager.OnAudioFocusChangeListener() {
                @Override
                public void onAudioFocusChange(int change) {
                    if (change == AudioManager.AUDIOFOCUS_LOSS
                            || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                        if (playing) {
                            setPlaying(false);
                            sendControl("pause");
                        }
                    }
                }
            };

    private void requestFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                if (focusRequest == null) {
                    focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                            .setAudioAttributes(new AudioAttributes.Builder()
                                    .setUsage(AudioAttributes.USAGE_MEDIA)
                                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                                    .build())
                            .setOnAudioFocusChangeListener(focusListener)
                            .build();
                }
                audioManager.requestAudioFocus(focusRequest);
            } else {
                audioManager.requestAudioFocus(focusListener,
                        AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
            }
        } catch (Exception ignored) {
        }
    }

    private void abandonFocus() {
        if (audioManager == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                if (focusRequest != null) audioManager.abandonAudioFocusRequest(focusRequest);
            } else {
                audioManager.abandonAudioFocus(focusListener);
            }
        } catch (Exception ignored) {
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
    }

    /* ————————————————————————— 通知 / MediaSession ————————————————————————— */

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "AuraMemo 正在播放", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("后台播放控制与歌曲信息");
        channel.setSound(null, null);
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
    }

    private PendingIntent contentIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 1, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent commandIntent(String command, int requestCode) {
        Intent intent = new Intent(this, AuraPlaybackService.class);
        intent.setAction(ACTION_COMMAND);
        intent.putExtra(EXTRA_COMMAND, command);
        return PendingIntent.getService(this, requestCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void ensureForeground() {
        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            Log.w(TAG, "startForeground failed: " + e.getMessage());
            // Android 12+ 后台启动前台服务受限时，不要留下半启动的服务。
            if (!playing) stopSelf();
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification() {
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        builder.setSmallIcon(R.drawable.ic_stat_aura)
                .setContentTitle(title == null || title.length() == 0 ? "AuraMemo" : title)
                .setContentText(artist == null || artist.length() == 0 ? "声迹 · 星核" : artist)
                .setContentIntent(contentIntent())
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setOngoing(playing);
        if (durationMs > 0) {
            builder.setProgress((int) Math.max(1, durationMs / 1000),
                    (int) Math.max(0, Math.min(durationMs, positionMs) / 1000), false);
        }

        builder.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_previous, "上一首", commandIntent("prev", 11)).build());
        builder.addAction(new Notification.Action.Builder(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放", commandIntent("toggle", 12)).build());
        builder.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_next, "下一首", commandIntent("next", 13)).build());

        if (Build.VERSION.SDK_INT >= 21 && session != null) {
            Notification.MediaStyle style = new Notification.MediaStyle()
                    .setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2);
            builder.setStyle(style);
        }
        return builder.build();
    }

    private void updateSession() {
        if (session == null) return;
        MediaMetadata metadata = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title == null ? "" : title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist == null ? "" : artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "AuraMemo")
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs)
                .putString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI, cover == null ? "" : cover)
                .putString(MediaMetadata.METADATA_KEY_ART_URI, cover == null ? "" : cover)
                .build();
        session.setMetadata(metadata);
        PlaybackState state = new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                        | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SEEK_TO
                        | PlaybackState.ACTION_SKIP_TO_NEXT
                        | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackState.ACTION_STOP)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        Math.max(0, positionMs), playing ? 1.0f : 0.0f)
                .build();
        session.setPlaybackState(state);
    }
}

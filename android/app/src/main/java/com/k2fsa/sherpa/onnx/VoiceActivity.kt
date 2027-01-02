package com.k2fsa.sherpa.onnx

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.k2fsa.sherpa.onnx.bridge.BridgeDiscovery
import com.k2fsa.sherpa.onnx.bridge.BridgeUdp
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSocketFactory

class VoiceActivity : Activity() {
    companion object {
        private const val TAG = "XiaoyiVoice"
        private const val REQ_AUDIO = 41
        private const val REQ_CAMERA_PERMISSION = 51
        private const val REQ_CAMERA_ACTIVITY = 52
        private const val REQ_FILE_PICK = 53
        private const val MAX_FILE_BYTES = 60L * 1024L * 1024L
        private const val DEFAULT_BRIDGE = "https://192.168.1.45:17891"
        private const val LEGACY_BRIDGE = "https://192.168.31.64:17891"
        private val BRIDGE_CANDIDATES = listOf(DEFAULT_BRIDGE, LEGACY_BRIDGE)
        private const val REPLY_TIMEOUT_MS = 430000L
        private const val DEFAULT_PHOTO_PROMPT = "请看这张图片，简短回答。"
        private const val DEFAULT_FILE_PROMPT = "请看这个文件，简短回答。"
        private const val SAMPLE_RATE = 16000
        private const val GREEN = 0xFF68ECC4.toInt()
        private const val INK = 0xFF0B1816.toInt()
        private val TEXT = Color.rgb(236, 245, 242)
        private val MUTED = Color.rgb(130, 155, 148)
        private val SURFACE = Color.rgb(20, 39, 35)
        private val BORDER = Color.rgb(41, 76, 66)
        private val OFF = Color.rgb(45, 70, 63)
        private val OFF_TEXT = Color.rgb(170, 195, 186)
        private val WARM = Color.rgb(244, 140, 108)
    }

    private val ui = Handler(Looper.getMainLooper())
    private lateinit var statusView: TextView
    private lateinit var transcriptView: EditText
    private lateinit var replyView: TextView
    private lateinit var mainButton: Button
    private lateinit var clearButton: Button
    private lateinit var cameraButton: Button
    private lateinit var attachRow: LinearLayout
    private lateinit var fileButton: Button
    private lateinit var liveButton: Button
    private lateinit var detailView: TextView
    private lateinit var modeButton: Button
    private lateinit var subtitleView: TextView
    private lateinit var chatScrollView: ScrollView
    private lateinit var mainRowView: LinearLayout

    private var asr: OfflineRecognizer? = null
    private var tts: OfflineTts? = null
    // System TTS (Harmony-style speak+listener). The old OfflineTts/AudioTrack path is kept dead below.
    private var systemTts: TextToSpeech? = null
    @Volatile private var systemTtsReady = false
    @Volatile private var systemTtsInitDetail = "not_initialized"
    @Volatile private var ttsActiveUtterance = ""
    @Volatile private var ttsSpeakGen = 0
    private var vad: Vad? = null
    private var state = "boot"
    private var pendingUtterance = ""
    private var audioRecord: AudioRecord? = null
    private var recordThread: Thread? = null
    @Volatile private var recordingActive = false
    @Volatile private var activityExiting = false
    private val pcm = ByteArrayOutputStream()
    private val pcmLock = Any()
    @Volatile private var bridgeBase = DEFAULT_BRIDGE
    private var bridgeToken = ""
    private val bridgeSslFactory: SSLSocketFactory by lazy { createBridgeSslFactory() }
    private val bridgeCaPem: String by lazy { resources.openRawResource(R.raw.xiaoyi_bridge_ca).use { it.readBytes().toString(Charsets.UTF_8) } }
    @Volatile private var bridgeManualUrl: String? = null
    @Volatile private var failStreak = 0
    @Volatile private var lastProbeMs = 0L
    private val discoverLock = Any()
    private val discovering = java.util.concurrent.atomic.AtomicBoolean(false)
    private var discoveryThread: Thread? = null
    @Volatile private var discoveryStop = false
    @Volatile private var lastDiscoveredAt = 0L
    private var dictationMode = false
    private var dictationVad: Vad? = null
    private val dictationQueue = LinkedBlockingQueue<FloatArray>()
    @Volatile private var dictationActive = false
    @Volatile private var dictationSession = 0
    private var dictationReader: Thread? = null
    private var dictationWorker: Thread? = null
    private var dictationAudio: AudioRecord? = null
    private val dictationText = StringBuilder()
    private var filePickerActive = false
    private var pendingPhoto: ByteArray? = null
    private var pendingPhotoFacing = "back"
    private var pendingFileUri: Uri? = null
    private var pendingFileName = ""
    private var imeVisible = false
    private var returningFromUsb = false
    private var chatFollowBottom = true
    private var sentTranscriptBaseline = ""
    private var chatSavedTranscript = ""
    private var chatSavedReply = "AI：…"
    private var chatSavedBaseline = ""
    private var chatSavedScrollY = 0
    private var chatSavedPendingUtterance = ""
    private var chatSavedFollowBottom = true
    private var draftSending = false
    private var pendingSendRequestId: String? = null
    private var pendingSendText: String? = null
    private var pendingSendUncertain = false
    private var replyVisible = false
    @Volatile private var replyPollGen = 0
    private var onlineAsr: OnlineRecognizer? = null
    @Volatile private var streamVoiceActive = false
    @Volatile private var streamVoiceGen = 0
    private var streamVoiceAudio: AudioRecord? = null
    private var streamVoiceThread: Thread? = null
    private var streamVoiceStream: OnlineStream? = null
    @Volatile private var streamVoiceLatest = ""
    @Volatile private var streamVoiceStartedAt = 0L
    @Volatile private var streamVoiceFirstPartialLogged = false
    @Volatile private var streamVoiceLive = false
    @Volatile private var streamVoicePrefix = ""

    // Real-time dictation into the current editable PC field (WPS/Notepad/search bar).
    // The session locks that field on the PC and only ever replaces the inserted suffix.
    @Volatile private var liveSyncActive = false
    private var liveSessionId = ""
    @Volatile private var liveLastSentText = ""
    private var liveQueuedText: String? = null
    private val liveLock = Any()
    @Volatile private var liveWorkerRunning = false
    @Volatile private var liveWorkerThread: Thread? = null
    @Volatile private var liveGen = 0
    @Volatile private var liveProbeGen = 0
    @Volatile private var liveFinalPending = false
    @Volatile private var liveFinalText = ""
    @Volatile private var suppressLiveWatcher = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        window.statusBarColor = Color.rgb(11, 24, 22)
        window.navigationBarColor = Color.rgb(11, 24, 22)
        setContentView(buildUi())
        loadBridgeConfig()
        initSystemTts()
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
        } else {
            loadModels()
        }
    }

    private fun initSystemTts() {
        if (systemTts != null) return
        try {
            systemTts = TextToSpeech(applicationContext) { status ->
                val engine = systemTts
                if (status != TextToSpeech.SUCCESS || engine == null) {
                    systemTtsReady = false
                    systemTtsInitDetail = "onInit status=" + status
                    Log.e(TAG, "systemTts init failed " + systemTtsInitDetail)
                } else {
                    val lang = engine.setLanguage(Locale.SIMPLIFIED_CHINESE)
                    val langOk = lang == TextToSpeech.LANG_AVAILABLE || lang == TextToSpeech.LANG_COUNTRY_AVAILABLE || lang == TextToSpeech.LANG_COUNTRY_VAR_AVAILABLE
                    if (!langOk) {
                        systemTtsReady = false
                        systemTtsInitDetail = "zh-CN unavailable langResult=" + lang
                        Log.e(TAG, "systemTts language unavailable " + systemTtsInitDetail)
                    } else {
                        systemTtsReady = true
                        systemTtsInitDetail = "engine=" + engine.defaultEngine + " langResult=" + lang
                        Log.i(TAG, "systemTts ready " + systemTtsInitDetail)
                        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {
                                if (utteranceId == null || utteranceId != ttsActiveUtterance) return
                                Log.i(TAG, "systemTts onStart " + utteranceId)
                                ui.post {
                                    if (utteranceId != ttsActiveUtterance || activityExiting) return@post
                                    setState("speaking")
                                    statusView.setTextColor(TEXT)
                                    statusView.text = "正在朗读回复…"
                                    updateChatInputControls()
                                }
                            }
                            override fun onDone(utteranceId: String?) {
                                if (utteranceId == null || utteranceId != ttsActiveUtterance) return
                                Log.i(TAG, "systemTts onDone " + utteranceId)
                                ui.post {
                                    if (utteranceId != ttsActiveUtterance || activityExiting) return@post
                                    ttsActiveUtterance = ""
                                    setState("ready")
                                    statusView.setTextColor(TEXT)
                                    statusView.text = "说完了。可以继续说，或编辑上面的文字再发。"
                                    updateChatInputControls()
                                }
                            }
                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                onSystemTtsError(utteranceId, TextToSpeech.ERROR)
                            }
                            override fun onError(utteranceId: String?, errorCode: Int) {
                                onSystemTtsError(utteranceId, errorCode)
                            }
                            override fun onStop(utteranceId: String?, interrupted: Boolean) {
                                if (utteranceId == null || utteranceId != ttsActiveUtterance) return
                                Log.i(TAG, "systemTts onStop " + utteranceId + " interrupted=" + interrupted)
                                ui.post {
                                    if (utteranceId != ttsActiveUtterance || activityExiting) return@post
                                    ttsActiveUtterance = ""
                                    setState("ready")
                                    statusView.setTextColor(WARM)
                                    statusView.text = if (interrupted) "朗读被中断了。可以继续说，或编辑上面的文字再发。" else "朗读已停止。可以继续说，或编辑上面的文字再发。"
                                    updateChatInputControls()
                                }
                            }
                        })
                    }
                }
            }
            Log.i(TAG, "systemTts init requested")
        } catch (e: Throwable) {
            systemTtsReady = false
            systemTtsInitDetail = "exception " + (e.message ?: e.javaClass.simpleName)
            Log.e(TAG, "systemTts init exception", e)
        }
    }

    private fun onSystemTtsError(utteranceId: String?, errorCode: Int) {
        if (utteranceId == null || utteranceId != ttsActiveUtterance) return
        Log.w(TAG, "systemTts onError " + utteranceId + " errorCode=" + errorCode)
        ui.post {
            if (utteranceId != ttsActiveUtterance || activityExiting) return@post
            ttsActiveUtterance = ""
            setState("ready")
            statusView.setTextColor(WARM)
            statusView.text = "系统朗读出错（错误码 " + errorCode + "）。回复文字还在，可以用电脑查看。"
            updateChatInputControls()
        }
    }

    override fun onDestroy() {
        discoveryStop = true
        try { synchronized(discoverLock) { discoveryThread?.interrupt() }; synchronized(discoverLock) { discoveryThread = null } } catch (e: Throwable) {}
        liveProbeGen += 1
        try { endLiveSyncSession(true) } catch (e: Throwable) {}
        activityExiting = true
        ttsSpeakGen += 1
        ttsActiveUtterance = ""
        try { systemTts?.stop() } catch (e: Throwable) {}
        try { systemTts?.shutdown() } catch (e: Throwable) {}
        systemTts = null
        systemTtsReady = false
        try { if (state == "dictating") stopDictationStream(false) } catch (e: Throwable) {}
        try {
            if (streamVoiceActive || streamVoiceStream != null) {
                streamVoiceActive = false; streamVoiceGen++
                try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
            }
        } catch (e: Throwable) {}
        super.onDestroy()
    }

    override fun onBackPressed() {
        if (state == "speaking") { stopSpeaking(); return }
        if (liveSyncActive) {
            abortLiveSync("已返回 AI 语音助手 · 点一下开始说话")
            statusView.setTextColor(TEXT)
            return
        }
        super.onBackPressed()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_AUDIO && grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            loadModels()
        } else if (requestCode == REQ_AUDIO) {
            statusView.text = "需要麦克风权限才能听你说话。请到系统设置里允许。"
        } else if (requestCode == REQ_CAMERA_PERMISSION) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) startCameraActivity()
            else statusView.text = "需要相机权限才能看照片。请到系统设置里允许。"
        }
    }

    private fun loadBridgeConfig() {
        try {
            val f = File(getExternalFilesDir(null), "bridge.txt")
            var manualUrl: String? = null
            if (f.isFile) {
                val lines = f.readText().lines().map { it.trim() }.filter { it.isNotEmpty() }
                if (lines.isNotEmpty()) {
                    val candidate = lines[0].trimEnd('/')
                    if (isAllowedBridgeUrl(candidate)) { bridgeBase = candidate; bridgeManualUrl = candidate; manualUrl = candidate }
                }
                if (lines.size >= 2) bridgeToken = lines[1]
            }
            // 无手动文件：从自动状态恢复（manualIp 优先，其次最后验证成功的 RFC1918 地址；都没有保持默认 .45）
            if (manualUrl == null) {
                val st = BridgeDiscovery.FileStore(File(filesDir, "xiaoyi-bridge-state.json")).read()
                val auto = BridgeDiscovery.startupAutoUrl(st)
                if (auto.isNotEmpty()) bridgeBase = auto
                if (BridgeDiscovery.isRfc1918(st.manualIp)) bridgeManualUrl = auto
            }
            Log.i(TAG, "bridge config loaded: " + bridgeBase + (if (manualUrl != null) " (manual)" else " (auto)"))
        } catch (e: Throwable) { Log.e(TAG, "bridge config load failed", e) }
    }

    private fun isAllowedBridgeUrl(url: String): Boolean =
        url.startsWith("https://") || Regex("^http://(127\\.0\\.0\\.1|localhost)(:\\d+)?(/|$)").containsMatchIn(url)

    /** 只对“https + 局域网 IPv4 + 端口精确 17891”使用内置根证书与 SPKI 固定，允许任意 path/query（/voice/...）；手动任意 HTTPS 保持原规则。 */
    private fun isPinnedBridgeUrl(url: String): Boolean = BridgeDiscovery.isPinnedLanUrl(url)

    private fun pinnedIp(url: String): String? = try {
        val u = URL(url)
        if (isPinnedBridgeUrl(url)) u.host else null
    } catch (_: Throwable) { null }

    private fun openBridgeConnection(url: String): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        if (conn is HttpsURLConnection) {
            conn.connectTimeout = 6000; conn.readTimeout = 15000
            if (isPinnedBridgeUrl(url)) conn.sslSocketFactory = bridgeSslFactory
        }
        return conn
    }

    private fun createBridgeSslFactory(): SSLSocketFactory = BridgeDiscovery.pinnedSslFactory(bridgeCaPem)

    private fun verifyBridgePin(conn: HttpURLConnection) {
        if (conn !is HttpsURLConnection) return
        val ip = pinnedIp(conn.url.toString()) ?: return
        val cert = conn.serverCertificates.firstOrNull() ?: throw SSLPeerUnverifiedException("missing bridge certificate")
        val c = cert as? java.security.cert.X509Certificate ?: throw SSLPeerUnverifiedException("not x509")
        if (BridgeDiscovery.spkiSha256(c) != BridgeDiscovery.SPKI_PIN) throw SSLPeerUnverifiedException("bridge certificate pin mismatch")
        if (!BridgeDiscovery.certCoversIp(c, ip)) throw SSLPeerUnverifiedException("bridge certificate SAN mismatch")
        try { c.checkValidity() } catch (e: Throwable) { throw SSLPeerUnverifiedException("bridge certificate expired") }
    }

    /** 连续失败 2 次后，后台线程做约 2 秒 UDP 发现；同一次 HTTPS 连接里完成 CA/SAN/SPKI/health 校验。 */
    private fun onBridgeFailure(requestId: String? = null) {
        val n = ++failStreak
        // 当前地址（含 bridge.txt 手动地址）失败达阈值后仍启动发现；新地址须经完整 CA/SAN/SPKI/health 校验才允许替换。
        if (n < 2 || activityExiting || discoveryStop || !discovering.compareAndSet(false, true)) return
        if (System.currentTimeMillis() - lastDiscoveredAt < 5000L) { discovering.set(false); return }
        val t = Thread({
            try {
                val rid = BridgeDiscovery.randomRequestId()
                val parsed = BridgeUdp.discover(rid, BridgeDiscovery.DISCOVERY_PORT, BridgeDiscovery.DISCOVERY_TIMEOUT_MS, { activityExiting || discoveryStop || Thread.currentThread().isInterrupted })
                val packets = ArrayList<String>(); for (p in parsed) packets.add(p.raw)
                if (packets.isEmpty() || activityExiting || discoveryStop) return@Thread
                val fs = BridgeDiscovery.FileStore(File(filesDir, "xiaoyi-bridge-state.json"))
                val curIp = pinnedIp(bridgeBase)
                if (curIp != null && BridgeDiscovery.isRfc1918(curIp)) fs.write(fs.read().copy(manualIp = curIp))
                val ctl = BridgeDiscovery.Controller(store = fs, discover = { packets }, verify = { ip -> BridgeDiscovery.verifyHealthOnce(ip, bridgeCaPem, BridgeDiscovery.SPKI_PIN, BridgeDiscovery.BRIDGE_PORT, 2500).first }, consecutiveFailures = 1)
                val res = ctl.onHealthResult(false, rid)
                if (!res.switched || activityExiting || discoveryStop) return@Thread
                bridgeBase = "https://" + res.nextIp + ":" + BridgeDiscovery.BRIDGE_PORT
                updateBridgeTxt(res.nextIp)
                lastDiscoveredAt = System.currentTimeMillis(); failStreak = 0; Log.i(TAG, "bridge auto switched to " + bridgeBase)
                val switchedTo = res.nextIp + ":" + BridgeDiscovery.BRIDGE_PORT; ui.post { if (!activityExiting) { statusView.setTextColor(TEXT); statusView.text = "原地址不可用，已自动验证并切换到 $switchedTo" } }
            } catch (_: Throwable) {
            } finally {
                discovering.set(false)
            }
        }, "xiaoyi-bridge-discover")
        t.isDaemon = true; synchronized(discoverLock) { discoveryThread = t }
        try { t.start() } catch (e: Throwable) { discovering.set(false) }
    }

    /** 自动切换到已验证新地址后：bridge.txt 第一行改新 URL，其余行（token）原样保留；先备份再替换。 */
    private fun updateBridgeTxt(ip: String) {
        try {
            val f = File(getExternalFilesDir(null), "bridge.txt")
            if (!f.isFile) return
            val lines = f.readText().lines().toMutableList()
            if (lines.isEmpty()) return
            val url = "https://" + ip + ":" + BridgeDiscovery.BRIDGE_PORT
            lines[0] = url; File(f.parentFile, "bridge.txt.bak").writeText(f.readText())
            val tmp = File(f.parentFile, "bridge.txt.tmp"); tmp.writeText(lines.joinToString("\n"))
            if (f.exists()) f.delete(); if (!tmp.renameTo(f)) File(f.parentFile, "bridge.txt.bak").copyTo(f, true)
            tmp.delete(); bridgeBase = url; bridgeManualUrl = url
        } catch (_: Throwable) {}
    }

    /** 应用回到前台时只对当前固定地址做一次轻量健康探测；地址切换只能来自完整验证后的发现结果。 */
    private fun probeBridgeAsync() {
        val current = bridgeBase
        if (!isPinnedBridgeUrl(current) || activityExiting) return
        val now = System.currentTimeMillis(); if (now - lastProbeMs < 8000L) return
        lastProbeMs = now
        Thread({
            try {
                val ip = pinnedIp(current) ?: return@Thread
                val (ok, why) = BridgeDiscovery.verifyHealthOnce(ip, bridgeCaPem, BridgeDiscovery.SPKI_PIN, BridgeDiscovery.BRIDGE_PORT, 1200)
                if (ok) {
                    failStreak = 0
                    if (!activityExiting) try {
                        val fs2 = BridgeDiscovery.FileStore(File(filesDir, "xiaoyi-bridge-state.json"))
                        fs2.write(fs2.read().copy(savedIp = ip, lastVerifiedIp = ip, consecutiveFailures = 0))
                    } catch (_: Throwable) {}
                } else {
                    Log.w(TAG, "bridge health probe failed: " + why)
                    onBridgeFailure()
                }
            } catch (_: Throwable) {}
        }, "xiaoyi-bridge-probe").start()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun rounded(color: Int, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(color)
            cornerRadius = dp(radiusDp).toFloat()
        }
    }

    private fun roundedStroke(color: Int, strokeColor: Int, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(color)
            setStroke(dp(1), strokeColor)
            cornerRadius = dp(radiusDp).toFloat()
        }
    }

    private fun addChild(root: LinearLayout, view: View, topDp: Int, bottomDp: Int) {
        val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        lp.topMargin = dp(topDp)
        lp.bottomMargin = dp(bottomDp)
        root.addView(view, lp)
    }

    private fun buildUi(): View {
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(INK)
        root.setPadding(dp(20), dp(20), dp(20), dp(20))
        root.gravity = Gravity.CENTER_HORIZONTAL

        val modeRow = LinearLayout(this)
        modeRow.orientation = LinearLayout.HORIZONTAL
        modeRow.gravity = Gravity.CENTER_VERTICAL

        val aiModeButton = Button(this)
        aiModeButton.text = "AI 语音助手"
        aiModeButton.textSize = 15f
        aiModeButton.isAllCaps = false
        aiModeButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        aiModeButton.setTextColor(INK)
        XiaoyiUi.applyRaised(aiModeButton, XiaoyiUi.Mint, 12, 4)
        modeRow.addView(aiModeButton, LinearLayout.LayoutParams(0, dp(40), 1f))

        val usbModeButton = Button(this)
        usbModeButton.text = "USB 音响"
        usbModeButton.textSize = 15f
        usbModeButton.isAllCaps = false
        usbModeButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        usbModeButton.setTextColor(GREEN)
        XiaoyiUi.applyRaised(usbModeButton, XiaoyiUi.Inactive, 12, 3)
        val usbLp = LinearLayout.LayoutParams(0, dp(40), 1f)
        usbLp.leftMargin = dp(6)
        modeRow.addView(usbModeButton, usbLp)
        usbModeButton.setOnClickListener { openUsbAudioMode() }
        addChild(root, modeRow, 0, 12)

        val title = TextView(this)
        title.text = "AI语音助手"
        title.textSize = 32f
        title.setTextColor(GREEN)
        title.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        title.gravity = Gravity.CENTER_HORIZONTAL
        addChild(root, title, 0, 2)

        subtitleView = TextView(this)
        subtitleView.text = "AI的眼睛、耳朵、嘴巴都在这儿"
        subtitleView.textSize = 13f
        subtitleView.setTextColor(MUTED)
        subtitleView.gravity = Gravity.CENTER_HORIZONTAL
        addChild(root, subtitleView, 0, 12)

        modeButton = Button(this)
        modeButton.textSize = 14f
        modeButton.isAllCaps = false
        modeButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        modeButton.setPadding(dp(14), 0, dp(14), 0)
        modeButton.setOnClickListener { onModeClick() }
        val mlp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(48))
        mlp.topMargin = dp(4)
        root.addView(modeButton, mlp)
        modeButton.visibility = View.GONE
        renderModeButton()

        statusView = TextView(this)
        statusView.text = "准备启动…"
        statusView.textSize = 15f
        statusView.setTextColor(TEXT)
        statusView.gravity = Gravity.CENTER_HORIZONTAL
        addChild(root, statusView, 12, 16)

        chatScrollView = ScrollView(this)
        chatScrollView.isFillViewport = true
        chatScrollView.setBackgroundColor(INK)
        chatScrollView.overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
        chatScrollView.isVerticalScrollBarEnabled = true
        chatScrollView.isScrollbarFadingEnabled = false
        chatScrollView.scrollBarSize = dp(6)
        chatScrollView.setVerticalScrollbarThumbDrawable(rounded(Color.rgb(104, 236, 196), 3))
        chatScrollView.setOnScrollChangeListener { _, _, scrollY, _, _ ->
            val contentH = chatScrollView.getChildAt(0)?.height ?: 0
            val maxScroll = maxOf(0, contentH - chatScrollView.height)
            chatFollowBottom = scrollY >= maxScroll - dp(8)
        }
        val chatContent = LinearLayout(this)
        chatContent.orientation = LinearLayout.VERTICAL
        chatContent.gravity = Gravity.CENTER_HORIZONTAL
        chatScrollView.addView(chatContent, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val chatScrollLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        root.addView(chatScrollView, chatScrollLp)


        transcriptView = EditText(this)
        transcriptView.hint = "说的话显示在这里，可修改…"
        transcriptView.textSize = 18f
        transcriptView.setTextColor(TEXT)
        transcriptView.setHintTextColor(MUTED)
        transcriptView.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        transcriptView.minLines = 1
        transcriptView.maxLines = Integer.MAX_VALUE
        transcriptView.gravity = Gravity.TOP or Gravity.START
        transcriptView.setPadding(dp(16), dp(14), dp(16), dp(14))
        transcriptView.background = roundedStroke(SURFACE, BORDER, 16)
        transcriptView.imeOptions = EditorInfo.IME_ACTION_SEND
        transcriptView.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND) { sendDraftText(); true } else false
        }
        transcriptView.setOnFocusChangeListener { _, hasFocus ->
            if (hasFocus && !dictationMode && state == "recording" && streamVoiceActive) {
                freezeStreamingToEditableDraft()
            }
        }
        transcriptView.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                if (state == "ready" && !dictationMode) {
                    val raw = s?.toString() ?: ""
                    if (liveSyncActive) {
                        sentTranscriptBaseline = raw
                        if (!suppressLiveWatcher) {
                            statusView.setTextColor(TEXT)
                            statusView.text = "已改动，正在同步到电脑…"
                            queueLiveSync(raw, final = false)
                        }
                    } else if (raw.isEmpty()) sentTranscriptBaseline = ""
                    updateChatInputControls()
                    // Manual typing/pasting grows a draft: follow the cursor.
                    followChatBottomIfNeeded()
                } else {
                    sentTranscriptBaseline = textInTranscriptForSend()
                    if (dictationMode) {
                        // Dictation appends VAD segments: keep the newest words visible.
                        followChatBottomIfNeeded()
                    } else if (state == "recording" && !dictationMode) {
                        // Streaming chat: keep the newest partial visible.
                        followChatBottomIfNeeded()
                    } else if (state == "recognizing" || state == "thinking") {
                        // A sent chat transcript must stay readable while the reply grows.
                        // Do NOT jump to the reply bottom; user can scroll down for the reply.
                        showTranscriptFromTop()
                    }
                }
            }
        })
        addChild(chatContent, transcriptView, 0, 10)

        replyView = TextView(this)
        replyView.text = "AI：…"
        replyView.textSize = 18f
        replyView.setTextColor(TEXT)
        replyView.setPadding(dp(16), dp(14), dp(16), dp(14))
        replyView.background = rounded(SURFACE, 16)
        addChild(chatContent, replyView, 0, 22)

        mainRowView = LinearLayout(this)
        mainRowView.orientation = LinearLayout.HORIZONTAL
        mainRowView.gravity = Gravity.CENTER_VERTICAL

        mainButton = Button(this)
        mainButton.textSize = 21f
        mainButton.isAllCaps = false
        mainButton.setTextColor(INK)
        mainButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Mint, 28, 6)
        mainButton.setOnClickListener { onMainClick() }

        clearButton = Button(this)
        clearButton.text = "清除"
        clearButton.textSize = 17f
        clearButton.isAllCaps = false
        clearButton.setTextColor(Color.rgb(255, 217, 222))
        clearButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        XiaoyiUi.applyRaised(clearButton, XiaoyiUi.Red, 24, 4)
        clearButton.setOnClickListener { onClearClick() }
        clearButton.visibility = View.GONE
        val clearLp = LinearLayout.LayoutParams(dp(96), LinearLayout.LayoutParams.MATCH_PARENT)
        clearLp.rightMargin = dp(8)
        mainRowView.addView(clearButton, clearLp)
        mainRowView.addView(mainButton, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f))

        val blp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(78))
        blp.topMargin = dp(4)
        root.addView(mainRowView, blp)

        cameraButton = Button(this)
        cameraButton.text = "拍照给AI"
        cameraButton.textSize = 15f
        cameraButton.isAllCaps = false
        cameraButton.setTextColor(GREEN)
        XiaoyiUi.applyRaised(cameraButton, XiaoyiUi.Dark, 22, 3)
        cameraButton.setOnClickListener { if (pendingFileUri != null) pickFileForXiaoyi() else onCameraClick() }

        fileButton = Button(this)
        fileButton.text = "选文件发给AI"
        fileButton.textSize = 14f
        fileButton.isAllCaps = false
        fileButton.setTextColor(GREEN)
        XiaoyiUi.applyRaised(fileButton, XiaoyiUi.Dark, 22, 3)
        fileButton.setOnClickListener {
            when {
                pendingPhoto != null -> sendPendingPhoto()
                pendingFileUri != null -> sendPendingFile()
                else -> pickFileForXiaoyi()
            }
        }

        liveButton = Button(this)
        liveButton.text = "实时听写"
        liveButton.textSize = 15f
        liveButton.isAllCaps = false
        liveButton.setTextColor(WARM)
        XiaoyiUi.applyRaised(liveButton, XiaoyiUi.WarmDark, 22, 3)
        liveButton.setOnClickListener {
            when {
                pendingPhoto != null -> cancelPendingPhoto()
                pendingFileUri != null -> cancelPendingFile()
                else -> startExplicitLiveDictation()
            }
        }

        attachRow = LinearLayout(this)
        attachRow.orientation = LinearLayout.HORIZONTAL
        attachRow.gravity = Gravity.CENTER_VERTICAL
        attachRow.addView(cameraButton, LinearLayout.LayoutParams(0, dp(56), 1f))
        val fileLp = LinearLayout.LayoutParams(0, dp(56), 1f)
        fileLp.leftMargin = dp(10)
        attachRow.addView(fileButton, fileLp)
        val liveLp = LinearLayout.LayoutParams(0, dp(56), 1f)
        liveLp.leftMargin = dp(10)
        attachRow.addView(liveButton, liveLp)
        val attachLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        attachLp.topMargin = dp(12)
        root.addView(attachRow, attachLp)
        attachRow.visibility = View.GONE

        detailView = TextView(this)
        detailView.text = "语音识别在本机完成。\n点发送会把文字写进电脑当前光标处。"
        detailView.textSize = 12f
        detailView.setTextColor(MUTED)
        detailView.gravity = Gravity.CENTER_HORIZONTAL
        detailView.setLineSpacing(0f, 1.25f)
        addChild(root, detailView, 20, 0)

        root.viewTreeObserver.addOnGlobalLayoutListener {
            if (::transcriptView.isInitialized && root.height > 0) {
                val fullH = resources.displayMetrics.heightPixels
                val nowIme = root.height < (fullH * 0.82f).toInt()
                if (nowIme != imeVisible) {
                    imeVisible = nowIme
                    applyModeVisibility()
                    updateChatInputControls()
                }
            }
        }

        applyModeVisibility()

        setState("loading")
        return root
    }

    private fun pendingAttachmentKind(): String = when {
        pendingPhoto != null -> "照片"
        pendingFileUri != null -> "文件"
        else -> ""
    }

    private fun setState(s: String) {
        state = s
        statusView.setTextColor(TEXT)
        if (s == "ready") draftSending = false
        when (s) {
            "loading" -> {
                statusView.text = "正在加载本地语音模型…"
                mainButton.text = "正在准备…"
                mainButton.isEnabled = false
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Off, 28, 2)
                mainButton.setTextColor(OFF_TEXT)
            }
            "ready" -> {
                mainButton.text = when {
                    dictationMode -> "开始听写"
                    liveSyncActive -> "继续听写"
                    else -> "点一下，开始说话"
                }
                mainButton.isEnabled = true
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Mint, 28, 6)
                mainButton.setTextColor(INK)
            }
            "probing" -> {
                mainButton.text = "正在确认电脑光标框…"
                mainButton.isEnabled = false
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Off, 28, 2)
                mainButton.setTextColor(OFF_TEXT)
            }
            "listening" -> {
                statusView.text = "我在听，你直接说。"
                mainButton.text = "暂停聆听"
                mainButton.isEnabled = true
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Warm, 28, 6)
                mainButton.setTextColor(INK)
            }
            "recording" -> {
                val kind = pendingAttachmentKind()
                statusView.text = if (streamVoiceLive) {
                    "实时听写中 · 边说边写，不自动发送。勿在电脑里移动光标，点“停止听写”结束。"
                } else if (kind.isNotEmpty()) {
                    "正在听" + kind + "要求，说完先停下来让你检查。"
                } else {
                    "正在听…说完点“说完，发送”直接发出；想改就点文字。"
                }
                mainButton.text = if (streamVoiceLive) "停止听写" else if (kind.isNotEmpty()) "说完了" else "说完，发送"
                mainButton.isEnabled = true
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Warm, 28, 6)
                mainButton.setTextColor(INK)
            }
            "recognizing" -> {
                mainButton.text = if (streamVoiceLive) "正在完成听写…" else "正在识别…"
                mainButton.isEnabled = false
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Off, 28, 2)
                mainButton.setTextColor(OFF_TEXT)
            }
            "dictating" -> {
                mainButton.text = "● 正在听写 · 点此结束"
                mainButton.isEnabled = true
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Warm, 28, 6)
                mainButton.setTextColor(INK)
            }
            "sending" -> {
                mainButton.text = "正在写入电脑…"
                mainButton.isEnabled = false
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Off, 28, 2)
                mainButton.setTextColor(OFF_TEXT)
            }
            "thinking" -> {
                mainButton.text = "AI正在想…"
                mainButton.isEnabled = false
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Off, 28, 2)
                mainButton.setTextColor(OFF_TEXT)
            }
            "speaking" -> {
                mainButton.text = "停止朗读（点此打断）"
                mainButton.isEnabled = true
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Warm, 28, 6)
                mainButton.setTextColor(INK)
            }
            "error" -> {
                mainButton.text = "重新加载模型"
                mainButton.isEnabled = true
                XiaoyiUi.applyRaised(mainButton, XiaoyiUi.Warm, 28, 6)
                mainButton.setTextColor(INK)
            }
        }
        cameraButton.isEnabled = s == "ready" && !liveSyncActive
        cameraButton.alpha = if (s == "ready" && !liveSyncActive) 1f else 0.4f
        if (::modeButton.isInitialized) {
            val canSwitch = s == "ready" || s == "dictating" || liveSyncActive
            modeButton.isEnabled = canSwitch
            modeButton.alpha = if (canSwitch) 1f else 0.45f
        }
        updateChatInputControls()
    }

    private fun renderModeButton() {
        if (liveSyncActive) {
            modeButton.text = "← 返回 AI 助手"
            modeButton.setTextColor(GREEN)
        } else if (dictationMode) {
            modeButton.text = "● 去向：听写电脑 ›"
            modeButton.setTextColor(GREEN)
        } else {
            modeButton.text = "去向：AI聊天 ›"
            modeButton.setTextColor(MUTED)
        }
        XiaoyiUi.applyRaised(modeButton, XiaoyiUi.Dark, 24, 3)
    }

    private fun applyModeVisibility() {
        // The reply card is shown only when a supported chat reply is actually being awaited/received.
        if (::modeButton.isInitialized) {
            renderModeButton()
            modeButton.visibility = if (liveSyncActive) View.VISIBLE else View.GONE
        }
        if (::replyView.isInitialized) replyView.visibility = if (replyVisible && !dictationMode && !liveSyncActive) View.VISIBLE else View.GONE
        if (::attachRow.isInitialized) attachRow.visibility = if (state == "ready" && !dictationMode && !liveSyncActive) View.VISIBLE else View.GONE
        val chromeVisible = if (imeVisible) View.GONE else View.VISIBLE
        subtitleView.visibility = chromeVisible
        detailView.visibility = chromeVisible
    }

    private fun showTranscriptFromTop() {
        if (!::chatScrollView.isInitialized) return
        chatScrollView.post { if (!dictationMode) chatScrollView.scrollTo(0, 0) }
    }

    private fun followChatBottomIfNeeded() {
        if (!::chatScrollView.isInitialized || !chatFollowBottom) return
        chatScrollView.post {
            if (!chatFollowBottom) return@post
            if (state == "dictating") {
                try { transcriptView.setSelection(transcriptView.text.length) } catch (e: Throwable) {}
            }
            val contentH = chatScrollView.getChildAt(0)?.height ?: 0
            chatScrollView.scrollTo(0, maxOf(0, contentH - chatScrollView.height))
            try {
                val tl = transcriptView.layout
                if (tl != null) {
                    val innerMax = maxOf(0, tl.height - transcriptView.height + transcriptView.compoundPaddingBottom)
                    if (innerMax > 0) transcriptView.scrollTo(0, innerMax)
                }
            } catch (e: Throwable) {}
        }
    }

    private fun updateMainRowHeight() {
        if (!::mainRowView.isInitialized) return
        val target = dp(if (dictationMode) 118 else 78)
        val lp = mainRowView.layoutParams
        if (lp is LinearLayout.LayoutParams && lp.height != target) {
            lp.height = target
            mainRowView.layoutParams = lp
            mainRowView.requestLayout()
        }
    }

    private fun updateChatInputControls() {
        if (!::transcriptView.isInitialized) return
        updateMainRowHeight()
        val ready = state == "ready" && !dictationMode
        val streamingEditable = state == "recording" && !dictationMode && streamVoiceActive
        val canEditTranscript = ready || streamingEditable
        transcriptView.isEnabled = canEditTranscript
        transcriptView.isFocusable = canEditTranscript
        transcriptView.isFocusableInTouchMode = canEditTranscript
        transcriptView.isCursorVisible = canEditTranscript
        val hasPhoto = pendingPhoto != null
        val hasFile = pendingFileUri != null
        val hasAttachment = hasPhoto || hasFile
        val attachEnabled = state == "ready" && !dictationMode && !liveSyncActive && !filePickerActive
        fileButton.isEnabled = attachEnabled
        fileButton.alpha = if (fileButton.isEnabled) 1f else 0.4f
        if (::liveButton.isInitialized) {
            liveButton.isEnabled = attachEnabled
            liveButton.alpha = if (liveButton.isEnabled) 1f else 0.4f
            liveButton.text = when {
                hasPhoto -> "取消照片"
                hasFile -> "取消文件"
                else -> "实时听写"
            }
        }
        if (::cameraButton.isInitialized) {
            cameraButton.isEnabled = attachEnabled
            cameraButton.alpha = if (attachEnabled) 1f else 0.4f
            cameraButton.text = when {
                hasPhoto -> "重拍"
                hasFile -> "重新选文件"
                else -> "拍照给AI"
            }
        }
        fileButton.text = if (hasAttachment) "直接发送" else "选文件发给AI"
        transcriptView.hint = when {
            liveSyncActive -> "实时听写的文字会显示在这里，可修改…"
            hasFile -> "文件已选好，说或输入你想查什么…"
            hasPhoto -> "照片已拍好，说或输入你想查什么…"
            else -> "说的话显示在这里，可修改…"
        }
        if (::attachRow.isInitialized) attachRow.visibility = if (ready && !liveSyncActive) View.VISIBLE else View.GONE
        val hasDraft = hasUnsentTranscript()
        val showClear = !liveSyncActive && !dictationMode && (state == "recording" || (state == "ready" && hasDraft))
        if (::clearButton.isInitialized) {
            clearButton.visibility = if (showClear) View.VISIBLE else View.GONE
            clearButton.isEnabled = showClear
        }
        if (state == "ready") {
            mainButton.text = when {
                dictationMode -> "开始听写"
                liveSyncActive -> "继续听写"
                hasDraft -> if (hasAttachment) "发送" + (if (hasPhoto) "照片" else "文件") + " + 说明" else "发送"
                else -> when {
                    hasPhoto -> "点一下，说照片要求"
                    hasFile -> "点一下，说文件要求"
                    else -> "点一下，开始说话"
                }
            }
        }
        if (::modeButton.isInitialized) {
            renderModeButton()
            modeButton.visibility = if (liveSyncActive) View.VISIBLE else View.GONE
            val canSwitch = state == "ready" || state == "dictating" || liveSyncActive
            modeButton.isEnabled = canSwitch
            modeButton.alpha = if (canSwitch) 1f else 0.45f
        }
    }

    private fun onModeClick() {
        if (liveSyncActive) {
            abortLiveSync("已返回 AI 语音助手 · 点一下开始说话")
            statusView.setTextColor(TEXT)
            return
        }
        if (state == "dictating") stopDictationStream(false)
        if (state != "ready") {
            statusView.text = "等这一句处理完再切换。"
            return
        }
        val toDictation = !dictationMode
        if (toDictation) {
            // Preserve the chat conversation and its draft state while dictation uses the text widgets.
            chatSavedTranscript = transcriptView.text.toString()
            chatSavedReply = replyView.text.toString()
            chatSavedBaseline = sentTranscriptBaseline
            chatSavedScrollY = chatScrollView.scrollY
            chatSavedPendingUtterance = pendingUtterance
            chatSavedFollowBottom = chatFollowBottom
            pendingUtterance = ""
        }
        dictationMode = toDictation
        if (dictationMode) {
            try { (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(transcriptView.windowToken, 0) } catch (e: Throwable) {}
            try { transcriptView.clearFocus() } catch (e: Throwable) {}
        }
        renderModeButton()
        applyModeVisibility()
        updateChatInputControls()
        statusView.setTextColor(TEXT)
        mainButton.text = if (dictationMode) "开始听写" else "点一下，开始说话"
        if (dictationMode) {
            statusView.text = "先点好电脑输入框，再点下面“开始听写”。"
            transcriptView.setText("听写：…")
            chatScrollView.scrollTo(0, 0)
            chatFollowBottom = true
        } else {
            statusView.text = "已回AI聊天：按下面大按钮跟我说话。"
            replyView.text = chatSavedReply
            chatFollowBottom = chatSavedFollowBottom
            transcriptView.setText(chatSavedTranscript)
            sentTranscriptBaseline = chatSavedBaseline
            pendingUtterance = chatSavedPendingUtterance
            updateChatInputControls()
            val savedY = chatSavedScrollY
            chatScrollView.post { chatScrollView.scrollTo(0, savedY) }
        }
    }

    private fun modelRoot(): File {
        val ext = getExternalFilesDir(null)
        return File(ext ?: filesDir, "models")
    }

    private fun onMainClick() {
        when (state) {
            "speaking" -> stopSpeaking()
            "ready" -> when {
                dictationMode -> startDictationStream()
                liveSyncActive -> resumeLiveDictation()
                hasUnsentTranscript() -> sendDraftText()
                else -> startChatVoice()
            }
            "recording" -> if (streamVoiceActive) finishStreamingToReview(autoSend = !streamVoiceLive) else stopAndRecognize(autoSend = true)
            "dictating" -> stopDictationStream(true)
            "error" -> loadModels()
        }
    }

    private fun openUsbAudioMode() {
        try {
            returningFromUsb = true
            liveProbeGen += 1
            endLiveSyncSession(true)
            replyPollGen += 1
            ttsSpeakGen += 1
            ttsActiveUtterance = ""
            try { systemTts?.stop() } catch (e: Throwable) {}
            if (streamVoiceActive || streamVoiceStream != null) {
                streamVoiceActive = false
                streamVoiceGen += 1
                try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
            }
            if (state == "dictating") {
                try { stopDictationStream(false) } catch (e: Throwable) {}
            }
            recordingActive = false
            try { audioRecord?.stop() } catch (e: Throwable) {}
            dictationActive = false
            try { dictationAudio?.stop() } catch (e: Throwable) {}
            setState("ready")
            statusView.text = "正在切换到 USB 音响模式…"
            updateChatInputControls()
        } catch (e: Throwable) {
            Log.w(TAG, "stop ai audio before usb mode failed: " + (e.message ?: e.javaClass.simpleName))
        }
        ui.postDelayed({
            try {
                startActivity(Intent(this, UsbAudioBridgeActivity::class.java))
            } catch (e: Throwable) {
                returningFromUsb = false
                statusView.text = "打不开 USB 音响模式：" + (e.message ?: e.javaClass.simpleName)
            }
        }, 280)
    }

    override fun onResume() {
        super.onResume()
        if (returningFromUsb) {
            returningFromUsb = false
            if (state != "ready") setState("ready")
            statusView.setTextColor(TEXT)
            statusView.text = when {
                pendingPhoto != null -> "照片已拍好 · 请说或输入你想让小逸看什么，再点发送"
                pendingFileUri != null -> "文件已选好 · 请说或输入你想让小逸看什么，再点发送"
                else -> "已返回 AI 语音助手 · 点一下开始说话"
            }
            updateChatInputControls()
        }
        probeBridgeAsync()
    }

    private fun rotateJpeg(data: ByteArray, degrees: Int): ByteArray {
        if (degrees % 360 == 0) return data
        return try {
            val src = BitmapFactory.decodeByteArray(data, 0, data.size) ?: return data
            val m = Matrix()
            m.postRotate(degrees.toFloat())
            val rotated = Bitmap.createBitmap(src, 0, 0, src.width, src.height, m, true)
            val out = ByteArrayOutputStream()
            rotated.compress(Bitmap.CompressFormat.JPEG, 85, out)
            if (rotated !== src) src.recycle()
            rotated.recycle()
            Log.i(TAG, "photo rotated " + degrees + " degrees")
            out.toByteArray()
        } catch (e: Throwable) {
            Log.e(TAG, "rotate photo failed", e)
            data
        }
    }

    private fun onCameraClick() {
        if (state != "ready" || liveSyncActive) return
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA_PERMISSION)
            return
        }
        startCameraActivity()
    }

    private fun startCameraActivity() {
        try { startActivityForResult(Intent(this, CameraActivity::class.java), REQ_CAMERA_ACTIVITY) }
        catch (e: Throwable) { statusView.text = "打不开相机：" + (e.message ?: e.javaClass.simpleName) }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE_PICK) {
            filePickerActive = false
            updateChatInputControls()
            val uri = data?.data
            if (resultCode != RESULT_OK || uri == null) {
                if (state == "ready" && !dictationMode) {
                    statusView.setTextColor(TEXT)
                    statusView.text = if (pendingFileUri != null) "继续用刚才选好的文件，还没发送" else "已取消选文件，没有发送。"
                }
                return
            }
            stageFile(uri)
            return
        }
        if (requestCode == REQ_CAMERA_ACTIVITY) {
            if (resultCode != RESULT_OK || data == null) {
                if (state == "ready" && !dictationMode) {
                    statusView.setTextColor(TEXT)
                    statusView.text = if (pendingPhoto != null) "继续用刚拍好的照片，还没发送" else "拍照取消了"
                }
                return
            }
            val path = data.getStringExtra(CameraActivity.EXTRA_PATH) ?: return
            val face = data.getStringExtra(CameraActivity.EXTRA_FACING) ?: "back"
            val bytes = try { File(path).readBytes() } catch (e: Throwable) {
                Log.e(TAG, "read camera photo failed", e)
                statusView.setTextColor(WARM)
                statusView.text = "照片读不出来。"
                return
            }
            val degrees = data.getIntExtra(CameraActivity.EXTRA_ORIENTATION, if (face == "front") 270 else 90)
            val upright = rotateJpeg(bytes, degrees)
            stagePhoto(upright, face)
        }
    }

    private fun stagePhoto(jpeg: ByteArray, facing: String) {
        val keepDraft = hasUnsentTranscript()
        pendingPhoto = jpeg
        pendingPhotoFacing = facing
        pendingFileUri = null
        pendingFileName = ""
        if (!keepDraft) {
            suppressLiveWatcher = true
            try { transcriptView.setText("") } finally { suppressLiveWatcher = false }
            sentTranscriptBaseline = ""
        }
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        setState("ready")
        statusView.setTextColor(TEXT)
        statusView.text = if (keepDraft && textInTranscriptForSend().isNotEmpty())
            "照片已拍好 · 可修改说明，改好点“发送照片 + 说明”"
        else
            "照片已拍好 · 请说或输入你想让小逸看什么，再点发送"
        applyModeVisibility()
        updateChatInputControls()
    }

    private fun cancelPendingPhoto() {
        if (state != "ready" || pendingPhoto == null) return
        pendingPhoto = null
        pendingPhotoFacing = "back"
        statusView.setTextColor(TEXT)
        statusView.text = if (hasUnsentTranscript()) "已取消照片，文字还在，可继续改或发送" else "已取消这张照片，没有发送"
        updateChatInputControls()
    }

    private fun stageFile(uri: Uri) {
        val meta = fileMeta(uri)
        val name = meta.first
        val size = meta.second
        if (size > MAX_FILE_BYTES) {
            statusView.setTextColor(WARM)
            statusView.text = "文件太大（最大60MB），没有选入。"
            return
        }
        if (size == 0L) {
            statusView.setTextColor(WARM)
            statusView.text = "这个文件是空的，没有选入。"
            return
        }
        val keepDraft = hasUnsentTranscript()
        pendingFileUri = uri
        pendingFileName = name
        pendingPhoto = null
        pendingPhotoFacing = "back"
        if (!keepDraft) {
            suppressLiveWatcher = true
            try { transcriptView.setText("") } finally { suppressLiveWatcher = false }
            sentTranscriptBaseline = ""
        }
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        setState("ready")
        statusView.setTextColor(TEXT)
        statusView.text = if (keepDraft && textInTranscriptForSend().isNotEmpty())
            "文件已选好 · 可修改说明，改好点“发送文件 + 说明”"
        else
            "文件已选好 · 请说或输入你想让小逸看什么，再点发送"
        applyModeVisibility()
        updateChatInputControls()
    }

    private fun cancelPendingFile() {
        if (state != "ready" || pendingFileUri == null) return
        pendingFileUri = null
        pendingFileName = ""
        statusView.setTextColor(TEXT)
        statusView.text = if (hasUnsentTranscript()) "已取消文件，文字还在，可继续改或发送" else "已取消这个文件，没有发送"
        updateChatInputControls()
    }


    private fun pickFileForXiaoyi() {
        if (state != "ready" || dictationMode || liveSyncActive || filePickerActive) return
        filePickerActive = true
        updateChatInputControls()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
        }
        try { startActivityForResult(intent, REQ_FILE_PICK) }
        catch (e: Throwable) {
            filePickerActive = false
            updateChatInputControls()
            statusView.setTextColor(WARM)
            statusView.text = "打不开文件选择器：" + (e.message ?: e.javaClass.simpleName)
        }
    }

    private fun fileMeta(uri: Uri): Pair<String, Long> {
        var name = "file.bin"
        var size = -1L
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni) ?: name
                    val si = c.getColumnIndex(OpenableColumns.SIZE)
                    if (si >= 0 && !c.isNull(si)) {
                        val declared = c.getLong(si)
                        if (declared >= 0L) size = declared
                    }
                }
            }
        } catch (e: Throwable) { Log.w(TAG, "query file meta failed " + e.javaClass.simpleName) }
        if (name.isBlank()) name = "file.bin"
        return Pair(name.take(120), size)
    }

    private fun sendPendingFile() {
        if (state != "ready" || dictationMode || liveSyncActive || draftSending) return
        val uri = pendingFileUri ?: return
        val name = pendingFileName.ifBlank { "file.bin" }
        val rawPrompt = textInTranscriptForSend().ifBlank { DEFAULT_FILE_PROMPT }
        val filePrompt = rawPrompt.replace(Regex("[\\r\\n\\t]+"), " ").trim().take(500).ifBlank { DEFAULT_FILE_PROMPT }
        draftSending = true
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        setState("thinking")
        statusView.setTextColor(TEXT)
        statusView.text = "正在发送文件给AI…"
        suppressLiveWatcher = true
        try { transcriptView.setText("你：[文件] " + name + " " + filePrompt) } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        applyModeVisibility()
        updateChatInputControls()
        val requestId = UUID.randomUUID().toString()
        Thread {
            try {
                val reply = httpPostFile(uri, name, requestId, filePrompt)
                val obj = try { JSONObject(reply.body) } catch (e: Throwable) { JSONObject() }
                if (reply.code !in 200..299) {
                    val err = obj.optString("error").ifBlank { "HTTP " + reply.code }
                    Log.w(TAG, "file upload rejected requestId=" + requestId + " status=" + reply.code)
                    if (!activityExiting) ui.post { restorePendingFileFailure("文件发送失败：" + err, filePrompt) }
                    return@Thread
                }
                if (obj.optString("state") != "pending") {
                    Log.w(TAG, "file upload unexpected reply requestId=" + requestId)
                    if (!activityExiting) ui.post { restorePendingFileFailure("文件发送失败：电脑端没有接住。", filePrompt) }
                    return@Thread
                }
                if (activityExiting) return@Thread
                ui.post {
                    if (pendingFileUri === uri) { pendingFileUri = null; pendingFileName = "" }
                    draftSending = false
                    sentTranscriptBaseline = textInTranscriptForSend()
                    replyVisible = true
                    replyView.text = "AI：正在回复…"
                    statusView.setTextColor(TEXT)
                    statusView.text = "文件已送达，AI正在看…"
                    applyModeVisibility()
                    updateChatInputControls()
                    startReplyPoll(requestId, "AI")
                }
            } catch (e: Throwable) {
                Log.e(TAG, "send file failed", e)
                if (!activityExiting) ui.post {
                    val em = e.message ?: ""
                    val msg = if (em.startsWith("文件太大")) em else "文件发送失败：" + (if (em.isNotBlank()) em else e.javaClass.simpleName)
                    restorePendingFileFailure(msg, filePrompt)
                }
            }
        }.start()
    }

    private fun restorePendingFileFailure(message: String, prompt: String) {
        if (activityExiting || state != "thinking") return
        draftSending = false
        setState("ready")
        statusView.setTextColor(WARM)
        statusView.text = message
        suppressLiveWatcher = true
        try { transcriptView.setText("你：" + prompt) } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        updateChatInputControls()
    }

    private fun httpPostFile(uri: Uri, name: String, requestId: String, prompt: String): DictationReply {
        val url = bridgeBase + "/voice/file?requestId=" + URLEncoder.encode(requestId, "UTF-8") + "&filename=" + URLEncoder.encode(name, "UTF-8") + "&prompt=" + URLEncoder.encode(prompt, "UTF-8")
        val conn = openBridgeConnection(url)
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 4000
            conn.readTimeout = 60000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/octet-stream")
            if (bridgeToken.isNotEmpty()) conn.setRequestProperty("X-Xiaoyi-Token", bridgeToken)
            conn.setChunkedStreamingMode(64 * 1024)
            val input = contentResolver.openInputStream(uri) ?: throw IllegalStateException("选中的文件打开失败。")
            var total = 0L
            input.use { src ->
                conn.outputStream.use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = src.read(buf)
                        if (n < 0) break
                        if (n == 0) continue
                        total += n
                        if (total > MAX_FILE_BYTES) throw IllegalStateException("文件太大（最大60MB），没有发送。")
                        out.write(buf, 0, n)
                    }
                }
            }
            val code = conn.responseCode
            verifyBridgePin(conn)
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = try { stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "" } catch (e: Throwable) { "" }
            return DictationReply(code, raw)
        } catch (e: Throwable) {
            onBridgeFailure()
            throw e
        } finally { conn.disconnect() }
    }

    private fun hasUnsentTranscript(): Boolean {
        val cur = textInTranscriptForSend()
        return cur.isNotBlank() && cur != sentTranscriptBaseline
    }

    private fun textInTranscriptForSend(): String {
        var text = transcriptView.text.toString().trim()
        for (prefix in listOf("你（整理）：", "你（原话）：", "你：")) {
            if (text.startsWith(prefix)) { text = text.substring(prefix.length).trim(); break }
        }
        return text
    }

    private fun onClearClick() {
        if (dictationMode) return
        if (liveSyncActive) {
            if (state == "recording" && streamVoiceLive) {
                cancelLiveStreamingAndClear()
            } else if (state == "ready") {
                clearLiveTranscript()
            }
            return
        }
        if (state == "recording") {
            if (streamVoiceActive || streamVoiceStream != null) cancelStreamingAndClear() else cancelRecordingAndClear()
        } else if (state == "ready") clearDraft()
    }

    private fun cancelRecordingAndClear() {
        if (state != "recording") return
        recordingActive = false
        try { audioRecord?.stop() } catch (e: Throwable) {}
        try { recordThread?.join(600) } catch (e: InterruptedException) {}
        try { audioRecord?.release() } catch (e: Throwable) {}
        audioRecord = null
        recordThread = null
        synchronized(pcmLock) { pcm.reset() }
        pendingUtterance = ""
        transcriptView.setText("")
        replyView.text = "AI：…"
        sentTranscriptBaseline = ""
        chatFollowBottom = true
        chatScrollView.post { chatScrollView.scrollTo(0, 0) }
        setState("ready")
        statusView.setTextColor(TEXT)
        statusView.text = when {
            pendingPhoto != null -> "文字已清除，照片还在，请说或输入你要问的。"
            pendingFileUri != null -> "文字已清除，文件还在，请说或输入你要问的。"
            else -> "已清除，没有发送。"
        }
    }

    private fun clearDraft() {
        if (state != "ready" || dictationMode || liveSyncActive) return
        transcriptView.setText("")
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        applyModeVisibility()
        pendingSendUncertain = false
        pendingSendRequestId = null
        pendingSendText = null
        transcriptView.clearFocus()
        try { (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(transcriptView.windowToken, 0) } catch (e: Throwable) {}
        chatFollowBottom = true
        chatScrollView.post { chatScrollView.scrollTo(0, 0) }
        statusView.setTextColor(TEXT)
        statusView.text = when {
            pendingPhoto != null -> "照片已拍好 · 请说或输入你想让小逸看什么，再点发送"
            pendingFileUri != null -> "文件已选好 · 请说或输入你想让小逸看什么，再点发送"
            else -> "已清除。可以重新输入，或直接说话。"
        }
    }

    private fun sendDraftText() {
        if (state != "ready" || dictationMode || liveSyncActive || draftSending) return
        if (pendingPhoto != null) { sendPendingPhoto(); return }
        if (pendingFileUri != null) { sendPendingFile(); return }
        val text = textInTranscriptForSend()
        if (text.isEmpty()) {
            statusView.setTextColor(WARM)
            statusView.text = "先说一句话，或把要写进电脑的文字填在上面。"
            return
        }
        if (text.length > 2000) {
            statusView.setTextColor(WARM)
            statusView.text = "这段有 " + text.length + " 字，最多 2000 字，请分句发送。"
            return
        }
        val rid = if (pendingSendUncertain && pendingSendText == text && pendingSendRequestId != null) pendingSendRequestId!! else UUID.randomUUID().toString()
        pendingSendRequestId = rid
        pendingSendText = text
        draftSending = true
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        applyModeVisibility()
        setState("sending")
        statusView.text = "正在把文字写入电脑…"
        updateChatInputControls()
        try { (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(transcriptView.windowToken, 0) } catch (e: Throwable) {}
        transcriptView.clearFocus()
        statusView.setTextColor(TEXT)
        Thread {
            val reply: DictationReply? = try {
                val payload = JSONObject().put("text", text).put("requestId", rid).put("autoSubmit", true).toString()
                val r = httpPostDictation(bridgeBase + "/voice/dictate", payload)
                failStreak = 0
                r
            } catch (e: Throwable) {
                Log.w(TAG, "dictate send failed " + e.javaClass.simpleName)
                onBridgeFailure(rid)
                null
            }
            if (reply == null) {
                pendingSendUncertain = true
                if (!activityExiting) ui.post {
                    if (state == "sending") {
                        setState("ready")
                        statusView.setTextColor(WARM)
                        statusView.text = "连接中断，不确定是否写入。先看电脑光标；再点“发送”会用同一编号查结果，不会重复写。"
                        updateChatInputControls()
                    }
                }
                return@Thread
            }
            val obj = try { JSONObject(reply.body) } catch (e: Throwable) { JSONObject() }
            if (reply.code in 200..299 && obj.optBoolean("ok", false)) {
                val chars = obj.optInt("chars", text.length)
                val submitted = obj.optBoolean("submitted", false)
                val submitReason = obj.optString("submitReason")
                val targetName = obj.optString("targetName").trim().ifBlank {
                    when (submitReason) {
                        "chat_window_doubao" -> "豆包"
                        "chat_window_qoder" -> "Qoder"
                        else -> "AI"
                    }
                }
                pendingSendUncertain = false
                pendingSendRequestId = null
                pendingSendText = null
                Log.i(TAG, "dictate sent to computer requestId=" + rid + " chars=" + chars + " ms=" + obj.optLong("ms", -1) + " submitted=" + submitted + " reason=" + submitReason)
                if (!activityExiting) ui.post {
                    if (state == "sending") {
                        sentTranscriptBaseline = textInTranscriptForSend()
                        if (submitted) {
                            replyVisible = true
                            replyView.text = targetName + "：正在回复…"
                            setState("thinking")
                            statusView.setTextColor(TEXT)
                            statusView.text = "已发送到电脑 · 等" + targetName + "回复…"
                            applyModeVisibility()
                            updateChatInputControls()
                            startReplyPoll(rid, targetName)
                        } else {
                            replyVisible = false
                            setState("ready")
                            statusView.setTextColor(TEXT)
                            statusView.text = when {
                                submitted -> "已发送到电脑 · " + chars + " 字。要再说下一句，点下面开始说话。"
                                submitReason == "not_chat_window" -> "已写入电脑（不是可识别的聊天窗口，未自动发出，请在电脑按回车）· " + chars + " 字。"
                                submitReason == "focus_changed" -> "已写入电脑（窗口焦点变了，未自动发出，请在电脑按回车）· " + chars + " 字。"
                                else -> "已写入电脑（未自动发出，请在电脑按回车）· " + chars + " 字。"
                            }
                            applyModeVisibility()
                            updateChatInputControls()
                        }
                    }
                }
            } else {
                val code = obj.optString("code")
                val err = obj.optString("error").ifBlank { if (reply.code == 401) "口令不对，请检查 bridge.txt" else "电脑没有写入（HTTP " + reply.code + "）" }
                Log.w(TAG, "dictate send failed status=" + reply.code + " code=" + code)
                val maybePartial = obj.optBoolean("partial", false) || obj.optBoolean("uncertain", false) || code == "INJECT_FAILED" || reply.code == 503
                val busy = reply.code == 409 && code == "dictation_busy"
                if (busy || maybePartial) pendingSendUncertain = true
                else { pendingSendUncertain = false; pendingSendRequestId = null; pendingSendText = null }
                val msg = when {
                    code == "CHAT_MULTILINE_REFUSED" -> "没写入：" + err
                    maybePartial -> "不确定：可能有部分文字已写进电脑。先看电脑确认，别急着发送。"
                    reply.code == 422 -> "没写入：请先点好电脑光标，再点“发送”。 " + err
                    else -> "没写入：" + err
                }
                if (!activityExiting) ui.post {
                    if (state == "sending") {
                        setState("ready")
                        statusView.setTextColor(WARM)
                        statusView.text = msg
                        updateChatInputControls()
                    }
                }
            }
        }.start()
    }

    private fun startReplyPoll(requestId: String, targetName: String) {
        replyPollGen += 1
        val gen = replyPollGen
        val speaker = targetName + "："
        val who = targetName
        Thread {
            val started = System.currentTimeMillis()
            val deadline = started + REPLY_TIMEOUT_MS
            var lastWaitNotice = 0L
            try {
                while (!activityExiting && gen == replyPollGen) {
                    if (System.currentTimeMillis() >= deadline) {
                        Log.w(TAG, "dictate reply poll local timeout requestId=" + requestId)
                        if (!activityExiting) ui.post {
                            if (gen == replyPollGen) {
                                replyVisible = true
                                replyView.text = speaker + "（没有收到回复）"
                                setState("ready")
                                statusView.setTextColor(WARM)
                                statusView.text = "没等到回复：等待回复超时（7分钟），请到电脑查看，不会自动重发。"
                                applyModeVisibility()
                                updateChatInputControls()
                            }
                        }
                        return@Thread
                    }
                    try {
                        val enc = URLEncoder.encode(requestId, "UTF-8")
                        val url = bridgeBase + "/voice/dictate/reply?requestId=" + enc
                        val raw = try { httpGet(url) } catch (e: Throwable) { onBridgeFailure(); throw e }
                        if (raw != null) {
                            val obj = JSONObject(raw)
                            val st = obj.optString("state")
                            if (st == "done") {
                                val reply = obj.optString("reply").trim()
                                if (reply.isEmpty()) {
                                    Log.w(TAG, "dictate reply done but empty requestId=" + requestId)
                                    ui.post {
                                        if (gen == replyPollGen && !activityExiting) {
                                            replyVisible = true
                                            replyView.text = speaker + "（没有收到文字回复）"
                                            setState("ready")
                                            statusView.setTextColor(WARM)
                                            statusView.text = "收到了回复，但没有拿到文字。可以到电脑查看。"
                                            applyModeVisibility()
                                            updateChatInputControls()
                                        }
                                    }
                                    return@Thread
                                }
                                Log.i(TAG, "dictate reply done requestId=" + requestId + " target=" + targetName + " chars=" + reply.length + " ms=" + (System.currentTimeMillis() - started))
                                ui.post {
                                    if (gen == replyPollGen && !activityExiting) {
                                        replyVisible = true
                                        replyView.text = speaker + cleanReplyForDisplay(reply)
                                        statusView.setTextColor(TEXT)
                                        statusView.text = "收到" + who + "回复 " + reply.length + " 字，正在朗读…"
                                        applyModeVisibility()
                                        updateChatInputControls()
                                        // System TTS callbacks (onStart/onDone/onError/onStop) own the speaking->ready transition.
                                        speakReply(reply)
                                    }
                                }
                                return@Thread
                            }
                            if (st == "partial" || st == "waiting") {
                                val partial = if (st == "partial") obj.optString("text") else obj.optString("partial")
                                if (partial.isNotBlank()) ui.post {
                                    if (gen == replyPollGen && !activityExiting) {
                                        replyVisible = true
                                        replyView.text = speaker + cleanReplyForDisplay(partial)
                                        applyModeVisibility()
                                    }
                                }
                            } else if (st == "error" || st == "timeout") {
                                val err = obj.optString("error").ifBlank { "读取回复失败" }
                                Log.w(TAG, "dictate reply failed requestId=" + requestId + " state=" + st + " error=" + err)
                                if (!activityExiting) ui.post {
                                    if (gen == replyPollGen) {
                                        replyVisible = true
                                        replyView.text = speaker + "（没有收到回复）"
                                        setState("ready")
                                        statusView.setTextColor(WARM)
                                        statusView.text = "没等到回复：" + err
                                        applyModeVisibility()
                                        updateChatInputControls()
                                    }
                                }
                                return@Thread
                            }
                        }
                        val now = System.currentTimeMillis()
                        val elapsed = now - started
                        if (elapsed >= 15000L && now - lastWaitNotice >= 5000L) {
                            lastWaitNotice = now
                            val sec = elapsed / 1000
                            ui.post {
                                if (gen == replyPollGen && state == "thinking" && !activityExiting) {
                                    statusView.setTextColor(TEXT)
                                    statusView.text = who + "还在想，已等 " + sec + " 秒，继续等…"
                                }
                            }
                        }
                    } catch (e: Throwable) {
                        Log.w(TAG, "dictate reply poll failed, still waiting: " + (e.message ?: e.javaClass.simpleName))
                        onBridgeFailure()
                    }
                    Thread.sleep(350)
                }
            } catch (e: Throwable) {
                Log.w(TAG, "dictate reply poll stopped: " + (e.message ?: e.javaClass.simpleName))
            }
        }.start()
    }

    private fun sendPendingPhoto() {
        if (state != "ready" || dictationMode || liveSyncActive || draftSending) return
        val jpeg = pendingPhoto ?: return
        val facing = pendingPhotoFacing
        val rawPrompt = textInTranscriptForSend().ifBlank { DEFAULT_PHOTO_PROMPT }
        val photoPrompt = rawPrompt.replace(Regex("[\\r\\n\\t]+"), " ").trim().take(500).ifBlank { DEFAULT_PHOTO_PROMPT }
        val label = if (facing == "front") "前置" else "后置"
        draftSending = true
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        setState("thinking")
        statusView.setTextColor(TEXT)
        statusView.text = "正在发给AI看照片…"
        suppressLiveWatcher = true
        try { transcriptView.setText("你：[用" + label + "摄像头拍了一张照片] " + photoPrompt) } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        applyModeVisibility()
        updateChatInputControls()
        val requestId = UUID.randomUUID().toString()
        Thread {
            try {
                val enc = URLEncoder.encode(requestId, "UTF-8")
                val accepted = httpPostImage(bridgeBase + "/voice/image?requestId=" + enc + "&camera=" + URLEncoder.encode(facing, "UTF-8") + "&prompt=" + URLEncoder.encode(photoPrompt, "UTF-8"), jpeg)
                Log.i(TAG, "photo upload accepted: " + accepted)
                if (accepted == null) {
                    if (!activityExiting) ui.post { restorePendingPhotoFailure("照片发送失败：电脑端没有接收照片。", photoPrompt) }
                    return@Thread
                }
                val aobj = try { JSONObject(accepted) } catch (e: Throwable) { JSONObject() }
                if (aobj.optString("state") != "pending") {
                    val err = aobj.optString("error").ifBlank { "电脑端没有接收照片。" }
                    Log.w(TAG, "photo upload rejected: " + err)
                    if (!activityExiting) ui.post { restorePendingPhotoFailure("照片发送失败：" + err, photoPrompt) }
                    return@Thread
                }
                if (activityExiting) return@Thread
                ui.post {
                    if (pendingPhoto === jpeg) pendingPhoto = null
                    draftSending = false
                    sentTranscriptBaseline = textInTranscriptForSend()
                    replyVisible = true
                    replyView.text = "AI：正在回复…"
                    statusView.setTextColor(TEXT)
                    statusView.text = "已发送到电脑 · 等AI回复…"
                    applyModeVisibility()
                    updateChatInputControls()
                    startReplyPoll(requestId, "AI")
                }
            } catch (e: Throwable) {
                Log.e(TAG, "send photo failed", e)
                if (!activityExiting) ui.post { restorePendingPhotoFailure("照片发送失败：" + (e.message ?: e.javaClass.simpleName), photoPrompt) }
            }
        }.start()
    }

    private fun restorePendingPhotoFailure(message: String, prompt: String) {
        if (activityExiting || state != "thinking") return
        draftSending = false
        setState("ready")
        statusView.setTextColor(WARM)
        statusView.text = message
        suppressLiveWatcher = true
        try { transcriptView.setText("你：" + prompt) } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        updateChatInputControls()
    }

    private fun httpPostImage(url: String, bytes: ByteArray): String? {
        val conn = openBridgeConnection(url)
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 4000
            conn.readTimeout = 20000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "image/jpeg")
            if (bridgeToken.isNotEmpty()) conn.setRequestProperty("X-Xiaoyi-Token", bridgeToken)
            conn.setFixedLengthStreamingMode(bytes.size)
            conn.outputStream.use { it.write(bytes) }
            val code = conn.responseCode
            verifyBridgePin(conn)
            if (code !in 200..299) {
                val errBody = try { conn.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "" } catch (e: Throwable) { "" }
                Log.w(TAG, "POST image -> " + code)
                return errBody.ifBlank { null }
            }
            failStreak = 0
            return conn.inputStream.use { it.bufferedReader().readText() }
        } catch (e: Throwable) {
            onBridgeFailure()
            throw e
        } finally { conn.disconnect() }
    }

    private fun loadModels() {
        if (state == "loading" && (asr != null || tts != null)) return
        setState("loading")
        Thread {
            try {
                val asrDir = File(modelRoot(), "asr")
                val ttsDir = File(modelRoot(), "tts")
                val asrModel = File(asrDir, "model.int8.onnx")
                val asrTokens = File(asrDir, "tokens.txt")
                val ttsModel = File(ttsDir, "vits-zh-hf-fanchen-C.onnx")
                val lexicon = File(ttsDir, "lexicon.txt")
                val ttsTokens = File(ttsDir, "tokens.txt")
                val vadFile = File(modelRoot(), "v.onnx")
                val needed = listOf(asrModel, asrTokens, ttsModel, lexicon, ttsTokens, vadFile)
                val missing = needed.filter { !it.isFile }
                if (missing.isNotEmpty()) {
                    throw IllegalStateException("缺少模型文件：" + missing.first().absolutePath)
                }

                val tAsr = System.currentTimeMillis()
                val rec = OfflineRecognizer(config = OfflineRecognizerConfig(
                    featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
                    modelConfig = OfflineModelConfig(
                        senseVoice = OfflineSenseVoiceModelConfig(
                            model = asrModel.absolutePath,
                            language = "zh",
                            useInverseTextNormalization = true
                        ),
                        tokens = asrTokens.absolutePath,
                        numThreads = 4,
                        debug = false,
                        provider = "cpu"
                    ),
                    decodingMethod = "greedy_search"
                ))
                val asrMs = System.currentTimeMillis() - tAsr
                Log.i(TAG, "ASR loaded in " + asrMs + " ms")

                val tTts = System.currentTimeMillis()
                val synth = OfflineTts(config = OfflineTtsConfig(
                    model = OfflineTtsModelConfig(
                        vits = OfflineTtsVitsModelConfig(
                            model = ttsModel.absolutePath,
                            lexicon = lexicon.absolutePath,
                            tokens = ttsTokens.absolutePath,
                            noiseScale = 0.667f,
                            noiseScaleW = 0.8f,
                            lengthScale = 1.0f
                        ),
                        numThreads = 4,
                        debug = false,
                        provider = "cpu"
                    ),
                    maxNumSentences = 1,
                    silenceScale = 0.2f
                ))
                val ttsMs = System.currentTimeMillis() - tTts
                Log.i(TAG, "TTS loaded in " + ttsMs + " ms")

                val tVad = System.currentTimeMillis()
                val vadEngine = Vad(config = VadModelConfig(
                    sileroVadModelConfig = SileroVadModelConfig(
                        model = vadFile.absolutePath,
                        threshold = 0.5f,
                        minSilenceDuration = 0.8f,
                        minSpeechDuration = 0.25f,
                        windowSize = 512,
                        maxSpeechDuration = 20.0f
                    ),
                    sampleRate = SAMPLE_RATE,
                    numThreads = 1,
                    provider = "cpu",
                    debug = false
                ))
                val vadMs = System.currentTimeMillis() - tVad
                Log.i(TAG, "VAD loaded in " + vadMs + " ms")

                // Dictation is incremental at VAD-segment granularity. The offline
                // SenseVoice recognizer has no token-level partial result, so each
                // completed short segment is decoded and appended to the same PC caret.
                val tDictVad = System.currentTimeMillis()
                val dictVad = Vad(config = VadModelConfig(
                    sileroVadModelConfig = SileroVadModelConfig(
                        model = vadFile.absolutePath,
                        threshold = 0.35f,
                        minSilenceDuration = 0.6f,
                        minSpeechDuration = 0.1f,
                        windowSize = 512,
                        maxSpeechDuration = 4.5f
                    ),
                    sampleRate = SAMPLE_RATE,
                    numThreads = 1,
                    provider = "cpu",
                    debug = false
                ))
                Log.i(TAG, "dictation VAD loaded in " + (System.currentTimeMillis() - tDictVad) + " ms")

                var streamRecognizer: OnlineRecognizer? = null
                var streamLoadMs = -1L
                try {
                    val streamDir = File(modelRoot(), "streaming-zh14m")
                    val streamEncoder = File(streamDir, "encoder-epoch-99-avg-1.int8.onnx")
                    val streamDecoder = File(streamDir, "decoder-epoch-99-avg-1.int8.onnx")
                    val streamJoiner = File(streamDir, "joiner-epoch-99-avg-1.int8.onnx")
                    val streamTokens = File(streamDir, "tokens.txt")
                    val streamNeeded = listOf(streamEncoder, streamDecoder, streamJoiner, streamTokens)
                    if (streamNeeded.all { it.isFile }) {
                        val tStream = System.currentTimeMillis()
                        streamRecognizer = OnlineRecognizer(
                            assetManager = null,
                            config = OnlineRecognizerConfig(
                                featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
                                modelConfig = OnlineModelConfig(
                                    transducer = OnlineTransducerModelConfig(
                                        encoder = streamEncoder.absolutePath,
                                        decoder = streamDecoder.absolutePath,
                                        joiner = streamJoiner.absolutePath
                                    ),
                                    tokens = streamTokens.absolutePath,
                                    numThreads = 4,
                                    provider = "cpu",
                                    debug = false
                                ),
                                enableEndpoint = false,
                                decodingMethod = "greedy_search"
                            )
                        )
                        streamLoadMs = System.currentTimeMillis() - tStream
                        Log.i(TAG, "streaming ASR loaded in " + streamLoadMs + " ms")
                    } else {
                        Log.w(TAG, "streaming ASR model files missing; fallback to offline two-phase")
                    }
                } catch (e: Throwable) {
                    Log.e(TAG, "streaming ASR load failed; fallback to offline two-phase", e)
                    streamRecognizer = null
                }
                onlineAsr = streamRecognizer
                val streamReady = streamRecognizer != null

                asr = rec
                tts = synth
                vad = vadEngine
                dictationVad = dictVad
                ui.post {
                    setState("ready")
                    statusView.text = "点一下按钮，说完再点一下。"
                    detailView.text = "本地模型已就绪 · 识别 " + asrMs + " ms\n语音识别在本机完成 · 文字只在本机与电脑之间。"
                    detailView.text = detailView.text.toString() + "\n点一下开始说话；说完点“说完，发送”直接发出；想改就点文字。"
                    if (streamReady) detailView.text = detailView.text.toString() + "\n流式语音识别 zh-14M" + (if (streamLoadMs >= 0) "（加载 " + streamLoadMs + " ms）" else "") else detailView.text = detailView.text.toString() + "\n流式模型缺失：逐句识别回退"
                    if (intent.getBooleanExtra("selftest", false)) runSelfTest()
                }
            } catch (e: Throwable) {
                Log.e(TAG, "load models failed", e)
                ui.post {
                    setState("error")
                    statusView.text = "模型加载失败：" + (e.message ?: e.javaClass.simpleName)
                    detailView.text = "模型目录：" + modelRoot().absolutePath
                }
            }
        }.start()
    }

    private fun runSelfTest() {
        val f = File(modelRoot(), "selftest.f32")
        if (!f.isFile) {
            Log.w(TAG, "selftest.f32 not found")
            return
        }
        setState("recognizing")
        statusView.text = "正在识别测试音频…"
        Thread {
            try {
                val bytes = f.readBytes()
                val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
                val fb = bb.asFloatBuffer()
                val samples = FloatArray(fb.remaining())
                fb.get(samples)
                val t0 = System.currentTimeMillis()
                val text = decode(samples, SAMPLE_RATE)
                Log.i(TAG, "SELFTEST ASR in " + (System.currentTimeMillis() - t0) + " ms: " + text)
                ui.post {
                    transcriptView.setText("识别自测：" + text)
                    replyView.text = "AI：识别链路正常。"
                    setState("ready")
                    statusView.text = "识别自测完成（" + (System.currentTimeMillis() - t0) + " ms）。"
                }
            } catch (e: Throwable) {
                Log.e(TAG, "selftest failed", e)
                ui.post {
                    setState("ready")
                    statusView.text = "自测失败：" + (e.message ?: e.javaClass.simpleName)
                }
            }
        }.start()
    }

    private fun startExplicitLiveDictation() {
        if (state != "ready" || liveSyncActive || dictationMode) return
        probeAndStartVoice()
    }

    private fun resumeLiveDictation() {
        if (state != "ready" || !liveSyncActive || streamVoiceActive) return
        val prefix = transcriptView.text.toString().trim()
        if (!startStreamingVoice(true, prefix)) {
            statusView.setTextColor(WARM)
            statusView.text = "继续听写需要流式识别模型；当前模型未加载。"
            updateChatInputControls()
        }
    }

    private fun probeAndStartVoice() {
        if (state != "ready" || dictationMode) return
        val probeGen = ++liveProbeGen
        val oldSession = liveSessionId
        val oldWorker = liveWorkerThread
        val hadLive = liveSyncActive || oldSession.isNotEmpty()
        // Invalidate any previous live progress locally; the background thread
        // waits for the old update worker, closes the old session, then probes the new target.
        liveGen += 1
        liveSyncActive = false
        liveSessionId = ""
        synchronized(liveLock) {
            liveQueuedText = null
            liveWorkerRunning = false
        }
        liveFinalPending = false
        liveFinalText = ""
        liveLastSentText = ""
        streamVoiceLive = false
        pendingUtterance = ""
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        suppressLiveWatcher = true
        try { transcriptView.setText("") } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        applyModeVisibility()
        setState("probing")
        statusView.text = "正在确认电脑光标框…"
        updateChatInputControls()
        Thread {
            try { oldWorker?.join(600) } catch (e: InterruptedException) {}
            if (hadLive && oldSession.isNotEmpty()) {
                try {
                    httpPostDictation(bridgeBase + "/voice/live/end", JSONObject().put("sessionId", oldSession).toString())
                } catch (e: Throwable) {
                    Log.w(TAG, "live end before probe failed " + e.javaClass.simpleName)
                }
            }
            val reply = try {
                httpPostDictation(bridgeBase + "/voice/live/start", JSONObject().put("explicitLive", true).toString())
            } catch (e: Throwable) {
                Log.w(TAG, "live probe failed " + e.javaClass.simpleName)
                null
            }
            val obj = if (reply != null) try { JSONObject(reply.body) } catch (e: Throwable) { JSONObject() } else JSONObject()
            if (activityExiting || probeGen != liveProbeGen) return@Thread
            ui.post {
                if (activityExiting || probeGen != liveProbeGen || state != "probing") return@post
                if (reply == null) {
                    setState("ready")
                    statusView.setTextColor(WARM)
                    statusView.text = "连接电脑语音桥失败，请检查连接与口令。"
                    updateChatInputControls()
                    return@post
                }
                if (reply.code !in 200..299 || !obj.optBoolean("ok", false)) {
                    val code = obj.optString("code")
                    val err = obj.optString("error").ifBlank {
                        if (reply.code == 401) "口令不对，请检查 bridge.txt" else "电脑返回 " + reply.code
                    }
                    setState("ready")
                    statusView.setTextColor(WARM)
                    statusView.text = if (code == "TARGET_NOT_EDITABLE") {
                        "电脑当前没有可写入的光标框，请先点进 WPS、表格、记事本或搜索栏。"
                    } else {
                        "确认电脑光标框失败：" + err
                    }
                    updateChatInputControls()
                    return@post
                }
                if (obj.optBoolean("live", false)) {
                    liveSyncActive = true
                    liveSessionId = obj.optString("sessionId")
                    liveLastSentText = ""
                    synchronized(liveLock) {
                        liveQueuedText = null
                        liveWorkerRunning = false
                    }
                    liveFinalPending = false
                    liveFinalText = ""
                    liveGen += 1
                    if (!startStreamingVoice(true)) {
                        endLiveSyncSession(true)
                        setState("ready")
                        statusView.setTextColor(WARM)
                        statusView.text = "实时听写需要流式识别模型；当前模型未加载。"
                        updateChatInputControls()
                    }
                } else {
                    liveSyncActive = false
                    liveSessionId = ""
                    setState("ready")
                    statusView.setTextColor(WARM)
                    val detected = obj.optString("targetName").trim().ifBlank { "当前窗口" }
                    statusView.text = "没有进入听写：检测到的是" + detected + "。请先点进 WPS、记事本或表格，再点“实时听写”。"
                    updateChatInputControls()
                }
            }
        }.start()
    }

    private fun queueLiveSync(text: String, final: Boolean) {
        if (!liveSyncActive || liveSessionId.isEmpty()) return
        val gen = liveGen
        val session = liveSessionId
        var startThread: Thread? = null
        synchronized(liveLock) {
            liveQueuedText = text
            if (final) {
                liveFinalText = text
                liveFinalPending = true
            } else {
                liveFinalPending = false
                liveFinalText = ""
            }
            if (liveWorkerRunning) return
            liveWorkerRunning = true
            val worker = Thread {
                try {
                    while (true) {
                        val next: String
                        synchronized(liveLock) {
                            if (!liveSyncActive || gen != liveGen || liveQueuedText == null) {
                                if (gen == liveGen) liveWorkerRunning = false
                                return@Thread
                            }
                            next = liveQueuedText as String
                            liveQueuedText = null
                        }
                        if (next == liveLastSentText) {
                            var ack = false
                            synchronized(liveLock) {
                                if (liveFinalPending && liveFinalText == next) {
                                    liveFinalPending = false
                                    ack = true
                                }
                            }
                            if (ack) {
                                ui.post {
                                    if (liveSyncActive && gen == liveGen && state != "recording") {
                                        statusView.setTextColor(TEXT)
                                        statusView.text = "听写完成 · 已同步到电脑，可继续改字，不自动发送"
                                    }
                                }
                            }
                            synchronized(liveLock) {
                                if (!liveSyncActive || gen != liveGen || liveQueuedText == null) {
                                    if (gen == liveGen) liveWorkerRunning = false
                                    return@Thread
                                }
                            }
                            continue
                        }
                        val reply = try {
                            httpPostDictation(
                                bridgeBase + "/voice/live/update",
                                JSONObject().put("sessionId", session).put("text", next).toString()
                            )
                        } catch (e: Throwable) {
                            Log.w(TAG, "live update failed " + e.javaClass.simpleName)
                            null
                        }
                        if (!liveSyncActive || gen != liveGen) {
                            synchronized(liveLock) { if (gen == liveGen) liveWorkerRunning = false }
                            return@Thread
                        }
                        if (reply == null) {
                            ui.post { if (gen == liveGen) failLiveSync(gen, "实时同步连接中断，已停止同步") }
                            return@Thread
                        }
                        val obj = try { JSONObject(reply.body) } catch (e: Throwable) { JSONObject() }
                        if (reply.code !in 200..299 || !obj.optBoolean("ok", false)) {
                            val code = obj.optString("code")
                            val err = obj.optString("error").ifBlank {
                                if (reply.code == 401) "口令不对，请检查 bridge.txt" else "电脑返回 " + reply.code
                            }
                            val msg = when (code) {
                                "SYNC_TARGET_CHANGED" -> "电脑光标框变了，已停止同步"
                                "SYNC_NOT_STARTED" -> "实时同步已失效，已停止同步"
                                "text_too_long" -> "实时听写内容过长，已停止同步"
                                else -> "实时写入失败：" + err
                            }
                            ui.post { if (gen == liveGen) failLiveSync(gen, msg) }
                            return@Thread
                        }
                        liveLastSentText = next
                        var finalAck = false
                        synchronized(liveLock) {
                            if (liveFinalPending && liveFinalText == next) {
                                liveFinalPending = false
                                finalAck = true
                            }
                        }
                        if (finalAck) {
                            ui.post {
                                if (liveSyncActive && gen == liveGen && state != "recording") {
                                    statusView.setTextColor(TEXT)
                                    statusView.text = "听写完成 · 已同步到电脑，可继续改字，不自动发送"
                                }
                            }
                        } else if (gen == liveGen && state == "ready" && transcriptView.text.toString() == next) {
                            ui.post {
                                if (liveSyncActive && gen == liveGen && state == "ready") {
                                    statusView.setTextColor(TEXT)
                                    statusView.text = "已同步修改 · 不会自动发送"
                                }
                            }
                        }
                        synchronized(liveLock) {
                            if (!liveSyncActive || gen != liveGen || liveQueuedText == null) {
                                if (gen == liveGen) liveWorkerRunning = false
                                return@Thread
                            }
                        }
                    }
                } catch (e: Throwable) {
                    synchronized(liveLock) { if (gen == liveGen) liveWorkerRunning = false }
                    ui.post { if (gen == liveGen) failLiveSync(gen, "实时同步出错，已停止同步") }
                }
            }
            liveWorkerThread = worker
            startThread = worker
        }
        startThread?.start()
    }

    private fun failLiveSync(expectedGen: Int, message: String) {
        if (expectedGen != liveGen) return
        abortLiveSync(message)
    }

    private fun abortLiveSync(message: String) {
        val oldSid = liveSessionId
        liveGen += 1
        liveSyncActive = false
        liveSessionId = ""
        synchronized(liveLock) {
            liveQueuedText = null
            liveWorkerRunning = false
        }
        liveFinalPending = false
        liveFinalText = ""
        streamVoicePrefix = ""
        if (oldSid.isNotEmpty()) {
            Thread {
                try {
                    httpPostDictation(bridgeBase + "/voice/live/end", JSONObject().put("sessionId", oldSid).toString())
                } catch (e: Throwable) {}
            }.start()
        }
        streamVoiceActive = false
        streamVoiceGen += 1
        streamVoiceLive = false
        try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
        val stream = streamVoiceStream
        streamVoiceStream = null
        val capture = streamVoiceThread
        if (stream != null) {
            Thread {
                try { capture?.join(500) } catch (e: InterruptedException) {}
                try { stream.release() } catch (e: Throwable) {}
            }.start()
        }
        if (state == "recording" || state == "recognizing" || state == "probing") setState("ready")
        sentTranscriptBaseline = transcriptView.text.toString()
        replyVisible = false
        applyModeVisibility()
        statusView.setTextColor(WARM)
        statusView.text = message
        updateChatInputControls()
    }

    private fun endLiveSyncSession(sendEnd: Boolean = true) {
        val sid = liveSessionId
        val oldWorker = liveWorkerThread
        val hadLive = liveSyncActive || sid.isNotEmpty()
        liveGen += 1
        liveSyncActive = false
        liveSessionId = ""
        synchronized(liveLock) {
            liveQueuedText = null
            liveWorkerRunning = false
        }
        liveFinalPending = false
        liveFinalText = ""
        liveLastSentText = ""
        streamVoiceLive = false
        if (hadLive && ::transcriptView.isInitialized) sentTranscriptBaseline = transcriptView.text.toString()
        if (sendEnd && sid.isNotEmpty()) {
            Thread {
                try { oldWorker?.join(600) } catch (e: InterruptedException) {}
                try {
                    httpPostDictation(bridgeBase + "/voice/live/end", JSONObject().put("sessionId", sid).toString())
                } catch (e: Throwable) {
                    Log.w(TAG, "live end failed " + e.javaClass.simpleName)
                }
            }.start()
        }
    }

    private fun clearLiveTranscript() {
        if (!liveSyncActive || state != "ready") return
        suppressLiveWatcher = true
        try { transcriptView.setText("") } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        statusView.setTextColor(TEXT)
        statusView.text = "已清除，电脑里的同步文字也删了"
        queueLiveSync("", final = false)
        updateChatInputControls()
    }

    private fun cancelLiveStreamingAndClear() {
        if (state != "recording") return
        streamVoiceActive = false
        streamVoiceGen += 1
        streamVoiceLive = false
        streamVoicePrefix = ""
        try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
        val stream = streamVoiceStream
        streamVoiceStream = null
        val capture = streamVoiceThread
        if (stream != null) {
            Thread {
                try { capture?.join(600) } catch (e: InterruptedException) {}
                try { stream.release() } catch (e: Throwable) {}
            }.start()
        }
        streamVoiceLatest = ""
        suppressLiveWatcher = true
        try { transcriptView.setText("") } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = ""
        setState("ready")
        statusView.setTextColor(TEXT)
        statusView.text = "已清除，电脑里的同步文字也删了"
        queueLiveSync("", final = false)
        updateChatInputControls()
    }

    private fun startChatVoice() {
        if (onlineAsr != null && startStreamingVoice(false)) return
        startRecording()
    }

    /** Streaming Zipformer for both AI chat and live dictation into ordinary PC edit fields. */
    private fun startStreamingVoice(live: Boolean, initialPrefix: String = ""): Boolean {
        val recognizer = onlineAsr ?: return false
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) return false
        val rec = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, 4096)
        )
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            return false
        }
        val stream = try { recognizer.createStream() } catch (e: Throwable) {
            Log.e(TAG, "streaming createStream failed", e)
            rec.release()
            return false
        }
        try {
            rec.startRecording()
        } catch (e: Throwable) {
            Log.e(TAG, "streaming recording start failed", e)
            rec.release()
            try { stream.release() } catch (x: Throwable) {}
            return false
        }
        streamVoiceGen += 1
        val gen = streamVoiceGen
        streamVoiceLatest = ""
        streamVoiceStartedAt = System.currentTimeMillis()
        streamVoiceFirstPartialLogged = false
        streamVoiceAudio = rec
        streamVoiceStream = stream
        streamVoiceLive = live
        streamVoicePrefix = if (live) initialPrefix.trim() else ""
        streamVoiceActive = true
        transcriptView.clearFocus()
        try { (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(transcriptView.windowToken, 0) } catch (e: Throwable) {}
        // A new streaming utterance is a new turn: remove the old reply so its height cannot
        // push the live transcript above the viewport while auto-following.
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        applyModeVisibility()
        chatFollowBottom = true
        suppressLiveWatcher = true
        try { transcriptView.setText(if (live) streamVoicePrefix else "") } finally { suppressLiveWatcher = false }
        sentTranscriptBaseline = if (live) streamVoicePrefix else ""
        chatScrollView.scrollTo(0, 0)
        setState("recording")
        if (live && streamVoicePrefix.isNotEmpty()) queueLiveSync(streamVoicePrefix, final = false)
        statusView.text = if (live) {
            "实时听写中 · 边说边写，不自动发送。勿在电脑里移动光标，点“停止听写”结束。"
        } else {
            "正在听，边说边出字…说完点“说完，发送”直接发出；想改就点文字。"
        }
        val liveSessionGen = liveGen
        streamVoiceThread = Thread {
            val buf = ShortArray(512)
            try {
                while (streamVoiceActive && gen == streamVoiceGen) {
                    val n = rec.read(buf, 0, buf.size)
                    if (n > 0) {
                        val samples = FloatArray(n) { buf[it] / 32768.0f }
                        stream.acceptWaveform(samples, SAMPLE_RATE)
                        while (recognizer.isReady(stream)) recognizer.decode(stream)
                        if (gen != streamVoiceGen) break
                        val text = recognizer.getResult(stream).text.trim()
                        if (text != streamVoiceLatest) {
                            streamVoiceLatest = text
                            Log.i(TAG, "streaming partial after " + (System.currentTimeMillis() - streamVoiceStartedAt) + " ms: " + text)
                            if (text.isNotEmpty() && !streamVoiceFirstPartialLogged) {
                                streamVoiceFirstPartialLogged = true
                                Log.i(TAG, "streaming first partial after " + (System.currentTimeMillis() - streamVoiceStartedAt) + " ms")
                            }
                            val shown = if (live) (streamVoicePrefix + text).trim() else if (text.isEmpty()) "" else "你：" + text
                            ui.post {
                                if (gen == streamVoiceGen && streamVoiceActive && state == "recording") {
                                    suppressLiveWatcher = true
                                    try { transcriptView.setText(shown) } finally { suppressLiveWatcher = false }
                                    try { transcriptView.setSelection(transcriptView.text.length) } catch (e: Throwable) {}
                                    if (live) {
                                        sentTranscriptBaseline = shown
                                        queueLiveSync(shown, final = false)
                                    }
                                }
                            }
                        }
                    } else if (n < 0) {
                        Log.w(TAG, "streaming AudioRecord read returned " + n)
                        break
                    }
                }
            } catch (e: Throwable) {
                Log.e(TAG, "streaming capture failed", e)
                if (gen == streamVoiceGen) ui.post {
                    if (state == "recording") {
                        streamVoiceActive = false
                        try { streamVoiceAudio?.stop() } catch (x: Throwable) {}
                        try { stream.release() } catch (x: Throwable) {}
                        if (streamVoiceStream === stream) {
                            streamVoiceStream = null
                            streamVoiceAudio = null
                        }
                        if (live && liveSyncActive && liveSessionGen == liveGen) {
                            abortLiveSync("流式识别失败，已停止同步")
                        } else {
                            setState("ready")
                            sentTranscriptBaseline = ""
                            statusView.text = "流式识别失败，可再点一下重试。"
                            updateChatInputControls()
                        }
                    }
                }
            } finally {
                try { rec.release() } catch (e: Throwable) {}
                if (streamVoiceAudio === rec) streamVoiceAudio = null
                if (streamVoiceThread === Thread.currentThread()) streamVoiceThread = null
            }
        }.also { it.start() }
        Log.i(TAG, "streaming voice started, live=" + live + " gen=" + gen)
        return true
    }

    private fun finishStreamingToReview(autoSend: Boolean = false) {
        if (state != "recording" || !streamVoiceActive) return
        val wasLive = streamVoiceLive
        val liveSessionGen = liveGen
        val livePrefix = if (wasLive) streamVoicePrefix else ""
        streamVoiceActive = false
        streamVoiceGen += 1
        try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
        setState("recognizing")
        statusView.text = if (wasLive) "正在完成听写…" else "正在识别，请稍候…"
        val stream = streamVoiceStream
        val recognizer = onlineAsr
        val capture = streamVoiceThread
        Thread {
            try { capture?.join() } catch (e: InterruptedException) {}
            var finalText = streamVoiceLatest.trim()
            if (stream != null && recognizer != null) {
                try {
                    stream.inputFinished()
                    while (recognizer.isReady(stream)) recognizer.decode(stream)
                    val t = recognizer.getResult(stream).text.trim()
                    if (t.isNotEmpty()) finalText = t
                    Log.i(TAG, "streaming final after stop: len=" + t.length)
                } catch (e: Throwable) {
                    Log.e(TAG, "streaming finalize failed", e)
                } finally {
                    try { stream.release() } catch (e: Throwable) {}
                    if (streamVoiceStream === stream) streamVoiceStream = null
                }
            }
            if (activityExiting) return@Thread
            if (wasLive) {
                val fullFinal = (livePrefix + finalText).trim()
                ui.post {
                    if (!liveSyncActive || liveSessionGen != liveGen) return@post
                    if (fullFinal.isBlank()) {
                        suppressLiveWatcher = true
                        try { transcriptView.setText("") } finally { suppressLiveWatcher = false }
                        sentTranscriptBaseline = ""
                        setState("ready")
                        streamVoiceLive = false
                        statusView.text = "没听清，点一下继续听写。"
                        queueLiveSync("", final = false)
                        updateChatInputControls()
                    } else {
                        Log.i(TAG, "live dictation final: " + fullFinal)
                        suppressLiveWatcher = true
                        try { transcriptView.setText(fullFinal) } finally { suppressLiveWatcher = false }
                        try { transcriptView.setSelection(transcriptView.text.length) } catch (e: Throwable) {}
                        sentTranscriptBaseline = fullFinal
                        setState("ready")
                        streamVoiceLive = false
                        statusView.text = "听写完成 · 正在同步最后文字…"
                        queueLiveSync(fullFinal, final = true)
                        updateChatInputControls()
                    }
                }
                return@Thread
            }
            if (finalText.isBlank()) {
                ui.post {
                    transcriptView.setText("")
                    sentTranscriptBaseline = ""
                    setState("ready")
                    statusView.text = if (pendingAttachmentKind().isNotEmpty()) "没听清，可以再说一次，或点“直接发送”。" else "没听清，再说一次吧。"
                }
            } else {
                Log.i(TAG, "streaming hypothesis final: " + finalText)
                handleRecognized(finalText, autoSend)
            }
        }.start()
    }

    /** User tapped the transcript while streaming: cancel capture and keep the current hypothesis editable. */
    private fun freezeStreamingToEditableDraft() {
        if (state != "recording" || !streamVoiceActive) return
        val wasLive = streamVoiceLive
        val liveSessionGen = liveGen
        val text = (if (wasLive) streamVoicePrefix + streamVoiceLatest.trim() else streamVoiceLatest.trim()).trim()
        streamVoiceActive = false
        streamVoiceGen += 1
        try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
        val stream = streamVoiceStream
        streamVoiceStream = null
        val capture = streamVoiceThread
        Thread {
            try { capture?.join(1000) } catch (e: InterruptedException) {}
            try { stream?.release() } catch (e: Throwable) {}
        }.start()
        setState("ready")
        if (wasLive) {
            streamVoiceLive = false
            suppressLiveWatcher = true
            try { transcriptView.setText(text) } finally { suppressLiveWatcher = false }
            sentTranscriptBaseline = text
            if (text.isNotEmpty()) {
                try { transcriptView.setSelection(transcriptView.text.length) } catch (e: Throwable) {}
            }
            if (liveSyncActive && liveSessionGen == liveGen) {
                queueLiveSync(text, final = true)
                statusView.text = "已停下 · 改字会实时同步到电脑"
            } else {
                statusView.text = "已停下，未连接到电脑。"
            }
            updateChatInputControls()
            applyModeVisibility()
        } else {
            sentTranscriptBaseline = ""
            val raw = text.trim()
            transcriptView.setText(if (raw.isEmpty()) "" else "你：" + raw)
            if (raw.isNotEmpty()) {
                try { transcriptView.setSelection(transcriptView.text.length) } catch (e: Throwable) {}
            }
            statusView.text = "已停下，改好点“发送”。"
            updateChatInputControls()
        }
        transcriptView.post {
            try { (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).showSoftInput(transcriptView, InputMethodManager.SHOW_IMPLICIT) } catch (e: Throwable) {}
        }
        Log.i(TAG, "streaming frozen for editing by text tap")
    }

    private fun cancelStreamingAndClear() {
        if (state != "recording") return
        streamVoiceActive = false
        streamVoiceGen += 1
        try { streamVoiceAudio?.stop() } catch (e: Throwable) {}
        val stream = streamVoiceStream
        streamVoiceStream = null
        val capture = streamVoiceThread
        Thread {
            try { capture?.join(1000) } catch (e: InterruptedException) {}
            try { stream?.release() } catch (e: Throwable) {}
        }.start()
        streamVoiceLatest = ""
        pendingUtterance = ""
        transcriptView.setText("")
        replyPollGen += 1
        replyVisible = false
        replyView.text = "AI：…"
        applyModeVisibility()
        sentTranscriptBaseline = ""
        chatFollowBottom = true
        chatScrollView.post { chatScrollView.scrollTo(0, 0) }
        setState("ready")
        statusView.setTextColor(TEXT)
        statusView.text = "已清除，没有发送。"
    }

    private fun startRecording() {
        if (asr == null) return
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) {
            statusView.text = "麦克风不可用：AudioRecord 初始化失败。"
            return
        }
        val rec = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, 8192)
        )
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            statusView.text = "麦克风初始化失败，可能被其他应用占用。"
            return
        }
        synchronized(pcmLock) { pcm.reset() }
        try {
            rec.startRecording()
        } catch (e: Throwable) {
            rec.release()
            statusView.text = "无法开始录音：" + (e.message ?: e.javaClass.simpleName)
            return
        }
        audioRecord = rec
        recordingActive = true
        recordThread = Thread {
            val buf = ShortArray(1024)
            try {
                while (recordingActive) {
                    val n = rec.read(buf, 0, buf.size)
                    if (n > 0) {
                        synchronized(pcmLock) {
                            for (i in 0 until n) {
                                val v = buf[i].toInt()
                                pcm.write(v and 255)
                                pcm.write((v shr 8) and 255)
                            }
                        }
                    } else if (n < 0) {
                        Log.w(TAG, "AudioRecord read returned " + n)
                        break
                    }
                }
            } catch (e: Throwable) {
                Log.e(TAG, "record read failed", e)
            }
        }.also { it.start() }
        transcriptView.setText("")
        sentTranscriptBaseline = ""
        setState("recording")
    }

    private fun stopAndRecognize(autoSend: Boolean = false) {
        if (!recordingActive) return
        recordingActive = false
        try { audioRecord?.stop() } catch (e: Throwable) {}
        try { recordThread?.join(600) } catch (e: InterruptedException) {}
        try { audioRecord?.release() } catch (e: Throwable) {}
        audioRecord = null
        recordThread = null
        val bytes = synchronized(pcmLock) { pcm.toByteArray() }
        if (bytes.size < 9600) {
            setState("ready")
            statusView.text = "太短了，再说长一点吧。"
            return
        }
        setState("recognizing")
        statusView.text = "正在识别，请稍候…"
        Thread {
            try {
                val samples = pcm16ToFloat(bytes)
                val t0 = System.currentTimeMillis()
                val text = decode(samples, SAMPLE_RATE)
                if (dictationMode) Log.i(TAG, "ASR done in " + (System.currentTimeMillis() - t0) + " ms (dictation; text omitted)")
                else Log.i(TAG, "ASR done in " + (System.currentTimeMillis() - t0) + " ms: " + text)
                if (text.isBlank()) {
                    ui.post {
                        setState("ready")
                        statusView.text = if (pendingAttachmentKind().isNotEmpty()) "没听清，可以再说一次，或点“直接发送”。" else "没听清，再说一次吧。"
                        transcriptView.setText("")
                    }
                } else {
                    handleRecognized(text, autoSend)
                }
            } catch (e: Throwable) {
                Log.e(TAG, "asr failed", e)
                ui.post {
                    setState("ready")
                    statusView.text = "识别失败：" + (e.message ?: e.javaClass.simpleName)
                }
            }
        }.start()
    }

    private fun handleRecognized(text: String, autoSend: Boolean = false) {
        // autoSend=true is the "说完，发送" path: finalization is complete before this is called,
        // and we call sendDraftText from the same main-thread post exactly once. The text-tap freeze
        // path does NOT call this method (it shows an editable draft and waits for the user's send).
        val raw = text.trim()
        val combined = if (pendingUtterance.isEmpty()) raw else pendingUtterance + "，" + raw
        pendingUtterance = ""
        val display = "你：" + combined
        Log.i(TAG, "recognized " + (if (autoSend) "auto-send after final" else "draft ready") + " chars=" + combined.length)
        ui.post {
            if (state != "recognizing") return@post
            setState("ready")
            sentTranscriptBaseline = ""
            transcriptView.setText(display)
            val kind = pendingAttachmentKind()
            statusView.text = when {
                kind.isNotEmpty() -> "文字已识别，可修改；改好点“发送" + kind + " + 说明”。"
                autoSend -> "已说完，正在发送…"
                else -> "请检查上面的文字，可直接修改；确认后点“发送”。"
            }
            updateChatInputControls()
            if (autoSend && kind.isEmpty()) sendDraftText()
        }
    }

    private data class DictationReply(val code: Int, val body: String)

    // Continuous dictation uses VAD segments as the incremental unit. SenseVoice
    // here is an offline recognizer (no token-level partials), so each segment is
    // decoded after a short pause / max 4.5 s and appended to the same PC caret.
    private fun startDictationStream() {
        if (state != "ready" || !dictationMode) return
        val rec = asr
        val dv = dictationVad
        if (rec == null || dv == null) {
            statusView.text = "听写模型尚未就绪，请稍候。"
            return
        }
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) { statusView.text = "麦克风不可用：AudioRecord 初始化失败。"; return }
        val ar = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 16384))
        if (ar.state != AudioRecord.STATE_INITIALIZED) { ar.release(); statusView.text = "麦克风初始化失败，可能被其他应用占用。"; return }
        try { dv.reset() } catch (e: Throwable) {}
        try { ar.startRecording() } catch (e: Throwable) { ar.release(); statusView.text = "无法开始听写：" + (e.message ?: e.javaClass.simpleName); return }
        dictationQueue.clear()
        dictationSession += 1
        val gen = dictationSession
        dictationActive = true
        dictationAudio = ar
        dictationText.setLength(0)
        setState("dictating")
        statusView.text = "正在听写…停一下会自动上屏；点主按钮结束。"
        transcriptView.setText("听写：…")
        replyView.text = "听写电脑：直接说，不聊天。"

        dictationWorker = Thread {
            try {
                while (dictationActive && gen == dictationSession) {
                    val samples = dictationQueue.poll(120, TimeUnit.MILLISECONDS) ?: continue
                    if (!dictationActive || gen != dictationSession) break
                    val t0 = System.currentTimeMillis()
                    val text = decode(samples, SAMPLE_RATE)
                    Log.i(TAG, "dictation chunk ASR in " + (System.currentTimeMillis() - t0) + " ms chars=" + text.length)
                    if (!dictationActive || gen != dictationSession) break
                    if (text.isBlank()) continue
                    val requestId = UUID.randomUUID().toString()
                    val sentAt = System.currentTimeMillis()
                    ui.post { if (gen == dictationSession && dictationActive) statusView.text = "正在把这一段写进电脑…" }
                    val payload = JSONObject().put("text", text).put("requestId", requestId).toString()
                    val reply = try { httpPostDictation(bridgeBase + "/voice/dictate", payload) } catch (e: Throwable) {
                        Log.w(TAG, "dictation chunk request failed " + e.javaClass.simpleName)
                        if (!activityExiting) ui.post { failDictationStream(gen, "听写连接失败：" + (e.message ?: e.javaClass.simpleName)) }
                        return@Thread
                    }
                    val obj = try { JSONObject(reply.body) } catch (e: Throwable) { JSONObject() }
                    if (reply.code !in 200..299 || !obj.optBoolean("ok", false)) {
                        val err = obj.optString("error").ifBlank { if (reply.code == 401) "口令不对，请检查 bridge.txt" else "电脑没写入（HTTP " + reply.code + "）" }
                        Log.w(TAG, "dictation chunk failed status=" + reply.code + " code=" + obj.optString("code"))
                        if (!activityExiting) ui.post { failDictationStream(gen, "听写失败：" + err) }
                        return@Thread
                    }
                    val chars = obj.optInt("chars", text.length)
                    Log.i(TAG, "dictation chunk accepted requestId=" + requestId + " chars=" + chars + " ms=" + (System.currentTimeMillis() - sentAt))
                    if (gen == dictationSession && dictationActive) ui.post {
                        if (gen == dictationSession && dictationActive) {
                            dictationText.append(text)
                            transcriptView.setText("听写：" + dictationText.toString())
                            statusView.text = "听写中 · 已写入 " + dictationText.length + " 字，继续说…"
                        }
                    }
                }
            } catch (e: Throwable) {
                Log.e(TAG, "dictation worker failed", e)
                if (!activityExiting) ui.post { failDictationStream(gen, "听写失败：" + (e.message ?: e.javaClass.simpleName)) }
            }
        }.also { it.start() }

        dictationReader = Thread {
            val buf = ShortArray(512)
            try {
                while (dictationActive && gen == dictationSession) {
                    val n = ar.read(buf, 0, buf.size)
                    if (n > 0) {
                        if (!dictationActive || gen != dictationSession) break
                        val samples = FloatArray(n) { buf[it] / 32768.0f }
                        dv.acceptWaveform(samples)
                        while (!dv.empty()) {
                            val seg = dv.front()
                            dv.pop()
                            if (seg.samples.isNotEmpty() && gen == dictationSession) dictationQueue.offer(seg.samples.copyOf())
                        }
                    } else if (n < 0) {
                        Log.w(TAG, "dictation AudioRecord read returned " + n)
                        break
                    }
                }
            } catch (e: Throwable) {
                Log.e(TAG, "dictation listen failed", e)
                if (!activityExiting) ui.post { failDictationStream(gen, "听写麦克风出错：" + (e.message ?: e.javaClass.simpleName)) }
            }
        }.also { it.start() }
    }

    private fun stopDictationStream(showMessage: Boolean) {
        if (state != "dictating") return
        dictationSession += 1
        dictationActive = false
        dictationQueue.clear()
        val ar = dictationAudio
        dictationAudio = null
        try { ar?.stop() } catch (e: Throwable) {}
        try { dictationReader?.join(450) } catch (e: InterruptedException) {}
        try { ar?.release() } catch (e: Throwable) {}
        dictationReader = null
        dictationWorker = null
        setState("ready")
        if (showMessage) {
            statusView.text = "已停，不再写电脑。点一下继续。"
            statusView.setTextColor(TEXT)
        }
    }

    private fun failDictationStream(gen: Int, message: String) {
        if (gen != dictationSession) return
        stopDictationStream(false)
        statusView.text = message
        statusView.setTextColor(WARM)
        replyView.text = "听写电脑：没有写入"
    }

    private fun httpPostDictation(url: String, body: String): DictationReply {
        val conn = openBridgeConnection(url)
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 2500
            conn.readTimeout = 30000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            if (bridgeToken.isNotEmpty()) conn.setRequestProperty("X-Xiaoyi-Token", bridgeToken)
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            verifyBridgePin(conn)
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = try { stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: "" } catch (e: Throwable) { "" }
            return DictationReply(code, raw)
        } finally { conn.disconnect() }
    }

    private fun startListening() {
        if (state == "listening") return
        val rec = asr
        val v = vad
        if (rec == null || v == null) return
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) { statusView.text = "麦克风不可用：AudioRecord 初始化失败。"; return }
        val ar = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 16384))
        if (ar.state != AudioRecord.STATE_INITIALIZED) { ar.release(); statusView.text = "麦克风初始化失败，可能被其他应用占用。"; return }
        try { v.reset() } catch (e: Throwable) {}
        try { ar.startRecording() } catch (e: Throwable) { ar.release(); statusView.text = "无法开始聆听：" + (e.message ?: e.javaClass.simpleName); return }
        audioRecord = ar
        recordingActive = true
        setState("listening")
        recordThread = Thread {
            val buf = ShortArray(512)
            try {
                while (recordingActive) {
                    val n = ar.read(buf, 0, buf.size)
                    if (n > 0) {
                        val samples = FloatArray(n) { buf[it] / 32768.0f }
                        v.acceptWaveform(samples)
                        var got = false
                        while (!v.empty()) {
                            val seg = v.front()
                            v.pop()
                            if (seg.samples.isNotEmpty()) {
                                got = true
                                recordingActive = false
                                val captured = seg.samples
                                ui.post { onSpeechSegment(captured) }
                                break
                            }
                        }
                        if (got) break
                    } else if (n < 0) {
                        Log.w(TAG, "AudioRecord read returned " + n)
                        break
                    }
                }
            } catch (e: Throwable) {
                Log.e(TAG, "listen loop failed", e)
                ui.post { if (state == "listening") { pauseListening(); statusView.text = "聆听出错：" + (e.message ?: e.javaClass.simpleName) } }
            }
        }.also { it.start() }
    }

    private fun pauseListening() {
        if (state != "listening") return
        recordingActive = false
        try { audioRecord?.stop() } catch (e: Throwable) {}
        try { recordThread?.join(500) } catch (e: InterruptedException) {}
        try { audioRecord?.release() } catch (e: Throwable) {}
        audioRecord = null
        recordThread = null
        pendingUtterance = ""
        setState("ready")
        statusView.text = "已暂停。点一下，继续和我说。"
    }

    private fun onSpeechSegment(samples: FloatArray) {
        if (state != "listening") return
        recordingActive = false
        try { audioRecord?.stop() } catch (e: Throwable) {}
        try { audioRecord?.release() } catch (e: Throwable) {}
        audioRecord = null
        recordThread = null
        setState("recognizing")
        statusView.text = "我正在识别…"
        Thread {
            try {
                val t0 = System.currentTimeMillis()
                val text = decode(samples, SAMPLE_RATE)
                if (dictationMode) Log.i(TAG, "VAD ASR done in " + (System.currentTimeMillis() - t0) + " ms (dictation; text omitted)")
                else Log.i(TAG, "VAD ASR done in " + (System.currentTimeMillis() - t0) + " ms: " + text)
                if (text.isBlank()) {
                    ui.post {
                        setState("ready")
                        statusView.text = "没听清，再说一次吧。"
                        transcriptView.setText("")
                        ui.postDelayed({ if (state == "ready") startListening() }, 600)
                    }
                } else {
                    val combined = if (pendingUtterance.isEmpty()) text else pendingUtterance + "，" + text
                    if (looksIncomplete(combined)) {
                        pendingUtterance = combined
                        val hold = combined
                        ui.post {
                            setState("ready")
                            statusView.text = "我先记着。你还没说完，接着说吧。"
                            transcriptView.setText("你：" + hold + " …")
                            sentTranscriptBaseline = textInTranscriptForSend()
                            updateChatInputControls()
                            ui.postDelayed({ if (state == "ready") startListening() }, 500)
                            ui.postDelayed({ if (pendingUtterance == hold && state == "ready") { pendingUtterance = ""; statusView.text = "没听清，我先没发出去。你想好了再说。" } }, 15000)
                        }
                    } else {
                        pendingUtterance = ""
                        ui.post { handleRecognized(combined, autoSend = true) }
                    }
                }
            } catch (e: Throwable) {
                Log.e(TAG, "asr failed", e)
                ui.post { setState("ready"); statusView.text = "识别失败：" + (e.message ?: e.javaClass.simpleName) }
            }
        }.start()
    }

    private fun looksIncomplete(text: String): Boolean {
        val s = text.trim()
        if (s.isEmpty()) return true
        val tail = s.trimEnd('。', '！', '？', '!', '?', '；', ';', '，', ',', '…')
        val fillers = listOf("还有", "然后", "就是", "那个", "那个什么", "呃", "嗯", "就是那个", "我跟你说", "我跟你讲", "因为", "所以", "但是", "而且", "以及")
        if (fillers.any { tail.endsWith(it) }) return true
        if (s.length <= 3) return true
        if (s.length < 6 && !s.endsWith("。") && !s.endsWith("！") && !s.endsWith("？") && !s.endsWith("!") && !s.endsWith("?")) return true
        return false
    }

    private fun pcm16ToFloat(bytes: ByteArray): FloatArray {
        val n = bytes.size / 2
        val out = FloatArray(n)
        for (i in 0 until n) {
            val lo = bytes[2 * i].toInt() and 255
            val hi = bytes[2 * i + 1].toInt()
            val v = (lo or (hi shl 8)).toShort()
            out[i] = v / 32768.0f
        }
        return out
    }

    private fun decode(samples: FloatArray, sampleRate: Int): String {
        val rec = asr ?: return ""
        val stream = rec.createStream()
        try {
            stream.acceptWaveform(samples, sampleRate)
            rec.decode(stream)
            val result = rec.getResult(stream)
            Log.i(TAG, "ASR lang=" + result.lang + " emotion=" + result.emotion)
            return result.text.trim()
        } finally {
            stream.release()
        }
    }

    private fun stopSpeaking() {
        if (state != "speaking") return
        ttsSpeakGen += 1
        ttsActiveUtterance = ""
        try { systemTts?.stop() } catch (e: Throwable) {}
        setState("ready")
        statusView.setTextColor(WARM)
        statusView.text = "已停止朗读。可以继续说，或编辑上面的文字再发。"
        updateChatInputControls()
    }

    private fun speakReply(reply: String) {
        val clean = cleanForSpeech(reply).trim()
        if (clean.isEmpty()) return
        val engine = systemTts
        if (engine == null || !systemTtsReady) {
            Log.w(TAG, "systemTts not ready: " + systemTtsInitDetail)
            ui.post {
                if (!activityExiting) {
                    setState("ready")
                    statusView.setTextColor(WARM)
                    statusView.text = "没读出来：系统朗读还没有准备好（" + systemTtsInitDetail + "）"
                }
            }
            return
        }
        ttsSpeakGen += 1
        val gen = ttsSpeakGen
        val utteranceId = "xiaoyi-tts-" + gen + "-" + System.currentTimeMillis()
        ttsActiveUtterance = utteranceId
        val params = Bundle()
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
        params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
        try {
            val result = engine.speak(clean, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
            Log.i(TAG, "systemTts speak requestId=" + utteranceId + " chars=" + clean.length + " result=" + result)
            if (result != TextToSpeech.SUCCESS) {
                ttsActiveUtterance = ""
                ui.post {
                    if (!activityExiting) {
                        setState("ready")
                        statusView.setTextColor(WARM)
                        statusView.text = "系统朗读启动失败（" + result + "）。回复文字还在，可以用电脑查看。"
                    }
                }
            }
        } catch (e: Throwable) {
            ttsActiveUtterance = ""
            Log.e(TAG, "systemTts speak exception", e)
            ui.post {
                if (!activityExiting) {
                    setState("ready")
                    statusView.setTextColor(WARM)
                    statusView.text = "系统朗读出错：" + (e.message ?: e.javaClass.simpleName)
                }
            }
        }
    }

    private fun httpGet(url: String): String? {
        val conn = openBridgeConnection(url)
        try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 2500
            conn.readTimeout = 8000
            if (bridgeToken.isNotEmpty()) conn.setRequestProperty("X-Xiaoyi-Token", bridgeToken)
            val code = conn.responseCode
            verifyBridgePin(conn)
            if (code !in 200..299) return null
            failStreak = 0
            return conn.inputStream.use { it.bufferedReader().readText() }
        } catch (e: Throwable) {
            onBridgeFailure()
            throw e
        } finally {
            conn.disconnect()
        }
    }

    private fun digitsToChinese(digits: String): String {
        val d = "零一二三四五六七八九"
        val sb = StringBuilder()
        for (c in digits) if (c in '0'..'9') sb.append(d[c - '0'])
        return sb.toString()
    }

    private fun sectionToChinese(section: Int): String {
        val units = arrayOf("", "十", "百", "千")
        val d = "零一二三四五六七八九"
        var n = section
        var pos = 0
        var pendingZero = false
        val sb = StringBuilder()
        while (n > 0) {
            val digit = n % 10
            if (digit == 0) {
                if (sb.isNotEmpty()) pendingZero = true
            } else {
                if (pendingZero) { sb.insert(0, '零'); pendingZero = false }
                sb.insert(0, "" + d[digit] + units[pos])
            }
            n /= 10
            pos++
        }
        var out = sb.toString()
        if (out.startsWith("一十")) out = out.substring(1)
        return out
    }

    private fun integerToChinese(raw: String): String {
        if (raw.length > 1 && raw[0] == '0') return digitsToChinese(raw)
        val n = raw.toLongOrNull() ?: return digitsToChinese(raw)
        if (n == 0L) return "零"
        if (n > 9999999999L) return digitsToChinese(raw)
        val groups = ArrayList<Int>()
        var x = n
        while (x > 0) { groups.add((x % 10000).toInt()); x /= 10000 }
        val big = arrayOf("", "万", "亿")
        val sb = StringBuilder()
        for (i in groups.indices.reversed()) {
            val g = groups[i]
            if (g == 0) {
                if (sb.isNotEmpty() && !sb.endsWith("零")) sb.append('零')
                continue
            }
            if (i < groups.size - 1 && g < 1000 && sb.isNotEmpty() && !sb.endsWith("零")) sb.append('零')
            sb.append(sectionToChinese(g))
            if (i < big.size) sb.append(big[i])
        }
        return sb.toString().trimEnd('零').ifEmpty { "零" }
    }

    private fun numberToChinese(raw: String): String {
        if (raw.contains('.')) {
            val p = raw.split('.', limit = 2)
            return integerToChinese(p[0]) + "点" + digitsToChinese(p[1])
        }
        return integerToChinese(raw)
    }

    private fun normalizeNumbersForTts(input: String): String {
        var t = input.replace(Regex("(?<=\\d),(?=\\d)"), "")
        t = Regex("(\\d+(?:\\.\\d+)?)%").replace(t) { "百分之" + numberToChinese(it.groupValues[1]) }
        val number = Regex("\\d+(?:\\.\\d+)?")
        return number.replace(t) { m ->
            val raw = m.value
            val next = if (m.range.last + 1 < t.length) t[m.range.last + 1] else ' '
            if (raw.length == 4 && !raw.contains('.') && next == '年') digitsToChinese(raw) else numberToChinese(raw)
        }
    }

    private fun cleanForSpeech(input: String): String {
        var s = input
        s = Regex("""(?s)\x60\x60\x60.*?\x60\x60\x60""").replace(s, "，")
        s = Regex("""!\[[^\]]*\]\([^)]*\)""").replace(s, "")
        s = Regex("""\[([^\]]+)\]\([^)]*\)""").replace(s) { it.groupValues[1] }
        s = Regex("""https?://\S+""").replace(s, "")
        s = s.replace("**", "").replace("__", "").replace("\u0060", "")
        s = normalizeNumbersForTts(s)
        s = Regex("""[#>*_~|]""").replace(s, "")
        s = Regex("""(?m)^\s*[-•]\s*""").replace(s, "")
        s = Regex("""\s+""").replace(s, " ").trim()
        if (s.length > 900) s = s.substring(0, 900)
        return s.ifBlank { "我这边收到回复了，但内容暂时没法朗读。" }
    }

    private fun cleanReplyForDisplay(input: String): String {
        var s = input.replace("\r\n", "\n").replace('\r', '\n')
        s = s.replace(Regex("```[a-zA-Z0-9_+-]*\n?"), "")
        s = s.replace(Regex("!\\[([^\\]]*)\\]\\([^)]*\\)"), "$1")
        s = s.replace(Regex("\\[([^\\]]+)\\]\\([^)]*\\)"), "$1")
        s = s.replace(Regex("(?m)^[ \\t]{0,3}#{1,6}[ \\t]+"), "")
        s = s.replace(Regex("(?m)^[ \\t]*>[ \\t]?"), "")
        s = s.replace(Regex("(?m)^[ \\t]*([-*_][ \\t]*){3,}$"), "")
        s = s.replace(Regex("\\*\\*([^*\\n]+)\\*\\*"), "$1")
        s = s.replace(Regex("__([^_\\n]+)__"), "$1")
        s = s.replace(Regex("(^|[^*])\\*([^*\\n]+)\\*"), "$1$2")
        s = s.replace(Regex("`([^`\\n]+)`"), "$1")
        s = s.replace(Regex("(?m)^[ \\t]*[-*+][ \\t]+"), "• ")
        s = s.replace(Regex("(?m)^[ \\t]*\\|?[ \\t]*:?-{3,}:?[ \\t]*(\\|[ \\t]*:?-{3,}:?[ \\t]*)+\\|?[ \\t]*$"), "")
        s = s.replace("|", " ")
        s = s.replace(Regex("[ \\t]+\\n"), "\n")
        s = s.replace(Regex("\\n{3,}"), "\n\n")
        return s.trim()
    }

    private fun speak(text: String) {
        val engine = tts ?: return
        if (text.isBlank()) return
        val sampleRate = engine.sampleRate()
        val min = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        val attr = AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .build()
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .setSampleRate(sampleRate)
            .build()
        val bufferBytes = maxOf(min, sampleRate * 4 * 2)
        val track = AudioTrack(attr, format, bufferBytes, AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE)
        val t0 = System.currentTimeMillis()
        var totalSamples = 0L
        var firstAudioAt = 0L
        var playbackStarted = false
        val released = java.util.concurrent.atomic.AtomicBoolean(false)
        fun closeTrackOnce() {
            if (released.compareAndSet(false, true)) {
                try { if (track.playState == AudioTrack.PLAYSTATE_PLAYING) track.stop() } catch (e: Throwable) {}
                try { track.release() } catch (e: Throwable) {}
                Log.i(TAG, "TTS playback finished")
            }
        }
        try {
            engine.generateWithCallback(text, 0, 1.4f) { samples ->
                if (released.get()) return@generateWithCallback 0
                if (samples.isNotEmpty()) {
                    var off = 0
                    while (off < samples.size) {
                        val n = minOf(2048, samples.size - off)
                        val written = track.write(samples, off, n, AudioTrack.WRITE_BLOCKING)
                        if (written < 0) { Log.e(TAG, "AudioTrack write error " + written); return@generateWithCallback 0 }
                        off += written
                        // Lazy start *inside* the first write loop: play as soon as the first chunk was
                        // written, before a large first callback fills the 128000B buffer and blocks.
                        if (!playbackStarted && written > 0) {
                            track.play()
                            playbackStarted = true
                            firstAudioAt = System.currentTimeMillis()
                        }
                    }
                    totalSamples += samples.size
                }
                1
            }
            Log.i(TAG, "TTS streamed " + totalSamples + " samples at " + sampleRate + " Hz; buffer=" + bufferBytes + " bytes; playbackStarted=" + playbackStarted + "; first audio after " + (if (firstAudioAt == 0L) -1L else firstAudioAt - t0) + " ms; callback total " + (System.currentTimeMillis() - t0) + " ms")
            if (totalSamples > 0L && playbackStarted) {
                // Signal end-of-stream before waiting. For MODE_STREAM, stop() lets queued data drain.
                // Without it, a SHORT utterance (below the ~32000 float buffer) is removed by AudioFlinger
                // with BUFFER TIMEOUT before playbackHeadPosition can reach totalSamples.
                try { track.stop() } catch (e: Throwable) { Log.w(TAG, "AudioTrack stop after stream failed: " + e.message) }
                val drainWaitUntil = System.currentTimeMillis() + 60000L
                // After stop(), getPlayState() may already report STOPPED while the queued data drains.
                // Do NOT use playState as the drain criterion; wait for the actual playback head.
                while (track.playbackHeadPosition.toLong() < totalSamples && System.currentTimeMillis() < drainWaitUntil) {
                    Thread.sleep(20)
                }
                val finalHead = track.playbackHeadPosition.toLong()
                Log.i(TAG, "TTS playback head " + finalHead + "/" + totalSamples + "; state=" + track.playState + "; afterEosStop=" + (finalHead >= totalSamples))
            } else {
                Log.w(TAG, "TTS playback skipped: no audio samples were produced")
            }
        } finally {
            closeTrackOnce()
        }
    }
}

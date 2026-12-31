package com.k2fsa.sherpa.onnx

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.net.InetSocketAddress
import java.net.Socket

class UsbAudioBridgeActivity : Activity() {
    companion object {
        private const val TAG = "XiaoyiUsbAudio"
        private const val REQ_AUDIO = 61
        private const val MIC_PORT = 18080
        private const val SPK_PORT = 18081
        private const val SAMPLE_RATE = 16000
        private const val RECONNECT_DELAY_MS = 1500L
        private const val SPEAKER_TIMEOUT_MS = 3500L
        private const val GREEN = 0xFF68ECC4.toInt()
        private const val INK = 0xFF0B1816.toInt()
        private val TEXT = Color.rgb(236, 245, 242)
        private val MUTED = Color.rgb(130, 155, 148)
        private val CARD = Color.rgb(16, 38, 34)
        private val WARM = Color.rgb(244, 140, 108)
        private val OFF = Color.rgb(45, 70, 63)
        private val OFF_TEXT = Color.rgb(170, 195, 186)
    }

    private val ui = Handler(Looper.getMainLooper())
    private lateinit var stateTitle: TextView
    private lateinit var stateDetail: TextView
    private lateinit var mainButton: Button

    @Volatile private var running = false
    @Volatile private var connected = false
    @Volatile private var starting = false
    @Volatile private var destroyed = false
    @Volatile private var lastSpeakerAt = 0L
    private var resumeOnStart = false
    private var generation = 0
    private var micSocket: Socket? = null
    private var speakerSocket: Socket? = null
    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null

    private val watchdog = object : Runnable {
        override fun run() {
            if (!destroyed && running && connected) {
                if (SystemClock.elapsedRealtime() - lastSpeakerAt > SPEAKER_TIMEOUT_MS) {
                    handleLinkLost("电脑音频桥无响应，正在重连…")
                    return
                }
                ui.postDelayed(this, 1000)
            }
        }
    }

    private val reconnect = Runnable {
        if (!destroyed && !running && !starting) startBridge()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.statusBarColor = Color.rgb(11, 24, 22)
        window.navigationBarColor = Color.rgb(11, 24, 22)
        setContentView(buildUi())
        startBridge()
    }

    override fun onStart() {
        super.onStart()
        if (resumeOnStart) {
            resumeOnStart = false
            startBridge()
        }
    }

    override fun onStop() {
        if (!isFinishing) {
            resumeOnStart = running || starting
            stopBridge("页面已切走，音频桥已停止")
        }
        super.onStop()
    }

    override fun onDestroy() {
        destroyed = true
        resumeOnStart = false
        stopBridge("音频桥已停止")
        super.onDestroy()
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun rounded(color: Int, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(color)
            cornerRadius = dp(radiusDp).toFloat()
        }
    }

    private fun buildUi(): View {
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(INK)
        root.setPadding(dp(20), dp(20), dp(20), dp(20))
        root.gravity = Gravity.CENTER_HORIZONTAL

        val modes = LinearLayout(this)
        modes.orientation = LinearLayout.HORIZONTAL
        modes.gravity = Gravity.CENTER_VERTICAL
        modes.background = rounded(CARD, 15)
        modes.setPadding(dp(5), dp(5), dp(5), dp(5))

        val aiButton = Button(this)
        aiButton.text = "AI 语音助手"
        aiButton.textSize = 15f
        aiButton.isAllCaps = false
        aiButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        aiButton.setTextColor(GREEN)
        aiButton.background = rounded(CARD, 12)
        aiButton.setOnClickListener { openAiAssistant() }
        modes.addView(aiButton, LinearLayout.LayoutParams(0, dp(40), 1f))

        val usbButton = Button(this)
        usbButton.text = "USB 音响"
        usbButton.textSize = 15f
        usbButton.isAllCaps = false
        usbButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        usbButton.setTextColor(INK)
        usbButton.background = rounded(GREEN, 12)
        val usbLp = LinearLayout.LayoutParams(0, dp(40), 1f)
        usbLp.leftMargin = dp(6)
        modes.addView(usbButton, usbLp)
        val modesLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(50))
        modesLp.bottomMargin = dp(2)
        root.addView(modes, modesLp)

        val title = TextView(this)
        title.text = "小逸 USB 音响"
        title.textSize = 32f
        title.setTextColor(GREEN)
        title.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        title.gravity = Gravity.CENTER_HORIZONTAL
        val titleLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        titleLp.topMargin = dp(16)
        titleLp.bottomMargin = dp(8)
        root.addView(title, titleLp)

        val subtitle = TextView(this)
        subtitle.text = "手机麦克风 → 电脑    |    电脑声音 → 手机扬声器"
        subtitle.textSize = 15f
        subtitle.setTextColor(MUTED)
        subtitle.gravity = Gravity.CENTER_HORIZONTAL
        val subLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        subLp.bottomMargin = dp(18)
        root.addView(subtitle, subLp)

        val card = LinearLayout(this)
        card.orientation = LinearLayout.VERTICAL
        card.gravity = Gravity.CENTER_HORIZONTAL
        card.background = rounded(Color.rgb(16, 38, 34), 18)
        card.setPadding(dp(24), dp(24), dp(24), dp(24))

        stateTitle = TextView(this)
        stateTitle.text = "未连接"
        stateTitle.textSize = 26f
        stateTitle.setTextColor(WARM)
        stateTitle.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        stateTitle.gravity = Gravity.CENTER_HORIZONTAL
        card.addView(stateTitle)

        stateDetail = TextView(this)
        stateDetail.text = "正在启动 USB 音频桥…"
        stateDetail.textSize = 16f
        stateDetail.setTextColor(TEXT)
        stateDetail.gravity = Gravity.CENTER_HORIZONTAL
        val detailLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        detailLp.topMargin = dp(10)
        card.addView(stateDetail, detailLp)

        val hint = TextView(this)
        hint.text = "电脑端运行音频桥并建立 USB 端口转发后自动连接"
        hint.textSize = 13f
        hint.setTextColor(MUTED)
        hint.gravity = Gravity.CENTER_HORIZONTAL
        val hintLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        hintLp.topMargin = dp(10)
        card.addView(hint, hintLp)
        val cardLp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        root.addView(card, cardLp)

        mainButton = Button(this)
        mainButton.text = "启动音频桥"
        mainButton.textSize = 22f
        mainButton.isAllCaps = false
        mainButton.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        mainButton.setTextColor(INK)
        mainButton.background = rounded(GREEN, 30)
        mainButton.setOnClickListener {
            if (running) stopBridge("音频桥已停止") else startBridge()
        }
        val buttonLp = LinearLayout.LayoutParams((resources.displayMetrics.widthPixels * 0.9f).toInt(), dp(70))
        buttonLp.topMargin = dp(18)
        root.addView(mainButton, buttonLp)

        val desc = TextView(this)
        desc.text = "手机端只负责录音上传和播放回传音频；识别、对话和朗读由电脑端的语音软件完成。"
        desc.textSize = 14f
        desc.setTextColor(MUTED)
        desc.gravity = Gravity.CENTER_HORIZONTAL
        desc.setLineSpacing(0f, 1.25f)
        val descLp = LinearLayout.LayoutParams((resources.displayMetrics.widthPixels * 0.9f).toInt(), LinearLayout.LayoutParams.WRAP_CONTENT)
        descLp.topMargin = dp(16)
        root.addView(desc, descLp)

        val spacer = View(this)
        root.addView(spacer, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))

        val footer = TextView(this)
        footer.text = "小逸 USB 音响 · 2.2.1"
        footer.textSize = 12f
        footer.setTextColor(Color.rgb(93, 120, 114))
        footer.gravity = Gravity.CENTER_HORIZONTAL
        root.addView(footer)
        return root
    }

    private fun updateUi(title: String, color: Int, detail: String) {
        ui.post {
            if (destroyed) return@post
            stateTitle.text = title
            stateTitle.setTextColor(color)
            stateDetail.text = detail
            mainButton.text = if (running) "停止音频桥" else "启动音频桥"
            mainButton.background = rounded(if (running) WARM else GREEN, 30)
            mainButton.setTextColor(INK)
        }
    }

    private fun startBridge() {
        if (destroyed || running || starting) return
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            stateDetail.text = "需要麦克风权限，授权后自动重试"
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
            return
        }
        clearReconnect()
        starting = true
        val gen = ++generation
        updateUi("未连接", WARM, "正在连接电脑音频桥…")
        Thread {
            var mic: Socket? = null
            var spk: Socket? = null
            var rec: AudioRecord? = null
            var track: AudioTrack? = null
            try {
                mic = Socket()
                mic.tcpNoDelay = true
                mic.connect(InetSocketAddress("127.0.0.1", MIC_PORT), 3000)
                spk = Socket()
                spk.tcpNoDelay = true
                spk.connect(InetSocketAddress("127.0.0.1", SPK_PORT), 3000)
                if (destroyed || gen != generation) {
                    closeQuietly(mic); closeQuietly(spk)
                    return@Thread
                }
                track = createAudioTrack()
                rec = createAudioRecord()
                if (destroyed || gen != generation) {
                    releaseQuietly(rec); releaseQuietly(track)
                    closeQuietly(mic); closeQuietly(spk)
                    return@Thread
                }
                micSocket = mic
                speakerSocket = spk
                audioRecord = rec
                audioTrack = track
                lastSpeakerAt = SystemClock.elapsedRealtime()
                running = true
                connected = true
                starting = false
                updateUi("已连接", GREEN, "USB 音频桥已连接：麦克风上传中，扬声器播放中")
                ui.removeCallbacks(watchdog)
                ui.post(watchdog)

                val micSocketLocal = mic
                val speakerSocketLocal = spk
                val recLocal = rec
                val trackLocal = track
                Thread {
                    val buf = ByteArray(640)
                    try {
                        val out = micSocketLocal.getOutputStream()
                        while (!destroyed && running && generation == gen) {
                            val n = recLocal.read(buf, 0, buf.size)
                            if (n > 0) out.write(buf, 0, n)
                            else if (n < 0) break
                        }
                    } catch (e: Throwable) {
                        if (!destroyed && running && generation == gen) handleLinkLost("麦克风上传连接断开，正在重连…")
                    }
                }.start()

                Thread {
                    val buf = ByteArray(4096)
                    var carry = -1
                    try {
                        val input = speakerSocketLocal.getInputStream()
                        while (!destroyed && running && generation == gen) {
                            val n = input.read(buf)
                            if (n > 0) {
                                lastSpeakerAt = SystemClock.elapsedRealtime()
                                val total = n + if (carry >= 0) 1 else 0
                                val out = ByteArray(total)
                                if (carry >= 0) out[0] = carry.toByte()
                                System.arraycopy(buf, 0, out, if (carry >= 0) 1 else 0, n)
                                val even = total - (total % 2)
                                if (even > 0) trackLocal.write(out, 0, even)
                                carry = if (total % 2 == 1) out[total - 1].toInt() and 0xFF else -1
                            } else if (n < 0) {
                                break
                            }
                        }
                    } catch (e: Throwable) {
                        if (!destroyed && running && generation == gen) handleLinkLost("扬声器播放失败，正在重连…")
                    } finally {
                        if (!destroyed && running && generation == gen) handleLinkLost("USB 音频链路断开，正在重连…")
                    }
                }.start()
            } catch (e: Throwable) {
                Log.w(TAG, "start bridge failed: " + (e.message ?: e.javaClass.simpleName))
                releaseQuietly(rec)
                releaseQuietly(track)
                closeQuietly(mic)
                closeQuietly(spk)
                if (!destroyed && gen == generation) {
                    starting = false
                    running = false
                    connected = false
                    val code = if (e is java.net.SocketTimeoutException || e is java.net.ConnectException) "未连接" else "连接失败"
                    updateUi("未连接", WARM, "等待电脑音频桥（$code）")
                    scheduleReconnect()
                }
            }
        }.start()
    }

    private fun createAudioTrack(): AudioTrack {
        val min = AudioTrack.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setBufferSizeInBytes(maxOf(min * 4, 6400))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
        if (track.state != AudioTrack.STATE_INITIALIZED) {
            track.release()
            throw IllegalStateException("AudioTrack 初始化失败")
        }
        track.play()
        return track
    }

    private fun createAudioRecord(): AudioRecord {
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min * 2, 4096)
        )
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            throw IllegalStateException("AudioRecord 初始化失败")
        }
        rec.startRecording()
        return rec
    }

    private fun stopBridge(message: String) {
        generation += 1
        running = false
        connected = false
        starting = false
        clearReconnect()
        ui.removeCallbacks(watchdog)
        val rec = audioRecord
        audioRecord = null
        releaseQuietly(rec)
        val track = audioTrack
        audioTrack = null
        releaseQuietly(track)
        val mic = micSocket
        micSocket = null
        closeQuietly(mic)
        val spk = speakerSocket
        speakerSocket = null
        closeQuietly(spk)
        if (!destroyed) updateUi("未连接", WARM, message)
    }

    private fun handleLinkLost(message: String) {
        ui.post {
            if (destroyed) return@post
            val shouldReconnect = running || starting
            stopBridge(message)
            if (shouldReconnect) scheduleReconnect()
        }
    }

    private fun scheduleReconnect() {
        if (destroyed) return
        clearReconnect()
        ui.postDelayed(reconnect, RECONNECT_DELAY_MS)
    }

    private fun clearReconnect() {
        ui.removeCallbacks(reconnect)
    }

    private fun releaseQuietly(rec: AudioRecord?) {
        if (rec == null) return
        try { rec.stop() } catch (e: Throwable) {}
        try { rec.release() } catch (e: Throwable) {}
    }

    private fun releaseQuietly(track: AudioTrack?) {
        if (track == null) return
        try { track.stop() } catch (e: Throwable) {}
        try { track.release() } catch (e: Throwable) {}
    }

    private fun closeQuietly(socket: Socket?) {
        if (socket == null) return
        try { socket.close() } catch (e: Throwable) {}
    }

    private fun openAiAssistant() {
        resumeOnStart = false
        stopBridge("已切换到 AI 语音助手")
        finish()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_AUDIO) {
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                startBridge()
            } else {
                updateUi("未连接", WARM, "需要麦克风权限，授权后自动重试")
            }
        }
    }
}

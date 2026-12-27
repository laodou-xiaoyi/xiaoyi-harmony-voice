package com.k2fsa.sherpa.onnx

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.Camera
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File

class CameraActivity : Activity(), SurfaceHolder.Callback {
    companion object {
        const val EXTRA_PATH = "photo_path"
        const val EXTRA_FACING = "photo_facing"
        const val EXTRA_ORIENTATION = "photo_orientation"
    }

    private var camera: Camera? = null
    private var surfaceView: SurfaceView? = null
    private var surfaceReady = false
    private var facing = Camera.CameraInfo.CAMERA_FACING_BACK
    private var orientation = 90
    private lateinit var hint: TextView
    private lateinit var captureButton: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.statusBarColor = Color.rgb(11, 24, 22)
        window.navigationBarColor = Color.rgb(11, 24, 22)
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            setResult(RESULT_CANCELED)
            finish()
            return
        }
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        root.setBackgroundColor(Color.rgb(11, 24, 22))
        hint = TextView(this)
        hint.text = "后置摄像头 · 对准要给AI看的东西，再点“拍这张”。"
        hint.textSize = 18f
        hint.setTextColor(Color.rgb(236, 245, 242))
        hint.gravity = Gravity.CENTER
        hint.setPadding(24, 24, 24, 12)
        root.addView(hint, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val previewHolder = FrameLayout(this)
        surfaceView = SurfaceView(this)
        previewHolder.addView(surfaceView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(previewHolder, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val row = LinearLayout(this)
        row.orientation = LinearLayout.HORIZONTAL
        row.gravity = Gravity.CENTER
        row.setPadding(12, 16, 12, 24)
        val switchButton = Button(this)
        switchButton.text = "切换前/后"
        switchButton.isAllCaps = false
        switchButton.setOnClickListener { switchCamera() }
        row.addView(switchButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        captureButton = Button(this)
        captureButton.text = "拍这张"
        captureButton.isAllCaps = false
        captureButton.setOnClickListener { takePhoto() }
        row.addView(captureButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val cancelButton = Button(this)
        cancelButton.text = "取消"
        cancelButton.isAllCaps = false
        cancelButton.setOnClickListener { finish() }
        row.addView(cancelButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        setContentView(root)
        surfaceView!!.holder.addCallback(this)
    }

    override fun onResume() {
        super.onResume()
        if (surfaceReady && camera == null) openCamera(facing)
    }

    override fun onPause() {
        releaseCamera()
        super.onPause()
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        surfaceReady = true
        openCamera(facing)
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {}

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surfaceReady = false
        releaseCamera()
    }

    private fun releaseCamera() {
        try { camera?.stopPreview() } catch (e: Throwable) {}
        try { camera?.release() } catch (e: Throwable) {}
        camera = null
    }

    private fun findCameraId(wantedFacing: Int): Int {
        val info = Camera.CameraInfo()
        for (i in 0 until Camera.getNumberOfCameras()) {
            Camera.getCameraInfo(i, info)
            if (info.facing == wantedFacing) return i
        }
        return -1
    }

    private fun displayOrientation(face: Int, orientation: Int): Int {
        val deg = when (windowManager.defaultDisplay.rotation) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }
        return if (face == Camera.CameraInfo.CAMERA_FACING_FRONT) (360 - (orientation + deg) % 360) % 360 else (orientation - deg + 360) % 360
    }

    private fun openCamera(wantedFacing: Int) {
        if (!surfaceReady) return
        releaseCamera()
        val id = findCameraId(wantedFacing)
        if (id < 0) {
            hint.text = "没有找到这个摄像头。"
            return
        }
        try {
            val cam = Camera.open(id)
            val info = Camera.CameraInfo()
            Camera.getCameraInfo(id, info)
            cam.setDisplayOrientation(displayOrientation(info.facing, info.orientation))
            val params = cam.parameters
            try {
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)
                cam.parameters = params
            } catch (e: Throwable) {
                Log.e("XiaoyiVoice", "optional focus mode failed", e)
            }
            cam.setPreviewDisplay(surfaceView!!.holder)
            cam.startPreview()
            camera = cam
            facing = wantedFacing
            orientation = info.orientation
            hint.text = if (facing == Camera.CameraInfo.CAMERA_FACING_FRONT) "前置摄像头 · 对准后点“拍这张”。" else "后置摄像头 · 对准要给AI看的东西，再点“拍这张”。"
        } catch (e: Throwable) {
            releaseCamera()
            hint.text = "摄像头打开失败：" + (e.message ?: e.javaClass.simpleName)
        }
    }

    private fun switchCamera() {
        val next = if (facing == Camera.CameraInfo.CAMERA_FACING_BACK) Camera.CameraInfo.CAMERA_FACING_FRONT else Camera.CameraInfo.CAMERA_FACING_BACK
        openCamera(next)
    }

    private fun takePhoto() {
        val cam = camera ?: return
        captureButton.isEnabled = false
        captureButton.text = "正在拍…"
        try {
            cam.takePicture(null, null) { data, _ ->
                try {
                    if (data == null || data.isEmpty()) throw IllegalStateException("没有拿到照片数据")
                    val file = File(filesDir, "camera_last.jpg")
                    file.writeBytes(data)
                    val out = Intent()
                    out.putExtra(EXTRA_PATH, file.absolutePath)
                    out.putExtra(EXTRA_FACING, if (facing == Camera.CameraInfo.CAMERA_FACING_FRONT) "front" else "back")
                    out.putExtra(EXTRA_ORIENTATION, orientation)
                    setResult(RESULT_OK, out)
                    finish()
                } catch (e: Throwable) {
                    captureButton.isEnabled = true
                    captureButton.text = "拍这张"
                    hint.text = "拍照失败：" + (e.message ?: e.javaClass.simpleName)
                }
            }
        } catch (e: Throwable) {
            captureButton.isEnabled = true
            captureButton.text = "拍这张"
            hint.text = "拍照失败：" + (e.message ?: e.javaClass.simpleName)
        }
    }
}

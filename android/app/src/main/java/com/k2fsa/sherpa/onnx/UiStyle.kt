package com.k2fsa.sherpa.onnx

import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Outline
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.view.View
import android.view.ViewOutlineProvider

object XiaoyiUi {
    val Mint = intArrayOf(0xFFB2FFE8.toInt(), 0xFF68ECC4.toInt(), 0xFF2F9F82.toInt(), 0xFFDDFFF6.toInt())
    val Warm = intArrayOf(0xFFFFD1B8.toInt(), 0xFFF48C6C.toInt(), 0xFFBF5B40.toInt(), 0xFFFFE6D8.toInt())
    val Dark = intArrayOf(0xFF2A5A4F.toInt(), 0xFF193B34.toInt(), 0xFF0D2420.toInt(), 0xFF3B7567.toInt())
    val Inactive = intArrayOf(0xFF21483F.toInt(), 0xFF132F29.toInt(), 0xFF0B211D.toInt(), 0xFF2B5A4F.toInt())
    val WarmDark = intArrayOf(0xFF4B3B30.toInt(), 0xFF2C251F.toInt(), 0xFF1B1612.toInt(), 0xFF6A513F.toInt())
    val Red = intArrayOf(0xFF8A4852.toInt(), 0xFF5A2F35.toInt(), 0xFF39191E.toInt(), 0xFFA76570.toInt())
    val Off = intArrayOf(0xFF5F7871.toInt(), 0xFF465C56.toInt(), 0xFF354844.toInt(), 0xFF6C857E.toInt())
    val Track = intArrayOf(0xFF071510.toInt(), 0xFF0D241F.toInt(), 0xFF17352F.toInt(), 0xFF22483F.toInt())

    private fun shade(color: Int, factor: Float): Int = Color.argb(
        Color.alpha(color),
        (Color.red(color) * factor).toInt().coerceIn(0, 255),
        (Color.green(color) * factor).toInt().coerceIn(0, 255),
        (Color.blue(color) * factor).toInt().coerceIn(0, 255)
    )

    private fun gradient(colors: IntArray, radiusDp: Int, density: Float, factor: Float = 1f): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            orientation = GradientDrawable.Orientation.TOP_BOTTOM
            this.colors = intArrayOf(shade(colors[0], factor), shade(colors[1], factor), shade(colors[2], factor))
            cornerRadius = radiusDp * density
            setStroke((1f * density).toInt().coerceAtLeast(1), shade(colors[3], factor))
        }

    fun applyRaised(view: View, colors: IntArray, radiusDp: Int, elevationDp: Int) {
        val density = view.resources.displayMetrics.density
        val normal = gradient(colors, radiusDp, density)
        val pressed = gradient(colors, radiusDp, density, 0.85f)
        val disabled = gradient(colors, radiusDp, density, 0.55f)
        val states = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), pressed)
            addState(intArrayOf(android.R.attr.state_enabled), normal)
            addState(intArrayOf(), disabled)
        }
        view.background = RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), states, null)
        view.stateListAnimator = null
        view.elevation = elevationDp * density
        view.outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(v: View, outline: Outline) {
                if (v.width > 0 && v.height > 0) outline.setRoundRect(0, 0, v.width, v.height, radiusDp * density)
            }
        }
    }

    fun applyInset(view: View, colors: IntArray, radiusDp: Int) {
        val density = view.resources.displayMetrics.density
        view.background = gradient(colors, radiusDp, density)
        view.elevation = 0f
    }
}

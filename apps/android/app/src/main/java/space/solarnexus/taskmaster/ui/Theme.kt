package space.solarnexus.taskmaster.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import uniffi.taskmaster_mobile.Priority
import uniffi.taskmaster_mobile.Stage

/**
 * The clean look's colours (ADR 039), as the iPhone app has them (apps/ios/App/Theme.swift):
 * where a desktop token was below 4.5:1 on its ground it is a step darker (light) or
 * lighter (dark).
 */
@Immutable
data class Palette(
    val ink: Color,
    val ink2: Color,
    val ink3: Color,
    val ground: Color,
    val raised: Color,
    val grouped: Color,
    val fill: Color,
    val line: Color,
    val accent: Color,
    val accentText: Color,
    val accentSoft: Color,
    val danger: Color,
    val high: Color,
    val done: Color,
    val progressSoft: Color,
    val progressInk: Color,
    val highSoft: Color,
    val highInk: Color,
    val blockSoft: Color,
    val blockInk: Color,
) {
    /** A project's colour, or the ink's when it has none. */
    fun project(hex: String?): Color = parseHex(hex) ?: ink3

    /** The check's colour for a task of this priority. */
    fun check(priority: Priority): Color =
        when (priority) {
            Priority.URGENT -> danger
            Priority.HIGH -> high
            Priority.NORMAL, Priority.LOW -> ink3
        }

    /** A status chip's ground and ink for a stage. */
    fun stage(stage: Stage): Pair<Color, Color> =
        when (stage) {
            Stage.IN_PROGRESS -> progressSoft to progressInk
            Stage.DONE -> done.copy(alpha = 0.14f) to done
            Stage.CANCELLED -> fill to ink3
            Stage.BACKLOG, Stage.TODO -> fill to ink2
        }
}

private fun rgb(value: Long, alpha: Float = 1f) = Color(value or 0xFF000000).copy(alpha = alpha)

val LightPalette =
    Palette(
        ink = rgb(0x37352F),
        ink2 = rgb(0x6B6A66),
        ink3 = rgb(0x8A8984),
        ground = rgb(0xFFFFFF),
        raised = rgb(0xFFFFFF),
        grouped = rgb(0xF7F7F5),
        fill = rgb(0x37352F, 0.055f),
        line = rgb(0x37352F, 0.09f),
        accent = rgb(0x2383E2),
        accentText = rgb(0x1A6FC4),
        accentSoft = rgb(0xEEF5FD),
        danger = rgb(0xC23F3A),
        high = rgb(0xB35C0E),
        done = rgb(0x448361),
        progressSoft = rgb(0xE3EEFB),
        progressInk = rgb(0x1A5FA8),
        highSoft = rgb(0xFBECDD),
        highInk = rgb(0x8F4A0B),
        blockSoft = rgb(0xDCEBFB),
        blockInk = rgb(0x174F8C),
    )

val DarkPalette =
    Palette(
        ink = rgb(0xE8E7E4),
        ink2 = rgb(0xA3A29E),
        ink3 = rgb(0x82817D),
        ground = rgb(0x191919),
        raised = rgb(0x2A2A2A),
        grouped = rgb(0x191919),
        fill = rgb(0xFFFFFF, 0.07f),
        line = rgb(0xFFFFFF, 0.085f),
        accent = rgb(0x3B91EA),
        accentText = rgb(0x5AA3EE),
        accentSoft = rgb(0x3B91EA, 0.16f),
        danger = rgb(0xEB6F68),
        high = rgb(0xE0893B),
        done = rgb(0x55B080),
        progressSoft = rgb(0x3B91EA, 0.16f),
        progressInk = rgb(0x8CBDF2),
        highSoft = rgb(0xE0893B, 0.16f),
        highInk = rgb(0xEFA767),
        blockSoft = rgb(0x3B91EA, 0.24f),
        blockInk = rgb(0xCFE3FA),
    )

val LocalPalette = staticCompositionLocalOf { LightPalette }

/** The app's palette: `Theme.colors.ink` and so on. */
object Theme {
    val colors: Palette
        @Composable get() = LocalPalette.current
}

/** `#rrggbb` (or `#rgb`) to a colour; null for anything else. */
fun parseHex(hex: String?): Color? {
    val digits = hex?.trim()?.removePrefix("#") ?: return null
    val full =
        when (digits.length) {
            3 -> digits.map { "$it$it" }.joinToString("")
            6 -> digits
            else -> return null
        }
    return full.toLongOrNull(16)?.let { rgb(it) }
}

@Composable
fun TaskMasterTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val p = if (dark) DarkPalette else LightPalette
    val scheme =
        if (dark) {
            darkColorScheme(
                primary = p.accent,
                onPrimary = Color.White,
                primaryContainer = p.accentSoft,
                onPrimaryContainer = p.accentText,
                secondaryContainer = p.accentSoft,
                onSecondaryContainer = p.accentText,
                background = p.ground,
                onBackground = p.ink,
                surface = p.ground,
                onSurface = p.ink,
                surfaceVariant = p.raised,
                onSurfaceVariant = p.ink2,
                surfaceContainer = p.raised,
                surfaceContainerLow = p.ground,
                surfaceContainerHigh = p.raised,
                outline = p.ink3,
                outlineVariant = p.line,
                error = p.danger,
            )
        } else {
            lightColorScheme(
                primary = p.accent,
                onPrimary = Color.White,
                primaryContainer = p.accentSoft,
                onPrimaryContainer = p.accentText,
                secondaryContainer = p.accentSoft,
                onSecondaryContainer = p.accentText,
                background = p.ground,
                onBackground = p.ink,
                surface = p.ground,
                onSurface = p.ink,
                surfaceVariant = p.grouped,
                onSurfaceVariant = p.ink2,
                surfaceContainer = p.grouped,
                surfaceContainerLow = p.ground,
                surfaceContainerHigh = p.grouped,
                outline = p.ink3,
                outlineVariant = p.line,
                error = p.danger,
            )
        }
    CompositionLocalProvider(LocalPalette provides p) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}

package app.pawsitivemileage.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import app.pawsitivemileage.data.ThemeChoice

private val Light = lightColorScheme(primary = Color(0xFF2E6B4F), secondary = Color(0xFF8A5A2B))
private val Dark = darkColorScheme(primary = Color(0xFF8FD3B0), secondary = Color(0xFFE6B98A))

/** Chart and status colors, the web app's; the rest of the scheme follows the phone's wallpaper */
data class DataColors(val first: Color, val second: Color, val third: Color, val good: Color, val warning: Color)

private val LightData = DataColors(Color(0xFFC7773F), Color(0xFFA65A26), Color(0xFFD9A877), good = Color(0xFF3F7D4C), warning = Color(0xFFA65A26))
private val DarkData = DataColors(Color(0xFFF0C49A), Color(0xFFD48A52), Color(0xFFB8875A), good = Color(0xFF8FD19E), warning = Color(0xFFE5A36C))

val LocalDataColors = staticCompositionLocalOf { LightData }

@Composable
fun ThemeChoice.isDark(): Boolean = when (this) {
    ThemeChoice.SYSTEM -> isSystemInDarkTheme()
    ThemeChoice.LIGHT -> false
    ThemeChoice.DARK -> true
}

@Composable
fun PawsitiveTheme(dark: Boolean, content: @Composable () -> Unit) {
    val colors = when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val context = LocalContext.current
            if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        dark -> Dark
        else -> Light
    }
    CompositionLocalProvider(LocalDataColors provides if (dark) DarkData else LightData) {
        MaterialTheme(colorScheme = colors, content = content)
    }
}

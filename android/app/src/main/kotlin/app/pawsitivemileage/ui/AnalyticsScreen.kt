package app.pawsitivemileage.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import app.pawsitivemileage.api.ApiClient
import app.pawsitivemileage.api.call
import app.pawsitivemileage.api.generated.models.AnalyticsDashboard
import app.pawsitivemileage.api.generated.models.SummaryCard
import app.pawsitivemileage.api.generated.models.SummaryCardRequest
import app.pawsitivemileage.api.generated.models.YearOverYearSummariesInner
import app.pawsitivemileage.data.GarageVehicle
import app.pawsitivemileage.data.Outbox
import app.pawsitivemileage.data.Transfers
import app.pawsitivemileage.ui.components.BarChart
import app.pawsitivemileage.ui.components.ChartPoint
import app.pawsitivemileage.ui.components.Choice
import app.pawsitivemileage.ui.components.ErrorText
import app.pawsitivemileage.ui.components.LineChart
import app.pawsitivemileage.ui.components.Panel
import app.pawsitivemileage.ui.components.ScrollScreen
import app.pawsitivemileage.ui.theme.LocalDataColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.LocalDate
import java.util.Locale

private const val OFFLINE_ANALYTICS = "You're offline. Connect to see analytics."

/** Trends over time, a summary image for a year, and the years side by side. Needs a connection. */
@Composable
fun AnalyticsScreen(vehicle: GarageVehicle, api: ApiClient, outbox: Outbox, onBack: () -> Unit) {
    var dashboard by remember { mutableStateOf<AnalyticsDashboard?>(null) }
    var years by remember { mutableStateOf<List<YearOverYearSummariesInner>>(emptyList()) }
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(vehicle.vehicleId) {
        runCatching { call { api.analytics.getAnalytics(vehicle.vehicleId) }.`data` }
            .onSuccess { dashboard = it }.onFailure { problem = friendlyError(it, OFFLINE_ANALYTICS) }
        runCatching { call { api.analytics.getYearOverYear(vehicle.vehicleId) }.`data`.summaries }.onSuccess { years = it }
    }
    ScrollScreen("Analytics", onBack) {
        Text("${vehicle.nickname} · ${vehicle.description}", style = MaterialTheme.typography.bodyMedium)
        val d = dashboard
        when {
            problem != null -> ErrorText(problem!!)
            d == null -> Text("Loading…")
            d.mpgOverTime.isEmpty() && d.monthlySpending.isEmpty() && d.costPerMileTrend.isEmpty() && d.pricePerGallonTrend.isEmpty() ->
                Text("No analytics yet. Log fill-ups to see charts and trends.")
            else -> {
                Charts(d)
                Text("Year in review", style = MaterialTheme.typography.titleMedium)
                SummarySection(vehicle, api, outbox)
                if (years.isNotEmpty()) YearsSection(years)
            }
        }
    }
}

@Composable
private fun Charts(d: AnalyticsDashboard) {
    val colors = LocalDataColors.current
    val dollars: (Double) -> String = { "$%.2f".format(Locale.US, it) }
    if (d.mpgOverTime.isNotEmpty()) Panel {
        val points = remember(d) { d.mpgOverTime.map { datePoint(it.date, it.mpg) } }
        LineChart("MPG over time", points, colors.first, { "%.1f mpg".format(Locale.US, it) }, axis = { "%.0f".format(Locale.US, it) })
    }
    if (d.monthlySpending.isNotEmpty()) Panel {
        val points = remember(d) { d.monthlySpending.mapIndexed { i, m -> ChartPoint(i.toDouble(), Format.month(m.month), m.totalSpent) } }
        BarChart("Monthly fuel spending", points, colors.second, dollars, axis = { "$%.0f".format(Locale.US, it) })
    }
    if (d.costPerMileTrend.isNotEmpty()) Panel {
        LineChart("Cost per mile", remember(d) { d.costPerMileTrend.map { datePoint(it.date, it.costPerMile) } }, colors.first, dollars)
    }
    if (d.pricePerGallonTrend.isNotEmpty()) Panel {
        LineChart("Cost per gallon", remember(d) { d.pricePerGallonTrend.map { datePoint(it.date, it.pricePerGallon) } }, colors.second, dollars)
    }
}

/** The summary's figures, in the order they're shown */
fun summaryFigures(s: SummaryCard): List<Pair<String, String>> = listOf(
    "Total miles" to Format.count(s.totalMiles),
    "Fuel cost" to Format.money(s.totalFuelCost),
    "Average MPG" to (s.averageMpg?.let { "%.1f".format(Locale.US, it) } ?: "—"),
    "Fill-ups" to Format.count(s.fillupCount),
    "Maintenance" to Format.money(s.totalMaintenanceCost),
)

private val CardTop = Color(0xFF2A241F)
private val CardBottom = Color(0xFF171411)
private val CardTitle = Color(0xFFF0C49A)
private val CardText = Color(0xFFEEEAE4)

@Composable
private fun SummarySection(vehicle: GarageVehicle, api: ApiClient, outbox: Outbox) {
    val thisYear = LocalDate.now().year
    var year by remember { mutableIntStateOf(thisYear) }
    var summary by remember { mutableStateOf<SummaryCard?>(null) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val saveAs = rememberSaveAs { }

    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Choice(year, List(6) { thisYear - it }, Int::toString, enabled = !busy) { year = it }
        Button(enabled = !busy, onClick = {
            scope.launch {
                busy = true
                problem = null
                runCatching { call { api.analytics.getSummaryCard(vehicle.vehicleId, SummaryCardRequest(year.toDouble())) }.`data` }
                    .onSuccess { summary = it }.onFailure { problem = friendlyError(it, OFFLINE_ANALYTICS) }
                busy = false
            }
        }) { Text(if (busy) "Generating…" else "Generate summary") }
    }
    problem?.let { ErrorText(it) }
    val s = summary ?: return
    Column(
        Modifier.fillMaxWidth().background(Brush.linearGradient(listOf(CardTop, CardBottom)), RoundedCornerShape(16.dp)).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(vehicle.nickname, style = MaterialTheme.typography.titleLarge, color = CardTitle)
        Text("${s.year.toInt()} Year in Review", color = CardText)
        summaryFigures(s).chunked(2).forEach { pair ->
            Row(Modifier.fillMaxWidth()) {
                pair.forEach { (label, value) ->
                    Column(Modifier.weight(1f)) {
                        Text(label, style = MaterialTheme.typography.labelMedium, color = CardText)
                        Text(value, style = MaterialTheme.typography.titleLarge, fontFamily = FontFamily.Monospace, color = CardText)
                    }
                }
            }
        }
    }
    suspend fun image(): File = withContext(Dispatchers.Default) {
        outbox.newFile("${Transfers.slug(vehicle.nickname)}-${s.year.toInt()}-summary.png").also { file ->
            file.outputStream().use { summaryImage(vehicle.nickname, s).compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = { scope.launch { saveAs(image()) } }) { Text("Save image") }
        OutlinedButton(onClick = {
            scope.launch {
                context.share(
                    image(),
                    "${vehicle.nickname} drove ${Format.count(s.totalMiles)} miles in ${s.year.toInt()}" + s.averageMpg?.let { " and averaged %.1f MPG".format(Locale.US, it) }.orEmpty() + ".",
                )
            }
        }) { Text("Share") }
    }
}

/** The summary as a 1080 × 1080 image */
private fun summaryImage(nickname: String, s: SummaryCard): Bitmap {
    val size = 1080
    val margin = 90f
    val bitmap = createBitmap(size, size)
    val canvas = Canvas(bitmap)
    fun argb(c: Color, alpha: Int = 255) = android.graphics.Color.argb(alpha, (c.red * 255).toInt(), (c.green * 255).toInt(), (c.blue * 255).toInt())
    canvas.drawPaint(Paint().apply { shader = LinearGradient(0f, 0f, size.toFloat(), size.toFloat(), argb(CardTop), argb(CardBottom), Shader.TileMode.CLAMP) })
    fun text(text: String, x: Float, y: Float, textSize: Float, color: Int, face: Typeface = Typeface.DEFAULT, maxWidth: Float = size - 2 * margin) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.textSize = textSize; this.color = color; typeface = face }
        val width = paint.measureText(text)
        if (width > maxWidth) paint.textSize = textSize * maxWidth / width
        canvas.drawText(text, x, y, paint)
    }
    text(nickname, margin, 180f, 84f, argb(CardTitle), Typeface.DEFAULT_BOLD)
    text("${s.year.toInt()} Year in Review", margin, 250f, 44f, argb(CardText, 210))
    summaryFigures(s).forEachIndexed { i, (label, value) ->
        val x = margin + (i % 2) * (size - 2 * margin) / 2
        val y = 410f + (i / 2) * 190f
        text(label, x, y, 34f, argb(CardText, 180))
        text(value, x, y + 72f, 64f, argb(CardText), Typeface.create(Typeface.MONOSPACE, Typeface.BOLD), maxWidth = 420f)
    }
    text("PawsitiveMileage", margin, size - margin, 32f, argb(CardText, 130))
    return bitmap
}

@Composable
private fun YearsSection(years: List<YearOverYearSummariesInner>) {
    Text("Year over year", style = MaterialTheme.typography.titleMedium)
    if (years.size > 1) {
        // The latest year against the one before it
        val trends = years.last().trends
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Trend("Spending", trends.totalSpent.value, upIsGood = false)
            Trend("MPG", trends.averageMpg.value, upIsGood = true)
            Trend("Miles", trends.totalMiles.value, upIsGood = true)
        }
    }
    years.reversed().forEach { y ->
        Panel {
            Text(y.year, style = MaterialTheme.typography.titleMedium)
            listOf(
                "Fuel" to Format.money(y.totalSpent),
                "Gallons" to "%.1f".format(Locale.US, y.totalGallons),
                "Average MPG" to (y.averageMpg?.let { "%.1f".format(Locale.US, it) } ?: "—"),
                "Miles" to Format.count(y.totalMiles),
                "Maintenance" to Format.money(y.maintenanceCost),
            ).forEach { (label, value) ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(label, style = MaterialTheme.typography.bodyMedium)
                    Text(value, style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace)
                }
            }
        }
    }
}

@Composable
private fun Trend(label: String, direction: String, upIsGood: Boolean) {
    val colors = LocalDataColors.current
    val (arrow, color) = when (direction) {
        "up" -> "▲" to if (upIsGood) colors.good else colors.warning
        "down" -> "▼" to if (upIsGood) colors.warning else colors.good
        else -> "–" to MaterialTheme.colorScheme.onSurfaceVariant
    }
    Text("$arrow $label $direction", style = MaterialTheme.typography.labelLarge, color = color)
}

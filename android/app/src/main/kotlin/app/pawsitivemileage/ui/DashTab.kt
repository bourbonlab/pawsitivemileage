package app.pawsitivemileage.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.Reminder
import app.pawsitivemileage.ui.components.Caption
import app.pawsitivemileage.ui.components.ChartPoint
import app.pawsitivemileage.ui.components.ErrorText
import app.pawsitivemileage.ui.components.Gauge
import app.pawsitivemileage.ui.components.LineChart
import app.pawsitivemileage.ui.components.Panel
import app.pawsitivemileage.ui.theme.LocalDataColors
import java.time.LocalDate
import java.util.Locale
import kotlin.math.abs

/** A value on a date, for the line charts */
fun datePoint(date: String, value: Double) =
    ChartPoint(runCatching { LocalDate.parse(date.take(10)).toEpochDay().toDouble() }.getOrDefault(0.0), Format.day(date), value)

/** The vehicle at a glance: odometer, gauges, fuel economy, service and the latest fill-ups */
@Composable
fun DashTab(
    fillups: List<Fillup>?,
    reminders: List<Reminder>,
    error: String?,
    onOpen: (Fillup) -> Unit,
    onAllFillups: () -> Unit,
    onAllMaintenance: () -> Unit,
) {
    val colors = LocalDataColors.current
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp, 16.dp, 16.dp, 96.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        error?.let { ErrorText(it) }
        if (fillups == null) {
            if (error == null) Text("Loading…")
            return@Column
        }
        if (fillups.isEmpty()) {
            Panel {
                Text("No fill-ups yet", style = MaterialTheme.typography.titleMedium)
                Text("Log a fill-up and the gauges come to life.")
            }
            Service(reminders, onAllMaintenance)
            return@Column
        }
        val stats = remember(fillups) { vehicleStats(fillups) }
        Panel {
            Caption("Odometer")
            Text(Format.miles(stats.odometer), style = MaterialTheme.typography.headlineLarge, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
            stats.lastFillupDate?.let { Caption("Last fill-up ${relativeDay(it)}") }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val modifier = Modifier.weight(1f)
            GaugeCard("MPG", stats.mpg, "%.1f", colors.first, modifier) { s ->
                val delta = s.latest - s.average
                if (abs(delta) < 0.05) "at average" to null
                else "${if (delta > 0) "▲" else "▼"} %.1f vs avg".format(Locale.US, abs(delta)) to if (delta > 0) colors.good else colors.warning
            }
            GaugeCard("$ / gallon", stats.pricePerGallon, "%.2f", colors.second, modifier) { "avg ${Format.money(it.average)}" to null }
            GaugeCard("$ / mile", stats.costPerMile, "%.2f", colors.third, modifier) { "avg ${Format.money(it.average)}" to null }
        }
        Panel {
            if (stats.mpgSeries.size > 1) {
                val points = remember(stats) { stats.mpgSeries.map { (date, mpg) -> datePoint(date, mpg) } }
                LineChart("Fuel economy", points, colors.first, { "%.1f mpg".format(Locale.US, it) }, axis = { "%.0f".format(Locale.US, it) })
            } else {
                Text("Fuel economy", style = MaterialTheme.typography.titleSmall)
                Text("Two full tanks in, the trend line appears here.", style = MaterialTheme.typography.bodyMedium)
            }
        }
        Service(reminders, onAllMaintenance)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Figure("Spent on fuel this month", Format.money(stats.spentThisMonth), Modifier.weight(1f))
            Figure("Fill-ups logged", Format.count(stats.fillupCount), Modifier.weight(1f))
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Recent fill-ups", style = MaterialTheme.typography.titleSmall)
            TextButton(onClick = onAllFillups) { Text("See all") }
        }
        fillups.sortedWith(compareBy({ it.date }, { it.odometerReading })).takeLast(5).reversed().forEach { f -> FillupCard(f) { onOpen(f) } }
    }
}

@Composable
private fun GaugeCard(label: String, stat: MetricStat?, format: String, color: Color, modifier: Modifier, note: (MetricStat) -> Pair<String, Color?>) {
    Card(modifier) {
        Column(
            Modifier.fillMaxWidth().padding(4.dp, 12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Gauge(stat?.let { format.format(Locale.US, it.latest) } ?: "—", if (stat == null) 0.0 else 0.12 + 0.88 * stat.position, color, label)
            Text(label, style = MaterialTheme.typography.labelMedium)
            stat?.let(note)?.let { (text, tint) ->
                Text(text, style = MaterialTheme.typography.labelSmall, color = tint ?: MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
        }
    }
}

@Composable
fun Figure(label: String, value: String, modifier: Modifier = Modifier) {
    Panel(modifier, PaddingValues(12.dp)) {
        Caption(label)
        Text(value, style = MaterialTheme.typography.titleLarge, fontFamily = FontFamily.Monospace)
    }
}

@Composable
private fun Service(reminders: List<Reminder>, onAll: () -> Unit) {
    Panel {
        Text("Service", style = MaterialTheme.typography.titleSmall)
        if (reminders.isEmpty()) Text("Nothing due.", style = MaterialTheme.typography.bodyMedium)
        byUrgency(reminders).take(3).forEach { r ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(r.schemaName, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                Text(
                    reminderText(r), style = MaterialTheme.typography.bodyMedium,
                    color = if (r.isOverdue) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        TextButton(onClick = onAll) { Text("All maintenance") }
    }
}

package app.pawsitivemileage.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow

/** `x` places the point along the axis (days for a date, 0, 1, 2… for bars); `label` names it */
data class ChartPoint(val x: Double, val label: String, val value: Double)

/** Round axis values covering min–max, about `count` steps apart */
fun niceTicks(min: Double, max: Double, count: Int = 3): List<Double> {
    if (min == max) return if (min == 0.0) listOf(0.0, 1.0) else niceTicks(minOf(min * 0.9, min * 1.1), maxOf(max * 0.9, max * 1.1), count)
    val rough = (max - min) / count
    val magnitude = 10.0.pow(floor(log10(rough)))
    val step = listOf(1.0, 2.0, 2.5, 5.0, 10.0).first { it * magnitude >= rough * 0.999 } * magnitude
    val first = floor(min / step + 1e-9).toLong()
    val last = ceil(max / step - 1e-9).toLong()
    return (first..last).map { it * step }
}

/** One measure over time. Touch or drag to read a point; the latest shows otherwise. */
@Composable
fun LineChart(title: String, points: List<ChartPoint>, color: Color, format: (Double) -> String, modifier: Modifier = Modifier, axis: (Double) -> String = format) {
    val ticks = remember(points) { niceTicks(points.minOf { it.value }, points.maxOf { it.value }) }
    Chart(title, points, color, format, axis, ticks, modifier, xOf = { point, plot ->
        val min = points.first().x
        val span = points.last().x - min
        if (span == 0.0) plot.center.x else plot.left + ((point.x - min) / span * plot.width).toFloat()
    }) { plot, positions, selected ->
        if (positions.size > 1) {
            val line = Path().apply { positions.forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) } }
            val area = Path().apply { addPath(line); lineTo(positions.last().x, plot.bottom); lineTo(positions.first().x, plot.bottom); close() }
            drawPath(area, Brush.verticalGradient(listOf(color.copy(alpha = 0.25f), color.copy(alpha = 0f)), plot.top, plot.bottom))
            drawPath(line, color, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
        val p = positions[selected]
        drawCircle(surface, 6.dp.toPx(), p)
        drawCircle(color, 4.dp.toPx(), p)
    }
}

/** One measure per period, with `x` counting the bars from 0. Touch a bar to read it. */
@Composable
fun BarChart(title: String, points: List<ChartPoint>, color: Color, format: (Double) -> String, modifier: Modifier = Modifier, axis: (Double) -> String = format) {
    val ticks = remember(points) { niceTicks(0.0, points.maxOf { it.value }) }
    Chart(title, points, color, format, axis, ticks, modifier, xOf = { point, plot ->
        plot.left + plot.width * (point.x.toFloat() + 0.5f) / points.size
    }) { plot, positions, selected ->
        val slot = plot.width / positions.size
        val width = (slot - 2.dp.toPx()).coerceIn(1f, 28.dp.toPx())
        val radius = CornerRadius(minOf(4.dp.toPx(), width / 2))
        positions.forEachIndexed { i, p ->
            val bar = Rect(p.x - width / 2, minOf(p.y, plot.bottom), p.x + width / 2, plot.bottom)
            if (bar.height > 0) drawPath(Path().apply { addRoundRect(RoundRect(bar, topLeft = radius, topRight = radius)) }, if (i == selected) color else color.copy(alpha = 0.6f))
        }
    }
}

private class ChartScope(scope: DrawScope, val surface: Color) : DrawScope by scope

@Composable
private fun Chart(
    title: String,
    points: List<ChartPoint>,
    color: Color,
    format: (Double) -> String,
    axis: (Double) -> String,
    ticks: List<Double>,
    modifier: Modifier,
    xOf: (ChartPoint, Rect) -> Float,
    marks: ChartScope.(plot: Rect, positions: List<Offset>, selected: Int) -> Unit,
) {
    var touched by remember(points) { mutableStateOf<Int?>(null) }
    val selected = (touched ?: points.lastIndex).coerceIn(points.indices)
    val measurer = rememberTextMeasurer()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val grid = MaterialTheme.colorScheme.outlineVariant
    val surface = MaterialTheme.colorScheme.surfaceContainerHighest
    val style = MaterialTheme.typography.labelSmall.copy(color = muted, fontFamily = FontFamily.Monospace)

    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
        Text("${points[selected].label} · ${format(points[selected].value)}", style = MaterialTheme.typography.bodySmall)
    }
    val summary = "$title: ${points.size} points from ${points.first().label} to ${points.last().label}. " +
        "Lowest ${format(points.minOf { it.value })}, highest ${format(points.maxOf { it.value })}, latest ${format(points.last().value)}."
    var plot by remember { mutableStateOf(Rect.Zero) }
    val place by rememberUpdatedState(xOf)
    fun touch(at: Offset) {
        if (plot.width > 0) touched = points.indices.minBy { abs(place(points[it], plot) - at.x) }
    }
    Canvas(
        modifier.fillMaxWidth().height(180.dp)
            .semantics { contentDescription = summary }
            .pointerInput(points) { detectTapGestures { touch(it) } }
            .pointerInput(points) { detectHorizontalDragGestures(onDragStart = { touch(it) }) { change, _ -> touch(change.position) } },
    ) {
        val labels = ticks.map { measurer.measure(axis(it), style) }
        val left = labels.maxOf { it.size.width } + 8.dp.toPx()
        val bottomLabel = measurer.measure("0", style).size.height + 6.dp.toPx()
        val area = Rect(left, 8.dp.toPx(), size.width - 8.dp.toPx(), size.height - bottomLabel)
        plot = area
        fun y(value: Double) = area.bottom - ((value - ticks.first()) / (ticks.last() - ticks.first()) * area.height).toFloat()

        ticks.forEachIndexed { i, tick ->
            drawLine(grid, Offset(area.left, y(tick)), Offset(area.right, y(tick)), 1.dp.toPx())
            drawText(labels[i], topLeft = Offset(area.left - 8.dp.toPx() - labels[i].size.width, y(tick) - labels[i].size.height / 2))
        }
        val positions = points.map { Offset(xOf(it, area), y(it.value)) }
        xLabels(measurer, style, points, positions, area)
        if (touched != null) drawLine(muted, Offset(positions[selected].x, area.top), Offset(positions[selected].x, area.bottom), 1.dp.toPx())
        ChartScope(this, surface).marks(area, positions, selected)
    }
}

/** As many point labels as fit without touching, always with the first and last if there's room */
private fun DrawScope.xLabels(measurer: TextMeasurer, style: TextStyle, points: List<ChartPoint>, positions: List<Offset>, plot: Rect) {
    val measured = points.map { measurer.measure(it.label, style) }
    val gap = 12.dp.toPx()
    val taken = mutableListOf<ClosedFloatingPointRange<Float>>()
    fun put(i: Int) {
        val w = measured[i].size.width
        if (w > plot.width) return
        val start = (positions[i].x - w / 2).coerceIn(plot.left, plot.right - w)
        if (taken.any { start < it.endInclusive + gap && start + w > it.start - gap }) return
        taken += start..(start + w)
        drawText(measured[i], topLeft = Offset(start, plot.bottom + 6.dp.toPx()))
    }
    put(0)
    put(points.lastIndex)
    // Middle first, then quarters: spreads the labels evenly
    listOf(0.5, 0.25, 0.75).forEach { put((points.lastIndex * it).toInt()) }
}

/** A dial: `fraction` of a 270° arc, with the value in the middle */
@Composable
fun Gauge(value: String, fraction: Double, color: Color, label: String, modifier: Modifier = Modifier) {
    val track = MaterialTheme.colorScheme.outlineVariant
    Box(modifier.size(80.dp).semantics(mergeDescendants = true) { contentDescription = "$label $value" }, contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = Stroke(7.dp.toPx(), cap = StrokeCap.Round)
            val inset = stroke.width / 2
            val arc = Size(size.width - stroke.width, size.height - stroke.width)
            drawArc(track, 135f, 270f, false, Offset(inset, inset), arc, style = stroke)
            if (fraction > 0) drawArc(color, 135f, (270 * fraction.coerceIn(0.0, 1.0)).toFloat(), false, Offset(inset, inset), arc, style = stroke)
        }
        Text(value, style = MaterialTheme.typography.titleMedium, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold)
    }
}

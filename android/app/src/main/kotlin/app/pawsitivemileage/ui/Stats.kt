package app.pawsitivemileage.ui

import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.MaintenanceRecord
import app.pawsitivemileage.api.generated.models.Reminder
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit

/*
 * Figures derived from a vehicle's records, the same as the web app's (web/src/lib/vehicle-stats.ts,
 * metrics.ts and VehicleCard.tsx). Kept free of Android so they are unit-tested.
 */

/** `position` is where `latest` sits between the lowest and highest value, 0–1 (0.6 with one data point) */
data class MetricStat(val latest: Double, val average: Double, val position: Double)

data class VehicleStats(
    val odometer: Double?,
    val lastFillupDate: String?,
    val fillupCount: Int,
    val mpg: MetricStat?,
    val pricePerGallon: MetricStat?,
    val costPerMile: MetricStat?,
    /** Fuel spend in the calendar month of `today` */
    val spentThisMonth: Double,
    val mpgSeries: List<Pair<String, Double>>,
)

private fun metricStat(values: List<Double>): MetricStat? {
    if (values.isEmpty()) return null
    val min = values.min()
    val max = values.max()
    return MetricStat(values.last(), values.average(), if (max == min) 0.6 else (values.last() - min) / (max - min))
}

fun vehicleStats(fillups: List<Fillup>, today: LocalDate = LocalDate.now()): VehicleStats {
    val sorted = fillups.sortedWith(compareBy({ it.date }, { it.odometerReading }))
    val month = YearMonth.from(today).toString()
    return VehicleStats(
        odometer = sorted.maxOfOrNull { it.odometerReading },
        lastFillupDate = sorted.lastOrNull()?.date,
        fillupCount = sorted.size,
        mpg = metricStat(sorted.mapNotNull { it.mpg }),
        pricePerGallon = metricStat(sorted.mapNotNull { it.pricePerGallon }),
        costPerMile = metricStat(sorted.mapNotNull { it.costPerMile }),
        spentThisMonth = sorted.filter { it.date.startsWith(month) }.sumOf { it.currencySpent },
        mpgSeries = sorted.mapNotNull { f -> f.mpg?.let { f.date to it } },
    )
}

/** "today", "yesterday", "5 days ago", or the date past a month */
fun relativeDay(isoDate: String, today: LocalDate = LocalDate.now()): String {
    val days = ChronoUnit.DAYS.between(runCatching { LocalDate.parse(isoDate.take(10)) }.getOrElse { return isoDate }, today)
    return when {
        days <= 0 -> "today"
        days == 1L -> "yesterday"
        days < 31 -> "$days days ago"
        else -> Format.day(isoDate)
    }
}

/** Most pressing first: overdue, then whatever comes due soonest (a day counts as 30 miles) */
fun byUrgency(reminders: List<Reminder>): List<Reminder> = reminders.sortedWith(
    compareBy({ !it.isOverdue }, { minOf(it.mileageRemaining ?: Double.POSITIVE_INFINITY, (it.daysRemaining ?: Double.POSITIVE_INFINITY) * 30) }),
)

data class PreviewMetrics(val pricePerGallon: Double?, val miles: Double?, val mpg: Double?, val costPerMile: Double?)

/**
 * A fill-up's metrics before it's saved, the same as the API calculates (api/src/lib/metrics.ts):
 * counted from the fill-up before it by date, and for a full fill over the whole tank, including
 * the partial fills since the last full one.
 */
fun previewMetrics(date: String, spent: Double, gallons: Double, odometer: Double, partial: Boolean, history: List<Fillup>): PreviewMetrics? {
    if (gallons <= 0 || spent <= 0) return null
    val price = spent / gallons
    val earlier = history.filter { it.date < date || (it.date == date && it.odometerReading < odometer) }
        .sortedWith(compareBy({ it.date }, { it.odometerReading }))
    val previous = earlier.lastOrNull()
    if (previous == null || odometer <= previous.odometerReading) return PreviewMetrics(price, null, null, null)
    val sinceLast = odometer - previous.odometerReading
    if (partial) return PreviewMetrics(price, sinceLast, null, null)
    // The tank started at the last full fill (or the first fill-up on record)
    val lastFull = earlier.indexOfLast { !it.isPartialFill }
    val partials = earlier.drop(lastFull + 1)
    val miles = odometer - earlier[maxOf(lastFull, 0)].odometerReading
    if (miles <= 0) return PreviewMetrics(price, sinceLast, null, null)
    return PreviewMetrics(price, sinceLast, miles / (gallons + partials.sumOf { it.gallonsAdded }), (spent + partials.sumOf { it.currencySpent }) / miles)
}

/** A list order: the field's label and how to read it */
class SortField<T>(val label: String, val value: (T) -> Comparable<*>?)

val FILLUP_SORTS = listOf<SortField<Fillup>>(
    SortField("Date") { it.date },
    SortField("Odometer") { it.odometerReading },
    SortField("Gallons") { it.gallonsAdded },
    SortField("Cost") { it.currencySpent },
    SortField("MPG") { it.mpg },
    SortField("Price per gallon") { it.pricePerGallon },
)
val MAINTENANCE_SORTS = listOf<SortField<MaintenanceRecord>>(
    SortField("Date") { it.datePerformed },
    SortField("Odometer") { it.odometerAtService },
    SortField("Cost") { it.cost },
)

/** Sorted by a field; records without a value for it come last either way */
fun <T> List<T>.sortedBy(field: SortField<T>, ascending: Boolean): List<T> {
    val (with, without) = partition { field.value(it) != null }
    val sorted = with.sortedWith { a, b -> compareValuesBy(a, b) { @Suppress("UNCHECKED_CAST") (field.value(it) as Comparable<Any>) } }
    return (if (ascending) sorted else sorted.reversed()) + without
}

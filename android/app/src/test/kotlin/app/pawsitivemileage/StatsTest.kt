package app.pawsitivemileage

import app.pawsitivemileage.api.generated.models.Fillup
import app.pawsitivemileage.api.generated.models.Reminder
import app.pawsitivemileage.ui.FILLUP_SORTS
import app.pawsitivemileage.ui.FillupForm
import app.pawsitivemileage.ui.Format
import app.pawsitivemileage.ui.PreviewMetrics
import app.pawsitivemileage.ui.SchemaForm
import app.pawsitivemileage.ui.byUrgency
import app.pawsitivemileage.ui.components.MapView
import app.pawsitivemileage.ui.components.WorldPoint
import app.pawsitivemileage.ui.components.niceTicks
import app.pawsitivemileage.ui.optionalDate
import app.pawsitivemileage.ui.previewMetrics
import app.pawsitivemileage.ui.relativeDay
import app.pawsitivemileage.ui.sortedBy
import app.pawsitivemileage.ui.vehicleStats
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class StatsTest {
    private val today = LocalDate.of(2026, 10, 21)

    private fun fillup(date: String, odometer: Double, gallons: Double = 10.0, spent: Double = 30.0, partial: Boolean = false, mpg: Double? = null): Fillup =
        ApiClientTestData.fillup().copy(
            fillupId = "$date-$odometer", date = date, odometerReading = odometer, gallonsAdded = gallons, currencySpent = spent,
            isPartialFill = partial, mpg = mpg, pricePerGallon = spent / gallons, costPerMile = null,
        )

    @Test
    fun `the dash's figures come from the fill-ups in date order`() {
        val stats = vehicleStats(listOf(fillup("2026-10-20", 1600.0, mpg = 28.0), fillup("2026-09-01", 1000.0), fillup("2026-10-02", 1300.0, spent = 40.0, mpg = 20.0), fillup("2026-10-02", 1310.0, mpg = 30.0)), today)
        assertEquals(1600.0, stats.odometer!!, 0.0)
        assertEquals("2026-10-20", stats.lastFillupDate)
        assertEquals(4, stats.fillupCount)
        assertEquals(100.0, stats.spentThisMonth, 0.0)
        assertEquals(28.0, stats.mpg!!.latest, 0.0)
        assertEquals(26.0, stats.mpg.average, 0.001)
        assertEquals(0.8, stats.mpg.position, 0.001)
        assertEquals(listOf(20.0, 30.0, 28.0), stats.mpgSeries.map { it.second })
        assertNull(stats.costPerMile)
        assertEquals(0.6, vehicleStats(listOf(fillup("2026-10-20", 1.0, mpg = 25.0)), today).mpg!!.position, 0.0)
        assertNull(vehicleStats(emptyList(), today).odometer)
    }

    @Test
    fun `days read naturally`() {
        assertEquals(listOf("today", "yesterday", "30 days ago", "Sep 20, 2026"), listOf("2026-10-21", "2026-10-20", "2026-09-21", "2026-09-20").map { relativeDay(it, today) })
        assertEquals("yesterday", relativeDay("2026-10-20T23:00:00.000Z", today))
        assertEquals("Oct 2026", Format.month("2026-10"))
        assertEquals("not a date", Format.day("not a date"))
    }

    @Test
    fun `overdue service comes first, then whatever is due soonest`() {
        fun r(name: String, miles: Double?, days: Double?, overdue: Boolean = false) = Reminder(name, Reminder.Type.BOTH, miles, days, overdue)
        val order = byUrgency(listOf(r("in 500 mi", 500.0, null), r("in 10 days", null, 10.0), r("overdue", null, -2.0, true), r("unknown", null, null)))
        assertEquals(listOf("overdue", "in 10 days", "in 500 mi", "unknown"), order.map { it.schemaName })
    }

    @Test
    fun `the preview gives the API's numbers`() {
        val history = listOf(fillup("2026-10-01", 1000.0), fillup("2026-10-10", 1100.0, gallons = 5.0, spent = 15.0, partial = true))
        // A full fill covers the whole tank: 300 miles on 5 + 10 gallons
        assertEquals(PreviewMetrics(3.0, 200.0, 20.0, 0.15), previewMetrics("2026-10-21", 30.0, 10.0, 1300.0, false, history))
        assertEquals(PreviewMetrics(3.0, 200.0, null, null), previewMetrics("2026-10-21", 30.0, 10.0, 1300.0, true, history))
        assertEquals(PreviewMetrics(3.0, null, null, null), previewMetrics("2026-10-21", 30.0, 10.0, 1050.0, false, history))
        assertEquals(PreviewMetrics(3.0, null, null, null), previewMetrics("2026-09-01", 30.0, 10.0, 900.0, false, history))
        assertNull(previewMetrics("2026-10-21", 0.0, 10.0, 1300.0, false, history))
        assertEquals("$3.000/gal · 200 mi · 20.0 mpg · $0.15/mi", FillupForm("2026-10-21", "10", "30", "1300").preview(history))
        assertNull(FillupForm("2026-10-21", "10", "", "1300").preview(history))
    }

    @Test
    fun `lists sort by any field, with missing values last`() {
        val list = listOf(fillup("2026-10-01", 1.0, mpg = 20.0), fillup("2026-10-02", 2.0), fillup("2026-10-03", 3.0, mpg = 30.0))
        val mpg = FILLUP_SORTS.first { it.label == "MPG" }
        assertEquals(listOf(3.0, 1.0, 2.0), list.sortedBy(mpg, ascending = false).map { it.odometerReading })
        assertEquals(listOf(1.0, 3.0, 2.0), list.sortedBy(mpg, ascending = true).map { it.odometerReading })
        assertEquals(listOf(3.0, 2.0, 1.0), list.sortedBy(FILLUP_SORTS.first(), ascending = false).map { it.odometerReading })
    }

    @Test
    fun `axis ticks are round and cover the data`() {
        assertEquals(listOf(20.0, 25.0, 30.0), niceTicks(21.0, 29.0))
        assertEquals(listOf(0.0, 50.0, 100.0, 150.0), niceTicks(0.0, 137.0))
        assertEquals(listOf(0.0, 1.0), niceTicks(0.0, 0.0))
        for ((min, max) in listOf(3.05 to 3.41, 24.0 to 24.0, 0.09 to 0.31, 0.0 to 12345.0)) {
            val ticks = niceTicks(min, max)
            assertTrue("$min–$max: $ticks", ticks.first() <= min && ticks.last() >= max && ticks.size in 2..6)
        }
    }

    @Test
    fun `the map places coordinates and fits them on screen`() {
        assertEquals(0.5, WorldPoint.of(0.0, 0.0).x, 1e-9)
        assertEquals(0.5, WorldPoint.of(0.0, 0.0).y, 1e-9)
        // Tile 262/380 at zoom 10 holds downtown Chicago
        val chicago = WorldPoint.of(41.8781, -87.6298)
        assertEquals(262 to 380, (chicago.x * 1024).toInt() to (chicago.y * 1024).toInt())
        assertEquals(14.0, MapView.fitting(listOf(chicago), 400.0, 600.0).zoom, 0.0)
        val denver = WorldPoint.of(39.7392, -104.9903)
        val view = MapView.fitting(listOf(chicago, denver), 400.0, 600.0)
        val width = (chicago.x - denver.x) * 256 * Math.pow(2.0, view.zoom)
        assertEquals(300.0, width, 0.01) // three quarters of the width
    }

    @Test
    fun `export dates may be empty, and maintenance types need a name, description and category`() {
        assertNull(optionalDate(" ").getOrThrow())
        assertEquals("2026-10-21", optionalDate("2026-10-21 ").getOrThrow())
        assertEquals("Dates must be YYYY-MM-DD, or empty", optionalDate("10/21/2026").exceptionOrNull()?.message)
        val form = SchemaForm("Oil change", "Oil and filter", "Engine", miles = "5,000")
        assertEquals(5000.0, form.validate().getOrThrow().defaultMileageInterval!!, 0.0)
        assertNull(form.validate().getOrThrow().defaultTimeIntervalDays)
        assertEquals("Choose a category", form.copy(category = "").validate().exceptionOrNull()?.message)
        assertEquals("The time interval must be above 0, or empty", form.copy(days = "0").validate().exceptionOrNull()?.message)
    }
}

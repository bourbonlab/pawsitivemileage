package app.pawsitivemileage.ui

import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Display helpers shared by the screens */
object Format {
    private val money = NumberFormat.getCurrencyInstance(Locale.US)
    fun money(value: Double?): String = value?.let(money::format) ?: "—"
    fun gallons(value: Double?): String = value?.let { "%.3f gal".format(Locale.US, it) } ?: "—"
    fun mpg(value: Double?): String = value?.let { "%.1f mpg".format(Locale.US, it) } ?: "—"
    fun miles(value: Double?): String = value?.let { NumberFormat.getIntegerInstance(Locale.US).format(it.toLong()) + " mi" } ?: "—"

    fun price(value: Double?): String = value?.let { "$%.3f/gal".format(Locale.US, it) } ?: "—"
    fun count(value: Number): String = NumberFormat.getIntegerInstance(Locale.US).format(value.toLong())

    private val day = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
    /** "Oct 21, 2026" from an ISO date or timestamp; anything else is shown as it is */
    fun day(iso: String): String = runCatching { day.format(LocalDate.parse(iso.take(10))) }.getOrDefault(iso)

    private val month = DateTimeFormatter.ofPattern("MMM yyyy", Locale.US)
    /** "Oct 2026" from "2026-10" */
    fun month(iso: String): String = runCatching { month.format(YearMonth.parse(iso.take(7))) }.getOrDefault(iso)

    private val stamp = DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.US)
    fun offline(savedAt: Long, zone: ZoneId = ZoneId.systemDefault()): String =
        "Offline · last updated ${stamp.format(Instant.ofEpochMilli(savedAt).atZone(zone))}"

    /** Parse a number as typed: "41.20", "$41.20", "52,310" */
    fun parse(text: String): Double? = text.trim().replace("$", "").replace(",", "").toDoubleOrNull()
}
